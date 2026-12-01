import { lstat, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  attestOwn,
  type OperationContext,
  type OperationDescriptor,
  OperationError,
  observationOffFromEnvironment,
  openWorkspace,
  privateHolding,
  privatePathsAt,
  putCitedReadings,
  repositoryOf,
  SALT_INPUT_SCHEMA,
  saltAsked,
  spelledPath,
  unadmittedBecause,
  type Workspace,
} from "@musai/api-core";
import { needId } from "@musai/modules";
import {
  type ClaimRecord,
  CURRENT_SCHEMA_VERSIONS,
  canonicalBytes,
  DEFAULT_RUN_DEADLINE_SECONDS,
  exitCodeForLabel,
  minimalReads,
  type PerformedRunRecord,
  READS_ANNOTATION,
  REPOSITORY_CONDITION,
  REVERTED_ANNOTATION,
  type RecordId,
  type Reverted,
  type RunRecipe,
  type RunRecord,
  readCovers,
  readPathProblem,
  readsOf,
  readsText,
  renderedTextOf,
  revertedText,
  slotFor,
  standingIn,
  TREE_SUBSTRATE_URI,
  versionString,
} from "@musai/records";
import {
  authorisedBinary,
  BinaryNotFoundError,
  boundContext,
  CALLER_TREE_NAME,
  commandLine,
  enforceReads,
  imagesMovedSince,
  imageVariableOf,
  inputSubject,
  isToolName,
  type LeftOut,
  leftOutOf,
  localTags,
  type MovedImage,
  measuredObjects,
  namesTree,
  performRecipe,
  printable,
  probeSubstrate,
  RUNNER_PERFORMER,
  readMachineTools,
  readsWithoutFiles,
  resolveBinaries,
  type SpawnResult,
  seatbeltHere,
  subjectText,
  TOOLS_CONFIG_KEY,
  type TraceMode,
  traceModeOf,
  workspaceToolsFromConfig,
} from "@musai/run";
import { editedConfig, type GitContext, gitDiffTreePaths, gitLsTree, gitRevParse } from "@musai/store";
import { isReadClaim, readSourcesOf } from "../cite.js";
import { labelledClaim, measureTreeNow, treeMovement } from "../claim.js";
import { CHECK_CLAIM_TYPE, checkSpelling, FAMILY_CONDITION, shortIdOf, TARGET_CONDITION } from "../claim-ref.js";
import { DECLARATIVE_RULE, MUSAI_CORE } from "../core.js";
import {
  CONTROL_ANSWER_SCHEMA,
  CONTROL_CONDITION,
  type ControlAnswer,
  familyHeading,
  memberControl,
} from "../family.js";
import { missedProgramsDetail, missingProgramOf, programHere } from "../missing-program.js";
import {
  filledScript,
  gitRefWords,
  imageRuns,
  imagesBuilt,
  maskedPipe,
  programsInScript,
  scriptOf,
  unfilledIn,
} from "../named-programs.js";
import { type Observation, observeCheck, observerFor, type Watched, type Watcher, watchedFrom } from "../observed.js";
import { CHECK_RUN_OPERATION, CLAIM_STATUS_OPERATION } from "../operation-ids.js";
import { refusePrivateReads } from "../private-paths.js";
import { readingsCited } from "../readings.js";
import { refuseRetiringAnothers } from "../retiring.js";
import { markOf } from "../text.js";

export interface CheckRunInput {
  readonly statement: string;
  readonly command?: readonly string[];
  /** An installed rule that judges the claim in place of a command. */
  readonly rule?: string;
  /** What the rule reads as its condition's value. */
  readonly parameters?: string;
  /** Programs the command reaches for by name beyond its own, such as the `sh` a script runs in. */
  readonly tool?: readonly string[];
  readonly salt?: boolean;
  /** Lets a sentence already checked be judged by another command or rule from now on. */
  readonly replace?: boolean;
  /** What the command reads beyond the tree, each `<kind>:<what>`, read as the run is. */
  readonly input?: readonly string[];
  /** The files and directories in the tree the command reads; the claim stands on those alone. */
  readonly reads?: readonly string[];
  /** Watches the run again to learn what it reads and runs, where the claim already stands. */
  readonly watch?: boolean;
  /** Seconds the command may run before it is ended and the claim reads undecided. */
  readonly timeout?: number;
  /** The exit codes that decide the sentence does not hold, where 1 alone does not. */
  readonly failsWith?: readonly number[];
  /** The sentence denies what the command shows: it holds where the command exits 1, fails on 0. */
  readonly denies?: boolean;
  /** Values `{target}` stands for in the command and inputs: one claim each, one family. */
  readonly targets?: readonly string[];
  /** A target the command runs on beside each, whose answer shows it can answer otherwise. */
  readonly control?: string;
  /** What the command must answer on the control: `fails` (no) unless named. */
  readonly controlExpects?: "holds" | "fails";
  /** Paths held as at `base` in a control run beside the check, which must then answer no: the
   * claim holds only where the change to them is what makes the command pass. */
  readonly without?: readonly string[];
  /** The commit `without` holds its paths as at: HEAD unless named. */
  readonly base?: string;
  /** The value the command's last printed line reads where the sentence holds: a decimal, or text
   * compared exactly. */
  readonly expect?: string;
  /** How far the value may lie from `expect`: a decimal, or a decimal followed by %. */
  readonly within?: string;
}

/** How many targets one call checks: each is a claim and a run, in turn. */
const MAX_TARGETS = 50;

/** The placeholder a family's command and inputs name each target by. */
const TARGET = "{target}";

/** The control a family's member runs beside its own run, and the answer it must give. */
interface Control {
  readonly target: string;
  readonly command: readonly string[];
  readonly inputs: readonly string[];
  readonly expects: "holds" | "fails";
  readonly reverted?: Reverted;
}

/** A family's member: the sentence it shares, its target, and the control run beside it. */
interface Member {
  readonly family: string;
  readonly target: string;
  readonly control?: Control;
}

/** How a check's command answers: its deadline and the exits that decide no, each absent where
 * the convention holds (the kernel's deadline, and 1). */
interface Answer {
  readonly deadlineSeconds?: number;
  readonly failsWith?: readonly number[];
  /** Set where the sentence denies what the command shows, so exit 1 holds it and 0 fails it. */
  readonly denies?: true;
  /** The value the last printed line reads, where the command answers by one and not its exit. */
  readonly value?: { readonly expect: string; readonly within?: string };
}

/** What judges a check: a command the core's interpreter runs, or an installed rule. */
type Judge =
  | {
      readonly command: readonly string[];
      readonly tool: readonly string[];
      readonly inputs: readonly string[];
      /** The names a run is handed from the workspace's bindings, never recorded by value. */
      readonly secrets?: readonly string[];
      readonly reads: readonly string[] | undefined;
      readonly answer: Answer;
      readonly member?: Member;
      readonly control?: Control;
    }
  | { readonly rule: string; readonly parameters: string };

export interface CheckRunOutput {
  readonly label: "holds" | "fails" | "open";
  readonly reason: string | null;
  readonly statement: string;
  /** These three are absent from a family's output, whose members each name their own. */
  readonly slot: string;
  readonly claim: string;
  /** The slot's first hex digits, which `status` and `why` take. */
  readonly short: string;
  /** Each program the claim's recipe declares, with the path it resolved to on this machine. */
  readonly tools: readonly ToolFound[];
  /** The programs this check named to the workspace's tools, where no run was watched. */
  readonly toolsAdded: readonly string[];
  /** A program the failing run seems to have missed, and the paths the run moved in its tree. */
  readonly hint: string | null;
  /** Why an open check decided nothing, where its rule said. */
  readonly detail?: string;
  /** The readings the deciding run's read-set cites, each value as RFC 8785 text, where the check
   * named an input. */
  readonly readings?: readonly { readonly subject: string; readonly value: string }[];
  /** What a tree with no commit left out of what it measured, and why. */
  readonly leftOut?: readonly LeftOut[];
  /** How many files the claim stands on: an edit to one leaves it stale, and a folder's script
   * carries them all. */
  readonly files?: number;
  /** The paths the claim stands on, where the check named them; absent, the whole tree. */
  readonly reads?: readonly string[];
  /** The named reads a watched run of the command never touched, which stale it for nothing. */
  readonly unusedReads?: readonly string[];
  /** The paths outside the named reads a run held to them by sandbox-exec was denied. */
  readonly missedReads?: readonly string[];
  /** How what the claim reads and runs was found where the check named no reads: by watching a
   * run, or why nothing could watch one. */
  readonly observed?: ObservedShown;
  /** The exit code of the run that decided it or could not, `null` where no run answered. */
  readonly exitCode: number | null;
  /** The programs this check found without being named them: read from the command and the
   * script it hands a shell, and those a traced run looked for, which it then ran again handed. */
  readonly found?: {
    readonly read: readonly string[];
    readonly from?: string;
    readonly sought?: readonly string[];
    readonly again?: { readonly programs: readonly string[]; readonly runs: number };
  };
  /** Each image the command runs by a tag no named input reads: the input the check added for it,
   * or what keeps the text from naming its tag. */
  readonly images?: readonly ImageNamed[];
  /** Each ref the command hands `git` that no input named, read so its move stales the claim. */
  readonly refs?: readonly RefNamed[];
  /** The variables the run was handed each image input in, pinned to what was read. */
  readonly handed?: readonly string[];
  /** A family member's target. */
  readonly target?: string;
  readonly control?: ControlAnswer;
  /** What the command's last printed line read, beside the value the claim expects of it. */
  readonly value?: { readonly read: string | null; readonly expect: string; readonly within?: string };
  /** A family's claims, one per target, in the order the targets were named. */
  readonly members?: readonly CheckRunOutput[];
}

export interface ToolFound {
  readonly name: string;
  readonly path: string;
}

/** What watching a run found beyond the reads and tools, or why nothing watched. */
export type ObservedShown =
  | {
      readonly by: Watcher;
      /** Directories it listed and then visited entry by entry, so it reads them whole. */
      readonly walked: readonly string[];
      /** Directories it listed and read only some of, whose other entries the claim omits. */
      readonly passedOver: readonly string[];
      /** Files it read here that the tree does not carry, so the claim stands as unwatched. */
      readonly untracked?: { readonly files: number; readonly under: readonly string[] };
      /** Set where the watched run did not hold, so it proposed no reads. */
      readonly failed?: true;
      /** Set where the run holding only the proposed reads did not hold, so the claim stands as
       * unwatched; the reads it was proposed. */
      readonly unproved?: readonly string[];
      /** Set where the command ran within reach of its tracer, so it could have forged it. */
      readonly unguarded?: true;
      /** Files a run in place denied all else was denied, which the watch's log lost, so the claim
       * stands as unwatched. */
      readonly lost?: readonly string[];
    }
  | { readonly unavailable: string };

/** How many moved paths a hint names before it counts the rest. */
const NAMED_PATHS = 5;

/** How many left-out files a check names before it counts the rest. */
const NAMED_LEFT_OUT = 20;

const LEFT_OUT_WHY: Readonly<Record<LeftOut["why"], string>> = {
  "secret-shaped": "named like a secret",
  "link-leaves-folder": "a symlink to a path outside the folder",
  workspace: "a musai workspace",
};

/** Says what the tree left out, which a run here may still read and a receiver never gets. */
export function leftOutLines(leftOut: readonly LeftOut[]): string[] {
  if (leftOut.length === 0) {
    return [];
  }
  const named = leftOut.slice(0, NAMED_LEFT_OUT).map(({ path, why }) => `  ${printable(path)} (${LEFT_OUT_WHY[why]})`);
  const rest = leftOut.length > NAMED_LEFT_OUT ? [`  and ${leftOut.length - NAMED_LEFT_OUT} more`] : [];
  return [
    `left out of the measured tree, so no script carries them and whoever runs one runs without them; a run here can still read them, so a check that needs one holds here and fails there:`,
    ...named,
    ...rest,
  ];
}

/** How many paths a check names before it counts the rest. */
const NAMED_READS = 20;

function namedPaths(paths: readonly string[]): string {
  const rest = paths.length > NAMED_READS ? ` and ${paths.length - NAMED_READS} more` : "";
  const named = paths.slice(0, NAMED_READS).map((path) => (path === "." ? "the top folder" : printable(path)));
  return `${named.join(", ")}${rest}`;
}

function renderFamilyText(output: CheckRunOutput): string {
  const members = output.members ?? [];
  const added =
    output.toolsAdded.length === 0 ? [] : [`added ${output.toolsAdded.join(", ")} to the workspace's tools`];
  return [
    ...added,
    `${familyHeading(
      output.statement,
      members.map(({ target }) => target!),
    )}, over ${members.length} ${members.length === 1 ? "target" : "targets"}:`,
    ...members.flatMap((member) => {
      const reason = member.label === "open" && member.reason !== null ? ` — ${member.reason}` : "";
      const exit = member.exitCode === null ? "" : ` · exit ${member.exitCode}`;
      return [
        `${markOf(member.label)} ${member.label} on ${member.target} · ${member.short}${reason}${exit}`,
        ...readLines(member).map((line) => `  ${line}`),
        ...(member.control === undefined ? [] : [`  ${member.control.sentence}`]),
        ...(member.detail === undefined ? [] : member.detail.split("\n").map((line) => `  ${line}`)),
        ...(member.hint === null ? [] : member.hint.split("\n").map((line) => `  ${line}`)),
      ];
    }),
    ...(members[0]?.handed === undefined
      ? []
      : [
          `each run was handed ${members[0].handed.join(", ")}, holding its image pinned to the digest read: a command that runs "$${members[0].handed.at(-1)}" runs exactly what was read, while one that runs the tag runs whatever the tag names when it starts, and a tag that moves during the run leaves the target undecided`,
        ]),
    ...(members[0] === undefined ? [] : standingLines(members[0])),
    ...foundLines(members[0]?.found),
    ...toolLines(output.tools),
  ].join("\n");
}

function valueLine(value: NonNullable<CheckRunOutput["value"]>): string {
  const wanted = `${JSON.stringify(value.expect)}${value.within === undefined ? "" : ` within ${value.within}`}`;
  return value.read === null
    ? `its last line printed nothing, where the claim expects ${wanted}`
    : `its last line printed ${JSON.stringify(printable(value.read))}, where the claim expects ${wanted}`;
}

function renderCheckText(output: CheckRunOutput): string {
  if (output.members !== undefined) {
    return renderFamilyText(output);
  }
  const added =
    output.toolsAdded.length === 0 ? [] : [`added ${output.toolsAdded.join(", ")} to the workspace's tools`];
  const reason = output.label === "open" && output.reason !== null ? ` — ${output.reason}` : "";
  const exit = output.exitCode === null ? "" : ` · exit ${output.exitCode}`;
  const detail = output.detail === undefined ? [] : [output.detail];
  const hint = output.hint === null ? [] : [output.hint];
  const read = readLines(output).map((line) => `  ${line}`);
  const handed =
    output.handed === undefined
      ? []
      : [
          `the run was handed ${output.handed.join(", ")}, holding each image pinned to the digest read: a command that runs "$${output.handed.at(-1)}" runs exactly what was read, while one that runs the tag runs whatever the tag names when it starts, and a tag that moves during the run leaves the claim undecided`,
        ];
  return [
    ...added,
    `${markOf(output.label)} ${output.label} · ${output.short}${reason}${exit}`,
    ...(output.control === undefined ? [] : [output.control.sentence]),
    ...(output.value === undefined ? [] : [valueLine(output.value)]),
    ...detail,
    ...read,
    ...handed,
    ...hint,
    ...watchLines(output.observed),
    ...standingLines(output),
    ...foundLines(output.found),
    ...toolLines(output.tools),
    ...pinLines(output),
    ...leftOutLines(output.leftOut ?? []),
  ].join("\n");
}

/** Says what each input read, an image or a ref no one named among them with where it was found. */
function readLines(output: CheckRunOutput): string[] {
  const images = new Map(
    (output.images ?? []).flatMap(({ input, from }) => {
      const subject = input === undefined ? undefined : subjectOfImage(input);
      return subject === undefined ? [] : [[subject, from] as const];
    }),
  );
  const refs = new Map(
    (output.refs ?? []).map(({ input, from }) => [String(inputSubject(input, MUSAI_CORE.module)), from] as const),
  );
  return (output.readings ?? []).map(({ subject, value }) => {
    const image = images.get(subject);
    const ref = refs.get(subject);
    return image !== undefined
      ? `read ${subjectText(subject)} = ${value}, an input no one named: ${printable(image)} runs it by its tag, so the claim reads it, the run is handed it pinned, and a move of the tag leaves the claim stale and runs it again`
      : ref !== undefined
        ? `read ${subjectText(subject)} = ${value}, an input no one named: ${printable(ref)} hands it to git, so a move of the ref, a fetch or a merge leaving the tree as it was, leaves the claim stale and runs it again`
        : `read ${subjectText(subject)} = ${value}`;
  });
}

/** Says which programs the check found unnamed, and how. */
function foundLines(found: CheckRunOutput["found"]): string[] {
  if (found === undefined) {
    return [];
  }
  const read =
    found.read.length === 0
      ? []
      : [
          `found ${found.read.join(", ")} by reading ${found.from === undefined ? "the command" : printable(found.from)}, nothing run, and declared ${found.read.length === 1 ? "it" : "them"} on the claim`,
        ];
  const again =
    found.sought === undefined
      ? []
      : [
          `the run looked for ${found.sought.join(", ")}, which this machine holds and the claim did not declare, so it ran without ${found.sought.length === 1 ? "it" : "them"} and was not run again here; check again naming tool: ${JSON.stringify(found.sought)} (${found.sought.map((name) => `--tool ${name}`).join(" ")})`,
        ];
  const copied =
    found.again === undefined
      ? []
      : [
          `the run in the folder looked for ${found.again.programs.join(", ")}, which this machine holds and the claim did not declare, so it ran again ${found.again.runs === 1 ? "once" : `${found.again.runs} times`} handed ${found.again.programs.length === 1 ? "it" : "them"}, in a scratch copy holding what the folder's run read, never in the folder, then once more there as the claim's proving run; the folder saw one run`,
        ];
  return [...read, ...again, ...copied];
}

/** Says which programs the recipe declares and where each was found. */
function toolLines(tools: readonly ToolFound[]): string[] {
  if (tools.length === 0) {
    return [];
  }
  const named = tools.map(({ name, path }) => `${name} (${printable(path)})`).join(", ");
  return [
    `runs ${named}, each declared on the claim, so a run here is handed exactly these and whoever runs its script finds each by name on their own PATH`,
  ];
}

/** Says why a watch proposed no reads, or that nothing could watch; silent where it narrowed. */
function narrowingLines(observed: ObservedShown | undefined): string[] {
  if (observed === undefined) {
    return [];
  }
  if ("unavailable" in observed) {
    return [`nothing watched the run here (${observed.unavailable}), so what it reads was not observed`];
  }
  if (observed.failed === true) {
    return [
      `a run watched by ${observed.by} did not hold, so it proposed nothing, and the claim stands as an unwatched one`,
    ];
  }
  if (observed.untracked !== undefined) {
    const { files, under } = observed.untracked;
    return [
      `a run watched by ${observed.by} read ${files === 1 ? "1 file" : `${files} files`} here that the folder's tree does not carry, under ${namedPaths(under)}, so no copy of the tree could hold them and the claim stands on the whole folder, run in place; to travel with what it needs, name reads and an input for those files, such as --input lockfile:<path>`,
    ];
  }
  if (observed.lost !== undefined) {
    return [
      `a run watched by ${observed.by} held, and a run here denied every read outside what the watch reported was denied ${namedPaths(observed.lost)}, which the unified log lost; so the watch is incomplete and the claim stands on the whole folder, run in place, and naming reads pins it`,
    ];
  }
  if (observed.unproved !== undefined) {
    return [
      `a run watched by ${observed.by} held, and the run in a copy holding ${observed.unproved.length === 0 ? "none of its files" : `only ${namedPaths(observed.unproved)}`} did not${observed.passedOver.length === 0 ? "" : `: it listed ${namedPaths(observed.passedOver)} and opened only some of it`}, so it needs something no file read showed; the claim stands on the whole folder, run in place, and naming reads pins it`,
    ];
  }
  return [];
}

/** What a watch says of itself: why it proposed no reads, and that its trace was within the
 * command's reach where it was. */
function watchLines(observed: ObservedShown | undefined): string[] {
  const unguarded = observed !== undefined && "by" in observed && observed.unguarded === true;
  return [
    ...narrowingLines(observed),
    ...(unguarded
      ? [
          "this machine gives a watched command no process namespace of its own, so the command could reach strace's trace and forge what it read and ran; the proving run bounds a read left out, and naming reads and tools pins both",
        ]
      : []),
  ];
}

/** Says how to widen or pin what a watched run found. */
function pinLines(output: CheckRunOutput): string[] {
  return output.observed !== undefined && "by" in output.observed && output.reads !== undefined
    ? [
        "to widen it, check again naming reads (--reads <path>); to pin what it reads and runs, name reads and tool (--tool <program>) yourself",
      ]
    : [];
}

/** Says what the claim stands on and how that was found. */
function standingLines(output: CheckRunOutput): string[] {
  if (output.files === undefined) {
    return [];
  }
  const files = output.files === 1 ? "1 file" : `${output.files} files`;
  const observed = output.observed;
  if (output.reads === undefined) {
    return [
      `stands on all ${files} here: an edit to any of them leaves it stale, and a plain folder's script carries them all; name what the command reads with reads (--reads <path>, repeatable) to stand on those alone`,
    ];
  }
  if (output.reads.length === 0) {
    return [
      `stands on no file here, since a run watched by ${observed !== undefined && "by" in observed ? observed.by : "strace"} read none: no edit here leaves it stale`,
    ];
  }
  if (observed !== undefined && "by" in observed) {
    const walked =
      observed.walked.length === 0
        ? []
        : [
            `it listed ${namedPaths(observed.walked)} and visited or opened what it found there, so it reads each whole, and a file added there leaves it stale`,
          ];
    const passed =
      observed.passedOver.length === 0
        ? []
        : [
            `it also listed ${namedPaths(observed.passedOver)} and opened only some of what is there, so the rest is not part of the claim`,
          ];
    return [
      `stands on ${files}, which a run watched by ${observed.by} read: ${namedPaths(output.reads)}; only an edit to one leaves it stale, it ran again in a copy holding only them, as its script will, and the script carries nothing else`,
      ...walked,
      ...passed,
    ];
  }
  return [
    `stands on ${files} under ${namedPaths(output.reads)}, which it reads: only an edit there leaves it stale, the command ran in a copy holding nothing else, and its script carries nothing else`,
  ];
}

/** The caller's assertion of `claim`; a key the trust does not list asserts nothing, since its
 * word would count for nothing, and a caller with no channel speaks for no principal. */
export async function assertedHere(opened: Workspace, context: OperationContext, claim: RecordId): Promise<void> {
  try {
    await attestOwn(opened, context, claim, "asserted");
  } catch (error) {
    if (!(error instanceof OperationError && error.reason === "not-authorised")) {
      throw error;
    }
  }
}

export class SentenceClaimedError extends OperationError {
  readonly short: string;
  constructor(slot: string, detail: string) {
    const short = shortIdOf(slot);
    super({
      reason: "invalid-input",
      about: [short],
      detail,
      next: [{ operation: CLAIM_STATUS_OPERATION, input: { claim: short } }],
    });
    this.short = short;
    this.name = "SentenceClaimedError";
  }
}

function refused(detail: string, about: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [about], detail });
}

/** A run finds its programs on `PATH` by name, so a path is refused before anything is written. */
function refusePathNamed(command: readonly string[], tools: readonly string[]): void {
  const program = command[0]!;
  if (!isToolName(program)) {
    throw refused(
      `refusing to check: ${program} is a path, and a check runs programs by name; run a script through its interpreter, as check "<sentence>" -- sh ${program}`,
      program,
    );
  }
  const pathNamed = tools.find((tool) => !isToolName(tool));
  if (pathNamed !== undefined) {
    throw refused(`refusing to check: the tool ${pathNamed} is a path, and a tool is a program's name`, pathNamed);
  }
}

/** A shell exits as its pipeline's last command does, so `false | tail` would read as holding;
 * a value the claim expects is judged by what is printed, which the pipe is there to shape. */
function refuseMaskedExit(command: readonly string[], expect: string | undefined): void {
  const script = scriptOf(command);
  const piped = expect === undefined && script !== undefined && "text" in script ? maskedPipe(script.text) : undefined;
  if (piped !== undefined) {
    throw refused(
      `refusing to check: ${command[0]} exits as the last command of its pipeline, ${JSON.stringify(piped.last)}, does, so ${JSON.stringify(piped.first)} failing would read as holding; check ${JSON.stringify(piped.first)} without the pipe, begin the script with set -o pipefail, or name the value its last line prints with --expect`,
      script !== undefined && "text" in script ? script.text : command.join(" "),
    );
  }
}

const SECRET_INPUT = "secret:";

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function judgeOf(input: CheckRunInput): Judge {
  const { command, rule, parameters, tool = [], reads, timeout, failsWith, expect, within, denies } = input;
  const named = input.input ?? [];
  const inputs = named.filter((spec) => !spec.startsWith(SECRET_INPUT));
  const secrets = named.flatMap((spec) => (spec.startsWith(SECRET_INPUT) ? [spec.slice(SECRET_INPUT.length)] : []));
  for (const name of secrets) {
    if (!VARIABLE_NAME.test(name)) {
      throw refused(`refusing to check: ${SECRET_INPUT}${name} names no environment variable`, name);
    }
  }
  if (command !== undefined && rule !== undefined) {
    throw refused("refusing to check: name a command after -- or a rule with --rule, not both", rule);
  }
  if (rule !== undefined) {
    if (
      tool.length > 0 ||
      named.length > 0 ||
      (reads ?? []).length > 0 ||
      timeout !== undefined ||
      (failsWith ?? []).length > 0 ||
      expect !== undefined ||
      within !== undefined ||
      denies === true
    ) {
      throw refused(
        `refusing to check: --tool, --input, --reads, --timeout, --fails-with, --denies, --expect and --within say how a command runs and answers, and ${rule} asks for its own runs`,
        rule,
      );
    }
    return { rule, parameters: parameters ?? "" };
  }
  if (command === undefined) {
    throw refused(
      `refusing to check: name the command that settles it, as ${checkSpelling(DECLARATIVE_RULE)}, or a rule with --rule`,
      input.statement,
    );
  }
  if (parameters !== undefined) {
    throw refused("refusing to check: --parameters are a rule's, and a command carries its own", parameters);
  }
  refusePathNamed(command, tool);
  refuseMaskedExit(command, expect);
  for (const spec of inputs) {
    try {
      inputSubject(spec, MUSAI_CORE.module);
    } catch (error) {
      throw refused((error as Error).message, spec);
    }
  }
  const byVariable = new Map<string, string>();
  for (const spec of new Set(inputs)) {
    const variable = imageVariableOf(spec, MUSAI_CORE.module);
    const other = variable === undefined ? undefined : byVariable.get(variable);
    if (other !== undefined && imageInputName(other) !== imageInputName(spec)) {
      throw refused(
        `refusing to check: the image inputs ${other} and ${spec} would both be handed in ${variable}, since the variable is named by an image's last path part, and the run could read only one; check with one of them, or name the images apart`,
        spec,
      );
    }
    if (variable !== undefined) {
      byVariable.set(variable, spec);
    }
  }
  return {
    command,
    tool,
    inputs: [...new Set(inputs)],
    ...(secrets.length === 0 ? {} : { secrets: [...new Set(secrets)].sort() }),
    reads: reads === undefined ? undefined : readPaths(reads),
    answer: answerOf(timeout, failsWith, expect, within, denies === true),
  };
}

const DECIMAL_TEXT = /^-?\d+(?:\.\d+)?$/;

/** The last line of a run's output holding anything, trimmed, as the interpreter reads a value. */
function lastPrintedLine(output: string | null): string | null {
  const lines = (output ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.at(-1) ?? null;
}

/** The value a check expects its command to print, refused where it could never be compared. */
function expectedValue(expect: string | undefined, within: string | undefined): Answer["value"] {
  if (expect === undefined) {
    if (within !== undefined) {
      throw refused(
        "refusing to check: --within says how far the printed value may lie from --expect; name it",
        within,
      );
    }
    return undefined;
  }
  if (within === undefined) {
    return { expect };
  }
  if (!DECIMAL_TEXT.test(expect)) {
    throw refused(
      `refusing to check: --expect ${JSON.stringify(expect)} is no decimal, as 120 or 0.25, so nothing lies within ${within} of it`,
      expect,
    );
  }
  const amount = within.endsWith("%") ? within.slice(0, -1) : within;
  if (!DECIMAL_TEXT.test(amount) || amount.startsWith("-")) {
    throw refused(
      `refusing to check: --within ${JSON.stringify(within)} is no tolerance: a decimal, as 0.5, or a share of the value, as 10%`,
      within,
    );
  }
  return { expect, within };
}

function answerOf(
  timeout: number | undefined,
  failsWith: readonly number[] | undefined,
  expect?: string,
  within?: string,
  denies = false,
): Answer {
  if (denies && (expect !== undefined || (failsWith ?? []).length > 0)) {
    throw refused(
      "refusing to check: a denying sentence holds where the command exits 1 and fails where it exits 0, so --expect and --fails-with have nothing to name",
      expect ?? String(failsWith![0]),
    );
  }
  if (failsWith?.includes(0) === true) {
    throw refused("refusing to check: --fails-with names 0, the exit that says the sentence holds", "0");
  }
  const value = expectedValue(expect, within);
  if (value !== undefined && (failsWith ?? []).length > 0) {
    throw refused(
      "refusing to check: a check expecting a value reads it from the command's last printed line, and any exit but 0 decides nothing, so --fails-with has nothing to name",
      value.expect,
    );
  }
  const codes =
    failsWith === undefined || failsWith.length === 0 ? undefined : [...new Set(failsWith)].sort((a, b) => a - b);
  return {
    ...(timeout === undefined ? {} : { deadlineSeconds: timeout }),
    ...(codes === undefined || (codes.length === 1 && codes[0] === 1) ? {} : { failsWith: codes }),
    ...(denies ? { denies: true as const } : {}),
    ...(value === undefined ? {} : { value }),
  };
}

/** Each path in its one spelling, refusing one that leaves the tree; `.` names the whole tree. */
function readPaths(reads: readonly string[]): string[] | undefined {
  const spelled = reads.map((path) => {
    const spelling = spelledPath(path);
    if ("problem" in spelling) {
      throw refused(`refusing to check: the read path ${JSON.stringify(path)} ${spelling.problem}`, path);
    }
    return spelling.spelled;
  });
  return spelled.length === 0 || spelled.includes(".") ? undefined : minimalReads(spelled);
}

const LEFT_OUT_BECAUSE: Readonly<Record<string, string>> = {
  "secret-shaped": "is named like a secret, so the measure leaves it out",
  "link-leaves-folder": "is a link leading out of the folder, so the measure leaves it out",
  workspace: "is a musai workspace, which no claim's tree holds",
};

/** Refuses a read naming nothing, one under which the measured tree holds no file, and one
 * holding a link the run's copy of the read paths would follow out, naming each. */
/** Refuses a tree holding a workspace other than the one in force: the measure leaves it out, so
 * a command reading inside it would hold here on a file no script of the claim carries. */
async function refuseHousedWorkspaces(opened: Workspace, top: string, reads: readonly string[] | undefined) {
  const housed = (
    await leftOutOf({ directory: top, objects: measuredObjects(opened.localDir) }, [dirname(opened.localDir)], reads)
  ).filter(({ why }) => why === "workspace");
  if (housed.length > 0) {
    const named = housed.map(({ path }) => printable(path)).join(", ");
    throw refused(
      `refusing to check: ${printable(top)} holds the musai workspace ${named}, which no claim's tree carries, so a command reading inside it would hold here and differ at a receiver; name the files the command reads with --reads, leaving it out, or move it out of ${printable(top)}`,
      housed[0]!.path,
    );
  }
}

async function refuseUnreadReads(opened: Workspace, top: string, reads: readonly string[] | undefined): Promise<void> {
  for (const path of reads ?? []) {
    if ((await lstat(join(top, path)).catch(() => null)) === null) {
      throw refused(
        `refusing to check: --reads names ${path}, and ${top} holds no such file or directory; name paths relative to where the check stands`,
        path,
      );
    }
  }
  if (reads === undefined) {
    return;
  }
  const { empty, links } = await readsWithoutFiles(
    { directory: top, objects: measuredObjects(opened.localDir) },
    [dirname(opened.localDir)],
    reads,
  );
  const first = empty[0];
  if (first !== undefined) {
    const why =
      first.why === null
        ? "holds no file the claim's tree would carry: it is empty, or ignored"
        : LEFT_OUT_BECAUSE[first.why];
    throw refused(
      `refusing to check: --reads names ${first.path}, which ${why}, so the claim would stand on nothing there; name the files the command reads`,
      first.path,
    );
  }
  if (links.length > 0) {
    throw refused(
      `refusing to check: --reads names ${links.map(({ link, why }) => `the link ${link}, which ${why}`).join("; ")}, and the run's copy of the read paths would follow it out of them; name the link's target instead`,
      links[0]!.link,
    );
  }
}

/** Refuses a rule that is not installed, is another kind of contribution, or is the interpreter. */
async function assertInstalledRule(opened: Workspace, rule: string): Promise<void> {
  const contribution = opened.index.contributionById(rule);
  if (contribution === undefined) {
    const rules = opened.index
      .contributionsOf("rule")
      .map((row) => row.entry.id)
      .filter((id) => id !== DECLARATIVE_RULE)
      .sort();
    const unadmitted = opened.index.unadmittedDeclaring(rule);
    const first = unadmitted[0];
    const shipped = (await opened.core?.shipped?.()) ?? [];
    throw new OperationError({
      reason: "no-such-record",
      about: [rule, ...unadmitted.map(({ name }) => name)],
      detail:
        first === undefined
          ? `no installed module contributes ${rule}; the rules installed here: ${rules.join(", ") || "none"}`
          : `no installed module contributes ${rule}: ${first.name} declares it and does not count here, since ${await unadmittedBecause(opened, first.id, shipped)}`,
    });
  }
  if (contribution.entry.kind !== "rule") {
    throw refused(`refusing to check by ${rule}: it is a ${contribution.entry.kind} contribution, not a rule`, rule);
  }
  if (rule === DECLARATIVE_RULE) {
    throw refused(`refusing to check by ${rule}: it runs a command, named as ${checkSpelling(rule)}`, rule);
  }
}

/** Each program the recipe declares, found on this machine's PATH, refusing in one refusal every
 * one that is not, and every program of the toolset, which a run is handed too. */
async function declaredPrograms(programs: readonly string[], handed: readonly string[]): Promise<ToolFound[]> {
  const found: ToolFound[] = [];
  const absent: string[] = [];
  for (const name of new Set([...programs, ...handed])) {
    try {
      const [binary] = await resolveBinaries([name]);
      if (programs.includes(name)) {
        found.push({ name, path: join(binary!.directory, name) });
      }
    } catch (error) {
      if (!(error instanceof BinaryNotFoundError)) {
        throw error;
      }
      absent.push(name);
    }
  }
  if (absent.length > 0) {
    throw absentPrograms(absent);
  }
  return found;
}

function absentPrograms(absent: readonly string[]): OperationError {
  const them = absent.length === 1 ? "it" : "them";
  return new OperationError({
    reason: "tool-unavailable",
    about: [...absent],
    detail: `refusing to check: the command runs ${absent.join(", ")}, and no directory on this machine's PATH holds ${them}; install ${them}, or put ${them} on the PATH musai runs with, and check again`,
  });
}

/** The git context the workspace measures the checkout at `top` under, its objects kept outside. */
export async function checkoutGit(opened: Workspace, top: string): Promise<GitContext> {
  return boundContext({ directory: top, objects: measuredObjects(opened.localDir) });
}

/** The paths the tree moved by while the run ran, which leave its claim stale at once. */
async function movedDuringRun(opened: Workspace, top: string, run: PerformedRunRecord): Promise<string | null> {
  const movement = await treeMovement(opened, [run], measureTreeNow);
  if (movement?.recorded === undefined || movement.measured === undefined) {
    return null;
  }
  const paths = await gitDiffTreePaths(await checkoutGit(opened, top), movement.recorded, movement.measured);
  const named = paths.slice(0, NAMED_PATHS).map(printable).join(", ");
  const rest = paths.length > NAMED_PATHS ? ` and ${paths.length - NAMED_PATHS} more` : "";
  const them = paths.length === 1 ? "it" : "them";
  return `the tree moved while the command ran, so the claim reads stale from now on: ${named}${rest}; ignore ${them} in git, or have the command write ${them} outside the tree`;
}

/** How many files the tree a run stood on holds, or `undefined` for a run on none. */
async function filesStoodOn(opened: Workspace, top: string, run: PerformedRunRecord): Promise<number | undefined> {
  const at = run.recipe.substrates.findIndex(namesTree);
  const tree = at === -1 ? undefined : run.observation.resolved[at]?.digest?.gitTree;
  if (tree === undefined) {
    return undefined;
  }
  const entries = await gitLsTree(await checkoutGit(opened, top), tree);
  return entries.filter(({ type }) => type === "blob").length;
}

/** How many paths a failing narrowed run's output names that the tree holds unread. */
const NAMED_UNREAD = 5;

/** The paths a failing run's output names that the tree at `top` holds and its reads leave out,
 * which the copy it ran in lacked; spelled relative, or under the copy's scratch path. */
async function unreadNamed(top: string, reads: readonly string[], output: string): Promise<string | null> {
  const words = new Set(
    (output.match(/[\w@%+=:,.~/-]+/g) ?? []).map((word) =>
      word
        .replace(/^.*\/musai-run-[^/]+\/reads\//, "")
        .replace(/^\.\//, "")
        .replace(/[.,:]+$/, ""),
    ),
  );
  const unread: string[] = [];
  for (const word of words) {
    if (unread.length === NAMED_UNREAD) {
      break;
    }
    if (readPathProblem(word) !== null || readCovers(reads, word)) {
      continue;
    }
    if ((await lstat(join(top, word)).catch(() => null)) !== null) {
      unread.push(word);
    }
  }
  if (unread.length === 0) {
    return null;
  }
  return `the command ran in a copy holding only ${reads.join(", ")}, and its output names ${unread.join(", ")}, which ${unread.length === 1 ? "is" : "are"} here and not among them; a receiver would fail the same way, so add ${unread.length === 1 ? "it" : "them"} with --reads and check again`;
}

/** A command judge taking the reads and programs a watched run found, refused where a run that
 * did not hold missed a program or one read a private path. */
function watchedJudge(asked: CommandJudge, watched: Watched, privatePaths: readonly string[]): CommandJudge {
  if (!watched.held && watched.absent.length > 0) {
    throw absentPrograms(watched.absent);
  }
  for (const path of watched.reads ?? []) {
    const rule = privatePaths.find((held) => readCovers([path], held)) ?? privateHolding(privatePaths, path);
    if (rule !== undefined) {
      throw new OperationError({
        reason: "invalid-input",
        about: [path, rule],
        detail: `refusing to check: a run watched by ${watched.by} read ${path}, and ${rule} is private here, never read into a claim or carried in a script; change the command so it reads nothing there, or have a person take ${rule} off the private paths`,
      });
    }
  }
  return {
    ...asked,
    reads: watched.reads,
    tool: [...asked.tool, ...watched.programs.flatMap(({ name }) => (isToolName(name) ? [name] : []))],
  };
}

type CommandJudge = Extract<Judge, { readonly command: readonly string[] }>;

/** The reads and tools the claim at the slot already stands on, where its command is `command`;
 * a re-check takes them rather than watching again. */
function standingRecipe(opened: Workspace, slot: string, command: readonly string[]): RunRecipe | undefined {
  const existing = opened.index.claimAtSlot(slot);
  const declared = existing?.record.kind === "claim" ? existing.record.conditions[DECLARATIVE_RULE] : undefined;
  if (typeof declared !== "string") {
    return undefined;
  }
  const recipe = (JSON.parse(declared) as { recipes: { recipe: RunRecipe }[] }).recipes[0]!.recipe;
  return isDeepStrictEqual(recipe.command, command) ? recipe : undefined;
}

/** The paths a failing narrowed run read outside its reads, watched where the caller asked and
 * strace may, else the ones its output names. */
async function unreadFound(
  opened: Workspace,
  top: string,
  judge: CommandJudge,
  reads: readonly string[],
  output: string,
  watch: boolean,
  runTimeoutMs: number | undefined,
): Promise<string | null> {
  const observation = watch
    ? await observeCheck(
        opened,
        await checkoutGit(opened, top),
        top,
        checkRecipe(judge.command, judge.tool, judge.inputs, undefined, judge.answer, undefined, judge.secrets),
        runTimeoutMs,
      )
    : undefined;
  if (observation === undefined || !("by" in observation) || observation.reads === undefined) {
    return unreadNamed(top, reads, output);
  }
  const outside = observation.reads.filter((path) => !readCovers(reads, path));
  if (outside.length === 0) {
    return null;
  }
  const them = outside.length === 1 ? "it" : "them";
  return `a run watched by ${observation.by} read ${namedPaths(outside)}, which ${outside.length === 1 ? "is" : "are"} here and not among the reads; a receiver fails the same way, so add ${them} to reads and check again`;
}

function shownObservation(observation: Observation): ObservedShown {
  if (!("by" in observation)) {
    return observation;
  }
  return {
    by: observation.by,
    walked: observation.walked,
    passedOver: observation.passedOver,
    ...(observation.untracked === undefined ? {} : { untracked: observation.untracked }),
    ...(observation.held ? {} : { failed: true as const }),
    ...(observation.unguarded === true ? { unguarded: true as const } : {}),
    ...(observation.lost === undefined ? {} : { lost: observation.lost }),
  };
}

/** The programs a check naming them would add to the workspace's tools. */
export function programsToAdmit(opened: Workspace, programs: readonly string[]): string[] {
  const requirements = opened.requirements();
  return [...new Set(programs)].filter(
    (program) => authorisedBinary(requirements, program) === undefined && !opened.tools.includes(program),
  );
}

/** Adds each program an unwatched check names to the trust branch's tools, as later unwatched
 * checks find them there. */
async function admitPrograms(opened: Workspace, programs: readonly string[]): Promise<string[]> {
  const added = programsToAdmit(opened, programs);
  if (added.length > 0) {
    await resolveBinaries([...new Set([...programs, ...opened.tools, ...(await readMachineTools(opened.localDir))])]);
    const withAdded = editedConfig((values) => ({
      ...values,
      [TOOLS_CONFIG_KEY]: [...new Set([...workspaceToolsFromConfig({ values }), ...added])],
    }));
    await opened.storage.writeTrust({ "config.json": withAdded }, opened.now);
  }
  return added;
}

/** A reused receipt matched the tree as it was just measured, so only a run performed here can
 * move it. */
async function hintFrom(
  opened: Workspace,
  top: string,
  run: PerformedRunRecord,
  performed: boolean,
  missing: string | undefined,
): Promise<string | null> {
  const moved = performed ? await movedDuringRun(opened, top, run) : null;
  const hints = [missing ?? null, moved].filter((hint) => hint !== null);
  return hints.length === 0 ? null : hints.join("\n");
}

function checkRecipe(
  command: readonly string[],
  tooling: readonly string[],
  inputs: readonly string[],
  reads: readonly string[] | undefined,
  answer: Answer,
  reverted?: Reverted,
  secrets: readonly string[] = [],
): RunRecipe {
  const annotations = {
    ...(reads === undefined ? {} : { [READS_ANNOTATION]: readsText(reads) }),
    ...(reverted === undefined ? {} : { [REVERTED_ANNOTATION]: revertedText(reverted) }),
  };
  const narrowed = Object.keys(annotations).length === 0 ? {} : { annotations };
  return {
    command: [...command],
    workingDirectory: ".",
    environment: {},
    declared: secrets.map((name) => ({ name, secret: true })),
    substrates: [
      { name: CALLER_TREE_NAME, uri: TREE_SUBSTRATE_URI, ...narrowed },
      ...inputs.map((spec) => probeSubstrate(spec, CALLER_TREE_NAME, MUSAI_CORE.module)),
    ],
    isolation: "hygiene",
    ...(tooling.length === 0 ? {} : { tooling: [...tooling] }),
    ...(answer.deadlineSeconds === undefined ? {} : { deadlineSeconds: answer.deadlineSeconds }),
  };
}

function checkConditions(
  statement: string,
  command: readonly string[],
  tooling: readonly string[],
  inputs: readonly string[],
  reads: readonly string[] | undefined,
  answer: Answer,
  member: Member | undefined,
  control: Control | undefined,
  secrets: readonly string[] | undefined,
): Record<string, string> {
  const failsWith = answer.failsWith === undefined ? {} : { failsWith: [...answer.failsWith] };
  const parameters = {
    recipes: [
      { name: "check", kind: "run", recipe: checkRecipe(command, tooling, inputs, reads, answer, undefined, secrets) },
      ...(control === undefined
        ? []
        : [
            {
              name: "control",
              kind: "run",
              recipe: checkRecipe(control.command, tooling, control.inputs, reads, answer, control.reverted, secrets),
            },
          ]),
    ],
    expectations: [
      ...(answer.denies === true
        ? [{ kind: "exitCodeIs", recipe: "check", value: 1, failsWith: [0] }]
        : answer.value === undefined
          ? [{ kind: "exitCodeIs", recipe: "check", value: 0, ...failsWith }]
          : [
              { kind: "exitCodeIs", recipe: "check", value: 0, failsWith: [] },
              {
                kind: "valueIs",
                selector: { recipe: "check", field: "output" },
                value: answer.value.expect,
                ...(answer.value.within === undefined ? {} : { within: answer.value.within }),
              },
            ]),
      ...(control === undefined
        ? []
        : [
            control.expects === "fails"
              ? { kind: "exitCodeIs", recipe: "control", value: 1, failsWith: [0], control: true }
              : { kind: "exitCodeIs", recipe: "control", value: 0, failsWith: [1], control: true },
          ]),
    ],
  };
  return {
    statement,
    [DECLARATIVE_RULE]: new TextDecoder().decode(canonicalBytes(parameters)),
    ...(member === undefined ? {} : { [FAMILY_CONDITION]: member.family, [TARGET_CONDITION]: member.target }),
    ...(control === undefined ? {} : { [CONTROL_CONDITION]: control.target }),
  };
}

/** What judges a check claim: the command its recipe runs, the rule and what it reads, or the
 * sources it was read from. */
export function judgedBy(conditions: Readonly<Record<string, unknown>>): {
  readonly key: string;
  readonly text: string;
} {
  if (isReadClaim({ conditions })) {
    const sources = readSourcesOf({ conditions });
    return { key: JSON.stringify(["read", sources]), text: `a read of ${sources.join(", ")}` };
  }
  const declared = conditions[DECLARATIVE_RULE];
  if (typeof declared === "string") {
    const { recipes } = JSON.parse(declared) as { recipes: { recipe: { command: string[] } }[] };
    const command = recipes[0]!.recipe.command;
    return { key: JSON.stringify(command), text: commandLine(command) };
  }
  const [rule, parameters] = Object.entries(conditions).find(
    ([key]) => key !== REPOSITORY_CONDITION && key !== "statement",
  )!;
  return { key: JSON.stringify([rule, parameters]), text: `the rule ${rule} reading ${JSON.stringify(parameters)}` };
}

/** The claim at the slot while it carries these conditions; a successor once they moved. */
async function claimFor(
  opened: Workspace,
  repository: string,
  input: CheckRunInput,
  judge: Judge,
  principalName: string | undefined,
) {
  const statement = input.statement;
  const declaration = opened.claimTypes.get(CHECK_CLAIM_TYPE);
  if (declaration === undefined) {
    throw new OperationError({
      reason: "workspace-incomplete",
      about: [CHECK_CLAIM_TYPE],
      detail: `refusing to check: no installed module declares ${CHECK_CLAIM_TYPE}; this workspace's musai.core predates it`,
    });
  }
  let judging: Record<string, string>;
  if ("rule" in judge) {
    judging = { statement, [judge.rule]: judge.parameters };
  } else {
    const program = judge.command[0]!;
    const tooling = [...new Set(judge.tool)].filter((tool) => tool !== program).sort();
    judging = checkConditions(
      statement,
      judge.command,
      tooling,
      judge.inputs,
      judge.reads,
      judge.answer,
      judge.member,
      judge.control ?? judge.member?.control,
      judge.secrets,
    );
  }
  const conditions = standingIn(judging, repository);
  const slot = slotFor(declaration, conditions);
  const existing = opened.index.claimAtSlot(slot);
  const fork = opened.index.forkAtSlot(slot);
  if (
    fork.length === 0 &&
    existing?.record.kind === "claim" &&
    isDeepStrictEqual(existing.record.conditions, conditions) &&
    (input.salt !== true || existing.record.salt !== undefined)
  ) {
    return { slot, id: existing.id };
  }
  if (existing?.record.kind === "claim" && input.replace !== true) {
    const after = judgedBy(conditions);
    if (fork.length > 0) {
      const judges = fork.map(({ id, record }) => ({ short: shortIdOf(id), record: record as ClaimRecord }));
      const alike = new Set(judges.map(({ record }) => judgedBy(record.conditions).key)).size === 1;
      const apart = alike
        ? `name different exclusive groups (${judges.map(({ short, record }) => `${short} in ${record.exclusiveGroup ?? "no group"}`).join("; ")})`
        : `are judged differently (${judges.map(({ short, record }) => `${short} by ${judgedBy(record.conditions).text}`).join("; ")})`;
      throw new SentenceClaimedError(
        slot,
        `refusing to check ${JSON.stringify(statement)} by ${after.text}: its live claims ${apart}, and one sentence is one claim; pass --replace to check it by ${after.text} from now on, superseding them all`,
      );
    }
    const before = judgedBy(existing.record.conditions);
    if (before.key !== after.key) {
      throw new SentenceClaimedError(
        slot,
        `refusing to check ${JSON.stringify(statement)} by ${after.text}: it is checked by ${before.text}, and one sentence is one claim; pass --replace to check it by ${after.text} from now on`,
      );
    }
  }
  const supersedes = opened.index.contributorsAtSlot(slot).map(({ id }) => id);
  await refuseRetiringAnothers(opened, supersedes, principalName);
  const record: ClaimRecord = {
    kind: "claim",
    supersedes,
    schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
    type: CHECK_CLAIM_TYPE,
    about: [repository],
    slot,
    conditions,
    canonical: { statement },
    rendering: statement,
    evidence: [],
    exclusiveGroup: null,
  };
  const [id] = await opened.put([{ kind: "claim", value: record, ...saltAsked(input.salt) }]);
  return { slot, id: id as RecordId };
}

/** The slot a check of `statement` stands at, which its statement and place alone decide. */
function statementSlot(opened: Workspace, repository: string, statement: string): string {
  return slotFor(opened.claimTypes.get(CHECK_CLAIM_TYPE)!, standingIn({ statement }, repository));
}

/** A run this check already performed in the folder, which the claim's evaluation takes as its
 * receipt rather than running the command again. */
interface HeldRun {
  readonly asked: RunRecipe;
  readonly result: SpawnResult;
}

/** The programs a first check found without being told, and how. */
interface ProgramsFound {
  /** Each program read from the command and the script it hands a shell, found on this PATH. */
  readonly programs: readonly ToolFound[];
  /** The script read for them, where the command hands a shell one. */
  readonly from?: string;
  /** Each program the run looked for that this machine holds and the claim does not declare. */
  readonly sought?: readonly ToolFound[];
  /** The programs the folder's run looked for, handed to its repeats in a scratch copy, and how
   * many there were. */
  readonly again?: { readonly programs: readonly string[]; readonly runs: number };
}

/** How large a script a check reads for the programs it runs. */
const SCRIPT_READ_LIMIT = 1024 * 1024;

/** The shell text a command runs: its `-c` text, or the script it hands a shell, read as text
 * where it lies in the folder outside its private paths, with its positional parameters. */
async function scriptText(
  top: string,
  command: readonly string[],
  privatePaths: readonly string[],
): Promise<{ readonly text: string; readonly from: string; readonly positional: readonly string[] } | undefined> {
  const script = scriptOf(command);
  if (script === undefined) {
    return undefined;
  }
  if ("text" in script) {
    return { text: script.text, from: "the command's -c text", positional: script.positional };
  }
  const inside = relative(top, resolve(top, script.path));
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside) || privateHolding(privatePaths, inside)) {
    return undefined;
  }
  const path = join(top, inside);
  const entry = await lstat(path).catch(() => null);
  return entry?.isFile() === true && entry.size <= SCRIPT_READ_LIMIT
    ? { text: await readFile(path, "utf8"), from: script.path, positional: script.positional }
    : undefined;
}

/** How much of a program a check reads for the `#!` line naming its interpreter. */
const SHEBANG_READ_LIMIT = 256;

/** The program a file's `#!/usr/bin/env <name>` line has `env` find on `PATH`, else `undefined`;
 * an interpreter named by its path needs no name on any `PATH`. */
async function interpreterOf(path: string): Promise<string | undefined> {
  const head = await readFile(path)
    .then((bytes) => bytes.subarray(0, SHEBANG_READ_LIMIT).toString("utf8"))
    .catch(() => "");
  const words = /^#!\s*(\S+)([^\n]*)/.exec(head);
  if (words === null || words[1]!.split("/").pop() !== "env") {
    return undefined;
  }
  return words[2]!
    .trim()
    .split(/\s+/)
    .find((word) => word !== "" && !word.startsWith("-") && !word.includes("="));
}

/** The programs the command needs, found before anything runs: those the shell script it runs
 * names and the interpreters `env` finds for each, kept where this machine's PATH holds them. */
async function programsByReading(
  top: string,
  command: readonly string[],
  named: readonly string[],
  privatePaths: readonly string[],
): Promise<ProgramsFound> {
  const script = await scriptText(top, command, privatePaths);
  const programs: ToolFound[] = [];
  const declared = new Set([command[0]!, ...named]);
  const seen = new Set<string>();
  const pending = [...declared, ...(script === undefined ? [] : programsInScript(script.text))];
  while (pending.length > 0) {
    const name = pending.shift()!;
    if (seen.has(name) || !isToolName(name)) {
      continue;
    }
    seen.add(name);
    const path = await programHere(name);
    if (path === null) {
      continue;
    }
    if (!declared.has(name)) {
      programs.push({ name, path });
    }
    const interpreter = await interpreterOf(path);
    if (interpreter !== undefined) {
      pending.push(interpreter);
    }
  }
  return { programs, ...(script === undefined ? {} : { from: script.from }) };
}

/** The name an image input reads, without its tag or digest. */
function imageInputName(spec: string): string | undefined {
  if (!spec.startsWith("image:")) {
    return undefined;
  }
  const reference = spec.slice("image:".length).split("@")[0]!;
  const colon = reference.lastIndexOf(":");
  return colon > reference.lastIndexOf("/") ? reference.slice(0, colon) : reference;
}

/** An image the command runs, as found in the text: the input that reads it where the text names
 * its tag, else the parameters that name it, where no input reads its repository. */
export interface ImageNamed {
  readonly reference: string;
  /** The command, or the script it runs, the image was found in. */
  readonly from: string;
  readonly input?: string;
  readonly unfilled?: readonly string[];
}

/** Each image the command, or the script it runs with its arguments filled in, starts by its tag
 * with no image input reading it; one named by digest, or built by the text, needs none. */
export async function imagesNamed(
  top: string,
  command: readonly string[],
  inputs: readonly string[],
  privatePaths: readonly string[],
): Promise<ImageNamed[]> {
  const script = await scriptText(top, command, privatePaths);
  const read = new Set(inputs.flatMap((spec) => subjectOfImage(spec) ?? []));
  const sources = [
    { from: "the command", text: commandLine(command) },
    ...(script === undefined ? [] : [{ from: script.from, text: filledScript(script.text, script.positional) }]),
  ];
  const covered = new Set([
    ...inputs.flatMap((spec) => imageInputName(spec) ?? []),
    ...sources.flatMap(({ text }) => imagesBuilt(text).flatMap((built) => imageInputName(`image:${built}`) ?? [])),
  ]);
  const named = new Map<string, ImageNamed>();
  for (const { from, text } of sources) {
    for (const { reference } of imageRuns(text)) {
      if (named.has(reference) || reference.includes("@")) {
        continue;
      }
      const unfilled = unfilledIn(reference);
      if (unfilled.length > 0) {
        if (!covered.has(imageInputName(`image:${reference}`)!)) {
          named.set(reference, { reference, from, unfilled });
        }
        continue;
      }
      const subject = subjectOfImage(`image:${reference}`);
      if (subject !== undefined && !read.has(subject)) {
        named.set(reference, { reference, from, input: `image:${reference}` });
      }
    }
  }
  return [...named.values()];
}

/** Names git spells a ref by without reading one: a symbolic ref, and an object id's hex. */
const NOT_A_REF = /^(?:HEAD|FETCH_HEAD|ORIG_HEAD|MERGE_HEAD|[0-9a-f]{4,64})$/;

/** A ref the command, or the script it runs, hands `git`, with the input that reads it. */
export interface RefNamed {
  readonly ref: string;
  readonly from: string;
  readonly input: string;
}

/** Each ref the command, or the script it runs, hands `git` that the repository holds and no input
 * reads: a ref moves with no trace in the tree, so a claim on one reads stale only through it. */
export async function refsNamed(
  git: GitContext,
  top: string,
  command: readonly string[],
  inputs: readonly string[],
  privatePaths: readonly string[],
): Promise<RefNamed[]> {
  const script = await scriptText(top, command, privatePaths);
  const sources = [
    { from: "the command", text: commandLine(command) },
    ...(script === undefined ? [] : [{ from: script.from, text: filledScript(script.text, script.positional) }]),
  ];
  const named = new Map<string, RefNamed>();
  for (const { from, text } of sources) {
    for (const ref of gitRefWords(text)) {
      const input = `ref:${ref}`;
      if (named.has(ref) || NOT_A_REF.test(ref) || inputs.includes(input)) {
        continue;
      }
      if ((await gitRevParse(git, `${ref}^{object}`)) !== null) {
        named.set(ref, { ref, from, input });
      }
    }
  }
  return [...named.values()];
}

/** The judge with an input reading each ref its command, and its control's, hands `git`. */
async function withRefsRead(
  git: GitContext,
  top: string,
  judge: CommandJudge,
  refs: readonly RefNamed[],
  privatePaths: readonly string[],
): Promise<CommandJudge> {
  const added = (inputs: readonly string[], found: readonly RefNamed[]) => [
    ...inputs,
    ...found.map(({ input }) => input),
  ];
  const control = judge.member?.control;
  if (control === undefined) {
    return { ...judge, inputs: added(judge.inputs, refs) };
  }
  const controlRefs = await refsNamed(git, top, control.command, control.inputs, privatePaths);
  return {
    ...judge,
    inputs: added(judge.inputs, refs),
    member: { ...judge.member!, control: { ...control, inputs: added(control.inputs, controlRefs) } },
  };
}

/** The judge with an input reading each image its command, and its control's, run by a tag no
 * input reads, where no other image input is handed in the same variable. */
async function withImagesRead(
  top: string,
  judge: CommandJudge,
  images: readonly ImageNamed[],
  privatePaths: readonly string[],
): Promise<CommandJudge> {
  const added = (inputs: readonly string[], found: readonly ImageNamed[]) => {
    const handed = new Set(inputs.flatMap((spec) => imageVariableOf(spec, MUSAI_CORE.module) ?? []));
    const reading = found.flatMap(({ input }) =>
      input === undefined || handed.has(imageVariableOf(input, MUSAI_CORE.module)!) ? [] : [input],
    );
    return [...inputs, ...reading];
  };
  const control = judge.member?.control;
  if (control === undefined) {
    return { ...judge, inputs: added(judge.inputs, images) };
  }
  const controlImages = await imagesNamed(top, control.command, control.inputs, privatePaths);
  return {
    ...judge,
    inputs: added(judge.inputs, images),
    member: { ...judge.member!, control: { ...control, inputs: added(control.inputs, controlImages) } },
  };
}

/** The subject an image input reads, `undefined` for another kind or a reference no input takes. */
function subjectOfImage(spec: string): string | undefined {
  if (!spec.startsWith("image:")) {
    return undefined;
  }
  try {
    return String(inputSubject(spec, MUSAI_CORE.module));
  } catch {
    return undefined;
  }
}

/** The recipe a command judge's claim runs, standing in `repository`, as the claim records it. */
function judgeRecipe(judge: CommandJudge, repository: string): RunRecipe {
  const program = judge.command[0]!;
  const tooling = [...new Set(judge.tool)].filter((tool) => tool !== program).sort();
  const recipe = checkRecipe(judge.command, tooling, judge.inputs, judge.reads, judge.answer, undefined, judge.secrets);
  const parameters = new TextDecoder().decode(canonicalBytes({ recipes: [{ name: "check", kind: "run", recipe }] }));
  const standing = standingIn({ [DECLARATIVE_RULE]: parameters }, repository)[DECLARATIVE_RULE]!;
  return (JSON.parse(standing) as { recipes: { recipe: RunRecipe }[] }).recipes[0]!.recipe;
}

/** The named reads a watched run that held touched nothing under, neither a file nor a listing. */
function untouchedReads(reads: readonly string[], watched: Watched): string[] {
  const touched = [...(watched.opened ?? watched.reads ?? []), ...watched.walked, ...watched.passedOver];
  return reads.filter((read) => !touched.some((path) => readCovers([read], path)));
}

/** Whether a check here holds a run to its named reads, which `MUSAI_OBSERVE=off` declines too. */
async function enforceable(): Promise<boolean> {
  return !observationOffFromEnvironment() && (await seatbeltHere());
}

/** The paths outside `reads` a run of `recipe` in the folder was denied, save git's and musai's
 * own, which no claim stands on. */
async function deniedOutside(
  top: string,
  recipe: RunRecipe,
  reads: readonly string[],
  timeoutMs: number | undefined,
): Promise<string[]> {
  const allowed = await Promise.all(
    reads.map(async (path) => ({ path, directory: (await lstat(join(top, path))).isDirectory() })),
  );
  const { denied } = await enforceReads(recipe, { top, allowed, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
  return denied.filter((path) => !/^\.(?:git|musai)(?:\/|$)/.test(path));
}

/** The unified log can lose a report silently, so a run here denied all outside a sandbox-exec
 * watch's reads names each file of `tree` it lost, and a watch that lost one proposes none. */
async function confirmedInPlace(
  opened: Workspace,
  top: string,
  tree: string,
  recipe: RunRecipe,
  watched: Watched,
  runTimeoutMs: number | undefined,
): Promise<Watched> {
  if (watched.by !== "sandbox-exec" || watched.reads === undefined) {
    return watched;
  }
  const files = new Set((await gitLsTree(await checkoutGit(opened, top), tree)).map(({ path }) => path));
  const lost = (await deniedOutside(top, recipe, watched.reads, runTimeoutMs)).filter((path) => files.has(path));
  return lost.length === 0 ? watched : { ...watched, reads: undefined, lost };
}

/** Performs a judge's recipe once watched, recorded as any run of it would be. */
async function tracedRun(
  opened: Workspace,
  top: string,
  repository: string,
  judge: CommandJudge,
  mode: TraceMode,
  runTimeoutMs: number | undefined,
): Promise<HeldRun> {
  const asked = judgeRecipe(judge, repository);
  const result = await performRecipe(asked, {
    trace: mode,
    localDir: opened.localDir,
    treeRoot: top,
    layerDeclarations: opened.layerDeclarations,
    requirementRegistry: opened.checkRequirements([asked.command[0]!, ...(asked.tooling ?? [])]),
    now: opened.now,
    ...(runTimeoutMs === undefined ? {} : { timeoutMs: runTimeoutMs }),
  });
  return { asked, result };
}

/** The programs a run looked for, by its trace or its output, that this machine holds and the
 * judge does not declare, each a name a caller could declare. */
async function soughtHere(
  run: Pick<PerformedRunRecord, "observation">,
  absent: readonly string[],
  judge: CommandJudge,
): Promise<ToolFound[]> {
  const { exitCode, output } = run.observation;
  if (exitCode === 0) {
    return [];
  }
  const named =
    typeof output === "string" ? missingProgramOf(exitCode, output, { declared: new Set(judge.tool) }) : null;
  const sought = [...absent, ...(typeof named === "string" ? [named] : [])];
  const found: ToolFound[] = [];
  for (const name of new Set(sought)) {
    const path =
      !isToolName(name) || name === judge.command[0] || judge.tool.includes(name) ? null : await programHere(name);
    if (path !== null) {
      found.push({ name, path });
    }
  }
  return found;
}

/** A claim's first run, performed once in the folder watched with the programs found before
 * it declared; a run that looked for a program this machine holds is not repeated here. */
async function tracedFirstRun(
  opened: Workspace,
  top: string,
  repository: string,
  judge: CommandJudge,
  mode: TraceMode,
  runTimeoutMs: number | undefined,
): Promise<{ readonly held: HeldRun; readonly watched: Observation; readonly sought: ToolFound[] }> {
  const held = await tracedRun(opened, top, repository, judge, mode, runTimeoutMs);
  if (held.result.timedOut) {
    throw new OperationError({
      reason: "over-budget",
      about: [judge.command[0]!],
      detail: `the run of ${commandLine(judge.command)} outlived its ${runTimeoutMs} ms deadline and was ended, with no receipt recorded`,
    });
  }
  const sought = await soughtHere(held.result, held.result.tracedPrograms?.absent ?? [], judge);
  const { result } = held;
  const tree = result.observation.resolved[result.recipe.substrates.findIndex(namesTree)]?.digest?.gitTree;
  const watched: Observation =
    tree === undefined || result.traced === undefined
      ? { unavailable: "the watch saw no tree for the run" }
      : await confirmedInPlace(
          opened,
          top,
          tree,
          judgeRecipe(judge, repository),
          await watchedFrom(await checkoutGit(opened, top), top, {
            tree,
            paths: result.traced,
            programs: result.tracedPrograms ?? { found: [], absent: [] },
            exitCode: result.observation.timedOut === true ? null : result.observation.exitCode,
            mode,
          }),
          runTimeoutMs,
        );
  return { held, watched, sought };
}

/** How many times a run is repeated in a scratch copy, each handed the programs the one before
 * looked for, as a child a found program starts may look for its own. */
const COPY_PASSES = 3;

/** Repeats a run that looked for programs this machine holds in a scratch copy of what it read,
 * never in the folder; the judge and the watch of the copy run that held, else `undefined`. */
async function soughtInCopy(
  opened: Workspace,
  top: string,
  repository: string,
  declared: CommandJudge,
  first: { readonly watched: Watched; readonly sought: readonly ToolFound[] },
  mode: TraceMode,
  runTimeoutMs: number | undefined,
): Promise<{ readonly judge: CommandJudge; readonly watched: Watched; readonly runs: number } | undefined> {
  let reads = first.watched.opened;
  let sought = first.sought;
  let tool = declared.tool;
  for (let pass = 1; pass <= COPY_PASSES && reads !== undefined && sought.length > 0; pass += 1) {
    tool = [...tool, ...sought.map(({ name }) => name)];
    const judge: CommandJudge = { ...declared, tool, reads };
    const held = await tracedRun(opened, top, repository, judge, mode, runTimeoutMs);
    const { result } = held;
    const tree = result.observation.resolved[result.recipe.substrates.findIndex(namesTree)]?.digest?.gitTree;
    if (result.timedOut || tree === undefined || result.traced === undefined) {
      return undefined;
    }
    const watched = await confirmedInPlace(
      opened,
      top,
      tree,
      judgeRecipe(judge, repository),
      await watchedFrom(await checkoutGit(opened, top), top, {
        tree,
        paths: result.traced,
        programs: result.tracedPrograms ?? { found: [], absent: [] },
        exitCode: result.observation.timedOut === true ? null : result.observation.exitCode,
        mode,
      }),
      runTimeoutMs,
    );
    if (watched.held && watched.reads !== undefined) {
      return { judge: { ...declared, tool }, watched, runs: pass };
    }
    reads = watched.opened === undefined ? undefined : [...new Set([...reads!, ...watched.opened])];
    sought = await soughtHere(result, result.tracedPrograms?.absent ?? [], judge);
  }
  return undefined;
}

/** Lands a held run as the receipt of its recipe, with the readings it cites, keyed by the id of
 * the recipe it ran. */
async function landedRun(opened: Workspace, held: HeldRun): Promise<[RecordId, RecordId]> {
  const { recipe, observation } = held.result;
  await putCitedReadings(opened.store, opened.index, { recipe, observation });
  const receipt: RunRecord = {
    kind: "run",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "run",
    performer: RUNNER_PERFORMER,
    determinism: "nondeterministic",
    recipe,
    observation,
    supersedes: [],
  };
  const [id] = await opened.put([{ kind: "run", value: receipt }]);
  return [needId({ kind: "run", recipe: held.asked }), id as RecordId];
}

/** Why a run whose image tag moved while it ran decides nothing, and how a command avoids it. */
export function movedImageDetail(moved: readonly MovedImage[]): string {
  const each = moved.map(
    ({ subject, before, after }) => `${subject} read ${before} before the run and ${after} after it`,
  );
  return `undecided: ${each.join("; ")}, so the tag moved while the command ran, and its answer belongs to neither image; check again, and to run what was read rather than the tag, have the command run the image the MUSAI_IMAGE_<NAME> variable it is handed names`;
}

/** Why a run decides nothing once its image inputs are read again: a tag moved while it ran, or
 * the read failed, so whether one moved is unknown; `undefined` where every tag stood. */
export async function imagesUnsettled(
  run: PerformedRunRecord,
  localDir: string | undefined,
  top: string | undefined,
): Promise<string | undefined> {
  try {
    const moved = await imagesMovedSince(run.recipe, run.observation.resolved, localDir, top);
    return moved.length === 0 ? undefined : movedImageDetail(moved);
  } catch (error) {
    return `undecided: the run's image inputs could not be read again after it ran (${(error as Error).message}), so whether a tag moved while the command ran is unknown; check again once the container engine answers`;
  }
}

/** Mints or keeps the claim `judge` makes and performs it as `status` does. */
async function performed(
  opened: Workspace,
  top: string,
  repository: string,
  input: CheckRunInput,
  judge: Judge,
  context: OperationContext,
  held?: HeldRun,
) {
  const { slot, id } = await claimFor(opened, repository, input, judge, context.principalName);
  if (context.via !== undefined) {
    await assertedHere(opened, context, id);
  }
  const heldBefore = opened.index.watermark()!;
  const heldRuns = held === undefined ? undefined : new Map([await landedRun(opened, held)]);
  const labelled = await labelledClaim(opened, slot, "perform", {
    ...(context.runTimeoutMs === undefined ? {} : { runTimeoutMs: context.runTimeoutMs }),
    ...(heldRuns === undefined ? {} : { heldRuns }),
  });
  const { status, runIdByArgumentId, runs, detail, unsettledBy, hint: missing } = labelled;
  const decidedBy = runIdByArgumentId.get(`${id}#rule:${"rule" in judge ? judge.rule : DECLARATIVE_RULE}`);
  const decided = decidedBy === undefined ? unsettledBy?.record : runs.get(decidedBy);
  const hintedRun = decidedBy ?? unsettledBy?.id;
  const hint =
    hintedRun === undefined || decided === undefined
      ? null
      : await hintFrom(opened, top, decided, !opened.index.landedBy(hintedRun, heldBefore), missing);
  const reused = hintedRun !== undefined && opened.index.landedBy(hintedRun, heldBefore);
  return { slot, id, status, detail, decided, hint, judge, labelled, reused };
}

const CHECK_RESULT_PROPERTIES = {
  label: { enum: ["holds", "fails", "open"] },
  reason: { type: ["string", "null"] },
  statement: { type: "string" },
  slot: { type: "string" },
  claim: { type: "string" },
  short: { type: "string" },
  tools: {
    type: "array",
    items: {
      type: "object",
      additionalProperties: false,
      required: ["name", "path"],
      properties: { name: { type: "string" }, path: { type: "string" } },
    },
  },
  toolsAdded: { type: "array", items: { type: "string" } },
  hint: { type: ["string", "null"] },
  detail: { type: "string" },
  readings: {
    type: "array",
    items: {
      type: "object",
      additionalProperties: false,
      required: ["subject", "value"],
      properties: { subject: { type: "string" }, value: { type: "string" } },
    },
  },
  leftOut: {
    type: "array",
    items: {
      type: "object",
      additionalProperties: false,
      required: ["path", "why"],
      properties: {
        path: { type: "string" },
        why: { enum: ["secret-shaped", "link-leaves-folder", "workspace"] },
      },
    },
  },
  files: { type: "integer", minimum: 0 },
  reads: { type: "array", items: { type: "string" } },
  unusedReads: { type: "array", items: { type: "string" } },
  missedReads: { type: "array", items: { type: "string" } },
  observed: {
    oneOf: [
      {
        type: "object",
        additionalProperties: false,
        required: ["by", "walked", "passedOver"],
        properties: {
          by: { enum: ["strace", "sandbox-exec"] },
          walked: { type: "array", items: { type: "string" } },
          passedOver: { type: "array", items: { type: "string" } },
          unguarded: { const: true },
          untracked: {
            type: "object",
            additionalProperties: false,
            required: ["files", "under"],
            properties: {
              files: { type: "integer", minimum: 1 },
              under: { type: "array", items: { type: "string" } },
            },
          },
          failed: { const: true },
          unproved: { type: "array", items: { type: "string" } },
          lost: { type: "array", items: { type: "string" } },
        },
      },
      {
        type: "object",
        additionalProperties: false,
        required: ["unavailable"],
        properties: { unavailable: { type: "string" } },
      },
    ],
  },
  exitCode: { type: ["integer", "null"] },
  images: {
    type: "array",
    items: {
      type: "object",
      additionalProperties: false,
      required: ["reference", "from"],
      properties: {
        reference: { type: "string" },
        from: { type: "string" },
        input: { type: "string" },
      },
    },
  },
  refs: {
    type: "array",
    items: {
      type: "object",
      additionalProperties: false,
      required: ["ref", "from", "input"],
      properties: { ref: { type: "string" }, from: { type: "string" }, input: { type: "string" } },
    },
  },
  found: {
    type: "object",
    additionalProperties: false,
    required: ["read"],
    properties: {
      read: { type: "array", items: { type: "string" } },
      from: { type: "string" },
      sought: { type: "array", items: { type: "string" } },
      again: {
        type: "object",
        additionalProperties: false,
        required: ["programs", "runs"],
        properties: { programs: { type: "array", items: { type: "string" } }, runs: { type: "integer" } },
      },
    },
  },
  handed: { type: "array", items: { type: "string" } },
  target: { type: "string" },
  control: CONTROL_ANSWER_SCHEMA,
  value: {
    type: "object",
    additionalProperties: false,
    required: ["read", "expect"],
    properties: {
      read: { type: ["string", "null"] },
      expect: { type: "string" },
      within: { type: "string" },
    },
  },
} as const;

/** `check.run@1`: mints a claim that a command passes in this repository's working tree, or that
 * an installed rule holds there, then performs it as `status` does. */
export const checkRun: OperationDescriptor<CheckRunInput, CheckRunOutput> = {
  id: CHECK_RUN_OPERATION,
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["statement"],
    properties: {
      statement: { type: "string", minLength: 1, description: "the sentence the run backs, such as tests pass" },
      command: {
        type: "array",
        minItems: 1,
        items: { type: "string" },
        description: 'the command that shows it, one argument per item, such as ["node", "--test"]',
      },
      rule: {
        type: "string",
        minLength: 1,
        description: "an installed module's rule that judges the claim, in place of a command",
      },
      parameters: { type: "string", description: "what the rule reads as its condition's value" },
      tool: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description:
          "a program the command reaches for by name, such as the sh a package script runs in or the docker a proof script runs; leave it out and the first check finds each, from the command and the script it runs and, where strace can watch, from the run",
      },
      input: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description: "what the command reads beyond the tree, as <kind>:<what>: subtree, lockfile, pypi, http or image",
      },
      reads: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description:
          "the files and directories here the command reads, such as check.py and data/canon.json: the claim stands on those alone, goes stale only when one changes, runs in a copy holding only them, and its script carries only them; leave it out and a run watched by strace finds them, or, where nothing can watch, the claim stands on the whole folder or repository",
      },
      watch: {
        type: "boolean",
        description:
          "watch the run again to learn what it reads and runs, where the claim already stands on reads it was given",
      },
      timeout: {
        type: "integer",
        minimum: 1,
        description: `seconds the command may run before it is ended and the claim reads open, undecided; absent, ${DEFAULT_RUN_DEADLINE_SECONDS}`,
      },
      failsWith: {
        type: "array",
        items: { type: "integer" },
        description:
          "the exit codes that mean the command ran and decided the sentence does not hold; absent, 1 alone: 0 holds, 1 fails, and any other exit, a signal or the timeout reads open, undecided",
      },
      denies: {
        type: "boolean",
        description:
          'the sentence denies what the command shows, as "feature-x is not merged into dev" over git merge-base --is-ancestor: exit 1 holds it, 0 fails it, any other exit reads open',
      },
      targets: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description:
          "at most 50 values the command and inputs name as {target}, such as 6.5.1, 6.5.2 and nightly for -- sh proof.sh {target} or --input image:server:{target}: one claim per target under the one sentence, which claim_status and claim_why then answer per target, re-running only the targets whose inputs moved",
      },
      control: {
        type: "string",
        minLength: 1,
        description:
          "a target known to answer otherwise, run beside each target in the same call: a target's claim holds or fails only where the control answers as controlExpects says, and reads open, undecided, where it does not",
      },
      controlExpects: {
        enum: ["holds", "fails"],
        description:
          "what the command answers on the control: fails (exit 1, the default), or holds (exit 0) for a control known to have what the sentence names",
      },
      expect: {
        type: "string",
        minLength: 1,
        description:
          'the value the command prints as its last line where the sentence holds, such as "120" for a p95 in ms or "H" for a canon version: a decimal compares as a number, anything else exactly; the command must also exit 0, and any other exit reads open',
      },
      within: {
        type: "string",
        minLength: 1,
        description: 'how far the printed decimal may lie from expect: an amount, as "0.5", or a share of it, as "10%"',
      },
      without: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description:
          "the paths a change is in, such as src/parse.ts for a fix the test is meant to pin: the same command runs again beside the check with them as they were at base, and the claim holds only where that run answers no, so a test that passes either way reads open",
      },
      base: {
        type: "string",
        minLength: 1,
        description: "the commit without holds its paths as at, such as main or HEAD~1: HEAD unless named",
      },
      salt: SALT_INPUT_SCHEMA,
      replace: {
        type: "boolean",
        description: "let a sentence already checked be judged by this command or rule from now on",
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["label", "reason", "statement", "tools", "toolsAdded", "hint", "exitCode"],
    properties: {
      ...CHECK_RESULT_PROPERTIES,
      members: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "label",
            "reason",
            "statement",
            "slot",
            "claim",
            "short",
            "tools",
            "toolsAdded",
            "hint",
            "exitCode",
            "target",
          ],
          properties: CHECK_RESULT_PROPERTIES,
        },
      },
    },
  },
  effect: "performs",
  authority: null,
  plans: false,
  reasons: [
    "invalid-input",
    "workspace-incomplete",
    "no-such-record",
    "head-moved",
    "not-authorised",
    "declaration-conflict",
    "tool-unavailable",
    "over-budget",
  ],
  documentation:
    'For when you or the user are about to say that something works, passes, holds or is consistent, or the user wants to know that it does, or wants proof to show someone: give the sentence and the command that shows it, such as "tests pass" and ["node", "--test"]. On the first check of a claim the programs the command runs are found for it, read from the command and any script it hands a shell, nothing run, and where strace can watch, from the run itself; each is declared on the claim and named with where it was found. With no reads named, the command runs once, recorded, in the directory the call stands in, a git repository or a plain folder alike, watched where strace can to find which files it reads; where those are files the tree carries, the claim stands on exactly them and the command runs once more in a scratch copy holding only them, as whoever re-checks it will, so the directory itself sees one run and the claim goes stale only when one of those files changes. With reads named, every run is in a scratch copy holding only them and the directory sees none. Where nothing can watch a run, it says so and stands on every file there; name reads and tool yourself to pin them. The command answers by its exit code: 0 says the sentence holds, 1 that it ran and decided it does not, and any other exit, a signal or outliving timeout reads open, undecided, with the exit and the last lines of its output; failsWith names other exits that decide no. Name targets to check one sentence over many, each filling {target} in the command and inputs, and a control known to answer otherwise. Name expect, and within for a decimal, where the sentence is a value the command prints as its last line rather than a yes or no. Name without, the paths a change is in, to show the command tells the change apart: it runs again with them as at base, and must then answer no. Reach for it before telling anyone that something works. Returns whether the claim holds, the files it stands on, the programs it runs with where each was found, its short id for claim_status, claim_why and claim_script, and the files it left out, such as secrets, which a script does not carry. An image the command, or a script it runs, starts by a tag no input names is read as an input of its own, per target, and the result says which, where it was found and what it read. One started by a tag its text cannot fill, from a variable say, is refused before anything runs, with the call naming the image as an input as next: by {target} over targets, else by each tag the container engine here holds.',
  statements: ["statement"],
  cli: {
    verb: "check",
    positional: ["statement"],
    rest: "command",
    flags: [
      "reads",
      "rule",
      "parameters",
      "tool",
      "input",
      "timeout",
      "failsWith",
      "denies",
      "targets",
      "control",
      "controlExpects",
      "expect",
      "within",
      "without",
      "base",
      "watch",
      "salt",
      "replace",
    ],
    describe:
      'claim that a command passes here, and check it: check "tests pass" -- node --test; --from cites lines instead',
  },
  renderText: renderCheckText,
  exitCode: (output) => exitCodeForLabel(output.label),
  async handler(input, context) {
    await refuseUnreadImages(input, context);
    if ((input.targets ?? []).length > 0) {
      return checkFamily(input, context);
    }
    if (input.control !== undefined) {
      throw refused(
        "refusing to check: a control is a target the command runs on beside each of --targets, so name the targets too, the command naming each as {target}",
        input.control,
      );
    }
    const named = [...(input.command ?? []), ...(input.input ?? [])].find((word) => word.includes(TARGET));
    if (named !== undefined) {
      throw refused(
        `refusing to check: ${named} names ${TARGET}, which each of --targets fills; name the targets, or spell the command without it`,
        named,
      );
    }
    return checkOne(input, context, undefined);
  },
};

/** How many tags the engine holds of an image a refusal offers a call reading each of. */
const TAGS_OFFERED = 3;

/** Refuses, before anything runs, a check running an image by a tag its text cannot fill and no
 * input reads, with the calls that read it: by `{target}` over targets, else by local tags. */
async function refuseUnreadImages(input: CheckRunInput, context: OperationContext): Promise<void> {
  if (input.command === undefined) {
    return;
  }
  const sample = input.targets?.[0];
  const fill = (words: readonly string[]) => (sample === undefined ? [...words] : filled(words, sample));
  const opened = await openWorkspace(context);
  const { top, subject } = await repositoryOf(opened, "refusing to check");
  const images = await imagesNamed(
    top,
    fill(input.command),
    fill(input.input ?? []),
    await privatePathsAt(opened, subject),
  );
  const blind = images.find(({ unfilled }) => unfilled !== undefined);
  if (blind === undefined) {
    return;
  }
  const name = imageInputName(`image:${blind.reference}`)!;
  const tags = name.includes("$")
    ? []
    : sample !== undefined
      ? [TARGET]
      : (await localTags(name)).slice(0, TAGS_OFFERED);
  const parameters = blind
    .unfilled!.map((parameter) => (/^\d+$/.test(parameter) ? `argument ${parameter}` : `the variable ${parameter}`))
    .join(" or ");
  throw new OperationError({
    reason: "invalid-input",
    about: [blind.reference],
    detail: `refusing to check: the command runs the image ${printable(blind.reference)}, found in ${printable(blind.from)}, by a tag its text does not fill (${parameters}), and no input reads ${printable(name)}, so the claim could not see the tag move; name the image it runs as an input, as input: ["image:${name}:<tag>"]${tags.length === 0 ? "" : tags.length === 1 ? ", as the next call does" : ", as each next call does for a tag the container engine here holds"}`,
    next: tags.map((tag) => ({
      operation: CHECK_RUN_OPERATION,
      input: { ...input, input: [...(input.input ?? []), `image:${name}:${tag}`] },
    })),
  });
}

/** Each target's sentence: the family's with `{target}` filled where it names one, else the
 * family's followed by the target. */
function memberStatement(statement: string, target: string): string {
  return statement.includes(TARGET) ? statement.replaceAll(TARGET, target) : `${statement} on ${target}`;
}

function filled(words: readonly string[], target: string): string[] {
  return words.map((word) => word.replaceAll(TARGET, target));
}

/** One claim per target under one family, each run beside the control where one is named; the
 * family reads holds where every member holds, open where any could not decide, else fails. */
async function checkFamily(input: CheckRunInput, context: OperationContext): Promise<CheckRunOutput> {
  if (input.rule !== undefined || input.command === undefined) {
    throw refused(
      "refusing to check over targets: name the command, each target filling its {target}",
      input.statement,
    );
  }
  const words = [...input.command, ...(input.input ?? [])];
  if (!words.some((word) => word.includes(TARGET))) {
    throw refused(
      `refusing to check over targets: neither the command nor an input names ${TARGET}, so every target would run the same command; name where each target goes, as -- sh proof.sh {target}`,
      input.statement,
    );
  }
  const targets = [...new Set(input.targets)];
  if (targets.length > MAX_TARGETS) {
    throw refused(
      `refusing to check over targets: ${targets.length} targets are named, and one call checks at most ${MAX_TARGETS}, each a claim and a run of up to its deadline in turn; check them in calls of ${MAX_TARGETS} or fewer`,
      input.statement,
    );
  }
  const blank = targets.find((target) => target.trim() === "" || target.includes(TARGET));
  if (blank !== undefined) {
    throw refused(`refusing to check over targets: ${JSON.stringify(blank)} is no target`, blank);
  }
  if (input.control !== undefined && input.expect !== undefined) {
    throw refused(
      "refusing to check over targets: a control answers yes or no, and a check expecting a value answers by what it prints; leave the control out",
      input.control,
    );
  }
  const control: Omit<Control, "target"> | undefined =
    input.control === undefined
      ? undefined
      : {
          command: filled(input.command, input.control),
          inputs: filled(input.input ?? [], input.control),
          expects: input.controlExpects ?? "fails",
        };
  const members: CheckRunOutput[] = [];
  for (const target of targets) {
    const member: Member = {
      family: input.statement,
      target,
      // A target that is the control is its own control, and one run answers for both.
      ...(control === undefined || target === input.control ? {} : { control: { ...control, target: input.control! } }),
    };
    members.push(
      await checkOne(
        {
          ...input,
          statement: memberStatement(input.statement, target),
          command: filled(input.command, target),
          input: filled(input.input ?? [], target),
          targets: undefined,
          control: undefined,
        },
        context,
        member,
      ),
    );
  }
  const open = members.find((member) => member.label === "open");
  const label = open !== undefined ? "open" : members.every((member) => member.label === "holds") ? "holds" : "fails";
  const family: Omit<CheckRunOutput, "slot" | "claim" | "short"> = {
    label,
    reason: open?.reason ?? null,
    statement: input.statement,
    tools: [...new Map(members.flatMap((member) => member.tools).map((tool) => [tool.name, tool])).values()],
    toolsAdded: [...new Set(members.flatMap((member) => member.toolsAdded))],
    hint: null,
    exitCode: null,
    members,
  };
  return family as CheckRunOutput;
}

async function checkOne(
  input: CheckRunInput,
  context: OperationContext,
  member: Member | undefined,
): Promise<CheckRunOutput> {
  const plain = withMember(judgeOf(input), member);
  let opened = await openWorkspace(context);
  if ("rule" in plain) {
    await assertInstalledRule(opened, plain.rule);
  }
  const { top, subject: repository } = await repositoryOf(opened, "refusing to check");
  const privatePaths = await privatePathsAt(opened, repository);
  const images = "command" in plain ? await imagesNamed(top, plain.command, plain.inputs, privatePaths) : [];
  const imaged = "command" in plain ? await withImagesRead(top, plain, images, privatePaths) : plain;
  const git = await checkoutGit(opened, top);
  const refs = "command" in imaged ? await refsNamed(git, top, imaged.command, imaged.inputs, privatePaths) : [];
  const reffed = "command" in imaged ? await withRefsRead(git, top, imaged, refs, privatePaths) : imaged;
  const asked = await withRevertedControl(opened, top, reffed, input, member);
  const named = "command" in asked ? asked : undefined;
  const standing =
    named === undefined || input.watch === true
      ? undefined
      : standingRecipe(opened, statementSlot(opened, repository, input.statement), named.command);
  let judge: Judge = asked;
  let observation: Observation | undefined;
  let held: HeldRun | undefined;
  let found: ProgramsFound | undefined;
  let wholeFallback: { readonly judge: Judge; readonly held: HeldRun } | undefined;
  let unusedReads: readonly string[] = [];
  let unusedBy: Watcher = "strace";
  let missedReads: readonly string[] = [];
  if (named !== undefined && standing !== undefined) {
    judge = {
      ...named,
      reads: named.reads ?? readsOf(standing.substrates.find(namesTree)),
      tool: [...named.tool, ...(standing.tooling ?? [])],
    };
  } else if (named !== undefined) {
    found = await programsByReading(top, named.command, named.tool, privatePaths);
    const declared: CommandJudge = { ...named, tool: [...named.tool, ...found.programs.map(({ name }) => name)] };
    if (declared.reads !== undefined) {
      await refusePrivateReads(top, privatePaths, declared.reads);
      await refuseUnreadReads(opened, top, declared.reads);
      await refuseHousedWorkspaces(opened, top, declared.reads);
    }
    const observer = await observerFor();
    judge = declared;
    // Named reads under sandbox-exec are enforced: a denial names what the run lacked.
    if ("unavailable" in observer || (observer.by === "sandbox-exec" && declared.reads !== undefined)) {
      observation = declared.reads === undefined && "unavailable" in observer ? observer : undefined;
      if (declared.reads !== undefined && (await enforceable())) {
        missedReads = await deniedOutside(top, judgeRecipe(declared, repository), declared.reads, context.runTimeoutMs);
      }
    } else {
      const mode = traceModeOf(observer);
      const traced = await tracedFirstRun(opened, top, repository, declared, mode, context.runTimeoutMs);
      found = { ...found, sought: traced.sought };
      if (declared.reads !== undefined || "unavailable" in traced.watched) {
        held = traced.held;
        observation = declared.reads === undefined ? traced.watched : undefined;
        if (declared.reads !== undefined && "by" in traced.watched && traced.watched.held) {
          unusedReads = untouchedReads(declared.reads, traced.watched);
          unusedBy = traced.watched.by;
        }
      } else {
        observation = traced.watched;
        const again =
          "by" in traced.watched && traced.sought.length > 0
            ? await soughtInCopy(
                opened,
                top,
                repository,
                declared,
                { ...traced, watched: traced.watched },
                mode,
                context.runTimeoutMs,
              )
            : undefined;
        if (again !== undefined) {
          observation = again.watched;
          judge = watchedJudge(again.judge, again.watched, privatePaths);
          found = {
            ...found,
            sought: [],
            again: { programs: traced.sought.map(({ name }) => name), runs: again.runs },
          };
        } else if (traced.watched.reads === undefined) {
          held = traced.held;
        } else {
          judge = watchedJudge(declared, traced.watched, privatePaths);
          wholeFallback = { judge: declared, held: traced.held };
        }
      }
    }
  }
  if ("command" in judge && (named?.reads === undefined || standing !== undefined)) {
    await refusePrivateReads(top, privatePaths, judge.reads);
    await refuseUnreadReads(opened, top, judge.reads);
    await refuseHousedWorkspaces(opened, top, judge.reads);
  }
  const tools =
    "command" in judge ? await declaredPrograms([judge.command[0]!, ...[...judge.tool].sort()], opened.tools) : [];
  const toolsAdded =
    "command" in judge &&
    held === undefined &&
    wholeFallback === undefined &&
    standing === undefined &&
    found?.again === undefined
      ? await admitPrograms(opened, [judge.command[0]!, ...judge.tool])
      : [];
  if (toolsAdded.length > 0) {
    opened = await openWorkspace(context);
  }
  let checked = await performed(opened, top, repository, input, judge, context, held);
  let shown = observation === undefined ? undefined : shownObservation(observation);
  const watched = observation !== undefined && "by" in observation ? observation : undefined;
  const proposed = held === undefined ? watched?.reads : undefined;
  if (checked.status.label === "fails" && proposed !== undefined && wholeFallback !== undefined) {
    const wholeAllowed = await refusePrivateReads(top, privatePaths, undefined).then(
      () => true,
      () => false,
    );
    if (wholeAllowed) {
      checked = await performed(opened, top, repository, input, wholeFallback.judge, context, wholeFallback.held);
      shown = { ...(shown as Extract<ObservedShown, { by: Watcher }>), unproved: proposed };
    } else {
      checked = {
        ...checked,
        hint: [
          checked.hint,
          `a run watched by ${watched?.by ?? "strace"} held, and the run in a copy holding only what it read did not; the folder holds private paths, so the claim cannot stand on the whole of it, and it fails only for want of what the copy lacked: name reads outside the private paths`,
        ]
          .filter((line) => line !== null)
          .join("\n"),
      };
    }
  }
  const { slot, id, decided, hint } = checked;
  const control = memberControl(checked.labelled);
  const expected = "command" in judge ? judge.answer.value : undefined;
  const valueRead =
    expected === undefined || decided === undefined
      ? undefined
      : { read: lastPrintedLine(renderedTextOf(decided.observation.output)), ...expected };
  const unsettled =
    decided === undefined || checked.reused ? undefined : await imagesUnsettled(decided, opened.localDir, top);
  if (found !== undefined && found.sought === undefined && decided !== undefined && !checked.reused) {
    found = { ...found, sought: await soughtHere(decided, [], judge as CommandJudge) };
  }
  const missed =
    found !== undefined && decided !== undefined && checked.status.label !== "holds" && (found.sought ?? []).length > 0
      ? missedProgramsDetail(found.sought!)
      : undefined;
  const undecided = unsettled ?? missed;
  const status = undecided === undefined ? checked.status : ({ label: "open", reason: "undecided" } as const);
  // A control that answered otherwise than it should already says so in its own sentence.
  const detail =
    undecided ?? (control !== undefined && control.answered !== control.expects ? undefined : checked.detail);
  const variables =
    "command" in judge ? judge.inputs.flatMap((spec) => imageVariableOf(spec, MUSAI_CORE.module) ?? []) : [];
  const handed = variables.length === 0 ? [] : [...(variables.length === 1 ? ["MUSAI_IMAGE"] : []), ...variables];
  const reads = checked.judge !== undefined && "command" in checked.judge ? checked.judge.reads : undefined;
  const read =
    "command" in judge && judge.inputs.length > 0 && decided !== undefined ? readingsCited(decided) : undefined;
  const leftOut = await leftOutOf(
    { directory: top, objects: measuredObjects(opened.localDir) },
    [dirname(opened.localDir)],
    reads,
  );
  const files = decided === undefined ? undefined : await filesStoodOn(opened, top, decided);
  const unread =
    decided === undefined || status.label !== "fails" || reads === undefined || !("command" in judge) || watched
      ? null
      : await unreadFound(
          opened,
          top,
          judge,
          reads,
          renderedTextOf(decided.observation.output),
          input.watch === true,
          context.runTimeoutMs,
        );
  const untouched =
    unusedReads.length === 0
      ? null
      : `named ${unusedReads.length === 1 ? "a read" : `${unusedReads.length} reads`} a run watched by ${unusedBy} never touched: ${namedPaths(unusedReads)}; an edit there leaves the claim stale though the command never read it, so check again with --reads naming only what it read`;
  const outside =
    missedReads.length === 0
      ? null
      : `the run read ${missedReads.length === 1 ? "a path" : `${missedReads.length} paths`} outside --reads, which sandbox-exec denied: ${namedPaths(missedReads)}; ${status.label === "holds" ? "an edit there leaves the claim holding though the command reads it" : "the copy the claim ran in holds only the named reads, so the run may have failed for that and not for the claim"}, so check again with --reads naming them too`;
  const hints = [hint, unread, untouched, outside].filter((line) => line !== null);
  const sought = found?.sought ?? [];
  const foundShown =
    found === undefined || (found.programs.length === 0 && sought.length === 0 && found.again === undefined)
      ? undefined
      : {
          read: found.programs.map(({ name }) => name),
          ...(found.from === undefined ? {} : { from: found.from }),
          ...(sought.length === 0 ? {} : { sought: sought.map(({ name }) => name) }),
          ...(found.again === undefined ? {} : { again: found.again }),
        };
  return {
    label: status.label,
    reason: status.label === "open" ? status.reason : null,
    statement: input.statement,
    slot,
    claim: id,
    short: shortIdOf(slot),
    tools,
    toolsAdded,
    hint: hints.length === 0 ? null : hints.join("\n"),
    ...(detail === undefined ? {} : { detail }),
    ...(read === undefined ? {} : { readings: read }),
    ...(leftOut.length === 0 ? {} : { leftOut }),
    ...(files === undefined ? {} : { files }),
    ...(reads === undefined ? {} : { reads }),
    ...(unusedReads.length === 0 ? {} : { unusedReads }),
    ...(missedReads.length === 0 ? {} : { missedReads }),
    ...(shown === undefined ? {} : { observed: shown }),
    exitCode: decided?.observation.exitCode ?? null,
    ...(foundShown === undefined ? {} : { found: foundShown }),
    ...(images.length === 0 ? {} : { images }),
    ...(refs.length === 0 ? {} : { refs }),
    ...(handed.length === 0 ? {} : { handed }),
    ...(member === undefined ? {} : { target: member.target }),
    ...(control === undefined ? {} : { control }),
    ...(valueRead === undefined ? {} : { value: valueRead }),
  };
}

/** The judge with a control run beside it holding `without` as at `base`, which must answer no;
 * the target it names is those paths and the commit. */
async function withRevertedControl(
  opened: Workspace,
  top: string,
  judge: Judge,
  input: CheckRunInput,
  member: Member | undefined,
): Promise<Judge> {
  if (input.without === undefined || input.without.length === 0) {
    if (input.base !== undefined) {
      throw refused(
        "refusing to check: --base names the commit --without holds its paths as at; name them",
        input.base,
      );
    }
    return judge;
  }
  const subject = input.without.join(", ");
  if ("command" in judge && judge.answer.denies === true) {
    throw refused(
      "refusing to check without paths: the run beside the check must answer no, and a denying sentence's command answers no where it holds",
      subject,
    );
  }
  if ("command" in judge && judge.answer.value !== undefined) {
    throw refused(
      "refusing to check without paths: the run beside the check must answer no, and a check expecting a value answers by what it prints, not yes or no",
      subject,
    );
  }
  if (!("command" in judge) || member !== undefined) {
    throw refused(
      "refusing to check without paths: the run beside the check is the same command, so name one command and no targets",
      subject,
    );
  }
  for (const path of input.without) {
    const problem = readPathProblem(path);
    if (problem !== null) {
      throw refused(`refusing to check without ${JSON.stringify(path)}: it ${problem}`, path);
    }
  }
  const base = input.base ?? "HEAD";
  const at = await gitRevParse(await checkoutGit(opened, top), `${base}^{commit}`);
  if (at === null) {
    throw refused(
      `refusing to check without ${subject}: ${JSON.stringify(base)} names no commit here, and the run beside the check holds them as at one; commit first, or name --base`,
      base,
    );
  }
  const paths = minimalReads(input.without);
  return {
    ...judge,
    control: {
      target: `${paths.join(", ")} as at ${at.slice(0, 12)}`,
      command: judge.command,
      inputs: judge.inputs,
      expects: "fails",
      reverted: { at, paths },
    },
  };
}

function withMember(judge: Judge, member: Member | undefined): Judge {
  if (member === undefined) {
    return judge;
  }
  if (!("command" in judge)) {
    throw refused("refusing to check over targets: a rule asks for its own runs", member.family);
  }
  return { ...judge, member };
}
