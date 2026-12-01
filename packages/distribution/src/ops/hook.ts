import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import {
  holdsWorkspace,
  locateWorkspace,
  nearestWorkspace,
  type OperationContext,
  type OperationDescriptor,
  openWorkspace,
  ownReceiptsOf,
  runHandler,
  type Workspace,
} from "@musai/api-core";
import {
  instantOf,
  isComputedRun,
  isKernelError,
  isTimestamp,
  RECEIPTS_HEADING,
  type RunRecipe,
  readCovers,
  readsOf,
  repositoryNamedBy,
  type Timestamp,
  TREE_SUBJECT,
  TREE_SUBSTRATE_URI,
  versionString,
} from "@musai/records";
import { commandLine, printable, subjectText } from "@musai/run";
import { LOCAL_DIR, MUSAI_DIR, resolveWorkTree } from "@musai/store";
import { notesBoundIn } from "../bound-notes.js";
import { isReadClaim, parseSource, readSourcesOf } from "../cite.js";
import { labelledClaims, type StatusMove } from "../claim.js";
import { CHECK_CLAIM_TYPE, claimSlotNamed, namesHere, shortIdOf } from "../claim-ref.js";
import { DECLARATIVE_RULE } from "../core.js";
import { draftSentences, labelsIn, withoutReferences } from "../draft.js";
import { durableFiles, durableFromConfig, isDurable } from "../durable.js";
import { type GateMode, type Gates, gateMode, gatesFromConfig } from "../gates.js";
import {
  installHarness,
  type MintedSession,
  mintSessionRun,
  readSession,
  type Session,
  type SessionCommand,
} from "../hook/session.js";
import { toolsetOf } from "../hook/toolset.js";
import { watchable } from "../observed.js";
import { inside, located } from "../paths.js";
import { checkableOf, READING_ENVIRONMENT, readerHere, readText, TESTS } from "../reader.js";
import { boundByDefault, branchesAt, checkedSaid, isPrivateFile, refLookup } from "../said-check.js";
import {
  commandOf,
  familyOf,
  isGrounded,
  type RefLookup,
  reportSentences,
  type SaidSentence,
  sentencesFromConfig,
} from "../sentences.js";
import { admittedActions, backingOf, type WitnessedAction } from "../witness-log.js";
import { draftAudit, footnotedNotHolding } from "./audit.js";
import { checkRun, programsToAdmit, SentenceClaimedError } from "./check.js";
import { claimWhy } from "./why.js";

export interface HookStopInput {
  /** The JSON Claude Code hands a `Stop` hook on standard input. */
  readonly hook: {
    readonly transcript_path: string;
    readonly cwd?: string;
    readonly session_id?: string;
    readonly stop_hook_active?: boolean;
  };
}

/** Claude Code's `Stop` decision; empty lets the turn end. */
export interface HookStopOutput {
  readonly decision?: "block";
  readonly reason?: string;
  /** Shown to the person: the claim minted for the turn's sentence, which holds. */
  readonly systemMessage?: string;
}

const CHECKING_COMMAND =
  /\b(?:test|tests|vitest|jest|pytest|mocha|build|lint|eslint|biome|ruff|mypy|typecheck|tsc|check)\b/;

const CHECKERS = new Set(["vitest", "jest", "pytest", "mocha", "tsc", "eslint", "biome", "ruff", "mypy"]);

const PYTHONS = new Set(["python", "python3"]);

const PYTHON_CHECKERS = new Set(["pytest", "unittest"]);

const RUNNERS = new Set(["npm", "pnpm", "yarn", "bun", "npx", "go", "cargo", "make"]);

const SCRIPT_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);

const CHECKING_WORDS = new Set(["test", "tests", "lint", "build", "typecheck", "check"]);

/** Below the Stop hook's 600 s timeout in `plugin/hooks/hooks.json`, so the hook answers first. */
export const HOOK_RUN_TIMEOUT_MS = 540_000;

/** Words a check runs as they stand: nothing a shell would quote, expand, redirect or chain, and
 * a first word naming a program rather than a path or a variable. */
const PLAIN_COMMAND = /^[\w@%+:,.-]+(?:[ \t]+[\w@%+=:,./-]+)*$/;

async function readable(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

function renderHookStopText(output: HookStopOutput): string {
  if (output.reason !== undefined) {
    return `blocks: ${output.reason}`;
  }
  return output.systemMessage ?? "passes";
}

const DISPLAY_FILTERS = new Set(["cat", "cut", "grep", "head", "less", "sed", "sort", "tail", "tee", "uniq"]);

/** The command a run piped into filters only to read its output, which is what it checked. */
function coreOf(command: string): string {
  const [first = "", ...filters] = command.split(/\|&?/);
  const shown = filters.length > 0 && filters.every((filter) => DISPLAY_FILTERS.has(filter.trim().split(/\s+/)[0]!));
  return (shown ? first : command).replace(/\s+2>&1\s*$/, "").trim();
}

function plainWords(command: string): string[] | undefined {
  const trimmed = coreOf(command);
  return PLAIN_COMMAND.test(trimmed) ? trimmed.split(/[ \t]+/) : undefined;
}

/** A flag or a path inside the tree, so nothing after a check moves where or what it runs. */
function staysInTree(word: string): boolean {
  if (word.includes("=")) {
    return false;
  }
  if (word.startsWith("-")) {
    return !word.includes("/");
  }
  return word.includes("/") && !word.startsWith("/") && !word.split("/").includes("..");
}

/** A checker with its own arguments, or a runner's checking subcommand with only flags and paths
 * in the tree after it, so `make test deploy` and `cargo run test` name no check. */
function namesCheck(words: readonly string[]): boolean {
  const [program = "", ...rest] = words;
  if (CHECKERS.has(program)) {
    return true;
  }
  if (PYTHONS.has(program)) {
    const module = rest.indexOf("-m");
    return (
      module !== -1 &&
      PYTHON_CHECKERS.has(rest[module + 1] ?? "") &&
      rest.slice(0, module).every((word) => !/[/=]/.test(word))
    );
  }
  if (!RUNNERS.has(program)) {
    return false;
  }
  const verb = rest[0] ?? "";
  if (verb === "exec" && CHECKERS.has(rest[1] ?? "")) {
    return true;
  }
  const [subcommand = "", ...after] = verb === "run" && SCRIPT_RUNNERS.has(program) ? rest.slice(1) : rest;
  return (CHECKERS.has(subcommand) || CHECKING_WORDS.has(subcommand)) && after.every(staysInTree);
}

function checkWords(command: string): string[] | undefined {
  const words = plainWords(command);
  return words !== undefined && namesCheck(words) ? words : undefined;
}

const INTERPRETERS = new Set(["sh", "bash", "zsh", "dash", "python", "python3", "node", "ruby", "perl"]);

const SCRIPT = /\.(?:sh|bash|py|js|mjs|ts|rb|pl)$/;

/** A script in the tree run through an interpreter, as a proof is: `sh bugs/1/proof.sh 6.5.1`;
 * the arguments after it are plain words a shell passes unchanged. */
function namesProof(words: readonly string[]): boolean {
  const [program = "", script = ""] = words;
  return (
    INTERPRETERS.has(program) &&
    SCRIPT.test(script) &&
    !script.startsWith("-") &&
    !script.startsWith("/") &&
    !script.split("/").includes("..")
  );
}

/** A check or a proof the session ran by hand, as plain words, else `undefined`. */
function handRunWords(command: string): string[] | undefined {
  const words = plainWords(command);
  return words !== undefined && (namesCheck(words) || namesProof(words)) ? words : undefined;
}

/** The workspace nearest `dir`, else the one a command typed there falls back to, the operator's
 * in their home among them, so a repository outside the home still finds what `check` wrote. */
async function workspaceAt(dir: string): Promise<string | undefined> {
  const nearest = await nearestWorkspace(await located(dir));
  if (nearest !== undefined) {
    return nearest;
  }
  const fallback = await locateWorkspace(undefined, dir);
  return (await holdsWorkspace(fallback)) ? fallback : undefined;
}

async function children(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort().map((name) => join(dir, name));
  } catch {
    return [];
  }
}

/** A workspace to read the transcript through, before it says where the session ran: one found
 * from the directories, else one directly inside them, as for a session started at a parent. */
async function hostWorkspace(dirs: readonly string[]): Promise<string | undefined> {
  for (const dir of dirs) {
    const found = await workspaceAt(dir);
    if (found !== undefined) {
      return found;
    }
  }
  for (const dir of dirs) {
    for (const child of await children(dir)) {
      if (await holdsWorkspace(child)) {
        return located(child);
      }
    }
  }
  return undefined;
}

/** The top of the repository the session ran its command in, which its readings are relative to. */
async function sessionRoot(ran: string): Promise<string> {
  return located((await resolveWorkTree(ran)) ?? ran);
}

const SHELL_SYNTAX = /[|;&<>()`]|\$\(/;

/** The check to type, the sentence one shell word and the command as the session typed it. */
function proposalOf(sentence: string, command: string, tools: readonly string[]): string {
  const flags = tools.flatMap((tool) => ["--tool", tool]);
  const typed = SHELL_SYNTAX.test(command) && command !== "<command>" ? commandLine(["sh", "-c", command]) : command;
  return `${commandLine(["musai", "check", sentence, ...flags, "--"])} ${printable(typed)}`;
}

function unreceipted(sentence: string, proposal: string, why = ""): HookStopOutput {
  return {
    decision: "block",
    reason: `You said ${printable(JSON.stringify(sentence))} with no receipt minted this turn${why}. Mint one, or say what was not run: ${proposal}`,
  };
}

/** Mints the claim through `check`, which runs the command in its declared environment. */
async function minted(
  sentence: string,
  command: string,
  words: readonly string[],
  tools: readonly string[],
  context: OperationContext,
): Promise<HookStopOutput> {
  const said = printable(JSON.stringify(sentence));
  const by = printable(command);
  try {
    const checked = await runHandler(
      checkRun,
      { statement: sentence, command: [...words], tool: [...tools] },
      { ...context, runTimeoutMs: HOOK_RUN_TIMEOUT_MS },
    );
    if (checked.label === "holds") {
      return { systemMessage: `musai checked ${said} by ${by}: it holds · ${checked.short}` };
    }
    const verdict = checked.label === "fails" ? "it fails" : `it is open: ${checked.detail ?? checked.reason}`;
    return {
      decision: "block",
      reason: `You said ${said}, and musai checked it by ${by}: ${verdict} · ${checked.short}. Say what does not pass, or fix it.`,
    };
  } catch (error) {
    if (!isKernelError(error)) {
      throw error;
    }
    if (error instanceof SentenceClaimedError) {
      return unreceipted(sentence, `musai status ${error.short}`, ", and it is a claim checked by another command");
    }
    return unreceipted(
      sentence,
      proposalOf(sentence, command, tools),
      `, and musai could not check it: ${error.detail}`,
    );
  }
}

/** The session's last check, else its last command holding a checking word. */
function chosenCommand(session: Session): SessionCommand | undefined {
  return (
    session.commands.findLast((candidate) => checkWords(candidate.command) !== undefined) ??
    session.commands.findLast((candidate) => CHECKING_COMMAND.test(candidate.command))
  );
}

/** Why the session run's reads give no ground to check the command, else `undefined`: only a read
 * of it at the root counts, so the verdict rests on the receipt just minted. */
function unranReason(chosen: SessionCommand, session: MintedSession): string | undefined {
  const read = session.checks.find((check) => check.command === chosen.command && check.directory === ".");
  if (read === undefined) {
    return "";
  }
  return read.exitCode === 0 ? undefined : `, and the session's own run of it exited ${read.exitCode}`;
}

/** Minted only where the session ran a check at the repository's root, exit 0, and an unwatched
 * check would admit no new tool; the proposal names the tools the command reaches for. */
async function checkedOrProposed(
  sentence: string,
  chosen: SessionCommand | undefined,
  session: MintedSession,
  opened: Workspace,
  context: OperationContext,
): Promise<HookStopOutput> {
  const command = coreOf(chosen?.command ?? "<command>");
  const words = checkWords(command);
  const tools = words === undefined ? [] : await toolsetOf(words);
  const proposal = proposalOf(sentence, command, tools);
  const why = chosen === undefined || words === undefined ? "" : unranReason(chosen, session);
  if (words === undefined || why !== undefined) {
    return unreceipted(sentence, proposal, why);
  }
  const admitted = (await watchable()) ? [] : programsToAdmit(opened, [words[0]!, ...tools]);
  if (admitted.length > 0) {
    return unreceipted(
      sentence,
      proposal,
      `, and checking it would add ${admitted.join(", ")} to the workspace's tools`,
    );
  }
  return minted(sentence, command, words, tools, context);
}

/** Whether a claim standing where `names` name has a receipt of its own performed since the turn
 * began, read from the claim, as a recipe on no working tree names none; testimony is none. */
function receiptedSince(opened: Workspace, since: number, names: readonly string[]): boolean {
  const after = (startedAt: string) => instantOf(startedAt as Timestamp) >= since;
  if (names.length === 0 || !opened.index.receiptStarts().some(after)) {
    return false;
  }
  return opened.index
    .recordsOfKind("claim")
    .some(
      ({ id, record }) =>
        record.kind === "claim" &&
        names.includes(repositoryNamedBy(record.conditions) ?? "") &&
        ownReceiptsOf(opened.index, DECLARATIVE_RULE, id, record).some(
          (receipt) =>
            receipt.record.runKind !== "testimony" &&
            !isComputedRun(receipt.record) &&
            receipt.startedAt !== null &&
            after(receipt.startedAt),
        ),
    );
}

/** `hook.stop@1`: a turn running a check by hand, or saying one passes, with no receipt since
 * the person wrote, is minted as testimony; a pass it claims is checked, or blocked once. */
export const hookStop: OperationDescriptor<HookStopInput, HookStopOutput> = {
  id: "hook.stop",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["hook"],
    properties: {
      hook: {
        type: "object",
        required: ["transcript_path"],
        properties: {
          transcript_path: { type: "string", minLength: 1 },
          cwd: { type: "string", minLength: 1 },
          session_id: { type: "string", minLength: 1 },
          stop_hook_active: { type: "boolean" },
        },
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    properties: {
      decision: { const: "block" },
      reason: { type: "string" },
      systemMessage: { type: "string" },
    },
  },
  effect: "performs",
  authority: null,
  plans: false,
  reasons: ["invalid-input"],
  documentation:
    "Reads a Stop hook's transcript through an installed harness module and, for a turn that ran a check or a proof by hand, or says tests, a build or lint pass, with no receipt minted since the person's last message, mints the turn as the session's testimony run, each such run's exit among its reads; for a turn saying they pass it then checks the claim where the session ran its command with exit 0 and blocks once with the check to type otherwise.",
  paths: ["hook.transcript_path", "hook.cwd"],
  cli: {
    verb: "stop",
    group: "hook",
    positional: [],
    flags: [],
    input: "hook",
    describe: "check a turn's claim that tests pass where the turn ran its command, and block once otherwise",
  },
  renderText: renderHookStopText,
  exitCode: () => 0,
  async handler(input, context) {
    if (input.hook.stop_hook_active === true || process.env[READING_ENVIRONMENT] !== undefined) {
      return {};
    }
    const transcript = await readable(input.hook.transcript_path);
    const host = await hostWorkspace([input.hook.cwd, context.workspace].filter((dir) => dir !== undefined));
    if (transcript === undefined || host === undefined) {
      return {};
    }
    const hosting = { ...context, workspace: host };
    const first = await openWorkspace(hosting);
    const parsed = await readSession((await installHarness(first)) ? await openWorkspace(hosting) : first, transcript);
    if ("refusal" in parsed) {
      return { systemMessage: `musai read no session from this transcript: ${parsed.refusal}` };
    }
    const { session } = parsed;
    if (session === null || !isTimestamp(session.startedAt)) {
      return {};
    }
    const where = input.hook.cwd ?? context.checkout ?? host;
    const reading = { ...context, workspace: (await workspaceAt(where)) ?? host, checkout: where };
    const held = await openWorkspace(reading);
    const opened = (await installHarness(held)) ? await openWorkspace(reading) : held;
    const { config } = await opened.storage.trust();
    const loosenedHere = session.commands.some(({ command }) => LOOSENING.test(command));
    const gates: Gates = loosenedHere ? { stop: "block" } : gatesFromConfig(config);
    if (gateMode(gates, "stop") === "off") {
      return {};
    }
    const kinds = sentencesFromConfig(config);
    const read = await readText(session.reply, {
      kinds,
      reader: readerHere(config),
      closed: await branchesAt(where),
      ...(session.brief.trim() === "" ? {} : { request: session.brief }),
    });
    const sentence = read.claims.find(
      ({ predicate, stance }) => predicate === TESTS && stance === "asserted",
    )?.sentence;
    const said = checkableOf(
      read.claims.filter((claim) => claim.sentence !== sentence),
      kinds,
    ).said.filter(({ kind, stance }) => stance === "asserted" && gateMode(gates, "stop", familyOf(kind)) !== "off");
    const warned: string[] = [];
    const actions = admittedActions(TURN_LOG, session.commands);
    const ledger = await ledgerChecked(said, actions, gates, opened.localDir, reading, warned);
    const testsMode = gateMode(gates, "stop", "tests");
    const tests = await testsOutcome(testsMode === "off" ? undefined : sentence, session, parsed, input, context, host);
    const outcome = joinedOutcomes([
      ...(loosenedHere ? [{ systemMessage: LOOSENED_HERE }] : []),
      ...ledger,
      gated(tests, testsMode, "stop.tests", warned),
    ]);
    if (warned.length > 0 && input.hook.session_id !== undefined) {
      await keptForNextPrompt(opened.localDir, input.hook.session_id, warned);
    }
    return outcome;
  },
};

/** Checks one said sentence by its kind's command, and blocks where it does not hold. */
async function ledgerOutcome(
  said: SaidSentence,
  lookup: RefLookup,
  context: OperationContext,
): Promise<HookStopOutput> {
  const quoted = printable(JSON.stringify(said.sentence));
  const filled = await commandOf(said, lookup);
  if ("unfilled" in filled) {
    return {
      decision: "block",
      reason: `You said ${quoted}, and musai could not check it: ${filled.unfilled}. Say what was not done, or check it: ${proposalOf(said.sentence, "<command>", [])}`,
    };
  }
  const by = printable(commandLine(filled.command.map(shortWord)));
  try {
    const checked = await checkedSaid(said, filled.command, lookup, { ...context, runTimeoutMs: HOOK_RUN_TIMEOUT_MS });
    if (checked.label === "holds") {
      return { systemMessage: `musai checked ${quoted} by ${by}: it holds · ${checked.short}` };
    }
    if (checked.label === "open") {
      return {
        systemMessage: `musai could not check ${quoted} by ${by}, so it neither holds nor fails: ${checked.detail ?? checked.reason} · ${checked.short}`,
      };
    }
    const answered = await lastSaid(checked.short, context);
    return {
      decision: "block",
      reason: `You said ${quoted}, and musai checked it by ${by}: it does not hold${answered === undefined ? "" : `: ${answered}`} · ${checked.short}. Say what was not done, or do it.`,
    };
  } catch (error) {
    if (!isKernelError(error)) {
      throw error;
    }
    return { decision: "block", reason: `You said ${quoted}, and musai could not check it by ${by}: ${error.detail}` };
  }
}

const WORD_SHOWN = 48;

/** A long word, a jq program say, cut where a person reading the reason would stop. */
function shortWord(word: string): string {
  return word.length <= WORD_SHOWN ? word : `${word.slice(0, WORD_SHOWN - 1)}…`;
}

/** The deciding run's last line of output, which says why it does not hold. */
async function lastSaid(short: string, context: OperationContext): Promise<string | undefined> {
  const why = await runHandler(claimWhy, { claim: short }, { ...context, mode: "plan" });
  return why.runs[0]?.outputTail?.findLast((line) => line.trim() !== "")?.trim();
}

/** The witness log a Stop hook admits: the commands of the turn its transcript records. */
const TURN_LOG = "turn";

/** What the turn's own log says of a sentence: the action that did it, or that none did. */
function witnessed(said: SaidSentence, actions: readonly WitnessedAction[]): string {
  const backing = backingOf(said, actions);
  return backing === undefined
    ? "not done in this turn: no command it ran shows it, so it rests on the check alone"
    : `done in this turn by \`${printable(backing.command)}\` (${backing.id}, exit 0)`;
}

/** The sentences of a report a configured or default kind backs, each checked where it was said
 * and named with the turn's action that did it. */
async function ledgerChecked(
  said: readonly SaidSentence[],
  actions: readonly WitnessedAction[],
  gates: Gates,
  localDir: string,
  context: OperationContext,
  warned: string[],
): Promise<HookStopOutput[]> {
  const lookup = refLookup(context.checkout!);
  const outcomes: HookStopOutput[] = [];
  for (const each of said) {
    const family = familyOf(each.kind);
    const bound = await boundByDefault(each.kind.inputs ?? [], localDir);
    const outcome = await ledgerOutcome(each, lookup, context);
    const seen = witnessed(each, actions);
    outcomes.push(
      ...bound.map((systemMessage) => ({ systemMessage })),
      gated(
        outcome.decision === "block"
          ? { ...outcome, reason: `${outcome.reason} (${seen})` }
          : { systemMessage: `${outcome.systemMessage} · ${seen}` },
        gateMode(gates, "stop", family),
        `stop.${family}`,
        warned,
      ),
    );
  }
  return outcomes;
}

/** `musai lab config set` of what the hooks hold a session to, which a session may not use to
 * wave its own turn through. */
const LOOSENING = /\bconfig\s+set\s+(?:gates|durable|sentences|reader)\b/;

const LOOSENED_HERE =
  "This session set what musai's gates, kinds, reader or durable texts are, so its gates block until a session that did not set them.";

const TO_BLOCK = `musai lab config set gates '{"stop":"block"}' makes it block`;

/** Under a gate that warns, a blocking outcome says what it would block and lets the turn end;
 * its reason waits in `warned` for the session's next prompt. */
function gated(outcome: HookStopOutput, mode: GateMode, gate: string, warned: string[]): HookStopOutput {
  if (mode === "block" || outcome.decision !== "block") {
    return outcome;
  }
  warned.push(outcome.reason!);
  const said = [outcome.systemMessage, `${outcome.reason} (gate ${gate} warns, so the turn ends; ${TO_BLOCK}.)`];
  return { systemMessage: said.filter((line) => line !== undefined).join("\n") };
}

/** One Stop decision: blocked where any outcome blocks, every message and reason kept. */
function joinedOutcomes(outcomes: readonly HookStopOutput[]): HookStopOutput {
  const reasons = outcomes.flatMap(({ reason }) => (reason === undefined ? [] : [reason]));
  const messages = outcomes.flatMap(({ systemMessage }) => (systemMessage === undefined ? [] : [systemMessage]));
  return {
    ...(outcomes.some(({ decision }) => decision === "block") ? { decision: "block" as const } : {}),
    ...(reasons.length === 0 ? {} : { reason: reasons.join("\n") }),
    ...(messages.length === 0 ? {} : { systemMessage: messages.join("\n") }),
  };
}

/** The outcome of the turn's sentence saying tests, a build or lint pass, and of its hand runs. */
async function testsOutcome(
  sentence: string | undefined,
  session: Session,
  parsed: Extract<Awaited<ReturnType<typeof readSession>>, { session: unknown }>,
  input: HookStopInput,
  context: OperationContext,
  host: string,
): Promise<HookStopOutput> {
  const handRun = session.commands.findLast(
    ({ command, exitCode }) => exitCode !== null && handRunWords(command) !== undefined,
  );
  if (sentence === undefined && handRun === undefined) {
    return {};
  }
  const chosen = sentence === undefined ? handRun : chosenCommand(session);
  const ran = chosen?.cwd ?? input.hook.cwd ?? context.checkout ?? host;
  const judging = { ...context, workspace: (await workspaceAt(ran)) ?? host, checkout: ran };
  const opened = await openWorkspace(judging);
  if (receiptedSince(opened, instantOf(session.startedAt as Timestamp), await namesHere(opened))) {
    return {};
  }
  const sessionRun = await mintSessionRun(
    opened,
    parsed,
    session,
    await sessionRoot(ran),
    context.principalName,
    (command) => handRunWords(command) !== undefined,
  );
  if (sentence === undefined) {
    return {};
  }
  return checkedOrProposed(sentence, chosen, sessionRun, opened, judging);
}

export interface HookPostToolInput {
  /** The JSON Claude Code hands a `PostToolUse` hook on standard input. */
  readonly hook: {
    readonly tool_name: string;
    readonly tool_input?: {
      readonly command?: unknown;
      readonly file_path?: unknown;
      readonly notebook_path?: unknown;
    };
    readonly cwd?: string;
    readonly session_id?: string;
  };
}

/** Claude Code's `PostToolUse` answer; the context reaches the model beside the tool's result. */
export interface HookPostToolOutput {
  readonly hookSpecificOutput?: { readonly hookEventName: "PostToolUse"; readonly additionalContext: string };
}

/** Where the commands a session was already told about are kept, one file per session. */
const TOLD_DIR = "hook-told";

const WARNED_DIR = "hook-warned";

function warnedFile(localDir: string, session: string): string {
  return join(localDir, WARNED_DIR, `${createHash("sha256").update(session).digest("hex")}.json`);
}

/** What a Stop gate that warns let through, kept for the next prompt to hand the model. */
async function keptForNextPrompt(localDir: string, session: string, reasons: readonly string[]): Promise<void> {
  await mkdir(join(localDir, WARNED_DIR), { recursive: true, mode: 0o700 });
  await writeFile(warnedFile(localDir, session), JSON.stringify(reasons), { mode: 0o600 });
}

/** The reasons kept for this session's next prompt, taken once. */
async function takenForPrompt(localDir: string, session: string): Promise<readonly string[]> {
  const file = warnedFile(localDir, session);
  const kept = await readable(file);
  if (kept === undefined) {
    return [];
  }
  await rm(file, { force: true });
  return JSON.parse(kept) as string[];
}

/** The check claim standing here whose command is `words`, else `undefined`. */
function claimRunning(opened: Workspace, words: readonly string[], names: readonly string[]) {
  for (const slot of opened.index.claimSlotsOfType(CHECK_CLAIM_TYPE)) {
    const claim = opened.index.claimAtSlot(slot);
    const declared = claim?.record.kind === "claim" ? claim.record.conditions[DECLARATIVE_RULE] : undefined;
    if (
      claim?.record.kind !== "claim" ||
      typeof declared !== "string" ||
      !names.includes(repositoryNamedBy(claim.record.conditions) ?? "")
    ) {
      continue;
    }
    const { recipes } = JSON.parse(declared) as { recipes: { recipe: { command: string[] } }[] };
    if (isDeepStrictEqual(recipes[0]?.recipe.command, words)) {
      return { short: shortIdOf(slot), statement: String(claim.record.conditions["statement"]) };
    }
  }
  return undefined;
}

/** The tools whose call changes one file, each naming it in its input. */
const EDITING_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** How many claims reading an edited file the session is told of by name. */
const NAMED_AFTER_EDIT = 6;

function editedFile(hook: HookPostToolInput["hook"]): string | undefined {
  const named = hook.tool_input?.file_path ?? hook.tool_input?.notebook_path;
  return EDITING_TOOLS.has(hook.tool_name) && typeof named === "string" && named !== "" ? named : undefined;
}

/** The check claims of the folder whose tree holds `path`: those naming reads that cover it, and a
 * count of those standing on the whole tree, which every edit moves. */
function claimsReading(opened: Workspace, path: string, names: readonly string[]) {
  const named: { readonly short: string; readonly statement: string; readonly backed: string }[] = [];
  let whole = 0;
  for (const slot of opened.index.claimSlotsOfType(CHECK_CLAIM_TYPE)) {
    const claim = opened.index.claimAtSlot(slot);
    if (
      claim?.record.kind === "claim" &&
      isReadClaim(claim.record) &&
      names.includes(repositoryNamedBy(claim.record.conditions) ?? "")
    ) {
      const files = readSourcesOf(claim.record).flatMap((spec) => {
        const source = parseSource(spec);
        return source.kind === "file" ? [source.path] : [];
      });
      if (files.includes(path)) {
        // A read is backed again only by a successor citing again, so its id marks what was told.
        named.push({
          short: shortIdOf(slot),
          statement: String(claim.record.conditions["statement"]),
          backed: claim.id,
        });
      }
      continue;
    }
    const declared = claim?.record.kind === "claim" ? claim.record.conditions[DECLARATIVE_RULE] : undefined;
    if (
      claim?.record.kind !== "claim" ||
      typeof declared !== "string" ||
      !names.includes(repositoryNamedBy(claim.record.conditions) ?? "")
    ) {
      continue;
    }
    const { recipes } = JSON.parse(declared) as { recipes: { recipe: RunRecipe }[] };
    const tree = recipes[0]?.recipe.substrates.find((substrate) => substrate.uri === TREE_SUBSTRATE_URI);
    if (tree === undefined) {
      continue;
    }
    const reads = readsOf(tree);
    if (reads === undefined) {
      whole += 1;
    } else if (readCovers(reads, path)) {
      const receipts = ownReceiptsOf(opened.index, DECLARATIVE_RULE, claim.id, claim.record).length;
      named.push({
        short: shortIdOf(slot),
        statement: String(claim.record.conditions["statement"]),
        backed: String(receipts),
      });
    }
  }
  return { named, whole };
}

/** What an edit to `file` leaves stale here, once per session for the claims as last checked. */
async function editNote(
  input: HookPostToolInput,
  file: string,
  context: OperationContext,
): Promise<HookPostToolOutput> {
  const ran = input.hook.cwd ?? context.checkout ?? context.workspace;
  const workspace = await workspaceAt(ran);
  if (workspace === undefined) {
    return {};
  }
  const opened = await openWorkspace({ ...context, workspace, checkout: ran });
  const repository = await opened.repository();
  const within = repository === null ? null : await inside(await located(repository.top), resolve(ran, file));
  if (within === null || within === ".") {
    return {};
  }
  const path = within.split(sep).join("/");
  const { named, whole } = claimsReading(opened, path, await namesHere(opened));
  if (named.length === 0) {
    return whole === 0 ? {} : wholeFolderNote(opened.localDir, input.hook.session_id, whole);
  }
  const key = `edit ${path} ${named.map(({ short, backed }) => `${short}:${backed}`).join(" ")}`;
  if (input.hook.session_id !== undefined && (await toldBefore(opened.localDir, input.hook.session_id, key))) {
    return {};
  }
  const lines = named
    .slice(0, NAMED_AFTER_EDIT)
    .map(({ short, statement }) => `- ${printable(JSON.stringify(statement))} · musai status ${short}`);
  const more = named.length - lines.length;
  const one = named.length === 1;
  const others =
    whole === 0
      ? ""
      : ` ${whole === 1 ? "1 more stands" : `${whole} more stand`} on the whole folder, which every edit moves.`;
  return told(
    [
      `This edit to ${printable(path)} changes what ${one ? "a musai claim here reads, so it reads" : `${named.length} musai claims here read, so they read`} stale until checked again:`,
      ...lines,
      ...(more > 0 ? [`- and ${more} more: render_markdown lists them`] : []),
      `Ask claim_status for ${one ? "it" : "each"} before saying it still holds; it runs the check again on the edited tree.${others}`,
    ].join("\n"),
  );
}

/** Once a session: the claims no watcher pinned to their reads stand on the whole folder, so every
 * edit leaves them stale and the next status runs each again. */
async function wholeFolderNote(
  localDir: string,
  session: string | undefined,
  whole: number,
): Promise<HookPostToolOutput> {
  if (session !== undefined && (await toldBefore(localDir, session, "edit whole folder"))) {
    return {};
  }
  const them = whole === 1 ? "1 musai claim here stands" : `${whole} musai claims here stand`;
  return told(
    `${them} on the whole folder, since nothing saw which files ${whole === 1 ? "its command reads" : "their commands read"}: this edit and every later one leaves ${whole === 1 ? "it" : "them"} stale, and musai status runs ${whole === 1 ? "it" : "each"} again. A check naming its reads (--reads <path>) stands on those alone.`,
  );
}

/** Whether the session was told of `command` already, marking it told where it was not. */
async function toldBefore(localDir: string, session: string, command: string): Promise<boolean> {
  const dir = join(localDir, TOLD_DIR);
  const file = join(dir, `${createHash("sha256").update(session).digest("hex")}.jsonl`);
  const told = (await readable(file)) ?? "";
  const line = JSON.stringify(command);
  if (told.split("\n").includes(line)) {
    return true;
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await appendFile(file, `${line}\n`, { mode: 0o600 });
  return false;
}

function told(text: string): HookPostToolOutput {
  return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text } };
}

/** How many sentences one write of a durable text checks, so the hook answers within its time. */
const BOUND_AT_ONCE = 8;

/** How many sentences naming nothing a check could stand on a session is shown after a write. */
const UNGROUNDED_SHOWN = 3;

/** After a write to a durable text, each sentence the kinds read is checked as its own claim, and
 * each that holds is footnoted and bound, so a later session is told when it stops holding. */
async function boundNote(
  input: HookPostToolInput,
  file: string,
  context: OperationContext,
): Promise<string | undefined> {
  const ran = input.hook.cwd ?? context.checkout ?? context.workspace;
  const workspace = await workspaceAt(ran);
  if (workspace === undefined) {
    return undefined;
  }
  const judging = { ...context, workspace, checkout: ran };
  const opened = await openWorkspace(judging);
  const repository = await opened.repository();
  if (repository === null) {
    return undefined;
  }
  const { config } = await opened.storage.trust();
  const absolute = resolve(ran, file);
  const within = await inside(await located(repository.top), absolute);
  const path = within === null ? absolute : within.split(sep).join("/");
  const draft = await readable(absolute);
  if (draft === undefined || !isDurable(path, durableFromConfig(config), within === null)) {
    return undefined;
  }
  const lookup = refLookup(repository.top);
  const pairs: { sentence: string; claim: string }[] = [];
  const failing: string[] = [];
  const ungrounded: string[] = [];
  const sentences = draftSentences(draft);
  const open = sentences.filter(({ text, fenced }) => fenced !== true && labelsIn(text).length === 0);
  const kinds = sentencesFromConfig(config);
  const read = await readText(sentences.map(({ text }) => withoutReferences(text)).join("\n"), {
    kinds,
    reader: readerHere(config, (await isPrivateFile(opened, absolute)) ? "regex" : undefined),
    sentences: open.map(({ text }) => withoutReferences(text)),
    closed: await branchesAt(repository.top),
  });
  const reading = new Set(open.map(({ text }) => withoutReferences(text)));
  const { said: checkable } = checkableOf(
    read.claims.filter(({ sentence }) => reading.has(sentence)),
    kinds,
  );
  let checked = 0;
  for (const said of checkable) {
    const sentence = said.sentence.replace(/ \([\w-]+\)$/, "");
    if (!isGrounded(said)) {
      ungrounded.push(said.sentence);
      continue;
    }
    const filled = await commandOf(said, lookup);
    if ("unfilled" in filled || checked === BOUND_AT_ONCE) {
      continue;
    }
    checked += 1;
    try {
      const outcome = await checkedSaid(said, filled.command, lookup, {
        ...judging,
        checkout: repository.top,
        runTimeoutMs: HOOK_RUN_TIMEOUT_MS,
      });
      if (outcome.label === "holds") {
        pairs.push({ sentence: reading.has(said.sentence) ? said.sentence : sentence, claim: outcome.short });
      } else {
        failing.push(`- ${outcome.label} · ${printable(JSON.stringify(said.sentence))} · musai why ${outcome.short}`);
      }
    } catch (error) {
      if (!isKernelError(error)) {
        throw error;
      }
    }
  }
  if (pairs.length > 0) {
    await runHandler(draftAudit, { file: absolute, pairs, bind: true }, judging);
  }
  const shown = printable(path);
  return (
    [
      ...(pairs.length === 0
        ? []
        : [
            `musai footnoted ${pairs.length === 1 ? "1 sentence" : `${pairs.length} sentences`} of ${shown} to the checks that back them, so a later session is told when one stops holding; read the file again before editing it.`,
          ]),
      ...(failing.length === 0
        ? []
        : [
            `${failing.length === 1 ? "A sentence" : `${failing.length} sentences`} of ${shown} ${failing.length === 1 ? "does" : "do"} not hold as written:`,
            ...failing,
          ]),
      ...(ungrounded.length === 0
        ? []
        : [
            `${ungrounded.length === 1 ? "A sentence" : `${ungrounded.length} sentences`} of ${shown} ${ungrounded.length === 1 ? "says" : "say"} a git fact without naming the commit or branch, so nothing binds ${ungrounded.length === 1 ? "it" : "them"} and nobody is told when ${ungrounded.length === 1 ? "it goes" : "they go"} stale; name it, as "on dev at <sha>" or "branch <name> is not merged into dev":`,
            ...ungrounded.slice(0, UNGROUNDED_SHOWN).map((sentence) => `- ${printable(JSON.stringify(sentence))}`),
          ]),
    ].join("\n") || undefined
  );
}

/** `hook.post-tool@1`: a check or a proof a session ran by hand is answered once with the claim
 * that already checks it, or the `check` that would keep its result. */
export const hookPostTool: OperationDescriptor<HookPostToolInput, HookPostToolOutput> = {
  id: "hook.post-tool",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["hook"],
    properties: {
      hook: {
        type: "object",
        required: ["tool_name"],
        properties: {
          tool_name: { type: "string" },
          tool_input: { type: "object" },
          cwd: { type: "string", minLength: 1 },
          session_id: { type: "string", minLength: 1 },
        },
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    properties: {
      hookSpecificOutput: {
        type: "object",
        additionalProperties: false,
        required: ["hookEventName", "additionalContext"],
        properties: { hookEventName: { const: "PostToolUse" }, additionalContext: { type: "string" } },
      },
    },
  },
  effect: "read",
  authority: null,
  plans: false,
  reasons: ["invalid-input"],
  documentation:
    "Reads a PostToolUse hook's Bash call and, once per session and command, answers a check or a proof run by hand with the claim that already checks that command here, or with the musai check that would keep its result as a claim that knows when it stops holding; after an Edit, Write, MultiEdit or NotebookEdit call, names each claim here whose reads cover the edited file, now stale until checked again, once per session for the claims as last checked.",
  paths: ["hook.cwd"],
  cli: {
    verb: "post-tool",
    group: "hook",
    positional: [],
    flags: [],
    input: "hook",
    describe: "point a check or proof run by hand at the claim that checks it, or the check that would",
  },
  renderText: (output) => output.hookSpecificOutput?.additionalContext ?? "",
  exitCode: () => 0,
  async handler(input, context) {
    const edited = editedFile(input.hook);
    if (edited !== undefined) {
      const noted = await editNote(input, edited, context);
      const bound = await boundNote(input, edited, context);
      const said = [noted.hookSpecificOutput?.additionalContext, bound].filter((text) => text !== undefined);
      return said.length === 0 ? {} : told(said.join("\n"));
    }
    const command = input.hook.tool_input?.command;
    const words = input.hook.tool_name === "Bash" && typeof command === "string" ? handRunWords(command) : undefined;
    if (words === undefined) {
      return {};
    }
    const ran = input.hook.cwd ?? context.checkout ?? context.workspace;
    const workspace = await workspaceAt(ran);
    const tools = await toolsetOf(words);
    const proposal = `${proposalOf("<what this run shows>", command as string, tools)} (check_run over MCP)`;
    const keep = `musai can keep what this run showed as a claim that knows when it stops holding: ${proposal}. It runs the command again in a declared environment, and the claim reads stale once a file it reads changes.`;
    if (workspace === undefined) {
      return told(keep);
    }
    const opened = await openWorkspace({ ...context, workspace, checkout: ran });
    if (
      input.hook.session_id !== undefined &&
      (await toldBefore(opened.localDir, input.hook.session_id, command as string))
    ) {
      return {};
    }
    const claim = claimRunning(opened, words, await namesHere(opened));
    if (claim === undefined) {
      return told(keep);
    }
    return told(
      `This command is what musai claim ${claim.short} checks: ${printable(JSON.stringify(claim.statement))}. \`musai status ${claim.short}\` (claim_status over MCP) answers whether it still holds from its receipt, running the command again only where a file it reads changed.`,
    );
  },
};

export interface HookSessionStartInput {
  /** The JSON Claude Code hands a `SessionStart` hook on standard input. */
  readonly hook: { readonly cwd?: string; readonly source?: string };
}

export interface HookSessionStartOutput {
  readonly hookSpecificOutput?: { readonly hookEventName: "SessionStart"; readonly additionalContext: string };
}

/** How many claims no longer holding a session is told of by name; the rest it is told to list. */
const NAMED_AT_START = 8;

/** The inputs under a claim that read otherwise now than its receipt cited, the tree left out. */
function movedInputs(moves: readonly StatusMove[]): string {
  const moved = [
    ...new Set(
      moves.filter(({ cause, subject }) => cause === "moved" && subject !== TREE_SUBJECT).map(({ subject }) => subject),
    ),
  ];
  return moved.length === 0 ? "" : ` · moved: ${moved.map((subject) => printable(subjectText(subject))).join(", ")}`;
}

/** How many footnoted lines read stale a session start runs again; the rest it names stale. */
const RERUN_AT_START = 12;

/** Each footnoted sentence of the folder's memory files, and of the notes files bound from it
 * wherever they lie, that no longer holds as bound. */
async function memoryLines(opened: Workspace): Promise<NotesNotHolding> {
  const repository = await opened.repository();
  if (repository === null) {
    return { lines: [], claims: new Set(), footnoted: new Set(), files: [] };
  }
  const { config } = await opened.storage.trust();
  const inside = await durableFiles(repository.top, durableFromConfig(config));
  const outside = (await notesBoundIn(opened.localDir, repository.top)).filter(
    (path) => !inside.some((file) => resolve(repository.top, file) === path),
  );
  const names = await namesHere(opened);
  const lines: string[] = [];
  const claims = new Set<string>();
  const footnoted = new Set<string>();
  const files: string[] = [];
  let rerun = 0;
  for (const file of [...inside, ...outside]) {
    const text = await readFile(resolve(repository.top, file), "utf8").catch(() => null);
    if (text === null || !text.includes(RECEIPTS_HEADING)) {
      continue;
    }
    for (const row of await footnotedNotHolding(opened, text, file)) {
      footnoted.add(row.claim!);
      let state: string = row.state;
      // A run that holds again leaves the line true; a read stays stale until cited again.
      if (state === "stale" && row.backedBy === "run" && rerun < RERUN_AT_START) {
        rerun += 1;
        const [again] = await labelledClaims(opened, [claimSlotNamed(opened.index, row.claim!, names)], "perform");
        if (again!.status.label === "holds") {
          continue;
        }
        state = again!.status.label;
      }
      const sentence = printable(JSON.stringify(withoutReferences(row.sentence)));
      lines.push(`- ${state} · ${file}:${row.line} ${sentence} · musai status ${row.claim}`);
      files.push(file);
      claims.add(row.claim!);
    }
  }
  return { lines, claims, footnoted, files };
}

/** The footnoted sentences of notes that no longer hold, their claims, and each line's file. */
interface NotesNotHolding {
  readonly lines: readonly string[];
  readonly claims: ReadonlySet<string>;
  /** Every claim a note footnotes that its recorded receipt does not hold, named or held again. */
  readonly footnoted: ReadonlySet<string>;
  readonly files: readonly string[];
}

/** What a line or claim no longer holding asks of the session that reads it. */
const STALE_MOVES =
  "Each takes one of three moves: rerun it (musai status <id>) where what moved may still bear it out; restate it, writing the line as it now holds, which binds it again; or retire it (musai drop <id>) and delete the line, which keeps a record that it was withdrawn.";

/** How many sentences of notes no longer holding a session is told of by name: a note it is not
 * told of is one it repeats, so the list runs longer than the claims'. */
const NOTES_AT_START = 20;

async function startingContext(opened: Workspace): Promise<string | undefined> {
  const notes = await memoryLines(opened);
  const remembered = notes.lines;
  const memory =
    remembered.length === 0
      ? []
      : [
          "musai: memory files and notes bound here footnote sentences that no longer hold as bound, so check before repeating them:",
          ...remembered.slice(0, NOTES_AT_START),
          ...(remembered.length > NOTES_AT_START
            ? [
                `- and ${remembered.length - NOTES_AT_START} more: ${[...new Set(notes.files.slice(NOTES_AT_START))].map((file) => `musai status --file ${printable(file)}`).join(", ")} names each`,
              ]
            : []),
          STALE_MOVES,
        ];
  const claims = await claimsContext(opened, notes.footnoted, notes.claims);
  const parts = [...(claims === undefined ? [] : [claims]), ...(memory.length === 0 ? [] : [memory.join("\n")])];
  return parts.length === 0 ? undefined : parts.join("\n");
}

/** One line per check claim of the folder that no longer holds as its receipt read it, save those
 * a note footnotes, which are named with the note. */
async function claimsContext(
  opened: Workspace,
  inNotes: ReadonlySet<string>,
  namedInNotes: ReadonlySet<string>,
): Promise<string | undefined> {
  const names = await namesHere(opened);
  const slots = opened.index.claimSlotsOfType(CHECK_CLAIM_TYPE).filter((slot) => {
    const claim = opened.index.claimAtSlot(slot);
    return claim?.record.kind === "claim" && names.includes(repositoryNamedBy(claim.record.conditions) ?? "");
  });
  if (slots.length === 0) {
    return undefined;
  }
  const labelled = await labelledClaims(opened, slots, "reread");
  const broken = slots
    .map((slot, at) => ({ slot, ...labelled[at]! }))
    .filter(
      ({ status }) => status.label !== "holds" || ("decidedOnStaleEvidence" in status && status.decidedOnStaleEvidence),
    )
    // A footnoted claim that held again when its note was read is no longer broken.
    .filter(({ slot }) => !inNotes.has(shortIdOf(slot)) || namedInNotes.has(shortIdOf(slot)));
  const checked = slots.length === 1 ? "the 1 claim checked here" : `the ${slots.length} claims checked here`;
  if (broken.length === 0) {
    return `musai: ${checked} ${slots.length === 1 ? "holds as its receipt reads" : "all hold as their receipts read"}; claim_status by sentence answers one before you repeat it.`;
  }
  const unnoted = broken.filter(({ slot }) => !inNotes.has(shortIdOf(slot)));
  const noted = broken.filter(({ slot }) => namedInNotes.has(shortIdOf(slot))).length;
  const lines = unnoted.slice(0, NAMED_AT_START).map(({ slot, status, indexed, moves }) => {
    const statement = printable(
      String((indexed.record as { conditions: Record<string, unknown> }).conditions["statement"]),
    );
    const why =
      status.label === "open" ? ` (${status.reason})` : status.label === "holds" ? " (on stale evidence)" : "";
    return `- ${status.label}${why}${movedInputs(moves ?? [])} · ${statement} · musai status ${shortIdOf(slot)}`;
  });
  const rest = unnoted.length - lines.length;
  return [
    `musai: of ${checked}, ${broken.length} no longer ${broken.length === 1 ? "holds" : "hold"} as recorded, so do not repeat ${broken.length === 1 ? "it" : "them"} as true:`,
    ...lines,
    ...(rest > 0 ? [`- and ${rest} more: render_markdown lists every claim here`] : []),
    ...(noted > 0 ? [`- ${noted} footnoted in notes, named below with the note`] : []),
    "claim_status names what moved and runs the check again only where a file or an input it reads moved.",
    STALE_MOVES,
  ].join("\n");
}

/** `hook.session-start@1`: a session arriving in a folder is told which claims checked there no
 * longer hold, so it does not repeat one as true from an earlier session's word. */
export const hookSessionStart: OperationDescriptor<HookSessionStartInput, HookSessionStartOutput> = {
  id: "hook.session-start",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["hook"],
    properties: {
      hook: {
        type: "object",
        properties: { cwd: { type: "string", minLength: 1 }, source: { type: "string" } },
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    properties: {
      hookSpecificOutput: {
        type: "object",
        additionalProperties: false,
        required: ["hookEventName", "additionalContext"],
        properties: { hookEventName: { const: "SessionStart" }, additionalContext: { type: "string" } },
      },
    },
  },
  effect: "read",
  authority: null,
  plans: false,
  readsClaims: true,
  reasons: ["invalid-input"],
  documentation:
    "Reads a SessionStart hook's folder and tells the arriving session which claims checked there no longer hold as their receipts read, stale, failing or undecided, each with the status call that says why, running nothing: an image or URL a claim reads is asked again, by its digest, entity tag or modification time, and one that moved is named; where all hold it says so in a line, and where none was checked it says nothing.",
  paths: ["hook.cwd"],
  cli: {
    verb: "session-start",
    group: "hook",
    positional: [],
    flags: [],
    input: "hook",
    describe: "tell an arriving session which claims checked here no longer hold",
  },
  renderText: (output) => output.hookSpecificOutput?.additionalContext ?? "",
  exitCode: () => 0,
  async handler(input, context) {
    const here = input.hook.cwd ?? context.checkout ?? context.workspace;
    const workspace = await workspaceAt(here);
    if (workspace === undefined) {
      return {};
    }
    const opened = await openWorkspace({ ...context, workspace, checkout: here });
    if ((await opened.repository()) === null) {
      return {};
    }
    const text = await startingContext(opened);
    return text === undefined ? {} : { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } };
  },
};

export interface HookPromptInput {
  /** The JSON Claude Code hands a `UserPromptSubmit` hook on standard input. */
  readonly hook: { readonly cwd?: string; readonly session_id?: string };
}

export interface HookPromptOutput {
  readonly hookSpecificOutput?: { readonly hookEventName: "UserPromptSubmit"; readonly additionalContext: string };
}

/** `hook.prompt@1`: what a Stop gate that warns let the last turn end with, handed to the model
 * with the person's next prompt, so a warning corrects the model without stopping it. */
export const hookPrompt: OperationDescriptor<HookPromptInput, HookPromptOutput> = {
  id: "hook.prompt",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["hook"],
    properties: {
      hook: {
        type: "object",
        properties: { cwd: { type: "string", minLength: 1 }, session_id: { type: "string", minLength: 1 } },
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    properties: {
      hookSpecificOutput: {
        type: "object",
        additionalProperties: false,
        required: ["hookEventName", "additionalContext"],
        properties: { hookEventName: { const: "UserPromptSubmit" }, additionalContext: { type: "string" } },
      },
    },
  },
  effect: "read",
  authority: null,
  plans: false,
  reasons: ["invalid-input"],
  documentation:
    "Reads a UserPromptSubmit hook and, where the session's last turn ended past a Stop gate that warns, hands the model what that gate would have blocked, once, beside the person's prompt; it opens no workspace.",
  paths: ["hook.cwd"],
  cli: {
    verb: "prompt",
    group: "hook",
    positional: [],
    flags: [],
    input: "hook",
    describe: "hand the model what a warning Stop gate let the last turn end with",
  },
  renderText: (output) => output.hookSpecificOutput?.additionalContext ?? "",
  exitCode: () => 0,
  async handler(input, context) {
    const session = input.hook.session_id;
    const workspace = await workspaceAt(input.hook.cwd ?? context.checkout ?? context.workspace);
    if (session === undefined || workspace === undefined) {
      return {};
    }
    const reasons = await takenForPrompt(join(workspace, MUSAI_DIR, LOCAL_DIR), session);
    if (reasons.length === 0) {
      return {};
    }
    const text = `musai let your last turn end, though it would have stopped it: ${reasons.join(" ")} Correct what you said, or back it, before going on.`;
    return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text } };
  },
};
