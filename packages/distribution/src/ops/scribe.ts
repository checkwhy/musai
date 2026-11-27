import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import {
  answerReader,
  attestOwn,
  installedManifests,
  invokeContribution,
  type NamedManifest,
  type OperationContext,
  type OperationDescriptor,
  OperationError,
  openWorkspace,
  planAndApply,
  verifiedAttestationsFor,
  type Workspace,
} from "@musai/api-core";
import {
  type AttestingSession,
  type ContributionEntry,
  exitCodeForClass,
  isRelayedChannel,
  type RecordId,
  versionString,
} from "@musai/records";
import { distributionArtefactsDir, readDistributionArtefacts } from "../artefacts.js";
import { citeDrafts } from "../cited-drafts.js";
import { installDistributionModule } from "../distribution.js";
import { admitDrafts } from "../drafts.js";
import { refuseOutsideCall } from "../model-writes.js";
import { SCRIBE_OPERATION } from "../operation-ids.js";
import {
  type BuildData,
  emptyFinding,
  FINDING_SCHEMA,
  type Finding,
  findingLine,
  findingsOf,
  uncoveredFinding,
  wholeFileFinding,
} from "../scribe/findings.js";
import { cutOff, fencedCanon, type Passage, passageCitation, passageFile, passagesOf } from "../scribe/passages.js";

export interface ScribeInput {
  readonly source: string;
  readonly world?: string;
  readonly into?: string;
  readonly conventions?: string;
  readonly marks?: string;
  readonly size?: number;
  readonly model?: string;
  readonly tries?: number;
  readonly accept?: number;
  readonly trace?: boolean;
  readonly second?: string;
  readonly command?: readonly string[];
}

type Step = "write" | "fix" | "stuck" | "done" | "accepted";

interface Landed {
  readonly index: number;
  readonly file: string;
  readonly minted: number;
  readonly second?: Second;
}

/** A second model's blind reading of a landed passage's lines that feed a running sum. */
interface Second {
  readonly model: string;
  readonly alike: number;
  readonly firstOnly: number;
  readonly secondOnly: number;
}

export interface ScribeOutput {
  readonly text: string;
  readonly step: Step;
  readonly world: string;
  readonly source: string;
  readonly model: string | null;
  readonly passages: number;
  readonly landed: number;
  readonly passage: {
    readonly index: number;
    readonly from: number;
    readonly to: number;
    readonly file: string;
    readonly cites: string;
  } | null;
  readonly tries: number;
  readonly limit: number;
  readonly brief: string | null;
  readonly findings: readonly Finding[];
  readonly noticed: readonly Finding[];
  readonly landedNow: readonly Landed[];
  readonly unreviewed: number;
  readonly accepted: number;
}

const DEFAULT_SIZE = 6000;
const DEFAULT_TRIES = 3;
const DRIVER_TIMEOUT_MS = 30 * 60 * 1000;

/** The installed module whose build reads canon files and whose declare lands them. */
interface Builder {
  readonly moduleName: string;
  readonly build: ContributionEntry;
  readonly declare: ContributionEntry;
  readonly rows: ContributionEntry;
}

function builderIn(manifests: readonly NamedManifest[]): Builder | null {
  for (const { moduleName, manifest } of manifests) {
    const find = (kind: string, verb: string) =>
      manifest.contributions.find((entry) => entry.kind === kind && entry.id === moduleName + "/" + verb);
    const [build, declare, rows] = [find("reader", "build"), find("operation", "declare"), find("query", "rows")];
    if (build !== undefined && declare !== undefined && rows !== undefined) {
      return { moduleName, build, declare, rows };
    }
  }
  return null;
}

/** The installed builder, else this build's world module installed first, with the workspace it
 * must be read through again, since a workspace reads what it admits once, as it opens. */
async function builderOf(opened: Workspace, context: OperationContext): Promise<[Builder, Workspace]> {
  const held = builderIn(await installedManifests(opened));
  if (held !== null) {
    return [held, opened];
  }
  await installDistributionModule(await readDistributionArtefacts("world"), opened.store, opened.blobs, opened.index);
  const reopened = await openWorkspace(context);
  const installed = builderIn(await installedManifests(reopened));
  if (installed === null) {
    throw new OperationError({
      reason: "no-such-record",
      about: ["musai.world"],
      detail: "the world module this build ships answers no build, declare and rows to scribe with",
    });
  }
  return [installed, reopened];
}

function refused(about: string, detail: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [about], detail });
}

/** A path from where the call stands, which may not climb out of it. */
function within(here: string, path: string): string {
  const shown = relative(here, resolve(here, path)).split("\\").join("/");
  if (shown.startsWith("..") || isAbsolute(shown)) {
    throw refused(path, `refusing ${path}: it is outside the folder the call stands in`);
  }
  return shown;
}

interface Tally {
  readonly built: Record<string, readonly string[]>;
}

function tallyPath(opened: Workspace, source: string): string {
  const key = createHash("sha256").update(source).digest("hex").slice(0, 16);
  return join(opened.localDir, "scribe", key + ".json");
}

async function readTally(path: string): Promise<Tally> {
  const text = await readFile(path, "utf8").catch(() => null);
  return text === null ? { built: {} } : (JSON.parse(text) as Tally);
}

async function writeTally(path: string, tally: Tally): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(tally));
}

async function textOf(path: string): Promise<string | null> {
  return readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") {
      return null;
    }
    throw error;
  });
}

/** What earlier passages declared that the next must spell alike: their vocabulary lines, the
 * last moments, and the tail of the file before. */
async function carried(here: string, files: readonly string[]): Promise<string> {
  const vocabulary: string[] = [];
  const moments: string[] = [];
  let tail = "";
  for (const file of files) {
    const text = (await textOf(join(here, file))) ?? "";
    for (const line of text.split("\n")) {
      if (/^(world|predicate|law|same|uses)\b/.test(line) || /^ {2}\S+ -- \S+/.test(line)) {
        vocabulary.push(line);
      } else if (/^moment\s/.test(line)) {
        moments.push(line);
      }
    }
    tail = text.split("\n").slice(-30).join("\n");
  }
  if (files.length === 0) {
    return "";
  }
  return [
    "Earlier passages are declared already. Do not repeat these lines; use their names exactly:",
    ...[...new Set(vocabulary)],
    ...moments.slice(-8),
    "",
    "The end of the file before this one, " + files.at(-1) + ":",
    tail,
  ].join("\n");
}

async function languageGuide(): Promise<string> {
  return readFile(join(distributionArtefactsDir("world"), "language.md"), "utf8");
}

interface Briefing {
  readonly world: string;
  readonly source: string;
  readonly passage: Passage;
  readonly file: string;
  readonly guide: string | null;
  readonly conventions: string | null;
  readonly earlier: string;
}

function conventionsOf(at: Briefing): string[] {
  return at.conventions === null ? [] : ["", "<conventions>", at.conventions.trim(), "</conventions>"];
}

function writeBrief(at: Briefing): string {
  return [
    `Scribe ${at.source} lines ${at.passage.from}-${at.passage.to} into ${at.file}, canon of world ${at.world}.`,
    "Write one statement per line for what these lines state, and nothing they do not: no guess, no",
    "summary, no feeling a sentence leaves unsaid. Spell every name as the text spells it. Where the",
    "text says two things, write both; the build shows the contradiction, which is not yours to hide.",
    "Cover the passage to its last line in this one file; a gap left here is a gap in the world.",
    `The file's first line is: world ${at.world}`,
    ...(at.guide === null
      ? [`Read the language first: ${join(distributionArtefactsDir("world"), "language.md")}`]
      : ["", "<language>", at.guide.trim(), "</language>"]),
    ...conventionsOf(at),
    ...(at.earlier === "" ? [] : ["", at.earlier]),
    "",
    "<passage>",
    at.passage.text.trimEnd(),
    "</passage>",
  ].join("\n");
}

function secondBrief(at: Briefing, sums: readonly string[]): string {
  return [
    `The passage below is ${at.source} lines ${at.passage.from}-${at.passage.to}. Answer with the text of ${at.file}, canon of world ${at.world}, and nothing before or after it.`,
    `Write every statement on ${sums.join(", ")} these lines state, each under its moment, and nothing else:`,
    "the moments and predicates are declared already, so write no moment, predicate or law line. Spell",
    "every name as the text spells it, and a moment as the conventions name it.",
    `The file's first line is: world ${at.world}`,
    ...(at.guide === null
      ? [`Read the language first: ${join(distributionArtefactsDir("world"), "language.md")}`]
      : ["", "<language>", at.guide.trim(), "</language>"]),
    ...conventionsOf(at),
    ...(at.earlier === "" ? [] : ["", at.earlier]),
    "",
    "<passage>",
    at.passage.text.trimEnd(),
    "</passage>",
  ].join("\n");
}

function fixBrief(at: Briefing, written: string, blocking: readonly Finding[]): string {
  return [
    `musai could not land ${at.file}, your canon of ${at.source} lines ${at.passage.from}-${at.passage.to}:`,
    ...blocking.map(findingLine),
    "",
    "Write the whole file again with every line fixed. Fix how a line is written, never what the",
    "passage says.",
    "",
    "<file>",
    written.trimEnd(),
    "</file>",
    "",
    "<passage>",
    at.passage.text.trimEnd(),
    "</passage>",
    ...(at.guide === null ? [] : ["", "<language>", at.guide.trim(), "</language>"]),
    ...conventionsOf(at),
  ].join("\n");
}

/** Runs the scribe's command once: the brief on its stdin, the reply on its stdout. */
async function drive(command: readonly string[], brief: string, here: string): Promise<string> {
  const [program, ...args] = command as [string, ...string[]];
  return new Promise((done, fail) => {
    const child = spawn(program, args, { cwd: here, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    const timer = setTimeout(() => child.kill("SIGTERM"), DRIVER_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(refused(program, `the scribe's command ${program} did not start: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const reply = Buffer.concat(out).toString("utf8");
      if (code !== 0) {
        const said = (Buffer.concat(err).toString("utf8") + reply).slice(-1500);
        fail(refused(program, `the scribe's command ${command.join(" ")} exited ${code}: ${said}`));
        return;
      }
      done(reply);
    });
    child.stdin.end(brief);
  });
}

/** The session a scribed landing names: the harness's own where it said one, else the command's. */
function marksOf(pattern: string | undefined): RegExp | null {
  if (pattern === undefined) {
    return null;
  }
  try {
    return new RegExp(pattern, "gm");
  } catch (error) {
    throw refused("marks", `--marks ${pattern} is not a pattern: ${(error as Error).message}`);
  }
}

function untraced(context: OperationContext): OperationContext {
  const { session: _named, ...rest } = context;
  return rest;
}

function scribingSession(
  context: OperationContext,
  model: string,
  command: readonly string[] | undefined,
): AttestingSession {
  const own = context.session;
  if (own !== undefined) {
    return { harness: own.harness, id: own.id, model };
  }
  return { harness: command === undefined ? "musai-scribe" : basename(command[0] as string), id: context.now(), model };
}

async function rowsOf(opened: Workspace, builder: Builder, world: string): Promise<Record<string, unknown>[]> {
  const response = await invokeContribution(opened, builder.moduleName, builder.rows, { world });
  if (!response.ok) {
    throw refused(world, response.error.message);
  }
  return (response.output as { rows: Record<string, unknown>[] }).rows;
}

/** Each live record of the world by the file that declared it. */
function liveByFile(rows: readonly Record<string, unknown>[]): Map<string, RecordId[]> {
  const byFile = new Map<string, RecordId[]>();
  for (const row of rows) {
    const declared = row["declared"];
    if (typeof declared === "string" && row["retired"] === null) {
      byFile.set(declared, [...(byFile.get(declared) ?? []), row["record"] as RecordId]);
    }
  }
  return byFile;
}

/** Records no person attested: a model's reading nobody has reviewed. */
async function unreviewedOf(opened: Workspace, records: readonly RecordId[]): Promise<number> {
  let count = 0;
  for (const record of new Set(records)) {
    const attestations = await verifiedAttestationsFor(opened, record);
    if (!attestations.some((each) => each.principalClass === "person")) {
      count++;
    }
  }
  return count;
}

function worldOf(input: ScribeInput, source: string): string {
  const named =
    input.world ??
    basename(source, extname(source))
      .toLowerCase()
      .replace(/[^\w-]+/g, "-");
  if (!/^[\w-]+$/.test(named)) {
    throw refused("world", `world ${named} is not one word of letters, digits, - and _: name one with --world`);
  }
  return named;
}

function rendered(output: Omit<ScribeOutput, "text">): string {
  const head =
    output.source +
    ": " +
    output.landed +
    " of " +
    output.passages +
    " passage(s) landed in world " +
    output.world +
    (output.unreviewed === 0 ? "" : "; " + output.unreviewed + " statement(s) scribed, unreviewed");
  const landed = output.landedNow.map(
    (each) =>
      "landed " +
      each.file +
      ": " +
      each.minted +
      " record(s)" +
      (each.second === undefined
        ? ""
        : "; " +
          each.second.model +
          " wrote " +
          each.second.alike +
          " line(s) feeding a sum alike; " +
          each.second.firstOnly +
          " landed line(s) disputed, " +
          each.second.secondOnly +
          " of its own not landed"),
  );
  const noticed =
    output.noticed.length === 0 ? [] : ["the world, as these passages read it:", ...output.noticed.map(findingLine)];
  const at = output.passage;
  const next =
    output.step === "done"
      ? ["every passage has landed; a person accepts a passage's statements with --accept <index>"]
      : output.step === "accepted"
        ? [output.accepted + " statement(s) of passage " + (at?.index ?? 0) + " accepted"]
        : output.step === "stuck"
          ? [
              `stuck: ${at?.file} did not compile after ${output.tries} tries; edit it by hand or raise --tries`,
              ...output.findings.map(findingLine),
            ]
          : output.step === "fix"
            ? [`fix ${at?.file} (try ${output.tries} of ${output.limit}), then run scribe again:`, output.brief ?? ""]
            : [`write ${at?.file}, then run scribe again:`, output.brief ?? ""];
  return [head, ...landed, ...noticed, ...next].join("\n");
}

async function accepting(
  input: ScribeInput,
  context: OperationContext,
  opened: Workspace,
  builder: Builder,
  base: Omit<ScribeOutput, "text" | "step" | "accepted">,
  files: readonly string[],
): Promise<ScribeOutput> {
  if (context.via === undefined || isRelayedChannel(context.via)) {
    throw refused(
      "accept",
      "accepting a scribe's statements is a person's review, and this call came through a model or a process: run it from a terminal",
    );
  }
  const index = input.accept as number;
  const file = files[index];
  if (file === undefined) {
    throw refused("accept", `the source has ${files.length} passage(s); there is no passage ${index}`);
  }
  const records = liveByFile(await rowsOf(opened, builder, base.world)).get(file) ?? [];
  if (records.length === 0) {
    throw refused("accept", `passage ${index} has not landed: nothing in ${file} is declared yet`);
  }
  for (const record of records) {
    await attestOwn(opened, context, record, "asserted");
  }
  const fresh = await openWorkspace(context);
  const all = [...liveByFile(await rowsOf(fresh, builder, base.world)).values()].flat();
  const output = {
    ...base,
    step: "accepted" as const,
    accepted: records.length,
    unreviewed: await unreviewedOf(fresh, all),
  };
  return { ...output, text: rendered(output) };
}

/** `scribe.run@1`: the write, build, retry loop over one source. */
export const scribeRun: OperationDescriptor<ScribeInput, ScribeOutput> = {
  id: SCRIBE_OPERATION,
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["source"],
    properties: {
      source: {
        type: "string",
        minLength: 1,
        description: "the text to scribe: a chapter, a draft, a log, a docs page",
      },
      world: {
        type: "string",
        minLength: 1,
        description: "the world the canon declares; absent, the source's file name",
      },
      into: {
        type: "string",
        minLength: 1,
        description: "the folder each passage's canon file is written in; absent, canon/scribed",
      },
      marks: {
        type: "string",
        minLength: 1,
        description:
          "a pattern for what each passage must not leave out, matched per line, its first group the mark the canon file must name as a word: '^Scene (\\d+)\\.' for numbered scenes",
      },
      conventions: {
        type: "string",
        minLength: 1,
        description:
          "a file of the text's own conventions every brief carries: how its chapters or scenes name moments, which predicates it keeps, how it spells a payment",
      },
      size: {
        type: "integer",
        minimum: 200,
        description: "about how many characters of the source one passage holds; absent, 6000",
      },
      model: {
        type: "string",
        minLength: 1,
        description:
          "the model writing the canon; recorded on each statement it lands only where the call is traced, and then required",
      },
      tries: {
        type: "integer",
        minimum: 1,
        description: "how many builds one passage gets before scribe stops; absent, 3",
      },
      accept: {
        type: "integer",
        minimum: 0,
        description: "a person's review: assert every statement a landed passage declared, by the passage's index",
      },
      trace: {
        type: "boolean",
        description:
          "name the harness session and the model on every attestation the call lands, --model then required; absent, the workspace's trace setting, else off: a scribed statement reads only as an unreviewed machine reading",
      },
      second: {
        type: "string",
        minLength: 1,
        description:
          "a second, different model that reads each landed passage blind for the lines feeding a running sum, through the command with --model's id swapped for it: what both write alike counts on every total, the rest is listed; traced only",
      },
      command: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description:
          "a command that scribes unattended: it reads each brief on stdin and replies with the canon file, in a canon fence or bare; scribe loops until every passage lands or one is stuck",
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: [
      "text",
      "step",
      "world",
      "source",
      "model",
      "passages",
      "landed",
      "passage",
      "tries",
      "limit",
      "brief",
      "findings",
      "noticed",
      "landedNow",
      "unreviewed",
      "accepted",
    ],
    properties: {
      text: { type: "string" },
      step: { enum: ["write", "fix", "stuck", "done", "accepted"] },
      world: { type: "string" },
      source: { type: "string" },
      model: { type: ["string", "null"] },
      passages: { type: "integer", minimum: 0 },
      landed: { type: "integer", minimum: 0 },
      passage: {
        type: ["object", "null"],
        additionalProperties: false,
        required: ["index", "from", "to", "file", "cites"],
        properties: {
          index: { type: "integer", minimum: 0 },
          from: { type: "integer", minimum: 1 },
          to: { type: "integer", minimum: 1 },
          file: { type: "string" },
          cites: { type: "string" },
        },
      },
      tries: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1 },
      brief: { type: ["string", "null"] },
      findings: { type: "array", items: FINDING_SCHEMA },
      noticed: { type: "array", items: FINDING_SCHEMA },
      landedNow: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["index", "file", "minted"],
          properties: {
            index: { type: "integer", minimum: 0 },
            file: { type: "string" },
            minted: { type: "integer", minimum: 0 },
            second: {
              type: "object",
              additionalProperties: false,
              required: ["model", "alike", "firstOnly", "secondOnly"],
              properties: {
                model: { type: "string" },
                alike: { type: "integer", minimum: 0 },
                firstOnly: { type: "integer", minimum: 0 },
                secondOnly: { type: "integer", minimum: 0 },
              },
            },
          },
        },
      },
      unreviewed: { type: "integer", minimum: 0 },
      accepted: { type: "integer", minimum: 0 },
    },
  },
  effect: "write",
  authority: null,
  plans: false,
  reasons: ["invalid-input", "no-such-record", "over-budget"],
  documentation:
    "Turns a text into declared canon a passage at a time, the model writing and musai keeping it honest. Each call takes the first passage not yet landed: with no canon file for it, it answers the brief to write one (the passage, the language, what earlier passages declared); with one, it builds it, and either lands it, each statement citing the passage's lines as an unreviewed machine reading (traced, also naming the session and the model that wrote it), or answers its findings, each with a file, a line, a reason from a closed set and what it rests on, for the scribe to fix and call again. Only how a line is written blocks a landing (an unread line, a moment cut loose from story order); a law broken or a contradiction is the text's and lands, listed as noticed. A passage that fails its tries stops the loop, and nothing after it lands. With a command, scribe drives it unattended until done or stuck. Statements a model scribed read as unreviewed until a person accepts their passage. A cheap model writes the whole text well; where the text has totals, --second has a stronger, different model reread each landed passage blind for the lines feeding a running sum: each total counts the lines both wrote alike and those they dispute, neither model winning by rank, and each disagreement is listed as a finding.",
  paths: ["source", "into", "conventions"],
  cli: {
    verb: "scribe",
    positional: ["source"],
    rest: "command",
    flags: ["world", "into", "conventions", "marks", "size", "model", "trace", "second", "tries", "accept"],
    describe:
      "turn a text into canon a passage at a time, a model writing and the build refusing what does not compile: scribe story.md",
  },
  renderText: (output) => output.text,
  exitCode: (output) => (output.step === "stuck" ? exitCodeForClass("unheld") : 0),
  async handler(input, context) {
    const here = context.checkout ?? context.workspace;
    const source = within(here, input.source);
    const sourceText = await textOf(join(here, source));
    if (sourceText === null) {
      throw refused(source, `there is no file ${source}`);
    }
    const conventions =
      input.conventions === undefined ? null : await textOf(join(here, within(here, input.conventions)));
    if (input.conventions !== undefined && conventions === null) {
      throw refused(input.conventions, `there is no file ${input.conventions}`);
    }
    const marks = marksOf(input.marks);
    const command = input.command === undefined || input.command.length === 0 ? undefined : input.command;
    const relayed = context.via !== undefined && isRelayedChannel(context.via);
    const world = worldOf(input, source);
    const into = within(here, input.into ?? "canon/scribed");
    const stem = basename(source, extname(source));
    const passages = passagesOf(sourceText, input.size ?? DEFAULT_SIZE);
    const files = passages.map((passage) => passageFile(into, stem, passage));
    const limit = input.tries ?? DEFAULT_TRIES;
    let [builder, opened] = await builderOf(await openWorkspace(context), context);
    const trace = input.trace ?? opened.trace;
    const model = input.model ?? null;
    if (trace && model === null && input.accept === undefined) {
      throw refused(
        "model",
        "name the model that writes the canon with --model: a traced scribe names it on every statement it lands",
      );
    }
    const second = input.second === undefined ? null : secondCommand(input, trace, model, command);
    // Untraced, nothing names the session: not an attestation, not the commit a landing makes.
    const call = trace || context.session === undefined ? context : untraced(context);
    if (call !== context) {
      opened = await openWorkspace(call);
    }
    const tallyAt = tallyPath(opened, source);
    const tally = await readTally(tallyAt);
    const landing: OperationContext = {
      ...call,
      via: relayed ? call.via : "process",
      trace,
      ...(trace && model !== null ? { session: scribingSession(call, model, command) } : {}),
    };
    const landedNow: Landed[] = [];
    const cut = new Set<string>();
    const noticed: Finding[] = [];
    const guide = command === undefined ? null : await languageGuide();
    const summary = async (at: number): Promise<Pick<ScribeOutput, "landed" | "unreviewed" | "passage">> => {
      const byFile = liveByFile(await rowsOf(opened, builder, world));
      const mine = files.flatMap((file) => byFile.get(file) ?? []);
      const passage = passages[at];
      return {
        landed: files.filter((file) => byFile.has(file)).length,
        unreviewed: await unreviewedOf(opened, mine),
        passage:
          passage === undefined
            ? null
            : {
                index: passage.index,
                from: passage.from,
                to: passage.to,
                file: files[at] as string,
                cites: passageCitation(source, passage),
              },
      };
    };
    const base = { world, source, model, passages: passages.length, landedNow, noticed, limit };
    if (input.accept !== undefined) {
      const passage = passages[input.accept];
      const shown = await summary(input.accept);
      return accepting(
        input,
        call,
        opened,
        builder,
        {
          ...base,
          ...shown,
          tries: 0,
          brief: null,
          findings: [],
          passage: passage === undefined ? null : shown.passage,
        },
        files,
      );
    }
    const finish = async (step: Step, at: number, tries: number, brief: string | null, findings: Finding[]) => {
      await writeTally(tallyAt, tally);
      const output = { ...base, ...(await summary(at)), step, tries, brief, findings, accepted: 0 };
      return { ...output, text: rendered(output) };
    };
    for (;;) {
      const byFile = liveByFile(await rowsOf(opened, builder, world));
      const at = files.findIndex((file) => !byFile.has(file));
      if (at === -1) {
        return finish("done", passages.length, 0, null, []);
      }
      const passage = passages[at] as Passage;
      const file = files[at] as string;
      const earlier = await carried(here, files.slice(0, at));
      const briefing: Briefing = {
        world,
        source,
        passage,
        file,
        guide,
        conventions,
        earlier,
      };
      const written = await textOf(join(here, file));
      const put = async (brief: string): Promise<void> => {
        const reply = await drive(command as readonly string[], brief, here);
        await mkdir(dirname(join(here, file)), { recursive: true });
        await refuseOutsideCall(join(here, file), [here, context.workspace], "scribe", "scribe");
        await writeFile(join(here, file), fencedCanon(reply));
        if (cutOff(reply)) {
          cut.add(file);
        } else {
          cut.delete(file);
        }
      };
      if (written === null) {
        const brief = writeBrief(briefing);
        if (command === undefined) {
          return finish("write", at, 0, brief, []);
        }
        await put(brief);
        continue;
      }
      const empty = cut.has(file)
        ? wholeFileFinding(file, "cut-off")
        : (emptyFinding(written, file) ??
          (marks === null ? null : uncoveredFinding(passage.text, written, marks, file)));
      const found =
        empty === null
          ? findingsOf(
              (await answerReader(opened, builder.moduleName, builder.build, { world, sources: [file] }))
                .data as BuildData,
              file,
            )
          : [empty];
      const blocking = found.filter((each) => each.blocks);
      if (blocking.length === 0) {
        const { applied } = await planAndApply(
          await openWorkspace(landing),
          landing,
          { moduleName: builder.moduleName, entry: builder.declare },
          { world, sources: [file] },
          [passageCitation(source, passage)],
          { admitDrafts, citeDrafts },
        );
        const reread =
          second === null
            ? undefined
            : await secondReading(await openWorkspace(call), builder, here, briefing, written, second, {
                ...landing,
                session: scribingSession(call, second.model, second.command),
              });
        landedNow.push({
          index: at,
          file,
          minted: applied.minted.length,
          ...(reread === undefined ? {} : { second: reread.read }),
        });
        noticed.push(...found, ...(reread?.findings ?? []));
        delete (tally.built as Record<string, readonly string[]>)[file];
        opened = await openWorkspace(call);
        continue;
      }
      const digest = createHash("sha256").update(written).digest("hex");
      // A call that rebuilds a file nobody touched spends no try; a command's every reply does.
      const seen = tally.built[file] ?? [];
      const again = command === undefined && seen.includes(digest);
      const tries = again ? seen.length : seen.length + 1;
      (tally.built as Record<string, readonly string[]>)[file] = again ? seen : [...seen, digest];
      if (tries >= limit) {
        return finish("stuck", at, tries, null, blocking);
      }
      const brief = fixBrief(briefing, written, blocking);
      if (command === undefined) {
        return finish("fix", at, tries, brief, blocking);
      }
      await put(brief);
    }
  },
};

interface SecondWriter {
  readonly model: string;
  readonly command: readonly string[];
}

function secondCommand(
  input: ScribeInput,
  trace: boolean,
  model: string | null,
  command: readonly string[] | undefined,
): SecondWriter {
  const second = input.second as string;
  if (!trace || model === null) {
    throw refused("second", "a second writing counts only where it names its model: trace the call, with --model");
  }
  if (second === model) {
    throw refused(
      "second",
      `--second names ${model}, the model writing first: two writings by one model share its misreadings`,
    );
  }
  const at = command?.indexOf(model) ?? -1;
  if (command === undefined || at === -1) {
    throw refused(
      "second",
      `--second runs the command with ${model} swapped for ${second}, and no command argument is ${model}`,
    );
  }
  return { model: second, command: command.map((each, index) => (index === at ? second : each)) };
}

/** The second model's reading of the lines feeding a sum, a partial reading asserting what it
 * wrote alike and disputing what it read otherwise; the first file is put back. */
async function secondReading(
  opened: Workspace,
  builder: Builder,
  here: string,
  briefing: Briefing,
  first: string,
  second: SecondWriter,
  landing: OperationContext,
): Promise<{ readonly read: Second; readonly findings: readonly Finding[] } | undefined> {
  const rows = await rowsOf(opened, builder, briefing.world);
  const sums = [
    ...new Set(
      rows
        .filter((row) => row["kind"] === "predicate" && row["value"] === "amount" && row["retired"] === null)
        .map((row) => row["name"] as string),
    ),
  ].sort();
  const mine = (all: readonly Record<string, unknown>[]) =>
    all.filter((row) => row["kind"] === "amount" && row["declared"] === briefing.file && row["retired"] === null);
  if (sums.length === 0 || mine(rows).length === 0) {
    return undefined;
  }
  const reply = await drive(second.command, secondBrief(briefing, sums), here);
  const path = join(here, briefing.file);
  const asked = { world: briefing.world, sources: [briefing.file], restate: true, over: sums };
  let built: SecondBuild;
  try {
    await writeFile(path, fencedCanon(reply));
    built = (await answerReader(opened, builder.moduleName, builder.build, asked)).data as SecondBuild;
    if (built.problems.length > 0) {
      return unusedReading(briefing.file, second.model, built.problems);
    }
    await planAndApply(
      await openWorkspace(landing),
      landing,
      { moduleName: builder.moduleName, entry: builder.declare },
      asked,
      undefined,
      { admitDrafts, citeDrafts },
    );
  } finally {
    await writeFile(path, first);
  }
  const after = mine(await rowsOf(await openWorkspace(landing), builder, briefing.world));
  const alike = after.filter((row) => ((row["models"] as number | null) ?? 0) > 1).length;
  const firstOnly = after.filter((row) => ((row["disputes"] as number | null) ?? 0) > 0);
  const theirs = [
    ...built.problems.map((each) => each.words),
    ...built.changes.filter((each) => each.change !== "unsays").map((each) => each.words),
  ];
  const finding = (says: string, words: string): Finding => ({
    file: briefing.file,
    line: 0,
    reason: "disagreed",
    check: "second writing",
    blocks: false,
    says,
    words,
    nearest: null,
    restsOn: [],
  });
  return {
    read: { model: second.model, alike, firstOnly: firstOnly.length, secondOnly: theirs.length },
    findings: [
      ...firstOnly.map((row) =>
        finding(
          "landed, and " + second.model + " read the passage otherwise",
          row["subject"] + "." + row["predicate"] + " " + row["amount"] + " @" + row["at"],
        ),
      ),
      ...theirs.map((words) => finding("only " + second.model + " wrote this; it did not land", words.trim())),
    ],
  };
}

/** A second reading with a line that is not canon is no witness: a reply that talks, or calls a
 * tool it has not got, would dispute every line it failed to write. */
function unusedReading(
  file: string,
  model: string,
  problems: SecondBuild["problems"],
): { readonly read: Second; readonly findings: readonly Finding[] } {
  return {
    read: { model, alike: 0, firstOnly: 0, secondOnly: problems.length },
    findings: [
      {
        file,
        line: 0,
        reason: "unread",
        check: "second writing",
        blocks: false,
        says: `${model}'s reading was not used: ${problems.length} line(s) of it are not canon, so the passage stands on one reading`,
        words: (problems[0] as { readonly words: string }).words.trim(),
        nearest: null,
        restsOn: [],
      },
    ],
  };
}

interface SecondBuild {
  readonly problems: readonly { readonly words: string }[];
  readonly changes: readonly { readonly change: string; readonly words: string }[];
}
