import { createHash } from "node:crypto";
import { appendFile, mkdir, readdir, readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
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
import { resolveWorkTree } from "@musai/store";
import { notesBoundIn } from "../bound-notes.js";
import { isReadClaim, parseSource, readSourcesOf } from "../cite.js";
import { labelledClaims, type StatusMove } from "../claim.js";
import { CHECK_CLAIM_TYPE, namesHere, shortIdOf } from "../claim-ref.js";
import { DECLARATIVE_RULE } from "../core.js";
import { withoutReferences } from "../draft.js";
import {
  installShippedHarness,
  type MintedSession,
  mintSessionRun,
  readSession,
  type Session,
  type SessionCommand,
} from "../hook/session.js";
import { toolsetOf } from "../hook/toolset.js";
import { watchable } from "../observed.js";
import { inside, located } from "../paths.js";
import { footnotedNotHolding } from "./audit.js";
import { checkRun, programsToAdmit, SentenceClaimedError } from "./check.js";

export interface HookStopInput {
  /** The JSON Claude Code hands a `Stop` hook on standard input. */
  readonly hook: { readonly transcript_path: string; readonly cwd?: string; readonly stop_hook_active?: boolean };
}

/** Claude Code's `Stop` decision; empty lets the turn end. */
export interface HookStopOutput {
  readonly decision?: "block";
  readonly reason?: string;
  /** Shown to the person: the claim minted for the turn's sentence, which holds. */
  readonly systemMessage?: string;
}

const SUBJECT =
  /\b(?:tests?|test suite|suites?|specs?|builds?|lint(?:er|ing)?|type ?checks?|typecheck(?:ing)?|checks)\b/i;

const PASSING = /\b(?:pass(?:es|ed|ing)?|green|succeed(?:s|ed)?|clean)\b/i;

const NEGATED = /\b(?:not|never)\b|n't\b/i;

/** A pass the sentence aims at or hands a value to, so it reports no result: "changes to get the
 * suite green", "the tests passed bar_width=10 to the meter". */
const NO_RESULT =
  /\b(?:to (?:get|make|keep|see)|in order to|so that|until|unless)\b.*\b(?:pass\w*|green|succeed\w*|clean)\b|\b(?:pass(?:es|ed)?|passing)\s+[`'"]?[\w.]+=/i;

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

/** Markdown emphasis and list markers dropped, so the sentence reads as a claim's statement. */
function plain(sentence: string): string {
  return sentence
    .replace(/[*`]/g, "")
    .replace(/(?<!\w)_+|_+(?!\w)/g, "")
    .replace(/^\s*(?:[-+>]|\d+[.)])\s+/, "")
    .trim();
}

function passSentence(text: string): string | undefined {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map(plain)
    .find(
      (sentence) =>
        SUBJECT.test(sentence) && PASSING.test(sentence) && !NEGATED.test(sentence) && !NO_RESULT.test(sentence),
    );
}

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
    if (input.hook.stop_hook_active === true) {
      return {};
    }
    const transcript = await readable(input.hook.transcript_path);
    const host = await hostWorkspace([input.hook.cwd, context.workspace].filter((dir) => dir !== undefined));
    if (transcript === undefined || host === undefined) {
      return {};
    }
    const hosting = { ...context, workspace: host };
    const first = await openWorkspace(hosting);
    const parsed = await readSession(
      (await installShippedHarness(first)) ? await openWorkspace(hosting) : first,
      transcript,
    );
    if ("refusal" in parsed) {
      return { systemMessage: `musai read no session from this transcript: ${parsed.refusal}` };
    }
    const { session } = parsed;
    if (session === null || !isTimestamp(session.startedAt)) {
      return {};
    }
    const sentence = passSentence(session.reply);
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
    if (receiptedSince(opened, instantOf(session.startedAt), await namesHere(opened))) {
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
  },
};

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
    return {};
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
      return editNote(input, edited, context);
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

/** The instruction files a session reads at the folder's top, beside the markdown `.claude/` holds
 * two levels down, its worktrees left out. */
async function memoryFiles(top: string): Promise<string[]> {
  const found = ["CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"];
  const walk = async (dir: string, depth: number): Promise<void> => {
    for (const entry of await readdir(join(top, dir), { withFileTypes: true }).catch(() => [])) {
      const path = `${dir}/${entry.name}`;
      if (entry.isFile() && entry.name.endsWith(".md")) {
        found.push(path);
      } else if (entry.isDirectory() && depth > 0 && entry.name !== "worktrees") {
        await walk(path, depth - 1);
      }
    }
  };
  await walk(".claude", 2);
  return found;
}

/** Each footnoted sentence of the folder's memory files, and of the notes files bound from it
 * wherever they lie, that no longer holds as bound. */
async function memoryLines(opened: Workspace): Promise<NotesNotHolding> {
  const repository = await opened.repository();
  if (repository === null) {
    return { lines: [], claims: new Set(), files: [] };
  }
  const inside = await memoryFiles(repository.top);
  const outside = (await notesBoundIn(opened.localDir, repository.top)).filter(
    (path) => !inside.some((file) => resolve(repository.top, file) === path),
  );
  const lines: string[] = [];
  const claims = new Set<string>();
  const files: string[] = [];
  for (const file of [...inside, ...outside]) {
    const text = await readFile(resolve(repository.top, file), "utf8").catch(() => null);
    if (text === null || !text.includes(RECEIPTS_HEADING)) {
      continue;
    }
    const rows = await footnotedNotHolding(opened, text, file);
    for (const row of rows) {
      const sentence = printable(JSON.stringify(withoutReferences(row.sentence)));
      lines.push(`- ${row.state} · ${file}:${row.line} ${sentence} · musai status ${row.claim}`);
      files.push(file);
      claims.add(row.claim!);
    }
  }
  return { lines, claims, files };
}

/** The footnoted sentences of notes that no longer hold, their claims, and each line's file. */
interface NotesNotHolding {
  readonly lines: readonly string[];
  readonly claims: ReadonlySet<string>;
  readonly files: readonly string[];
}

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
        ];
  const claims = await claimsContext(opened, notes.claims);
  const parts = [...(claims === undefined ? [] : [claims]), ...(memory.length === 0 ? [] : [memory.join("\n")])];
  return parts.length === 0 ? undefined : parts.join("\n");
}

/** One line per check claim of the folder that no longer holds as its receipt read it, save those
 * a note footnotes, which are named with the note. */
async function claimsContext(opened: Workspace, inNotes: ReadonlySet<string>): Promise<string | undefined> {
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
    );
  const checked = slots.length === 1 ? "the 1 claim checked here" : `the ${slots.length} claims checked here`;
  if (broken.length === 0) {
    return `musai: ${checked} ${slots.length === 1 ? "holds as its receipt reads" : "all hold as their receipts read"}; claim_status by sentence answers one before you repeat it.`;
  }
  const unnoted = broken.filter(({ slot }) => !inNotes.has(shortIdOf(slot)));
  const noted = broken.length - unnoted.length;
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
