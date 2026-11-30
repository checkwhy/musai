import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import {
  answerReader,
  attestOwn,
  type DraftCitation,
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
  WorkspaceSteps,
} from "@musai/api-core";
import {
  type AttestingSession,
  type ContributionEntry,
  exitCodeForClass,
  isRelayedChannel,
  type RecordId,
  versionString,
} from "@musai/records";
import { Steps } from "@musai/run";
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
  worldFinding,
} from "../scribe/findings.js";
import {
  cutOff,
  fencedCanon,
  markedFrom,
  markedWords,
  type Passage,
  passageCitation,
  passageFiles,
  passageMark,
  passageMarkOf,
  passagesOf,
} from "../scribe/passages.js";
import {
  type Block,
  blocksOf,
  firstBreaks,
  marksOfMoments,
  onlyAt,
  type Shortfall,
  sumStatements,
  suspectsOf,
} from "../scribe/recheck.js";
import { type Dropped, type Hit, hitsOf, momentsIn, routed, searchCanon } from "../scribe/search.js";
import { linesAt, stalemates, sumLines } from "../scribe/sums.js";
import {
  coveredSpans,
  kindOf,
  marked,
  meaningDigest,
  momentsOf,
  type Question,
  questionBrief,
  readMarks,
  rereadFile,
  statesNothing,
  type Watched,
  watchCanon,
  watchOf,
  watchReply,
  withoutDeclarations,
} from "../scribe/watch.js";

export interface ScribeInput {
  readonly source: string;
  readonly world?: string;
  readonly into?: string;
  readonly conventions?: string;
  readonly watch?: string;
  readonly question?: string;
  readonly whole?: boolean;
  readonly marks?: string;
  readonly size?: number;
  readonly model?: string;
  readonly tries?: number;
  readonly accept?: number;
  readonly trace?: boolean;
  readonly second?: string;
  readonly third?: string;
  readonly recheck?: boolean;
  readonly search?: string;
  readonly escalate?: readonly string[];
  readonly parallel?: number;
  readonly command?: readonly string[];
}

type Step = "write" | "fix" | "stuck" | "done" | "settled" | "accepted";

interface Landed {
  readonly index: number;
  readonly file: string;
  readonly minted: number;
  readonly second?: Second;
  /** The model that wrote it, where the first could not and the passage went up the ladder. */
  readonly by?: string;
  /** The predicates a further reading of a landed passage read it for. */
  readonly reread?: readonly string[];
  /** The marks of the scenes a broken law had read again. */
  readonly rechecked?: readonly string[];
}

/** A predicate scribe reads the text for, and in how many passages it has been read for it. */
interface Coverage {
  readonly predicate: string;
  readonly means: string | null;
  readonly read: number;
  /** Whether scribe declares it, and so keeps it open while any passage is unread for it. */
  readonly declared: boolean;
  /** Whether a question asks who knows or believes it, so who learns it is read for too. */
  readonly learned: boolean;
}

/** A watch file's question as the world answers it once its passages are read. */
interface Answer {
  readonly name: string;
  readonly question: string;
  readonly answer: string;
  readonly rows: number;
  /** The first rows' bindings, as `x = 75, y = Mara`. */
  readonly values: readonly string[];
  readonly open: number;
  readonly assumedOpen: readonly string[];
  /** Passages not yet read for every watched predicate the question reads. */
  readonly unread: number;
  /** The moment no row reaches past, where the question names one: what follows moves nothing. */
  readonly horizon: string | null;
  /** Whether the text read so far decides it: every place it reads is read for it, none open. */
  readonly settled: boolean;
  readonly text: string;
}

/** A further model's blind reading of a landed passage's lines that feed a running sum. */
interface Second {
  readonly model: string;
  readonly alike: number;
  readonly firstOnly: number;
  readonly secondOnly: number;
  readonly third?: Third;
  /** Statements its readings leave short of what their predicate's ; readings asks: not counted. */
  readonly unsettled: number;
}

/** A third model's reading where the first two differ, its own lines landing as its testimony. */
interface Third {
  readonly model: string;
  readonly only: number;
}

/** A search of the whole text for the watched predicates, its hits landing as its testimony. */
interface Searched {
  readonly model: string;
  /** Statements the reply wrote, each citing a line of the text and its words there. */
  readonly cited: number;
  readonly kept: number;
  /** Hits in passages not landed yet, landing with them. */
  readonly waiting: number;
  readonly dropped: number;
  /** Passages holding a kept hit. */
  readonly passages: number;
  /** Kept hits no reading of their passage wrote, each sending the passage to be read again. */
  readonly only: number;
  /** Of those, the hits the reread wrote too; the search's own word counts for none. */
  readonly confirmed: number;
  /** Passages read again because the search cites what their readings did not write. */
  readonly reread: number;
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
  readonly watched: readonly Coverage[];
  readonly answers: readonly Answer[];
  readonly search?: Searched;
}

const DEFAULT_SIZE = 6000;
const DEFAULT_TRIES = 3;
const DEFAULT_PARALLEL = 6;
const DRIVER_TIMEOUT_MS = 30 * 60 * 1000;

/** The installed module whose build reads canon files and whose declare lands them. */
interface Builder {
  readonly moduleName: string;
  readonly build: ContributionEntry;
  readonly declare: ContributionEntry;
  readonly rows: ContributionEntry;
  readonly ask: ContributionEntry;
}

function builderIn(manifests: readonly NamedManifest[]): Builder | null {
  for (const { moduleName, manifest } of manifests) {
    const find = (kind: string, verb: string) =>
      manifest.contributions.find((entry) => entry.kind === kind && entry.id === moduleName + "/" + verb);
    const [build, declare, rows, ask] = [
      find("reader", "build"),
      find("operation", "declare"),
      find("query", "rows"),
      find("reader", "ask"),
    ];
    if (build !== undefined && declare !== undefined && rows !== undefined && ask !== undefined) {
      return { moduleName, build, declare, rows, ask };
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
      detail: "the world module this build ships answers no build, declare, rows and ask to scribe with",
    });
  }
  return [installed, reopened];
}

/** A world as a person reviews it: its overview, and how many of its live statements no person
 * has accepted; `null` where no world module is installed here. */
export async function worldReview(
  opened: Workspace,
  world: string,
): Promise<{ readonly overview: string; readonly statements: number; readonly unreviewed: number } | null> {
  const manifests = await installedManifests(opened);
  const builder = builderIn(manifests);
  const overview = manifests
    .find(({ moduleName }) => moduleName === builder?.moduleName)
    ?.manifest.contributions.find((entry) => entry.kind === "reader" && entry.id.endsWith("/overview"));
  if (builder === null || overview === undefined) {
    return null;
  }
  const live = [...liveByFile(await rowsOf(opened, builder, world)).values()].flat();
  return {
    overview: (await answerReader(opened, builder.moduleName, overview, { world })).text,
    statements: live.length,
    unreviewed: await unreviewedOf(opened, live),
  };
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
  /** How far up the ladder each passage's first file has gone. */
  rung?: Record<string, number>;
  /** The files read again whose landed lines are replaced in this run, not yet read. */
  stale?: readonly string[];
  /** The files read again and checked, held to land with the stale one after them. */
  waiting?: readonly string[];
  /** The marks a broken law has had read again. */
  rechecked?: readonly string[];
  /** Each reread a search asked for, with the readings of its passage that have answered it. */
  searched?: Record<string, readonly string[]>;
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
async function carried(
  here: string,
  files: readonly string[],
  between = 0,
  before: string | null = null,
): Promise<string> {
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
    "The end of " + files.at(-1) + ", the last file declared before this passage was read:",
    tail,
    ...(between === 0
      ? []
      : [
          "",
          `${between} passage(s) between that file and this one are read alongside this one, so this`,
          "passage does not follow that file directly: its first moment comes after the moment just",
          "before it in the story, not after the last moment above.",
          ...(before === null
            ? []
            : [
                "The last line of the text before this passage, whose moment this passage's first comes",
                "after, named as the moments above are named:",
                before,
              ]),
        ]),
  ].join("\n");
}

/** The watch file a call names, read; a line it cannot read refuses the call. */
async function watchFileOf(
  here: string,
  path: string | undefined,
): Promise<{ readonly predicates: readonly Watched[]; readonly questions: readonly Question[] } | null> {
  if (path === undefined) {
    return null;
  }
  const text = await textOf(join(here, within(here, path)));
  if (text === null) {
    throw refused(path, `there is no file ${path}`);
  }
  const read = watchOf(text);
  if ("problem" in read) {
    throw refused(path, `${path}:${read.line}: ${read.problem}`);
  }
  if (read.predicates.length === 0 && read.questions.length === 0) {
    throw refused(path, `${path} watches nothing: declare a predicate or ask a question in it`);
  }
  return read;
}

/** The question a person at a terminal types when a call names none, or nothing where they type
 * none. */
async function askedAtTerminal(source: string): Promise<string | undefined> {
  const asking = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const typed = (
      await new Promise<string>((done) => asking.question(`What do you want to know of ${source}? `, done))
    ).trim();
    return typed === "" ? undefined : typed;
  } finally {
    asking.close();
  }
}

interface Drafting {
  readonly source: string;
  readonly sourceText: string;
  readonly into: string;
  readonly here: string;
  readonly command: readonly string[] | undefined;
  readonly guide: string;
  readonly limit: number;
  readonly reply: (brief: string, attempt: number) => Promise<string>;
}

/** Lines of the text a drafting model sees, enough to name its people and how it writes time. */
const OPENING_LINES = 40;

/** The watch file the command's model writes for a question in words, retried while it does not
 * read as one, and kept where a later call names it with --watch. */
async function draftedWatch(question: string, drafting: Drafting): Promise<string> {
  if (drafting.command === undefined) {
    throw refused(
      "question",
      "a question in words becomes one the world can answer through a model: pass its command after --, or write the predicates and the question in a file for --watch",
    );
  }
  const opening = drafting.sourceText.split("\n").slice(0, OPENING_LINES).join("\n");
  let problem: string | null = null;
  for (let attempt = 0; attempt < drafting.limit; attempt += 1) {
    const brief = questionBrief(question, drafting.source, opening, drafting.guide, problem);
    const text = watchReply(await drafting.reply(brief, attempt));
    const read = watchOf(text);
    problem =
      "problem" in read
        ? `line ${read.line}: ${read.problem}`
        : read.questions.length === 0
          ? "it asks nothing: write one ask line"
          : null;
    if (problem === null) {
      await mkdir(dirname(join(drafting.here, drafting.into)), { recursive: true });
      await writeFile(join(drafting.here, drafting.into), `# asked: ${question}\n${text}`);
      return drafting.into;
    }
  }
  throw refused("question", `the model wrote no watch file for the question in ${drafting.limit} tries: ${problem}`);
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
  readonly watched: readonly Coverage[];
  readonly focus: boolean;
}

/** The predicates a brief asks the scribe to watch for, each with the meaning it is read by. */
function watchedOf(watched: readonly Coverage[]): string[] {
  return watched.map(
    (w) =>
      "- " +
      w.predicate +
      (w.means === null ? "" : ": " + w.means) +
      (w.learned
        ? "; and each time someone comes to know or believe one, at that moment: `k learns s." +
          w.predicate +
          "`, with `= v` for what they believe and `; from j` for who told them"
        : ""),
  );
}

function watchSection(at: Briefing): string[] {
  if (at.watched.length === 0) {
    return [];
  }
  return [
    "",
    "<watch>",
    "These predicates are what the canon is read for, and they are declared already: write no",
    "predicate line for them. Write every statement of each that these lines state, by the meaning",
    "given, however briefly, indirectly or in passing the text says it: a statement of one left out",
    "here is missing from every answer that reads it, and an answer of absence counts on it.",
    ...watchedOf(at.watched),
    "</watch>",
  ];
}

function conventionsOf(at: { readonly conventions: string | null }): string[] {
  return at.conventions === null ? [] : ["", "<conventions>", at.conventions.trim(), "</conventions>"];
}

function writeBrief(at: Briefing): string {
  return [
    `Scribe ${at.source} lines ${at.passage.from}-${at.passage.to} into ${at.file}, canon of world ${at.world}.`,
    ...(at.focus
      ? [
          "Write the moments these lines tell, then, under each, every statement of the watched",
          "predicates below that they state, and nothing else: no other predicate, no guess, no summary.",
        ]
      : [
          "Write one statement per line for what these lines state, and nothing they do not: no guess, no",
          "summary, no feeling a sentence leaves unsaid.",
        ]),
    "Spell every name as the text spells it. Where the text says two things, write both; the build",
    "shows the contradiction, which is not yours to hide.",
    "Cover the passage to its last line in this one file; a gap left here is a gap in the world.",
    `The file's first line is: world ${at.world}`,
    ...(at.guide === null
      ? [`Read the language first: ${join(distributionArtefactsDir("world"), "language.md")}`]
      : ["", "<language>", at.guide.trim(), "</language>"]),
    ...conventionsOf(at),
    ...watchSection(at),
    ...(at.earlier === "" ? [] : ["", at.earlier]),
    "",
    "<passage>",
    at.passage.text.trimEnd(),
    "</passage>",
  ].join("\n");
}

/** A landed passage read again for predicates its first reading was not asked to watch. */
function rereadBrief(at: Briefing, landed: string): string {
  return [
    `Read ${at.source} lines ${at.passage.from}-${at.passage.to} again, for these predicates only, into ${at.file}, canon of world ${at.world}.`,
    "The passage is in canon already, in the file shown below; it was read before anyone asked for",
    "these. Write every statement of them these lines state, by the meaning given, however briefly or",
    "in passing the text says it, each under the @moment the file below places that part of the text",
    "at. Use only its moments and names: write no moment, no predicate line, nothing else. Where",
    "these lines state none of them, the file is its first line alone; that is an answer too.",
    ...watchedOf(at.watched),
    `The file's first line is: world ${at.world}`,
    ...(at.guide === null
      ? [`Read the language first: ${join(distributionArtefactsDir("world"), "language.md")}`]
      : ["", "<language>", at.guide.trim(), "</language>"]),
    ...conventionsOf(at),
    "",
    "<landed>",
    landed.trimEnd(),
    "</landed>",
    "",
    "<passage>",
    at.passage.text.trimEnd(),
    "</passage>",
  ].join("\n");
}

function secondBrief(at: Briefing, sums: readonly string[]): string {
  return [
    `The passage below is ${at.source} lines ${at.passage.from}-${at.passage.to}. Answer with the text of ${at.file}, canon of world ${at.world}, and nothing before or after it.`,
    ...furtherBrief(at, sums),
    ...(at.earlier === "" ? [] : ["", at.earlier]),
    "",
    "<passage>",
    at.passage.text.trimEnd(),
    "</passage>",
  ].join("\n");
}

/** Scenes of a landed passage read again for its sums, where a law broken after them points. */
function recheckBrief(at: Briefing, sums: readonly string[], blocks: readonly Block[]): string {
  const lines = blocks.map((block) => (block.from === block.to ? `${block.from}` : `${block.from}-${block.to}`));
  return [
    `The lines below are ${at.source} lines ${lines.join(", ")}: scenes read again, since a law of the world breaks after them. Answer with the text of ${at.file}, canon of world ${at.world}, and nothing before or after it.`,
    ...furtherBrief(at, sums),
    "",
    "<passage>",
    blocks.map((block) => block.text.trimEnd()).join("\n"),
    "</passage>",
  ].join("\n");
}

function furtherBrief(at: Briefing, sums: readonly string[]): string[] {
  return [
    `Write every statement on ${sums.join(", ")} these lines state, each under its moment, and nothing else:`,
    ...(at.watched.length === 0 ? [] : ["by these meanings:", ...watchedOf(at.watched)]),
    "the moments and predicates are declared already, so write no moment, predicate or law line. Spell",
    "every name as the text spells it, and a moment as the conventions name it.",
    `The file's first line is: world ${at.world}`,
    ...(at.guide === null
      ? [`Read the language first: ${join(distributionArtefactsDir("world"), "language.md")}`]
      : ["", "<language>", at.guide.trim(), "</language>"]),
    ...conventionsOf(at),
  ];
}

/** What a search reader is asked: the watched predicates over the whole text, each statement
 * citing the line it rests on, the moments named as the landed canon names them. */
function searchBrief(at: {
  readonly world: string;
  readonly source: string;
  readonly text: string;
  readonly into: string;
  readonly answer: string;
  readonly guide: string | null;
  readonly conventions: string | null;
  readonly watched: readonly Coverage[];
  readonly questions: readonly Question[];
}): string {
  const lines = at.text.split("\n").length;
  const digest = createHash("sha256").update(at.text).digest("hex").slice(0, 16);
  return [
    `Search ${at.source} for every statement of the predicates below, and answer with canon of world ${at.world}.`,
    `The text is ${lines} lines (sha256 ${digest}), too long to read whole: search it with the shell (grep, sed,`,
    "awk), and read the lines around each match before you write. Write every statement of each predicate",
    "the text states, by the meaning given, however briefly, indirectly or in passing it is said, so search",
    "for the words the text may use for it, not only the predicate's name.",
    "Put each statement under the @moment its line belongs to, named as the conventions name moments; the",
    `canon read so far is in the files under ${at.into}, each starting with`,
    `\`# read from: ${at.source}#L<from>-L<to>\`, the lines it was read from, and declaring their moments.`,
    'End each statement\'s line with `# L<n> "<words>"`: the number of the line of the text it rests on, and',
    "words copied exactly from that line that say it. A statement without them, or whose words are not on",
    "that line, is not kept. Write no moment, predicate or law line.",
    `Write the canon to the file ${at.answer}, however long: musai reads that file, not your reply.`,
    `The file's first line is: world ${at.world}`,
    "",
    "<watch>",
    ...watchedOf(at.watched),
    "</watch>",
    ...(at.questions.length === 0
      ? []
      : [
          "",
          "<questions>",
          "The world will be asked these, in its query language, over what is declared. Write only the",
          "statements an answer to one of them lists or rests on, wherever the text states them, and leave",
          "out every statement no question needs, at a moment no question reaches included.",
          ...at.questions.map((q) => `ask ${q.name}: ${q.question}`),
          "</questions>",
        ]),
    ...(at.guide === null
      ? [`Read the language first: ${join(distributionArtefactsDir("world"), "language.md")}`]
      : ["", "<language>", at.guide.trim(), "</language>"]),
    ...conventionsOf(at),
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

/** The passage cited for each claim a landing puts; a reread that puts none, its lines unchanged,
 * lands with nothing to cite. */
/** Cites each claim a landing puts by the passage its file was read from. */
function citingByFile(cites: ReadonlyMap<string, string>): DraftCitation {
  return (plan, _from, opened, context) =>
    citeDrafts(
      {
        ...plan,
        put: plan.put.map((entry) => {
          const declared = ((entry.value as { canonical?: { declared?: unknown } }).canonical ?? {}).declared;
          const cite = typeof declared === "string" ? cites.get(declared) : undefined;
          return entry.kind === "claim" && cite !== undefined ? { ...entry, readFrom: [cite] } : entry;
        }),
      },
      [],
      opened,
      context,
    );
}

/** Each file a text's passages were first read into, with the mark of the words it was read. */
async function heldMarks(here: string, into: string, stem: string): Promise<Map<string, string | null>> {
  const names = await readdir(join(here, into)).catch(() => [] as string[]);
  const first = new RegExp("^" + stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "-\\d+\\.canon$");
  const held = new Map<string, string | null>();
  for (const name of names.filter((each) => first.test(each)).sort()) {
    const file = into.replace(/\/+$/, "") + "/" + name;
    held.set(file, passageMarkOf((await textOf(join(here, file))) ?? ""));
  }
  return held;
}

/** Each landed passage whose words changed, and the one after a passage new or changed, set to be
 * read again with its further readings unsaid; a landed file no passage is read from is unsaid. */
async function unreadStale(
  here: string,
  files: readonly string[],
  marks: readonly string[],
  held: ReadonlyMap<string, string | null>,
  landed: ReadonlySet<string>,
  world: string,
  land: (file: string, cites: undefined) => Promise<number>,
): Promise<{
  readonly stale: Set<number>;
  readonly before: Map<string, string>;
  readonly owners: Map<string, number>;
}> {
  const stale = new Set<number>();
  const before = new Map<string, string>();
  for (const [index, file] of files.entries()) {
    const text = await textOf(join(here, file));
    const mark = text === null ? null : passageMarkOf(text);
    const fresh = !held.has(file) && !landed.has(file);
    const changed = landed.has(file) && text !== null && markedWords(mark) !== markedWords(marks[index] ?? null);
    if (changed) {
      stale.add(index);
    }
    // A passage's first moment follows the one before it, so a new or changed one moves its link.
    if ((changed || fresh) && landed.has(files[index + 1] ?? "")) {
      stale.add(index + 1);
    }
  }
  const gone = [...held.keys()].filter((file) => landed.has(file) && !files.includes(file));
  // A file no passage is read into lands empty with the one before it, which holds its lines now.
  const owners = new Map<string, number>();
  for (const file of gone) {
    const owner = files.reduce((best, each, index) => (each < file ? index : best), 0);
    owners.set(file, owner);
    stale.add(owner);
    await writeFile(join(here, file), "world " + world + "\n");
  }
  for (const file of [...[...stale].map((index) => files[index] as string), ...gone]) {
    const stem = basename(file, ".canon") + ".";
    const siblings = (await readdir(join(here, dirname(file)))).filter(
      (name) => name.startsWith(stem) && name.endsWith(".canon") && name !== basename(file),
    );
    // A further reading states only facts, so taking it out leaves every other file readable.
    for (const each of siblings.map((name) => join(dirname(file), name).split("\\").join("/"))) {
      // A reading that wrote only what the first wrote alike declares nothing of its own to unsay.
      if (landed.has(each)) {
        await writeFile(join(here, each), "world " + world + "\n");
        await land(each, undefined);
      }
      await rm(join(here, each));
    }
    if (!gone.includes(file)) {
      before.set(file, (await textOf(join(here, file))) ?? "");
      await rm(join(here, file), { force: true });
    }
  }
  return { stale, before, owners };
}

/** A canon file's statements, its comments and blank lines aside. */
function statementsIn(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, "").trimEnd())
    .filter((line) => line.trim() !== "")
    .join("\n");
}

/** The first passage of the wave a passage is read in: the first passage alone, then `width` at
 * a time, so what every brief of a wave carries is declared before any of them is read. */
function waveStart(index: number, width: number): number {
  return index === 0 ? 0 : 1 + Math.floor((index - 1) / width) * width;
}

function waveEnd(index: number, width: number): number {
  return index === 0 ? 0 : waveStart(index, width) + width - 1;
}

/** Starts a passage's readings before the loop reaches it: its first, up the ladder while each rung
 * replies with nothing, then a second reader's blind reading, then a third's where they differ. */
function readAhead(
  readings: Steps,
  command: readonly string[],
  brief: string,
  higher: readonly SecondWriter[],
  second: SecondWriter | null,
  third: SecondWriter | null,
  briefing: Briefing,
  sums: readonly string[],
): void {
  readings.ahead({ command, input: brief });
  const [next, ...rest] = higher;
  if (next !== undefined) {
    replyOf(readings, command, brief)
      .then((reply) => {
        if (emptyFinding(fencedCanon(reply), "") !== null) {
          readAhead(readings, next.command, brief, rest, null, null, briefing, []);
        }
      })
      .catch(() => undefined);
  }
  if (second === null || sums.length === 0) {
    return;
  }
  const blind = secondBrief(briefing, sums);
  readings.ahead({ command: second.command, input: blind });
  if (third === null) {
    return;
  }
  const summed = new Set(sums);
  Promise.all([replyOf(readings, command, brief), replyOf(readings, second.command, blind)])
    .then(([one, two]) => {
      if (disagree(fencedCanon(one), fencedCanon(two), summed)) {
        readings.ahead({ command: third.command, input: blind });
      }
    })
    .catch(() => undefined);
}

/** What a search reading's command is handed, so it can give its model a shell over the text. */
const SEARCH_ENV = { MUSAI_SCRIBE_READING: "search" } as const;

/** A reader's reply to a brief: a step kept under the digest of its command, brief and try. */
async function replyOf(readings: Steps, command: readonly string[], brief: string, attempt = 0): Promise<string> {
  return (await readings.run({ command, input: brief, attempt })).output;
}

/** Runs a search once, its reply the canon file its brief names, else the reply itself. */
async function searchDrive(
  command: readonly string[],
  brief: string,
  here: string,
  env: Readonly<Record<string, string>> | undefined,
  answer: string,
): Promise<string> {
  await mkdir(dirname(answer), { recursive: true });
  await rm(answer, { force: true });
  const reply = await drive(command, brief, here, env);
  const written = await readFile(answer, "utf8").catch(() => null);
  return written === null ? reply : "```canon\n" + written.trimEnd() + "\n```\n";
}

/** Runs the scribe's command once: the brief on its stdin, the reply on its stdout. */
async function drive(
  command: readonly string[],
  brief: string,
  here: string,
  env: Readonly<Record<string, string>> = {},
): Promise<string> {
  const [program, ...args] = command as [string, ...string[]];
  return new Promise((done, fail) => {
    const child = spawn(program, args, {
      cwd: here,
      stdio: ["pipe", "pipe", "pipe"],
      ...(Object.keys(env).length === 0 ? {} : { env: { ...process.env, ...env } }),
    });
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

/** The pattern a passage's scene marks match, refused where it is not one. */
/** The last line of a passage that carries a mark, or its last line where nothing marks it. */
function lineBefore(passage: Passage | undefined, marks: RegExp | null): string | null {
  const lines = (passage?.text ?? "").split("\n").filter((line) => line.trim() !== "");
  const marked = marks === null ? [] : lines.filter((line) => new RegExp(marks.source).test(line));
  const line = marked.at(-1) ?? lines.at(-1);
  return line === undefined ? null : line.length > 200 ? line.slice(0, 200) + " ..." : line;
}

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

/** The session a scribed landing names: the harness's own where it said one, else the command's. */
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
      (each.reread === undefined ? "" : ", read again for " + each.reread.join(", ")) +
      (each.second === undefined
        ? ""
        : "; " +
          each.second.model +
          " wrote " +
          each.second.alike +
          " line(s) feeding a sum alike; " +
          each.second.firstOnly +
          " of the first reading's it read otherwise, " +
          each.second.secondOnly +
          " of its own landed as its testimony" +
          (each.second.third === undefined
            ? ""
            : "; " + each.second.third.model + " read it too, " + each.second.third.only + " line(s) of its own") +
          (each.second.unsettled === 0
            ? ""
            : "; " + each.second.unsettled + " statement(s) the readings leave unsettled, not counted")),
  );
  const search =
    output.search === undefined
      ? []
      : [
          `searched by ${output.search.model}: ${output.search.cited} statement(s) cited at lines of the text, ` +
            `${output.search.kept} kept in ${output.search.passages} passage(s), ${output.search.dropped} not kept` +
            (output.search.waiting === 0 ? "; " : `, ${output.search.waiting} waiting for their passage to land; `) +
            `${output.search.only} no reading of their passage wrote, ` +
            `${output.search.reread} passage(s) read again for them and ${output.search.confirmed} written by that reading; ` +
            "a search points at lines, never votes, and closes nothing a passage left open",
        ];
  const noticed =
    output.noticed.length === 0 ? [] : ["the world, as these passages read it:", ...output.noticed.map(findingLine)];
  const watched = output.watched.map(
    (w) =>
      "watching " +
      w.predicate +
      ": read in " +
      w.read +
      " of " +
      output.passages +
      " passage(s)" +
      (w.read === output.passages
        ? ""
        : w.declared
          ? ", so what no line says of it is open"
          : ", declared outside the watch file, so what no line says of it reads false until it is read"),
  );
  const answers = output.answers.flatMap((a) => ["", answerLine(a), a.text]);
  const at = output.passage;
  const next =
    output.step === "done"
      ? ["every passage has landed; a person accepts a passage's statements with --accept <index>"]
      : output.step === "settled"
        ? [
            `settled: every question is decided by the passages read; the ${output.passages - output.landed} after them are left unread (a new question reads on, --whole reads them all)`,
          ]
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
  return [head, ...landed, ...search, ...noticed, ...watched, ...next, ...answers].join("\n");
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
      watch: {
        type: "string",
        minLength: 1,
        description:
          "a file of what the reading is for: predicate lines, each with ; means, the definition a reader applies, and ask <name>: <Stave question> lines; every predicate a question reads is watched, each passage is read for every watched predicate, a passage landed before one was watched is read again for it alone, a predicate stays open (assume open) until every passage is read for it, closed over the story time of the passages read (; covered), each passage's first reading writes its moments and the watched predicates alone, and the reading stops, settled, once every question is decided through the moment it reaches no further than; each question is answered with the lines it rests on",
      },
      question: {
        type: "string",
        minLength: 1,
        description:
          "what the reading is for, in words, in place of --watch: the command's model writes the watch file for it, which scribe checks and keeps beside the canon it writes, then reads the text for it; run at a terminal with neither this, --watch nor --whole, scribe asks for it",
      },
      whole: {
        type: "boolean",
        description:
          "read every passage for everything it states, not only for what the questions ask, and read the whole text even once the questions are settled; without --watch, the only way to read a text",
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
      escalate: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description:
          "stronger models, cheapest first, that write a passage afresh where the one before could not: its tries spent, a reply it gave again unchanged, or an empty one, as a script declines a passage it cannot parse; each runs the command with --model's id swapped for it, and the passage is stuck only once the last is spent; traced only",
      },
      third: {
        type: "string",
        minLength: 1,
        description:
          "a third model, other than the first two, that rereads a passage blind where the second disagrees with the first on a line feeding a sum, or where a search wrote a statement no reading of the passage did, its lines landing as its own testimony beside theirs; with --second or --search",
      },
      search: {
        type: "string",
        minLength: 1,
        description:
          "a model that searches the whole text for the watched predicates, once, as the reading starts, through the command with --model's id swapped for it and MUSAI_SCRIBE_READING=search in its environment, so the command can give it a shell over the text; each statement it writes cites a line and the words there, is kept only where those words are at that line and the passage there places its moment; it lands nothing itself: a passage where it cites what no reading wrote is read again blind by the search's model as a reader, and by --third where those two readings differ, each landing as testimony under the predicate's ; readings vote, so a statement only the search wrote holds only once a reading writes it too; it closes no predicate left open, since a search that found nothing has not read the lines; with --watch, traced only",
      },
      recheck: {
        type: "boolean",
        description:
          "with --second and --marks, the second model reads again only the scenes a broken bound law points at, rather than every passage: once every passage has landed, for each sum that first goes past its bound, the scenes nearest before the break whose line on it, read otherwise, could cover the shortfall, or that name its subject and give it no line, a round at a time until no break points at a scene not yet read again; --third settles where the two differ",
      },
      parallel: {
        type: "integer",
        minimum: 1,
        description:
          "how many readings run at once: after the first passage, passages are read in waves of this many, each brief carrying what was declared before its wave, while landing stays in order; absent, 6",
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
      "watched",
      "answers",
    ],
    properties: {
      text: { type: "string" },
      step: { enum: ["write", "fix", "stuck", "done", "settled", "accepted"] },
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
            reread: { type: "array", items: { type: "string" } },
            rechecked: { type: "array", items: { type: "string" } },
            by: { type: "string" },
            second: {
              type: "object",
              additionalProperties: false,
              required: ["model", "alike", "firstOnly", "secondOnly", "unsettled"],
              properties: {
                model: { type: "string" },
                alike: { type: "integer", minimum: 0 },
                firstOnly: { type: "integer", minimum: 0 },
                secondOnly: { type: "integer", minimum: 0 },
                unsettled: { type: "integer", minimum: 0 },
                third: {
                  type: "object",
                  additionalProperties: false,
                  required: ["model", "only"],
                  properties: {
                    model: { type: "string" },
                    only: { type: "integer", minimum: 0 },
                  },
                },
              },
            },
          },
        },
      },
      unreviewed: { type: "integer", minimum: 0 },
      accepted: { type: "integer", minimum: 0 },
      watched: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["predicate", "means", "read", "declared", "learned"],
          properties: {
            predicate: { type: "string" },
            means: { type: ["string", "null"] },
            read: { type: "integer", minimum: 0 },
            declared: { type: "boolean" },
            learned: { type: "boolean" },
          },
        },
      },
      search: {
        type: "object",
        additionalProperties: false,
        required: ["model", "cited", "kept", "waiting", "dropped", "passages", "only", "confirmed", "reread"],
        properties: {
          model: { type: "string" },
          cited: { type: "integer", minimum: 0 },
          kept: { type: "integer", minimum: 0 },
          waiting: { type: "integer", minimum: 0 },
          dropped: { type: "integer", minimum: 0 },
          passages: { type: "integer", minimum: 0 },
          only: { type: "integer", minimum: 0 },
          confirmed: { type: "integer", minimum: 0 },
          reread: { type: "integer", minimum: 0 },
        },
      },
      answers: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "name",
            "question",
            "answer",
            "rows",
            "values",
            "open",
            "assumedOpen",
            "unread",
            "horizon",
            "settled",
            "text",
          ],
          properties: {
            name: { type: "string" },
            question: { type: "string" },
            answer: { type: "string" },
            rows: { type: "integer", minimum: 0 },
            values: { type: "array", items: { type: "string" } },
            open: { type: "integer", minimum: 0 },
            assumedOpen: { type: "array", items: { type: "string" } },
            unread: { type: "integer", minimum: 0 },
            horizon: { type: ["string", "null"] },
            settled: { type: "boolean" },
            text: { type: "string" },
          },
        },
      },
    },
  },
  effect: "write",
  authority: null,
  plans: false,
  reasons: ["invalid-input", "no-such-record", "over-budget"],
  documentation:
    "Turns a text into declared canon a passage at a time, the model writing and musai keeping it honest. Each call takes the first passage not yet landed: with no canon file for it, it answers the brief to write one (the passage, the language, what earlier passages declared); with one, it builds it, and either lands it, each statement citing the passage's lines as an unreviewed machine reading (traced, also naming the session and the model that wrote it), or answers its findings, each with a file, a line, a reason from a closed set and what it rests on, for the scribe to fix and call again. Only how a line is written blocks a landing (an unread line, a moment cut loose from story order); a law broken or a contradiction is the text's and lands, listed as noticed. A passage that fails its tries stops the loop, and nothing after it lands. With a command, scribe drives it unattended until done or stuck. Statements a model scribed read as unreviewed until a person accepts their passage. Every reading is a call kept under the digest of its command and brief, so a rerun, a resume or a crash pays only for readings not yet made, and readings run ahead of landing (--parallel) in waves, each brief carrying what was declared before its wave. A cheap model writes the whole text well; where the text has totals, --second has a stronger, different model reread each landed passage blind for the lines feeding a running sum, and --third a third model where the two differ. Each reading is testimony: what a reader writes lands as its own, what it reads otherwise it disputes, nothing any reader wrote is taken out, and a predicate's ; readings (any, majority, all) decides which statements count, so two of three settle a payment line under ; readings majority; each statement a reader read otherwise is listed as a finding. With --watch, --search has an agent with a shell search the whole text for the watched predicates as the reading starts: each hit cites a line and the words there and is checked against the text, and a passage where the search cites what no reading wrote is read again blind by the search's model, and by --third where the two readings differ; that reading is testimony like any other, so the search points and never votes, and a statement only it wrote counts once a reading writes it too.",
  paths: ["source", "into", "conventions", "watch"],
  cli: {
    verb: "scribe",
    positional: ["source"],
    rest: "command",
    flags: [
      "world",
      "into",
      "conventions",
      "watch",
      "question",
      "whole",
      "marks",
      "size",
      "model",
      "trace",
      "second",
      "third",
      "search",
      "recheck",
      "escalate",
      "parallel",
      "tries",
      "accept",
    ],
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
    const held = await heldMarks(here, into, stem);
    const passages = passagesOf(
      sourceText,
      input.size ?? DEFAULT_SIZE,
      [...held.values()].flatMap((m) => m ?? []),
    );
    const files = passageFiles(into, stem, passages, held);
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
    const searcher = input.search === undefined ? null : searchCommand(input, trace, model, command);
    const third = thirdCommand(input, model, second, searcher);
    if (input.recheck === true && (second === null || marks === null)) {
      throw refused(
        "recheck",
        "--recheck has the --second model read again the scenes a broken law points at: name it with --second, and the scenes with --marks",
      );
    }
    // Rechecked, a second reading waits for a law to point at a scene instead of reading all.
    const blind = input.recheck === true ? null : second;
    const ladder = ladderOf(input, trace, model, command);
    // Untraced, nothing names the session: not an attestation, not the commit a landing makes.
    const call = trace || context.session === undefined ? context : untraced(context);
    if (call !== context) {
      opened = await openWorkspace(call);
    }
    const tallyAt = tallyPath(opened, source);
    const tally = await readTally(tallyAt);
    const width = input.parallel ?? DEFAULT_PARALLEL;
    const kept = await WorkspaceSteps.of(opened);
    const readings = new Steps(
      kept,
      async (step) => ({ exit: 0, output: await drive(step.command, step.input, here, step.env) }),
      width,
    );
    const answer = join(opened.localDir, "scribe", "search", `${basename(source)}.canon`);
    const searches = new Steps(
      kept,
      async (step) => ({ exit: 0, output: await searchDrive(step.command, step.input, here, step.env, answer) }),
      1,
    );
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
    const whole = input.whole === true;
    const unasked = input.watch === undefined && input.question === undefined && !whole && input.accept === undefined;
    const words =
      unasked && context.via === "tty" && process.stdin.isTTY === true ? await askedAtTerminal(source) : input.question;
    const watchFile =
      input.watch ??
      (words === undefined
        ? undefined
        : await draftedWatch(words, {
            source,
            sourceText,
            into: join(into, stem + ".asked.watch"),
            here,
            command,
            guide: await languageGuide(),
            limit,
            reply: (brief, attempt) => replyOf(readings, command as readonly string[], brief, attempt),
          }));
    const watch = await watchFileOf(here, watchFile);
    // Nothing is read but for a question; reading everything is asked for by name.
    const focus = watch !== null && !whole;
    if (watch === null && !whole && input.accept === undefined) {
      throw refused(
        "watch",
        "scribe reads a text for the questions it is asked: say what you want to know with --question <words> and a model command, or name the predicates and questions with --watch <file>; to read every passage for everything it states, pass --whole",
      );
    }
    const watchPath = join(into, stem + ".watch.canon");
    const rereadsOf = async (index: number): Promise<string[]> => {
      const base = files[index] as string;
      const dir = join(here, dirname(base));
      const names = await readdir(dir).catch(() => [] as string[]);
      const prefix = basename(base, ".canon") + ".r";
      return names
        .filter((name) => name.startsWith(prefix) && /^\d+\.canon$/.test(name.slice(prefix.length)))
        .sort((a, b) => Number.parseInt(a.slice(prefix.length), 10) - Number.parseInt(b.slice(prefix.length), 10))
        .map((name) => join(dirname(base), name).split("\\").join("/"));
    };
    /** What each passage was read for, from the marks of the files it landed from. */
    const readFor = async (): Promise<Map<string, string>[]> =>
      Promise.all(
        files.map(async (file, index) => {
          const read = new Map<string, string>();
          for (const each of [file, ...(await rereadsOf(index))]) {
            for (const [name, digest] of readMarks((await textOf(join(here, each))) ?? "")) {
              read.set(name, digest);
            }
          }
          return read;
        }),
      );
    /** Whether the world holds every predicate the watch file declares, as a call landed them. */
    const declaredIn = (rows: readonly Record<string, unknown>[], predicates: readonly Watched[]): boolean =>
      predicates.every((p) =>
        rows.some((row) => row["kind"] === "predicate" && row["name"] === p.name && row["retired"] === null),
      );
    /** The moments each passage's first file declares, in the order it declares them. */
    const momentsByPassage = async (): Promise<string[][]> =>
      Promise.all(files.map(async (file) => momentsOf((await textOf(join(here, file))) ?? "")));
    const land = async (
      file: string | readonly string[],
      cites: ReadonlyMap<string, string> | undefined,
      as: OperationContext = landing,
    ): Promise<number> => {
      const { applied } = await planAndApply(
        await openWorkspace(as),
        as,
        { moduleName: builder.moduleName, entry: builder.declare },
        { world, sources: typeof file === "string" ? [file] : file },
        cites === undefined ? undefined : [...cites.values()],
        { admitDrafts, citeDrafts: citingByFile(cites ?? new Map()), held: "lands-nothing" },
      );
      opened = await openWorkspace(call);
      return applied.minted.length;
    };
    /** The watched predicates, each with the meaning it is read by, and the canon of those scribe
     * declares, landed again whenever what has been read moves one of them open or closed. */
    const watching = async (): Promise<{ readonly watched: Coverage[]; readonly digests: Map<string, string> }> => {
      if (watch === null) {
        return { watched: [], digests: new Map() };
      }
      const read = await readFor();
      const digests = new Map(watch.predicates.map((p) => [p.name, meaningDigest(p.name, kindOf(p.line), p.means)]));
      const moments = await momentsByPassage();
      // A reading on disk that has not landed declares nothing the world can be closed over.
      let rows = await rowsOf(opened, builder, world);
      const landed = new Set(liveByFile(rows).keys());
      // A reading for who learns a predicate is a reading of the predicate too.
      const readIn = (name: string): number[] =>
        read.flatMap((each, index) =>
          landed.has(files[index] as string) && [digests.get(name), digests.get(name) + "k"].includes(each.get(name))
            ? [index]
            : [],
        );
      const counted = (name: string): number => readIn(name).length;
      const declare = async (): Promise<void> => {
        const declaredText = watchCanon(
          world,
          watch.predicates,
          new Map(watch.predicates.map((p) => [p.name, counted(p.name)])),
          passages.length,
          new Map(watch.predicates.map((p) => [p.name, coveredSpans(readIn(p.name), moments)])),
        );
        const before = await textOf(join(here, watchPath));
        if (before !== declaredText) {
          await mkdir(dirname(join(here, watchPath)), { recursive: true });
          await writeFile(join(here, watchPath), declaredText);
        }
        const statements = (text: string | null) => (text ?? "").replace(/^#.*\n/gm, "");
        if (before === null || statements(before) !== statements(declaredText)) {
          const found = findingsOf(
            (await answerReader(opened, builder.moduleName, builder.build, { world, sources: [watchPath] }))
              .data as BuildData,
            watchPath,
          ).filter((each) => each.blocks);
          if (found.length > 0) {
            throw refused(
              watchFile as string,
              "the watch file does not compile:\n" + found.map(findingLine).join("\n"),
            );
          }
          await land(watchPath, undefined);
        }
      };
      const statesOf = (text: string | null) =>
        (text ?? "").replace(/^#.*\n/gm, "").replace(/ ; assume open( ; covered [^;\n]*)?/g, "");
      const onDisk = await textOf(join(here, watchPath));
      // A question is asked of its predicates as declared, whole or open alike.
      if (
        onDisk === null ||
        statesOf(onDisk) !== statesOf(watchCanon(world, watch.predicates, new Map(), 0, new Map())) ||
        !declaredIn(rows, watch.predicates)
      ) {
        await declare();
        rows = await rowsOf(opened, builder, world);
      }
      const declared = new Map(
        rows
          .filter((row) => row["kind"] === "predicate" && row["retired"] === null)
          .map((row) => [row["name"] as string, row]),
      );
      const own = new Set(watch.predicates.map((p) => p.name));
      const asked = new Set<string>();
      const learned = new Set<string>();
      for (const q of watch.questions) {
        const answered = await readsOf(q);
        for (const name of answered.reads) {
          asked.add(name);
        }
        for (const name of answered.known) {
          learned.add(name);
        }
      }
      for (const name of asked) {
        const row = declared.get(name);
        if (!own.has(name) && row !== undefined) {
          digests.set(name, meaningDigest(name, row["value"] as string, (row["note"] as string | null) ?? null));
        }
      }
      // Who learns a predicate is part of what it is read for, so asking that is a new reading.
      for (const name of learned) {
        const digest = digests.get(name);
        if (digest !== undefined) {
          digests.set(name, digest + "k");
        }
      }
      await declare();
      const watched = [...digests.keys()].sort().map((name) => ({
        predicate: name,
        means: own.has(name)
          ? ((watch.predicates.find((p) => p.name === name) as Watched).means ?? null)
          : ((declared.get(name)?.["note"] as string | null) ?? null),
        read: counted(name),
        declared: own.has(name),
        learned: learned.has(name),
      }));
      return { watched, digests };
    };
    const readsAsked = new Map<string, { readonly reads: readonly string[]; readonly known: readonly string[] }>();
    /** What a question reads rests on the predicates it names, so one call asks it once. */
    const readsOf = async (
      q: Question,
    ): Promise<{ readonly reads: readonly string[]; readonly known: readonly string[] }> => {
      const known = readsAsked.get(q.question);
      if (known !== undefined) {
        return known;
      }
      try {
        const { data } = await answerReader(opened, builder.moduleName, builder.ask, {
          world,
          question: q.question,
          reads: true,
        });
        const read = data as { readonly reads: readonly string[]; readonly known: readonly string[] };
        readsAsked.set(q.question, read);
        return read;
      } catch (error) {
        throw refused(
          watchFile as string,
          `question ${q.name} cannot be asked: ${(error as Error).message}; declare each predicate it names in the watch file, with ; means`,
        );
      }
    };
    const asking = async (
      q: Question,
    ): Promise<Answer & { readonly reads: readonly string[]; readonly known: readonly string[] }> => {
      let answered: { readonly text: string; readonly data: unknown };
      try {
        answered = await answerReader(opened, builder.moduleName, builder.ask, { world, question: q.question });
      } catch (error) {
        throw refused(watchFile as string, `question ${q.name} could not be answered: ${(error as Error).message}`);
      }
      const data = answered.data as {
        readonly answer: string;
        readonly columns: readonly string[];
        readonly rows: readonly { readonly values: readonly unknown[] }[];
        readonly rowCount: number;
        readonly openCount: number;
        readonly reads: readonly string[];
        readonly assumedOpen: readonly string[];
        readonly known: readonly string[];
        readonly horizon: string | null;
      };
      const horizon = data.horizon ?? null;
      return {
        name: q.name,
        question: q.question,
        answer: data.answer,
        rows: data.rowCount,
        values: data.rows
          .slice(0, SHOWN_ROWS)
          .map((r) => data.columns.map((c, i) => `${c} = ${String(r.values[i])}`).join(", ")),
        open: data.openCount,
        assumedOpen: data.assumedOpen,
        unread: Math.max(
          0,
          ...watched.filter((w) => data.reads.includes(w.predicate)).map((w) => passages.length - w.read),
        ),
        horizon,
        settled: data.openCount === 0 && (horizon === null ? !anyUnread(data.reads) : readThrough.has(horizon)),
        text: answered.text,
        reads: data.reads,
        known: data.known,
      };
    };
    /** The moments of the passages before the first one still to read, every one read for all. */
    let readThrough = new Set<string>();
    const anyUnread = (reads: readonly string[]): boolean =>
      watched.some((w) => reads.includes(w.predicate) && w.read < passages.length);
    /** The watch file's questions as the world answers them now, with what is still unread. */
    /** Answers settled through their horizon: no passage this call lands can move one. */
    const settledAnswers = new Map<string, Answer>();
    const answering = async (): Promise<Answer[]> =>
      watch === null
        ? []
        : Promise.all(
            watch.questions.map(async (q) => {
              const kept = settledAnswers.get(q.question);
              if (kept !== undefined) {
                return kept;
              }
              const { reads: _reads, known: _known, ...answer } = await asking(q);
              if (answer.settled) {
                settledAnswers.set(q.question, answer);
              }
              return answer;
            }),
          );
    const summary = async (
      at: number,
      file?: string,
    ): Promise<Pick<ScribeOutput, "landed" | "unreviewed" | "passage">> => {
      const byFile = liveByFile(await rowsOf(opened, builder, world));
      const stems = files.map((each) => each.replace(/\.canon$/, ""));
      const mine = [...byFile].flatMap(([each, records]) =>
        stems.some((s) => each === s + ".canon" || each.startsWith(s + ".r")) ? records : [],
      );
      const passage = passages[at];
      return {
        landed: files.filter((each) => byFile.has(each)).length,
        unreviewed: await unreviewedOf(opened, mine),
        passage:
          passage === undefined
            ? null
            : {
                index: passage.index,
                from: passage.from,
                to: passage.to,
                file: file ?? (files[at] as string),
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
          watched: [],
          answers: [],
        },
        files,
      );
    }
    let watched: Coverage[] = [];
    let searched: Searched | undefined;
    const rereaderAs: OperationContext | null =
      searcher === null
        ? null
        : {
            ...landing,
            session: searchSession(scribingSession(call, searcher.model, searcher.command)),
          };
    /** The search, started once what is watched is known, its hits landing as passages land. */
    const search =
      searcher === null || watch === null
        ? null
        : {
            hits: null as Promise<SearchHits> | null,
            ready: null as SearchHits | null,
            caught: false,
            run: (): SearchRun => ({
              here,
              world,
              source,
              lines: sourceText.split("\n"),
              passages,
              files,
              guide,
              conventions,
              watched,
              searcher,
              rereaders: [
                { writer: searcher, as: rereaderAs as OperationContext },
                ...(third === null
                  ? []
                  : [
                      { writer: third, as: { ...landing, session: scribingSession(call, third.model, third.command) } },
                    ]),
              ],
              readingsOf,
              opened: () => openWorkspace(call),
              readings,
              tally,
              saveTally: () => writeTally(tallyAt, tally),
            }),
          };
    /** A passage's landed readings: its first file, its rereads, and each further model's. */
    const readingsOf = async (index: number): Promise<PassageReading[]> => {
      const first = files[index] as string;
      const live = liveByFile(await rowsOf(opened, builder, world));
      const rung = tally.rung?.[first] ?? 0;
      const writer = ladder[rung];
      const as = (each: SecondWriter): OperationContext => ({
        ...landing,
        session: scribingSession(call, each.model, each.command),
      });
      const names = watched.map((w) => w.predicate);
      const over = async (file: string): Promise<string[]> =>
        watch === null ? names : [...readMarks((await textOf(join(here, file))) ?? "").keys()];
      const found: PassageReading[] = [];
      // A reading that found nothing lands nothing, yet it read the passage.
      for (const each of [first, ...(await rereadsOf(index))]) {
        const text = await textOf(join(here, each));
        if (text !== null && (live.has(each) || statesNothing(text))) {
          found.push({
            file: each,
            over: await over(each),
            as: each === first && rung > 0 && writer ? as(writer) : landing,
          });
        }
      }
      for (const each of [second, third]) {
        const file = each === null ? null : readingFile(first, each.model);
        if (each !== null && file !== null && (await textOf(join(here, file))) !== null) {
          found.push({ file, over: names, as: as(each) });
        }
      }
      const reread = searcher === null ? null : readingFile(first, "search-" + searcher.model);
      if (reread !== null && (await textOf(join(here, reread))) !== null) {
        found.push({ file: reread, over: names, as: rereaderAs as OperationContext });
      }
      return found;
    };
    const finish = async (
      step: Step,
      at: number,
      tries: number,
      brief: string | null,
      findings: Finding[],
      file?: string,
      known?: Answer[],
    ) => {
      await writeTally(tallyAt, tally);
      const answers = known ?? (await answering());
      const output = {
        ...base,
        ...(await summary(at, file)),
        step,
        tries,
        brief,
        findings,
        accepted: 0,
        watched,
        answers,
        ...(searched === undefined ? {} : { search: searched }),
      };
      return { ...output, text: rendered(output) };
    };
    /** Reads again, a round at a time, the scenes nearest before each bound law's first break that
     * could hold its misreading, until no break points at a scene not yet read again. */
    const rechecking = async (): Promise<void> => {
      const writer = second as SecondWriter;
      const blocks = blocksOf(passages, marks as RegExp);
      const read = new Set(tally.rechecked ?? []);
      for (let round = 1; ; round++) {
        const rows = await rowsOf(opened, builder, world);
        const built = (
          await answerReader(opened, builder.moduleName, builder.build, { world, sources: files, checks: ["laws"] })
        ).data as BuildData;
        const shortfalls = shortfallsOf(built, rows);
        const predicates = new Set(shortfalls.map((each) => each.predicate));
        const statements = (await Promise.all(files.map((file) => textOf(join(here, file))))).flatMap((text) =>
          sumStatements(text ?? "", predicates),
        );
        const markOf = marksOfMoments(
          rows.filter((row) => row["kind"] === "moment" && row["retired"] === null).map((row) => row["name"] as string),
          new Set(blocks.map((block) => block.mark)),
        );
        const first = firstBreaks(shortfalls, blocks, markOf);
        const picked = new Map<number, Map<string, Block>>();
        for (const shortfall of first) {
          const names = [
            shortfall.subject,
            ...rows
              .filter((row) => row["kind"] === "same" && row["value"] === shortfall.subject && row["retired"] === null)
              .map((row) => row["subject"] as string),
          ];
          for (const block of suspectsOf(shortfall, blocks, statements, markOf, names, read, SUSPECTS)) {
            const chosen = picked.get(block.passage) ?? new Map<string, Block>();
            picked.set(block.passage, chosen.set(block.mark, block));
          }
        }
        if (picked.size === 0) {
          return;
        }
        const moments = (chosen: readonly Block[]): string[] => {
          const wanted = new Set(chosen.map((block) => block.mark));
          return [...markOf].filter(([, mark]) => wanted.has(mark)).map(([moment]) => moment);
        };
        const jobs = [...picked].map(([index, chosen]) => {
          const ordered = [...chosen.values()].sort((a, b) => a.from - b.from);
          const file = files[index] as string;
          const briefing: Briefing = {
            world,
            source,
            passage: passages[index] as Passage,
            file,
            guide,
            conventions,
            earlier: "",
            watched,
            focus,
          };
          return { index, file, ordered, briefing, base: recheckFile(file, (ordered[0] as Block).mark) };
        });
        await context.reportProgress?.(
          `recheck round ${round}: ${first.length} sum(s) past a bound, reading ${jobs.reduce((n, job) => n + job.ordered.length, 0)} scene(s) again`,
        );
        for (const job of jobs) {
          const scope: Scope = {
            moments: moments(job.ordered),
            file: job.base,
            brief: (sums) =>
              recheckBrief({ ...job.briefing, file: readingFile(job.base, writer.model) }, sums, job.ordered),
            again: (sums, moment, file) => {
              const block = job.ordered.find((each) => each.mark === markOf.get(moment));
              return block === undefined ? undefined : recheckBrief({ ...job.briefing, file }, sums, [block]);
            },
          };
          const reread = await furtherReadings(
            await openWorkspace(call),
            builder,
            here,
            job.briefing,
            (await textOf(join(here, job.file))) ?? "",
            writer,
            third,
            {
              first: landing,
              second: { ...landing, session: scribingSession(call, writer.model, writer.command) },
              third: third === null ? null : { ...landing, session: scribingSession(call, third.model, third.command) },
              cites: job.ordered.map((block) => source + "#L" + block.from + "-L" + block.to),
            },
            readings,
            scope,
          );
          for (const block of job.ordered) {
            read.add(block.mark);
          }
          tally.rechecked = [...read];
          await writeTally(tallyAt, tally);
          const kept = readingFile(job.base, writer.model);
          landedNow.push({
            index: job.index,
            // An unused reading keeps no file, so the passage stands on its own.
            file: (await textOf(join(here, kept))) === null ? job.file : kept,
            minted: 0,
            rechecked: job.ordered.map((block) => block.mark),
            ...(reread === undefined ? {} : { second: reread.read }),
          });
          noticed.push(...(reread?.findings ?? []));
        }
        opened = await openWorkspace(call);
      }
    };
    const { stale, before, owners } = await unreadStale(
      here,
      files,
      passages.map((passage) => passageMark(source, passage)),
      held,
      new Set(liveByFile(await rowsOf(opened, builder, world)).keys()),
      world,
      land,
    );
    // A stale file is gone from the folder until it is read again, so a stopped call hands it on.
    for (const file of tally.stale ?? []) {
      if (files.includes(file)) {
        stale.add(files.indexOf(file));
      }
    }
    const waiting = (tally.waiting ?? []).filter((file) => files.includes(file));
    for (const [file, owner] of owners) {
      if (waiting.includes(files[owner] as string)) {
        stale.delete(owner);
        waiting.push(file);
      }
    }
    const goneWith = (index: number): string[] =>
      [...owners].filter(([, owner]) => owner === index).map(([file]) => file);
    const handOn = async (): Promise<void> => {
      tally.stale = [...stale].sort((a, b) => a - b).map((index) => files[index] as string);
      tally.waiting = [...waiting];
      await writeTally(tallyAt, tally);
    };
    await handOn();
    const passedBack: Passed[] = [];
    /** A landed passage's further readings and search, and its line in what the call landed. */
    const follow = async (each: Passed, minted: number): Promise<void> => {
      const reread =
        blind === null || each.again
          ? undefined
          : await furtherReadings(
              await openWorkspace(call),
              builder,
              here,
              each.briefing,
              each.kept,
              blind,
              third,
              {
                first: landing,
                second: { ...landing, session: scribingSession(call, blind.model, blind.command) },
                third:
                  third === null ? null : { ...landing, session: scribingSession(call, third.model, third.command) },
                cites: [passageCitation(source, each.passage)],
              },
              readings,
            );
      if (search?.ready != null) {
        await landSearch(search.run(), builder, search.ready.hits, each.at);
      }
      landedNow.push({
        index: each.at,
        file: each.file,
        minted,
        ...(each.by === undefined ? {} : { by: each.by }),
        ...(reread === undefined ? {} : { second: reread.read }),
        ...(each.again ? { reread: [...each.reading.keys()] } : {}),
      });
      noticed.push(...each.found, ...(reread?.findings ?? []));
    };
    let reported = 0;
    /** Lands the search's hits in every landed passage once reading stops, and sums what it gave;
     * whether it landed anything that may move an answer. */
    const closeSearch = async (): Promise<boolean> => {
      if (search === null || searched !== undefined || search.hits === null) {
        return false;
      }
      const { hits, unplaced } = await (search.hits as Promise<SearchHits>);
      const landedFiles = new Set(liveByFile(await rowsOf(opened, builder, world)).keys());
      for (const passage of passages) {
        if (landedFiles.has(files[passage.index] as string)) {
          await landSearch(search.run(), builder, hits, passage.index);
        }
      }
      opened = await openWorkspace(call);
      const summary = await searchSummary(search.run(), hits, unplaced, landedFiles);
      searched = summary.read;
      noticed.push(...summary.findings);
      if (summary.read.kept > 0) {
        settledAnswers.clear();
      }
      return summary.read.kept > 0;
    };
    // A reading started ahead is paid for, so even a call that stops keeps it for the next.
    try {
      for (;;) {
        const now = await watching();
        watched = now.watched;
        if (search !== null && search.hits === null && command !== undefined) {
          const brief = searchBrief({
            world,
            source,
            text: sourceText,
            into,
            answer: relative(here, answer),
            guide,
            conventions,
            watched,
            questions: watch?.questions ?? [],
          });
          const hits = searches
            .run({ command: searcher?.command as readonly string[], input: brief, env: SEARCH_ENV })
            .then(({ output: reply }) => {
              const { hits: found, dropped } = hitsOf(fencedCanon(reply));
              search.ready = { hits: found, unplaced: dropped };
              return search.ready;
            });
          hits.catch(() => undefined);
          search.hits = hits;
        }
        // A search that answers after passages landed lands their hits as soon as it is in.
        if (search?.ready != null && !search.caught) {
          search.caught = true;
          const live = liveByFile(await rowsOf(opened, builder, world));
          for (const passage of passages) {
            if (live.has(files[passage.index] as string)) {
              await landSearch(search.run(), builder, search.ready.hits, passage.index);
            }
          }
          opened = await openWorkspace(call);
        }
        const read = watch === null ? [] : await readFor();
        const missing = (index: number): Coverage[] =>
          watched.filter((w) => {
            const mark = read[index]?.get(w.predicate);
            return mark !== now.digests.get(w.predicate) && mark !== now.digests.get(w.predicate) + "k";
          });
        const rows = await rowsOf(opened, builder, world);
        const byFile = liveByFile(rows);
        const needs = (index: number): boolean =>
          !byFile.has(files[index] as string) || stale.has(index) || missing(index).length > 0;
        const at = files.findIndex((_, index) => needs(index));
        const moments = await momentsByPassage();
        readThrough = new Set(moments.slice(0, at === -1 ? files.length : at).flat());
        if (watch !== null && watch.questions.length > 0 && (focus || reported < landedNow.length)) {
          const answers = await answering();
          if (command !== undefined && context.reportProgress !== undefined && reported < landedNow.length) {
            const after = landedNow[landedNow.length - 1] as Landed;
            for (const answer of answers) {
              await context.reportProgress(`after ${after.file}: ${answerLine(answer)}`);
            }
          }
          reported = landedNow.length;
          // Once every question is decided through its horizon, the rest of the text is not read.
          if (at !== -1 && focus && answers.every((a) => a.settled)) {
            return (await closeSearch())
              ? finish("settled", at, 0, null, [])
              : finish("settled", at, 0, null, [], undefined, answers);
          }
        }
        if (at === -1) {
          if (input.recheck === true && command !== undefined) {
            await rechecking();
          }
          await closeSearch();
          const shown = new Set(noticed.map(findingLine));
          noticed.push(
            ...(await noticedIn(opened, builder, world, landedNow)).filter((each) => !shown.has(findingLine(each))),
          );
          return finish("done", passages.length, 0, null, []);
        }
        /** What the loop does next at a passage: the file it writes or builds, and its brief,
         * the same brief whether asked now or ahead. */
        const stepOf = async (index: number) => {
          const passage = passages[index] as Passage;
          const first = files[index] as string;
          const again = byFile.has(first) && !stale.has(index);
          const further = again ? await rereadsOf(index) : [];
          const pending = [] as string[];
          for (const each of further) {
            if (readMarks((await textOf(join(here, each))) ?? "").size === 0) {
              pending.push(each);
            }
          }
          const file = !again ? first : (pending[0] ?? rereadFile(first, further.length + 1));
          const asked = again ? missing(index) : watched;
          const reading = new Map(asked.map((w) => [w.predicate, now.digests.get(w.predicate) as string]));
          const briefing: Briefing = {
            world,
            source,
            passage,
            file,
            guide,
            conventions,
            earlier: again
              ? ""
              : await carried(
                  here,
                  files.slice(0, waveStart(index, width)),
                  index - waveStart(index, width),
                  lineBefore(passages[index - 1], marks),
                ),
            watched: asked,
            focus,
          };
          const written = await textOf(join(here, file));
          const brief =
            written !== null
              ? null
              : again
                ? rereadBrief(briefing, (await textOf(join(here, first))) ?? "")
                : writeBrief(briefing);
          return { passage, first, again, file, reading, briefing, written, brief };
        };
        const step = await stepOf(at);
        if (command !== undefined) {
          const sums = sumsOf(
            rows,
            watched.map((w) => w.predicate),
          );
          for (let index = at; index <= waveEnd(at, width) && index < files.length; index++) {
            const ahead = index === at ? step : needs(index) ? await stepOf(index) : null;
            if (ahead?.brief != null) {
              const from = ahead.again ? 0 : (tally.rung?.[ahead.first] ?? 0);
              readAhead(
                readings,
                ladder[from]?.command ?? command,
                ahead.brief,
                ahead.again ? [] : ladder.slice(from + 1),
                ahead.again ? null : blind,
                third,
                ahead.briefing,
                sums,
              );
            }
          }
        }
        const { passage, first, again, file, reading, briefing, written } = step;
        const rung = again ? 0 : (tally.rung?.[first] ?? 0);
        const writer = ladder[rung];
        const put = async (brief: string): Promise<void> => {
          const reply = await replyOf(readings, writer?.command ?? (command as readonly string[]), brief);
          await mkdir(dirname(join(here, file)), { recursive: true });
          await refuseOutsideCall(join(here, file), [here, context.workspace], "scribe", "scribe");
          const canon = withoutDeclarations(fencedCanon(reply), new Set(reading.keys()));
          await writeFile(join(here, file), canon);
          if (cutOff(reply)) {
            cut.add(file);
          } else {
            cut.delete(file);
          }
        };
        if (written === null) {
          if (command === undefined) {
            return finish("write", at, 0, step.brief, [], file);
          }
          await put(step.brief as string);
          continue;
        }
        const empty = cut.has(file)
          ? wholeFileFinding(file, "cut-off")
          : (worldFinding(written, file, world) ??
            (again
              ? null
              : (emptyFinding(written, file) ??
                (marks === null ? null : uncoveredFinding(passage.text, written, marks, file)))));
        const found =
          empty === null
            ? findingsOf(
                (
                  await answerReader(opened, builder.moduleName, builder.build, {
                    world,
                    sources: [...waiting, file, ...(again ? [] : goneWith(at))],
                    checks: BLOCKING_CHECKS,
                  })
                ).data as BuildData,
                file,
                !again && waveStart(at, width) < at,
              )
            : [empty];
        // A stale passage further on is read again in this call, so what it says does not block.
        const later = new Set([...stale].filter((index) => index > at).map((index) => files[index]));
        const blocking = found.filter((each) => each.blocks && !later.has(each.file ?? ""));
        if (blocking.length === 0) {
          // The mark goes in before the landing, so the lines its records cite are the ones kept.
          const read =
            watch === null ? written : marked(withoutDeclarations(written, new Set(reading.keys())), reading);
          const kept = again ? read : markedFrom(read, passageMark(source, passage));
          if (kept !== written) {
            await writeFile(join(here, file), kept);
          }
          // A reading that found none of what it was asked for lands nothing, and its mark says so.
          const by = rung === 0 || writer === undefined ? undefined : writer.model;
          const previous = before.get(file);
          stale.delete(at);
          // Lines move between two stale passages, so the first lands with the one after it.
          const landed: Passed = { at, file, kept, briefing, passage, by, found, again, reading };
          if (!again && later.has(files[at + 1])) {
            waiting.push(file, ...goneWith(at));
            passedBack.push(landed);
            await handOn();
            delete (tally.built as Record<string, readonly string[]>)[file];
            continue;
          }
          const group = again ? [] : [...waiting.splice(0), ...goneWith(at)];
          const heldBack = again ? [] : passedBack.splice(0);
          // A passage read again for its link that says what it said lands nothing new.
          const minted =
            group.length === 0 &&
            ((again && statesNothing(written)) ||
              (previous !== undefined && statementsIn(previous) === statementsIn(kept)))
              ? 0
              : await land(
                  [...group, file],
                  new Map(
                    [...group, file]
                      .filter((each) => files.includes(each))
                      .map((each) => [each, passageCitation(source, passages[files.indexOf(each)] as Passage)]),
                  ),
                  by === undefined ? landing : { ...landing, session: scribingSession(call, by, writer?.command) },
                );
          for (const each of group.filter((each) => !files.includes(each))) {
            await rm(join(here, each), { force: true });
          }
          await handOn();
          for (const each of heldBack) {
            await follow(each, 0);
          }
          await follow(landed, minted);
          opened = await openWorkspace(call);
          continue;
        }
        const digest = createHash("sha256").update(written).digest("hex");
        // A call that rebuilds a file nobody touched spends no try; a command's every reply does.
        const seen = tally.built[file] ?? [];
        const repeat = command === undefined && seen.includes(digest);
        const tries = repeat ? seen.length : seen.length + 1;
        (tally.built as Record<string, readonly string[]>)[file] = repeat ? seen : [...seen, digest];
        // A reader that gives one reply again will give it every time, so the next one reads.
        const declined = command !== undefined && empty?.reason === "empty";
        const spent = declined || tries >= limit || (command !== undefined && seen.includes(digest));
        if (spent && !again && rung + 1 < ladder.length) {
          tally.rung = { ...tally.rung, [first]: rung + 1 };
          (tally.built as Record<string, readonly string[]>)[file] = [];
          await writeTally(tallyAt, tally);
          await rm(join(here, file));
          continue;
        }
        if (tries >= limit) {
          return finish("stuck", at, tries, null, blocking, file);
        }
        const brief = fixBrief(briefing, written, blocking);
        if (command === undefined) {
          return finish("fix", at, tries, brief, blocking, file);
        }
        await put(brief);
      }
    } finally {
      await readings.settled();
      await kept.vouch(opened);
    }
  },
};

/** A passage whose reading passed its build, held until it lands. */
interface Passed {
  readonly at: number;
  readonly file: string;
  readonly kept: string;
  readonly briefing: Briefing;
  readonly passage: Passage;
  readonly by: string | undefined;
  readonly found: readonly Finding[];
  readonly again: boolean;
  readonly reading: ReadonlyMap<string, string>;
}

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

function thirdCommand(
  input: ScribeInput,
  model: string | null,
  second: SecondWriter | null,
  searcher: SecondWriter | null,
): SecondWriter | null {
  const third = input.third;
  if (third === undefined) {
    return null;
  }
  const other = second ?? searcher;
  if (other === null) {
    throw refused(
      "third",
      "--third settles where a further reading differs: name the second with --second, or a search with --search",
    );
  }
  if (third === model || third === second?.model) {
    throw refused("third", `--third names ${third}, already a reader: two of three counts three different models`);
  }
  return { model: third, command: other.command.map((each) => (each === other.model ? third : each)) };
}

/** The search reader: the command with --model's id swapped for its own, run with
 * MUSAI_SCRIBE_READING=search so a driver can hand it a shell over the text. */
function searchCommand(
  input: ScribeInput,
  trace: boolean,
  model: string | null,
  command: readonly string[] | undefined,
): SecondWriter {
  const search = input.search as string;
  if (input.watch === undefined && input.question === undefined) {
    throw refused("search", "a search reads the text for what is watched: name the predicates with --watch <file>");
  }
  if (!trace || model === null) {
    throw refused("search", "a search counts as a reading only where it names its model: trace the call, with --model");
  }
  const at = command?.indexOf(model) ?? -1;
  if (command === undefined || at === -1) {
    throw refused(
      "search",
      `--search runs the command with ${model} swapped for ${search}, and no command argument is ${model}`,
    );
  }
  return { model: search, command: command.map((each, index) => (index === at ? search : each)) };
}

/** The readers that write a passage's first file, the first named first, each stronger one
 * taking a passage the one before could not write. */
function ladderOf(
  input: ScribeInput,
  trace: boolean,
  model: string | null,
  command: readonly string[] | undefined,
): SecondWriter[] {
  const higher = input.escalate ?? [];
  if (higher.length === 0) {
    return [];
  }
  if (command === undefined || model === null) {
    return refusedLadder("it drives a command, writing first with the model --model names");
  }
  if (!trace) {
    return refusedLadder("a passage another model wrote counts only where it names its model: trace the call");
  }
  const at = command.indexOf(model);
  if (at === -1) {
    return refusedLadder(`each reader runs the command with ${model} swapped for it, and no argument is ${model}`);
  }
  const named = [model, ...higher];
  if (new Set(named).size !== named.length) {
    return refusedLadder(`--escalate names a reader twice in ${named.join(", ")}`);
  }
  return named.map((each) => ({ model: each, command: command.map((word, index) => (index === at ? each : word)) }));
}

function refusedLadder(why: string): never {
  throw refused("escalate", "--escalate: " + why);
}

/** How many of an answer's rows a scribe call prints beside it. */
const SHOWN_ROWS = 3;

/** A question's answer as one line, with what is not read yet where the answer may still move. */

function answerLine(answer: Answer): string {
  return (
    "ask " +
    answer.name +
    ": " +
    answer.answer +
    (answer.values.length === 0
      ? ""
      : `: ${answer.values.join("; ")}${answer.rows > answer.values.length ? "; ..." : ""}`) +
    (answer.settled && answer.unread > 0
      ? ` (settled through ${answer.horizon}: the ${answer.unread} passage(s) after it cannot change it)`
      : answer.unread === 0
        ? ""
        : ` (so far: ${answer.unread} passage(s) not yet read for it)`)
  );
}

/** Who lands what a scribe call reads: the first writer, and each reader by its model. */
interface Readers {
  readonly first: OperationContext;
  readonly second: OperationContext;
  readonly third: OperationContext | null;
  readonly cites: readonly string[];
}

/** The checks whose findings can stop a passage landing; the rest wait for the text's end. */
const BLOCKING_CHECKS = ["story-order"];

/** A further reading is kept where every line of it reads; what it states is weighed by votes. */
const UNREAD_ONLY = ["unread"];

/** What the world, read whole once the passages landed, shows at the lines this call landed: a
 * law broken, a contradiction, a hole, read once rather than at every passage. */
async function noticedIn(
  opened: Workspace,
  builder: Builder,
  world: string,
  landed: readonly Landed[],
): Promise<Finding[]> {
  if (landed.length === 0) {
    return [];
  }
  const sources = landed.map((each) => each.file);
  const data = (await answerReader(opened, builder.moduleName, builder.build, { world, sources })).data as BuildData;
  const found = sources.flatMap((file) => findingsOf({ ...data, problems: [] }, file).filter((each) => !each.blocks));
  return [...new Map(found.map((each) => [[each.file, each.line, each.says].join("\u0000"), each])).values()];
}

/** The predicates a further reading reads a passage for: every running sum, every predicate whose
 * ; readings asks for more than one reading, and every watched one. */
function sumsOf(rows: readonly Record<string, unknown>[], watched: readonly string[]): string[] {
  const live = rows.filter((row) => row["kind"] === "predicate" && row["retired"] === null);
  return [
    ...new Set([
      ...live
        .filter((row) => row["value"] === "amount" || ![null, undefined, "any"].includes(row["readings"] as string))
        .map((row) => row["name"] as string),
      ...watched,
    ]),
  ].sort();
}

/** How many statements on the sums `text` writes that `other` writes fewer times. */
function beyond(text: string, other: string, sums: ReadonlySet<string>): number {
  const theirs = sumLines(other, sums);
  return [...sumLines(text, sums)].reduce(
    (total, [key, lines]) => total + Math.max(0, lines.length - (theirs.get(key)?.length ?? 0)),
    0,
  );
}

/** The file a further reader's reading of a passage is kept in, beside the passage's own. */
export function readingFile(file: string, model: string): string {
  return file.replace(/\.canon$/, "." + model.replace(/[^\w.-]+/g, "-") + ".canon");
}

/** Some scenes of a landed passage a further reading reads again, rather than the whole. */
interface Scope {
  readonly moments: readonly string[];
  /** The file each reader's reading of them is kept in, named for its model beside it. */
  readonly file: string;
  readonly brief: (sums: readonly string[]) => string;
  /** The brief for one of the scenes alone, answered as `file`. */
  readonly again: (sums: readonly string[], moment: string, file: string) => string | undefined;
}

/** Further models' blind readings of a landed passage, each in its own file and landing as its
 * reader's testimony; nothing any reader wrote is taken out. */
async function furtherReadings(
  opened: Workspace,
  builder: Builder,
  here: string,
  briefing: Briefing,
  whole: string,
  second: SecondWriter,
  third: SecondWriter | null,
  readers: Readers,
  readings: Steps,
  scope?: Scope,
): Promise<{ readonly read: Second; readonly findings: readonly Finding[] } | undefined> {
  const rows = await rowsOf(opened, builder, briefing.world);
  const watched = briefing.watched.map((w) => w.predicate);
  const sums = sumsOf(rows, watched);
  const first = scope === undefined ? whole : onlyAt(whole, new Set(scope.moments));
  const mine = rows.filter(
    (row) =>
      ["amount", "fact", "facts"].includes(row["kind"] as string) &&
      sums.includes(row["predicate"] as string) &&
      row["declared"] === briefing.file &&
      row["retired"] === null,
  );
  // A watched predicate, or a scene a law names, is read twice though none was written there.
  if (sums.length === 0 || (mine.length === 0 && watched.length === 0 && scope === undefined)) {
    return undefined;
  }
  const summed = new Set(sums);
  const declare = { moduleName: builder.moduleName, entry: builder.declare };
  // A reader rereading what it testified before, alike, adds no writer and lands nothing.
  const drafts = { admitDrafts, citeDrafts, held: "lands-nothing" as const };
  const brief = scope === undefined ? secondBrief(briefing, sums) : scope.brief(sums);
  const testify = (file: string, of: readonly string[]) => ({
    world: briefing.world,
    sources: [file],
    restate: true,
    over: sums,
    of,
    ...(scope === undefined ? {} : { at: scope.moments }),
  });
  const problemsOf = async (file: string, text: string): Promise<SecondBuild["problems"]> => {
    // A reply with no canon in it, as a failed call returns, would dispute every line it read.
    if (text.trim() === "") {
      return [{ words: "(the reply holds no canon)" }];
    }
    await writeFile(join(here, file), text);
    const at = await openWorkspace(readers.first);
    return (
      (
        await answerReader(at, builder.moduleName, builder.build, {
          ...testify(file, [briefing.file]),
          checks: UNREAD_ONLY,
        })
      ).data as SecondBuild
    ).problems;
  };
  // A reading is one call that may fail as any call does, so a line it cannot write gets one more.
  const blind = async (
    command: readonly string[],
    file: string,
  ): Promise<{ readonly text: string; readonly problems: SecondBuild["problems"] }> => {
    const text = fencedCanon(await replyOf(readings, command, brief));
    const problems = await problemsOf(file, text);
    if (problems.length === 0) {
      return { text, problems };
    }
    const again = fencedCanon(await replyOf(readings, command, brief, 1));
    return { text: again, problems: await problemsOf(file, again) };
  };
  const findings: Finding[] = [];
  const read: {
    readonly model: string;
    readonly file: string;
    readonly text: string;
    readonly as: OperationContext;
  }[] = [{ model: "", file: briefing.file, text: first, as: readers.first }];
  const take = async (writer: SecondWriter, as: OperationContext): Promise<boolean> => {
    const file = readingFile(scope?.file ?? briefing.file, writer.model);
    const { text, problems } = await blind(writer.command, file);
    if (problems.length > 0) {
      await rm(join(here, file), { force: true });
      findings.push(...unusedReading(briefing.file, writer.model, problems).findings);
      return false;
    }
    read.push({ model: writer.model, file, text, as });
    return true;
  };
  if (!(await take(second, readers.second))) {
    return { read: { model: second.model, alike: 0, firstOnly: 0, secondOnly: 0, unsettled: 0 }, findings };
  }
  const reply = (read[1] as (typeof read)[number]).text;
  if (third !== null && readers.third !== null && disagree(first, reply, summed)) {
    await take(third, readers.third);
  }
  // A scene two readers state two ways and another left out is asked of that reader alone.
  for (const [moment, silent] of scope === undefined
    ? []
    : stalemates(
        read.map((each) => each.text),
        summed,
      )) {
    for (const index of silent.filter((one) => one > 0)) {
      const each = read[index] as (typeof read)[number];
      const asked = scope?.again(sums, moment, each.file);
      const writer = index === 1 ? second : third;
      if (asked === undefined || writer === null) {
        continue;
      }
      const lines = linesAt(fencedCanon(await replyOf(readings, writer.command, asked)), summed, moment);
      if (lines.length === 0) {
        continue;
      }
      const text = `${each.text.trimEnd()}\n@${moment}\n${lines.map((line) => `  ${line}`).join("\n")}\n`;
      if ((await problemsOf(each.file, text)).length === 0) {
        read[index] = { ...each, text };
      } else {
        await writeFile(join(here, each.file), each.text);
      }
    }
  }
  const restate = async (at: number, others: readonly string[], landsOwn: boolean): Promise<void> => {
    const { file, text, as } = read[at] as (typeof read)[number];
    const theirs = read.filter((each) => others.includes(each.file)).map((each) => each.text);
    if (sumLines([text, ...theirs].join("\n"), summed).size === 0) {
      return;
    }
    const own =
      landsOwn &&
      !rows.some((row) => row["declared"] === file && row["retired"] === null) &&
      beyond(
        text,
        read
          .slice(0, at)
          .map((each) => each.text)
          .join("\n"),
        summed,
      ) > 0;
    await planAndApply(
      await openWorkspace(as),
      as,
      declare,
      // An earlier reading asserted its lines when it landed: answering a later one, it disputes.
      { ...testify(file, others), ...(landsOwn ? {} : { testifies: "disputes" as const }) },
      own ? readers.cites : undefined,
      drafts,
    );
  };
  // Each further reader testifies of the earlier readings, then each earlier one of the later.
  for (let at = 1; at < read.length; at++) {
    await restate(
      at,
      read.slice(0, at).map((each) => each.file),
      true,
    );
  }
  for (let at = 0; at < read.length - 1; at++) {
    const later = read.slice(at + 1).filter(
      (each, index) =>
        beyond(
          each.text,
          read
            .slice(0, at + 1 + index)
            .map((one) => one.text)
            .join("\n"),
          summed,
        ) > 0,
    );
    if (later.length > 0) {
      await restate(
        at,
        later.map((each) => each.file),
        false,
      );
    }
  }
  const built = (
    await answerReader(await openWorkspace(readers.first), builder.moduleName, builder.build, {
      world: briefing.world,
      sources: read.map((each) => each.file),
      checks: ["readings"],
    })
  ).data as BuildData;
  const disagreed = read.flatMap((each) => findingsOf(built, each.file)).filter((each) => each.check === "readings");
  findings.push(...[...new Map(disagreed.map((each) => [findingLine(each), each])).values()]);
  const tiebreak = read[2];
  return {
    read: {
      model: second.model,
      alike: sumCount(reply, summed) - beyond(reply, first, summed),
      firstOnly: beyond(first, reply, summed),
      secondOnly: beyond(reply, first, summed),
      ...(tiebreak === undefined
        ? {}
        : { third: { model: tiebreak.model, only: beyond(tiebreak.text, first + "\n" + reply, summed) } }),
      unsettled: findings.filter((each) => each.says.endsWith("does not count")).length,
    },
    findings,
  };
}

/** A passage's landed readings, each with the predicates it read for and who lands as it. */
interface PassageReading {
  readonly file: string;
  readonly over: readonly string[];
  readonly as: OperationContext;
}

/** What a search needs of the scribe call that runs it. */
interface SearchRun {
  readonly here: string;
  readonly world: string;
  readonly source: string;
  readonly lines: readonly string[];
  readonly passages: readonly Passage[];
  readonly files: readonly string[];
  readonly guide: string | null;
  readonly conventions: string | null;
  readonly watched: readonly Coverage[];
  readonly searcher: SecondWriter;
  /** The search's model as a reader, then --third where its reading and the passage's differ. */
  readonly rereaders: readonly Rereader[];
  readonly readingsOf: (index: number) => Promise<PassageReading[]>;
  readonly opened: () => Promise<Workspace>;
  readonly readings: Steps;
  readonly tally: Tally;
  readonly saveTally: () => Promise<void>;
}

type SearchHits = { readonly hits: Hit[]; readonly unplaced: Dropped[] };

/** A passage's hits as the search wrote them, those kept and those dropped with the reason. */
async function passageHits(
  run: SearchRun,
  hits: readonly Hit[],
  index: number,
): Promise<{ readonly kept: Hit[]; readonly dropped: Dropped[] }> {
  const passage = run.passages[index] as Passage;
  const moments = momentsIn((await textOf(join(run.here, run.files[index] as string))) ?? "");
  const { byPassage, dropped } = routed(
    hits.filter((hit) => passage.from <= hit.from && hit.from <= passage.to),
    run.lines,
    [passage],
    () => moments,
    new Set(run.watched.map((w) => w.predicate)),
  );
  return { kept: byPassage.get(index) ?? [], dropped };
}

/** The file a passage's reread is kept in when its search cites what no reading of it wrote. */
function searchRereadFile(run: Pick<SearchRun, "files" | "searcher">, index: number): string {
  return readingFile(run.files[index] as string, "search-" + run.searcher.model);
}

/** A landed passage whose search cites what no reading of it wrote, read again blind by the
 * search's model; where that reading and the passage's differ, --third reads it too. */
async function landSearch(run: SearchRun, builder: Builder, hits: readonly Hit[], index: number): Promise<void> {
  const own = searchRereadFile(run, index);
  const { kept } = await passageHits(run, hits, index);
  const summed = new Set(run.watched.map((w) => w.predicate));
  const joined = (texts: ReadonlyMap<string, string>) =>
    [...texts].flatMap(([file, text]) => (file === own ? [] : [text])).join("\n");
  await rereadFor(
    run,
    builder,
    index,
    run.rereaders[0] as Rereader,
    own,
    (texts) => kept.length > 0 && beyond(searchCanon(run.world, kept), joined(texts), summed) > 0,
  );
  const third = run.rereaders[1];
  const theirs = await textOf(join(run.here, own));
  if (third !== undefined && theirs !== null) {
    const file = readingFile(run.files[index] as string, third.writer.model);
    await rereadFor(
      run,
      builder,
      index,
      third,
      file,
      (texts) => beyond(theirs, joined(texts), summed) + beyond(joined(texts), theirs, summed) > 0,
    );
  }
}

/** Who reads a passage again for a search, and as whom the reading lands. */
interface Rereader {
  readonly writer: SecondWriter;
  readonly as: OperationContext;
}

/** One blind reread of a passage for its search, when wanted given what the other readings wrote;
 * its reading lands as testimony and the other readings answer it. */
async function rereadFor(
  run: SearchRun,
  builder: Builder,
  index: number,
  who: Rereader,
  file: string,
  wanted: (texts: ReadonlyMap<string, string>) => boolean,
): Promise<void> {
  const { here, world } = run;
  const watched = run.watched.map((w) => w.predicate);
  const summed = new Set(watched);
  const passage = run.passages[index] as Passage;
  const declare = { moduleName: builder.moduleName, entry: builder.declare };
  const drafts = { admitDrafts, citeDrafts };
  const readers = (await run.readingsOf(index)).filter((each) => each.file !== file);
  const texts = new Map(
    await Promise.all(readers.map(async (each) => [each.file, (await textOf(join(here, each.file))) ?? ""] as const)),
  );
  const disputing = async (each: PassageReading, text: string): Promise<void> => {
    const over = new Set(each.over.filter((name) => summed.has(name)));
    // What it wrote alike another reading is that reading's record, disputed already.
    if (over.size > 0 && beyond(text, [...texts.values()].join("\n"), over) > 0) {
      await planAndApply(
        await openWorkspace(each.as),
        each.as,
        declare,
        { world, sources: [each.file], restate: true, over: [...over], of: [file], testifies: "disputes" },
        undefined,
        drafts,
      );
    }
  };
  const save = async (answered: readonly string[]): Promise<void> => {
    run.tally.searched = { ...run.tally.searched, [file]: answered };
    await run.saveTally();
  };
  const had = await textOf(join(here, file));
  if (had !== null) {
    // A reading of the passage landing after the reread answers it too.
    const answered = run.tally.searched?.[file] ?? [];
    for (const each of readers.filter((r) => !answered.includes(r.file))) {
      await disputing(each, had);
      await save([...(run.tally.searched?.[file] ?? []), each.file]);
    }
    return;
  }
  const earlier = [...texts.values()].join("\n");
  if (!wanted(texts)) {
    return;
  }
  const blind = secondBrief(
    {
      world,
      source: run.source,
      passage,
      file,
      guide: run.guide,
      conventions: run.conventions,
      earlier: "",
      watched: run.watched,
      focus: false,
    },
    watched,
  );
  const theirs = fencedCanon(await replyOf(run.readings, who.writer.command, blind));
  if (theirs.trim() === "") {
    return;
  }
  await writeFile(join(here, file), theirs);
  const others = readers.map((each) => each.file);
  const problems = (
    (
      await answerReader(await run.opened(), builder.moduleName, builder.build, {
        world,
        sources: [file],
        restate: true,
        over: watched,
        of: others,
        checks: UNREAD_ONLY,
      })
    ).data as SecondBuild
  ).problems;
  if (problems.length > 0) {
    await rm(join(here, file));
    return;
  }
  // A reread that, like the readings before it, states nothing has nothing to testify.
  if (sumCount(theirs, summed) === 0 && sumCount(earlier, summed) === 0) {
    await save(readers.map((each) => each.file));
    return;
  }
  await planAndApply(
    await openWorkspace(who.as),
    who.as,
    declare,
    { world, sources: [file], restate: true, over: watched, of: others },
    beyond(theirs, earlier, summed) > 0 ? [passageCitation(run.source, passage)] : undefined,
    drafts,
  );
  for (const each of readers) {
    await disputing(each, theirs);
  }
  await save(readers.map((each) => each.file));
}

/** What a search has given the passages landed so far, and what it wrote that is not kept. */
async function searchSummary(
  run: SearchRun,
  hits: readonly Hit[],
  unplaced: readonly Dropped[],
  landed: ReadonlySet<string>,
): Promise<{ readonly read: Searched; readonly findings: Finding[] }> {
  const summed = new Set(run.watched.map((w) => w.predicate));
  const dropped = [...unplaced];
  let kept = 0;
  let only = 0;
  let confirmed = 0;
  let reread = 0;
  let passages = 0;
  for (const passage of run.passages) {
    if (!landed.has(run.files[passage.index] as string)) {
      continue;
    }
    const found = await passageHits(run, hits, passage.index);
    dropped.push(...found.dropped);
    kept += found.kept.length;
    passages += found.kept.length === 0 ? 0 : 1;
    if (found.kept.length > 0) {
      const rereads = [searchRereadFile(run, passage.index)];
      const rereadAt = rereads[0] as string;
      if (run.rereaders[1] !== undefined) {
        rereads.push(readingFile(run.files[passage.index] as string, run.rereaders[1].writer.model));
      }
      const readers = await run.readingsOf(passage.index);
      const text = async (each: PassageReading) => (await textOf(join(run.here, each.file))) ?? "";
      const hit = searchCanon(run.world, found.kept);
      const before = beyond(
        hit,
        (await Promise.all(readers.filter((r) => !rereads.includes(r.file)).map(text))).join("\n"),
        summed,
      );
      only += before;
      reread += (await textOf(join(run.here, rereadAt))) === null ? 0 : 1;
      confirmed += before - beyond(hit, (await Promise.all(readers.map(text))).join("\n"), summed);
    }
  }
  const outside = hits.filter((hit) => !run.passages.some((p) => p.from <= hit.from && hit.from <= p.to));
  dropped.push(...outside.map((hit) => ({ words: hit.statement, why: `the text has no line ${hit.from}` })));
  return {
    read: {
      model: run.searcher.model,
      cited: hits.length + unplaced.length,
      kept,
      waiting: hits.filter((hit) =>
        run.passages.some((p) => p.from <= hit.from && hit.from <= p.to && !landed.has(run.files[p.index] as string)),
      ).length,
      dropped: dropped.length,
      passages,
      only,
      confirmed,
      reread,
    },
    findings: dropped.map((each) => droppedHit(run.searcher.model, each)),
  };
}

/** A search is its own reading, a writer apart from the passage reading its model made. */
function searchSession(session: AttestingSession): AttestingSession {
  return { ...session, id: session.id + " search" };
}

/** A search statement not kept, as a finding naming why. */
function droppedHit(model: string, dropped: Dropped): Finding {
  return {
    file: null,
    line: 0,
    reason: "unread",
    check: "search",
    blocks: false,
    says: `${model}'s search wrote a statement that is not kept: ${dropped.why}`,
    words: dropped.words,
    nearest: null,
    restsOn: [],
  };
}

/** How many statements on the sums a file writes, a statement written twice counted twice. */
function sumCount(text: string, sums: ReadonlySet<string>): number {
  return [...sumLines(text, sums).values()].reduce((total, lines) => total + lines.length, 0);
}

/** Whether two readings write some statement on a sum a different number of times. */
function disagree(first: string, second: string, sums: ReadonlySet<string>): boolean {
  const [a, b] = [sumLines(first, sums), sumLines(second, sums)];
  return [...new Set([...a.keys(), ...b.keys()])].some((key) => a.get(key)?.length !== b.get(key)?.length);
}

/** A second reading with a line that is not canon is no witness: a reply that talks, or calls a
 * tool it has not got, would dispute every line it failed to write. */
function unusedReading(
  file: string,
  model: string,
  problems: SecondBuild["problems"],
): { readonly read: Second; readonly findings: readonly Finding[] } {
  return {
    read: { model, alike: 0, firstOnly: 0, secondOnly: problems.length, unsettled: 0 },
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

/** How many scenes each broken bound has read again a round, nearest before the break first. */
const SUSPECTS = 8;

/** Where a recheck's readings of a passage's scenes are kept, named for the first of them. */
function recheckFile(file: string, mark: string): string {
  return file.replace(/\.canon$/, ".at-" + mark.replace(/[^\w.-]+/g, "-") + ".canon");
}

/** Each bound law's first break, as how far its subject's sum went past it. */
function shortfallsOf(built: BuildData, rows: readonly Record<string, unknown>[]): Shortfall[] {
  const laws = new Map(
    rows
      .filter((row) => row["kind"] === "law" && row["retired"] === null)
      .map((row) => [row["name"] as string, row] as const),
  );
  return (built.findings["laws"]?.data.rows ?? []).flatMap((row): Shortfall[] => {
    const [name, subject, moment, value] = row.values ?? [];
    const law = laws.get(name ?? "");
    if (row.code !== "law-bound" || law === undefined || subject === undefined || moment === undefined) {
      return [];
    }
    const terms = JSON.parse((law["terms"] as string | null) ?? "{}") as { least?: string; most?: string };
    const n = Number(value);
    const under = terms.least !== undefined && n < Number(terms.least);
    return [
      {
        subject,
        predicate: law["predicate"] as string,
        moment,
        by: under ? Number(terms.least) - n : n - Number(terms.most),
        under,
      },
    ];
  });
}
