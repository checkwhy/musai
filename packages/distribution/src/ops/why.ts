import type { OperationContext, OperationDescriptor, Workspace } from "@musai/api-core";
import {
  checkReceiptsOf,
  type DerivationJson,
  type DerivationNode,
  type DerivationSource,
  dropsTree,
  FLOOR_HOP_LABEL,
  floorAction,
  formatFloorDecision,
  formatRulingDecision,
  formatRulingVerdict,
  formatSetAsideDecision,
  grantsOf,
  renderText as kernelRenderText,
  mintSetAside,
  openWorkspace,
  RULING_HOP_LABEL,
  renderJson,
  rulingConflicts,
  SET_ASIDE_HOP_LABEL,
  SUPERSEDED_HOP_LABEL,
  vouchingAttestation,
  walkWitnesses,
  weighedRulingsFor,
} from "@musai/api-core";
import {
  ANY_SCOPE,
  BRIEF_MEDIA_TYPE,
  type ClaimRecord,
  MODEL_MEDIA_TYPE,
  type MusaiRecord,
  type PerformedRunRecord,
  performedRun,
  type RecordId,
  type RulingRecord,
  type RunRecord,
  renderedTextOf,
  versionString,
} from "@musai/records";
import { commandLine, namesTree, subjectText } from "@musai/run";
import { gitDiffTreeRaw } from "@musai/store";
import { allow, shownPrincipal } from "@musai/trust";
import type { Narrowing } from "../adoptions.js";
import { decidingRun, labelledClaim, type StatusMove } from "../claim.js";
import { elsewhereAt, elsewhereText, namesHere, shortIdOf } from "../claim-ref.js";
import { DECLARATIVE_RULE } from "../core.js";
import {
  CONTROL_ANSWER_SCHEMA,
  type ControlAnswer,
  familyHeading,
  familyLabel,
  familyNamed,
  memberControl,
} from "../family.js";
import { blindImageLines, newerTagLines } from "../image-notes.js";
import { readingsCited } from "../readings.js";
import { treesContext } from "../script/tree.js";
import { markOf } from "../text.js";
import { familyNotes, STATUS_MOVES_SCHEMA } from "./claim.js";

export interface ClaimWhyInput {
  readonly claim: string;
  readonly full?: boolean;
}

/** A run the claim's status rests on, as a reader needs it: what ran, how it ended, on what. */
export interface WhyRun {
  readonly id: string;
  readonly command: readonly string[];
  readonly exitCode: number;
  readonly trees: readonly { readonly name: string; readonly digest: string }[];
  /** A receipt beside the one that decided, holding the claim too. */
  readonly agrees: boolean;
  /** The output's last lines, or `null` where it is sealed or held as a blob. */
  readonly outputTail: readonly string[] | null;
  /** Present on a testimony: who was asked, about which brief, and that it crosses attest-only. */
  readonly testimony?: WhyTestimony;
  /** Why the trust branch's policy refuses to count this receipt where it was not run, by key. */
  readonly policy?: string;
  /** Set on a citation: bytes read or fetched, never a command run. */
  readonly cited?: true;
}

/** A nondeterministic run counts on another machine only as attested, never as re-run. */
export interface WhyTestimony {
  readonly model: string;
  readonly snapshot: string | null;
  readonly brief: string;
  readonly crossing: "attest-only";
}

/** A live ruling on an open claim: it decided nothing, so it is named with what it said and who. */
export interface WhyRuling {
  readonly id: string;
  readonly verdict: "holds" | "fails";
  readonly authority: string;
  readonly principals: readonly string[];
  /** Each principal as the workspace's allowed signers name it, any alias beside its key. */
  readonly names: readonly string[];
  /** Why the ruling is not weighed here; absent where it is. */
  readonly uncounted?: Uncounted;
}

const UNCOUNTED = ["unvouched", "contested-by-unvouched"] as const;
type Uncounted = (typeof UNCOUNTED)[number];

const UNCOUNTED_TEXT: Readonly<Record<Uncounted, string>> = {
  unvouched: "decided nothing: nothing within the matrix vouches for it",
  "contested-by-unvouched": "decided nothing: a ruling nothing within the matrix vouches for contests it",
};

/** A file under a claim that differs between two of its receipts' trees. */
export interface WhyChangedFile {
  readonly path: string;
  readonly change: "added" | "changed" | "removed";
}

/** The receipt that last answered otherwise than the one answering now, and what moved between. */
export interface WhyChanged {
  readonly since: string;
  readonly exitCode: number;
  /** `null` where either tree is not held on this machine to compare. */
  readonly files: readonly WhyChangedFile[] | null;
  /** The values read from outside the tree, as a ref's commit, that the two runs read apart. */
  readonly readings: readonly WhyMovedReading[];
}

/** A value outside the tree, as a ref's commit, that two of a claim's receipts read apart. */
export interface WhyMovedReading {
  readonly subject: string;
  readonly from: string;
  readonly to: string;
}

export interface ClaimWhyOutput {
  /** What the claim does not see: an image its command runs that it reads no input for, or a
   * newer tag the container engine holds than any it covers. */
  readonly notes?: readonly string[];
  readonly statement: string;
  readonly label: "holds" | "fails" | "open";
  readonly reason: string | null;
  /** Absent from a family's output, whose members each name their own. */
  readonly short: string;
  /** A member's target, and what its control answered. */
  readonly target?: string;
  readonly control?: ControlAnswer;
  /** A family's claims, one per target. */
  readonly members?: readonly ClaimWhyOutput[];
  readonly via: string;
  /** Why the claim reads open, when its own check said why, or which sibling's
   * unrun check the ruling deciding it waits on. */
  readonly detail?: string;
  /** The program the deciding run seems to have missed, where its exit and output say so. */
  readonly hint?: string;
  /** Per subject, what moved, lapsed or was not read again, as `status` answers it. */
  readonly moves?: readonly StatusMove[];
  readonly runs: readonly WhyRun[];
  readonly changed?: WhyChanged;
  /** The command that answers the claim, as a person types it to see the answer for themselves. */
  readonly rerun?: string;
  /** Present on an open claim that live rulings bear on. */
  readonly rulings?: readonly WhyRuling[];
  /** The whole derivation, asked for with `full`; absent on an open claim: nothing decided it. */
  readonly derivation?: DerivationJson;
  /** Present where a narrowing was adopted, with the working trees its freshness leaves out, or
   * withdrawn. */
  readonly narrowing?: WhyNarrowing;
  /** The repository or folder the claim, or the family, stands in, where it is not the caller's. */
  readonly elsewhere?: string;
}

export interface WhyNarrowing {
  readonly state: "adopted" | "lapsed" | "withdrawn";
  readonly adoption: string;
  readonly reason?: string;
  readonly subjects: readonly string[];
  readonly dropped: readonly string[];
}

function narrowingLine({ state, adoption, subjects, dropped, reason }: WhyNarrowing): string {
  if (state === "lapsed") {
    return `  narrowing by adoption ${shortIdOf(adoption)} lapsed: ${reason}`;
  }
  if (state === "withdrawn") {
    return `  narrowing withdrawn by adoption ${shortIdOf(adoption)}: freshness compares the whole tree`;
  }
  const left =
    dropped.length === 0 ? "" : `, the working tree ${dropped.map((name) => `\`${name}\``).join(", ")} left out`;
  return `  narrowed by adoption ${shortIdOf(adoption)}: freshness compares ${subjects.join(", ")}${left}`;
}

const OUTPUT_TAIL_LINES = 5;

function toDerivationNode(json: DerivationJson): DerivationNode {
  return {
    hop: { label: json.label, id: json.id, decidedBy: json.decidedBy, beat: json.beat },
    children: json.children.map(toDerivationNode),
  };
}

interface NamedRuling {
  readonly record: RulingRecord;
  readonly authority: string;
  readonly principals: readonly string[];
  /** Whether the ruling naming it is the succession that counts. */
  readonly retired: boolean;
}

/** Every ruling on the slot `supersedes` reaches, read ahead so `nodeOf` stays synchronous; a name
 * that is no ruling on the slot is not walked, and no record names an id derived from its bytes. */
async function rulingsNamedBeneath(
  opened: Workspace,
  slot: string,
  successor: RecordId,
  supersedes: readonly RecordId[],
): Promise<ReadonlyMap<string, NamedRuling>> {
  const weighed = new Map((await weighedRulingsFor(opened, slot)).map((ruling) => [ruling.id as string, ruling]));
  const named = new Map<string, NamedRuling>();
  const pending = supersedes.map((name) => ({ name, by: successor }));
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const ruling = weighed.get(next.name);
    if (ruling === undefined) {
      continue;
    }
    // One node per id: a name is marked superseded where any successor walking to it counted.
    named.set(next.name, {
      record: ruling.record,
      authority: ruling.tier ?? "contested-authority",
      principals: ruling.principals,
      retired: ruling.retiredBy === next.by || named.get(next.name)?.retired === true,
    });
    pending.push(...ruling.record.supersedes.map((name) => ({ name, by: ruling.id })));
  }
  return named;
}

function testimonyFacts({ model, snapshot, brief, crossing }: WhyTestimony): string[] {
  return [`model ${model}${snapshot === null ? "" : ` (${snapshot})`}`, `brief ${shortIdOf(brief)}`, crossing];
}

function runFacts(run: WhyRun): string {
  const trees = run.trees.map((tree) => `${tree.name} ${tree.digest.slice(0, 12)}`);
  const testimony = run.testimony === undefined ? [] : testimonyFacts(run.testimony);
  const ran = run.cited ? [run.command.join(" ")] : [commandLine(run.command), `exit ${run.exitCode}`];
  return [...ran, ...trees, ...testimony].join(" · ");
}

function testimonyOf(run: PerformedRunRecord): WhyTestimony | undefined {
  const model = run.observation.resolved.find((resolved) => resolved.mediaType === MODEL_MEDIA_TYPE);
  const brief = run.recipe.substrates.find((substrate) => substrate.mediaType === BRIEF_MEDIA_TYPE);
  const attestOnly = run.determinism === "nondeterministic";
  if (run.runKind !== "testimony" || !attestOnly || model?.uri === undefined || brief?.digest?.sha256 === undefined) {
    return undefined;
  }
  return {
    model: model.uri,
    snapshot: model.annotations?.["snapshot"] ?? null,
    brief: `sha256:${brief.digest.sha256}`,
    crossing: "attest-only",
  };
}

function policyLines(run: WhyRun): string[] {
  return run.policy === undefined ? [] : [`policy refuses to count it elsewhere: ${run.policy}`];
}

function tailLines(run: WhyRun): string[] {
  return run.outputTail === null || run.outputTail.length === 0
    ? []
    : [
        run.cited ? "the passage, last lines, as it was read:" : "output, last lines, as the command printed them:",
        ...run.outputTail.map((line) => `  ${line}`),
      ];
}

const CHANGE_WORDS: Readonly<Record<WhyChangedFile["change"], string>> = {
  added: "added",
  changed: "changed",
  removed: "removed",
};

function changedLine({ since, exitCode, files, readings }: WhyChanged): string {
  const before = `last answered otherwise by run ${shortIdOf(since)} (exit ${exitCode})`;
  const moved = readings.map(({ subject, from, to }) => `${subjectText(subject)} moved from ${from} to ${to}`);
  if (files === null) {
    return [`${before}; its files are not held on this machine to compare`, ...moved].join("; ");
  }
  const edited = files.map(({ path, change }) => `${path} ${CHANGE_WORDS[change]}`);
  if (edited.length === 0 && moved.length === 0) {
    return `${before}, on the same files: nothing it reads moved, so the command itself answers differently`;
  }
  return `${before}; since then ${[...moved, ...edited].join(", ")}`;
}

function renderFamilyWhyText(output: ClaimWhyOutput): string {
  const members = output.members ?? [];
  const over = output.elsewhere === undefined ? "" : `, ${elsewhereText(output.elsewhere)}`;
  return [
    `${markOf(output.label)} ${output.label}${output.reason === null ? "" : ` (${output.reason})`} · ${output.statement}, over ${members.length} ${members.length === 1 ? "target" : "targets"}${over}:`,
    ...members.flatMap((member) =>
      renderClaimWhyText(member)
        .split("\n")
        .map((line) => `  ${line}`),
    ),
    ...(output.notes ?? []),
  ].join("\n");
}

function renderClaimWhyText(output: ClaimWhyOutput): string {
  if (output.members !== undefined) {
    return renderFamilyWhyText(output);
  }
  const reason = output.reason !== null ? ` (${output.reason})` : "";
  const header = [`${markOf(output.label)} ${output.label}${reason} · ${output.statement} (${output.short})`];
  const detail = [
    ...(output.elsewhere === undefined ? [] : [`  ${elsewhereText(output.elsewhere)}`]),
    ...(output.control === undefined ? [] : [`  ${output.control.sentence}`]),
    ...(output.detail !== undefined ? [`  ${output.detail}`] : []),
    ...(output.hint !== undefined ? [`  ${output.hint}`] : []),
    ...(output.narrowing === undefined ? [] : [narrowingLine(output.narrowing)]),
    ...(output.notes ?? []).map((note) => `  ${note}`),
  ];
  const after = [
    ...(output.changed === undefined ? [] : [`  ${changedLine(output.changed)}`]),
    ...(output.rerun === undefined ? [] : [`  rerun: ${output.rerun}`]),
  ];
  const rulings = (output.rulings ?? []).map((ruling) => {
    const uncounted = ruling.uncounted === undefined ? "" : ` · ${UNCOUNTED_TEXT[ruling.uncounted]}`;
    return `  ruling ${shortIdOf(ruling.id)} · ${formatRulingVerdict(ruling.verdict, ruling.authority, ruling.names)}${uncounted}`;
  });
  if (output.derivation !== undefined) {
    const runs = new Map(output.runs.map((run) => [run.id, run]));
    const tree = kernelRenderText(toDerivationNode(output.derivation), (hop) => {
      const run = hop.label === "run" ? runs.get(hop.id) : undefined;
      return run === undefined ? [] : [runFacts(run), ...policyLines(run), ...tailLines(run)];
    });
    return [...header, ...detail, tree, ...after].join("\n");
  }
  const runs = output.runs.flatMap((run) => [
    `  run ${shortIdOf(run.id)} · ${runFacts(run)}${run.agrees ? "   (agrees)" : ""}`,
    ...[...policyLines(run), ...tailLines(run)].map((line) => `    ${line}`),
  ]);
  return [...header, ...detail, ...rulings, ...runs, ...after].join("\n");
}

/** A narrowing as `why` names it, with the working trees the claim's runs stand on and its
 * freshness leaves out, none once it is withdrawn. */
function whyNarrowing(narrowing: Narrowing, runs: ReadonlyMap<RecordId, PerformedRunRecord>): WhyNarrowing {
  const adopted = new Set<string>(narrowing.state === "adopted" ? narrowing.subjects : []);
  const dropped = [...runs.values()]
    .filter((run) => dropsTree(run.recipe.substrates, adopted))
    .flatMap((run) => run.recipe.substrates.filter(namesTree).map((descriptor) => descriptor.name!));
  return { ...narrowing, subjects: [...narrowing.subjects], dropped: [...new Set(dropped)].sort() };
}

/** Every run a derivation reaches, in the order it walks them. */
function runIdsIn(node: DerivationJson): string[] {
  return [...(node.label === "run" ? [node.id] : []), ...node.children.flatMap(runIdsIn)];
}

/** A run a ruling was decided over is outside the labelling's own; the store reads it, since this
 * call's own check may have minted it after the fold. */
async function whyRun(
  opened: Workspace,
  labelled: ReadonlyMap<RecordId, PerformedRunRecord>,
  id: RecordId,
  agrees: boolean,
): Promise<WhyRun> {
  const run = labelled.get(id) ?? performedRun(id, (await opened.store.read(id, "run")) as RunRecord);
  const { observation } = run;
  const asBlob = observation.resolved.some((resolved) => resolved.annotations?.["storage"] === "blob");
  const output = typeof observation.output === "string" && !asBlob ? observation.output.trimEnd() : null;
  const testimony = testimonyOf(run);
  const floor = allow(opened.policy, floorAction(id, opened, null));
  return {
    ...(floor.ok ? {} : { policy: floor.reason }),
    id,
    command: run.recipe.command,
    exitCode: observation.exitCode,
    agrees,
    trees: run.recipe.substrates.flatMap((descriptor, position) => {
      const digest = observation.resolved[position]?.digest?.gitTree;
      return digest !== undefined && descriptor.name !== undefined ? [{ name: descriptor.name, digest }] : [];
    }),
    outputTail: output === null ? null : output === "" ? [] : output.split("\n").slice(-OUTPUT_TAIL_LINES),
    ...(testimony === undefined ? {} : { testimony }),
    ...(run.runKind === "citation" ? { cited: true as const } : {}),
  };
}

const WHY_RUN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["id", "command", "exitCode", "trees", "agrees", "outputTail"],
  properties: {
    id: { type: "string" },
    command: { type: "array", items: { type: "string" } },
    exitCode: { type: "integer" },
    trees: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["name", "digest"],
        properties: { name: { type: "string" }, digest: { type: "string" } },
      },
    },
    agrees: { type: "boolean" },
    outputTail: { oneOf: [{ type: "null" }, { type: "array", items: { type: "string" } }] },
    cited: { const: true },
    testimony: {
      type: "object",
      additionalProperties: false,
      required: ["model", "snapshot", "brief", "crossing"],
      properties: {
        model: { type: "string" },
        snapshot: { type: ["string", "null"] },
        brief: { type: "string" },
        crossing: { const: "attest-only" },
      },
    },
    policy: { type: "string" },
  },
} as const;

const WHY_RULING_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["id", "verdict", "authority", "principals", "names"],
  properties: {
    id: { type: "string" },
    verdict: { enum: ["holds", "fails"] },
    authority: { type: "string" },
    principals: { type: "array", items: { type: "string" } },
    names: { type: "array", items: { type: "string" } },
    uncounted: { enum: [...UNCOUNTED] },
  },
} as const;

const DERIVATION_HOP_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["label", "id", "decidedBy", "beat", "children"],
  properties: {
    label: { type: "string" },
    id: { type: "string" },
    decidedBy: { type: "string" },
    beat: { type: ["string", "null"] },
    children: { type: "array", items: { $ref: "#/$defs/hop" } },
  },
} as const;

const WHY_RESULT_PROPERTIES = {
  statement: { type: "string" },
  label: { enum: ["holds", "fails", "open"] },
  reason: { type: ["string", "null"] },
  short: { type: "string" },
  via: { type: "string" },
  target: { type: "string" },
  control: CONTROL_ANSWER_SCHEMA,
  detail: { type: "string" },
  hint: { type: "string" },
  moves: STATUS_MOVES_SCHEMA,
  runs: { type: "array", items: WHY_RUN_SCHEMA },
  changed: {
    type: "object",
    additionalProperties: false,
    required: ["since", "exitCode", "files", "readings"],
    properties: {
      since: { type: "string" },
      exitCode: { type: "integer" },
      readings: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["subject", "from", "to"],
          properties: { subject: { type: "string" }, from: { type: "string" }, to: { type: "string" } },
        },
      },
      files: {
        oneOf: [
          { type: "null" },
          {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["path", "change"],
              properties: { path: { type: "string" }, change: { enum: ["added", "changed", "removed"] } },
            },
          },
        ],
      },
    },
  },
  rerun: { type: "string" },
  rulings: { type: "array", minItems: 1, items: WHY_RULING_SCHEMA },
  derivation: { $ref: "#/$defs/hop" },
  notes: { type: "array", items: { type: "string" } },
  narrowing: {
    type: "object",
    additionalProperties: false,
    required: ["state", "adoption", "subjects", "dropped"],
    properties: {
      state: { enum: ["adopted", "lapsed", "withdrawn"] },
      adoption: { type: "string" },
      reason: { type: "string" },
      subjects: { type: "array", items: { type: "string" } },
      dropped: { type: "array", items: { type: "string" } },
    },
  },
  elsewhere: { type: "string" },
} as const;

/** `claim.why@8`: the derivation behind a claim's computed status, walked down to its receipts. */
export const claimWhy: OperationDescriptor<ClaimWhyInput, ClaimWhyOutput> = {
  id: "claim.why",
  version: versionString("8"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["claim"],
    properties: {
      claim: { type: "string", description: "a claim: its sentence, slot, id or short id" },
      full: { type: "boolean", description: "the whole derivation tree, each run's details beneath its run" },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["statement", "label", "reason", "via", "runs"],
    properties: {
      ...WHY_RESULT_PROPERTIES,
      members: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["statement", "label", "reason", "short", "via", "runs", "target"],
          properties: WHY_RESULT_PROPERTIES,
        },
      },
    },
    $defs: { hop: DERIVATION_HOP_SCHEMA },
  },
  effect: "performs",
  authority: null,
  plans: true,
  readsClaims: true,
  reasons: ["declaration-conflict", "invalid-input", "no-such-record", "sibling-conflict"],
  documentation:
    "For when someone asks how you know, or before you hand something over: shows what a claim rests on, each run behind it with its command, the files it read and its exit code, and with full the whole derivation.",
  cli: {
    verb: "why",
    positional: ["claim"],
    flags: ["full"],
    describe:
      "say why a claim holds, fails or is open: what it rests on, what changed and how to rerun it; --script writes it as proof for a stranger",
  },
  renderText: renderClaimWhyText,
  exitCode: () => 0,
  async handler(input, context) {
    const family = await familyNamed(context, input.claim);
    if (family === null) {
      return claimWhyOf(input, context);
    }
    const members: ClaimWhyOutput[] = [];
    for (const { slot, target } of family.members) {
      const { elsewhere: _, ...member } = await claimWhyOf({ ...input, claim: slot }, context, true);
      members.push({ ...member, target });
    }
    const output: Omit<ClaimWhyOutput, "short"> = {
      statement: familyHeading(
        input.claim,
        family.members.map(({ target }) => target),
      ),
      label: familyLabel(members.map(({ label }) => label)),
      reason: members.find(({ label }) => label === "open")?.reason ?? null,
      via: `a family of ${members.length} targets`,
      runs: [],
      members,
      ...(await familyNotes(context, family.members)),
      ...(family.elsewhere === undefined ? {} : { elsewhere: family.elsewhere }),
    };
    return output as ClaimWhyOutput;
  },
};

function treeOf(run: PerformedRunRecord): string | undefined {
  const position = run.recipe.substrates.findIndex(namesTree);
  return position === -1 ? undefined : run.observation.resolved[position]?.digest?.gitTree;
}

const CHANGE_OF_STATUS: Readonly<Record<string, WhyChangedFile["change"]>> = { A: "added", D: "removed" };

/** Between the latest earlier receipt whose exit differs from the answering run's and that run,
 * the files their trees hold apart; absent where every earlier receipt answered alike. */
async function changedSince(
  opened: Workspace,
  claimId: RecordId,
  claim: ClaimRecord,
  answering: PerformedRunRecord,
): Promise<WhyChanged | undefined> {
  const started = answering.observation.startedAt;
  if (started === undefined) {
    return undefined;
  }
  const other = checkReceiptsOf(opened.index, DECLARATIVE_RULE, claimId, claim)
    .filter(
      ({ record, startedAt }) =>
        record.runKind === "run" &&
        startedAt !== null &&
        startedAt < started &&
        record.observation.exitCode !== answering.observation.exitCode,
    )
    .sort((a, b) => (a.startedAt! < b.startedAt! ? 1 : -1))[0];
  if (other === undefined) {
    return undefined;
  }
  const before = performedRun(other.recordId, other.record);
  const [from, to] = [treeOf(before), treeOf(answering)];
  let files: WhyChangedFile[] | null = null;
  if (from !== undefined && to !== undefined) {
    try {
      const changes = from === to ? [] : await gitDiffTreeRaw(await treesContext(opened), from, to);
      files = changes.map(({ status, path }) => ({ path, change: CHANGE_OF_STATUS[status] ?? "changed" }));
    } catch {
      files = null;
    }
  }
  const earlier = new Map(readingsCited(before).map(({ subject, value }) => [subject, value]));
  const readings = readingsCited(answering).flatMap(({ subject, value }) => {
    const from = earlier.get(subject);
    return from === undefined || from === value ? [] : [{ subject, from, to: value }];
  });
  return { since: other.recordId, exitCode: before.observation.exitCode, files, readings };
}

/** What a person types to see the answer themselves: a run's command from where it ran. */
function rerunOf(run: PerformedRunRecord): string | undefined {
  if (run.runKind !== "run") {
    return undefined;
  }
  const directory = run.recipe.workingDirectory;
  const line = commandLine(run.recipe.command);
  return directory === "." ? line : `cd ${commandLine([directory])} && ${line}`;
}

async function claimWhyOf(
  input: ClaimWhyInput,
  context: OperationContext,
  withinFamily = false,
): Promise<ClaimWhyOutput> {
  const opened = await openWorkspace(context);
  const labelled = await labelledClaim(opened, input.claim, context.mode === "plan" ? "recorded" : "perform");
  const {
    indexed,
    status,
    labelling,
    argumentsById,
    runIdByArgumentId,
    runs,
    rulingsById,
    attestationsByRulingId,
    detail,
    hint,
    moves,
    narrowing,
    unsettledBy,
  } = labelled;
  const control = memberControl(labelled);
  const elsewhere = elsewhereAt(opened.index, indexed.slot, await namesHere(opened));

  const answering =
    status.label === "open" ? (status.reason === "undecided" ? unsettledBy : undefined) : decidingRun(labelled);
  const answeringRecord = answering?.record;
  const changed =
    answeringRecord === undefined
      ? undefined
      : await changedSince(opened, indexed.id, indexed.record as ClaimRecord, answeringRecord);
  const rerun = answeringRecord === undefined ? undefined : rerunOf(answeringRecord);
  const agreeingRuns = new Set(status.comparison.corroborated.flatMap((id) => runIdByArgumentId.get(id) ?? []));
  const answer = async (derivation: DerivationJson | null): Promise<ClaimWhyOutput> => {
    // A run that could not decide argues nothing, so it is listed beside the arguments.
    const unsettled = unsettledBy === undefined ? [] : [unsettledBy.id];
    const claim = indexed.record as ClaimRecord;
    const notes = [...(await blindImageLines(opened, claim)), ...(withinFamily ? [] : await newerTagLines([claim]))];
    const runIds =
      derivation === null ? [...new Set([...runIdByArgumentId.values(), ...unsettled])] : runIdsIn(derivation);
    const live =
      status.label === "open"
        ? (await weighedRulingsFor(opened, indexed.slot)).filter((ruling) => ruling.retiredBy === null)
        : [];
    const unvouchedContests =
      status.label === "open" && status.reason === "contested-authority" && live.some((ruling) => ruling.tier === null);
    const rulings: WhyRuling[] = live.map((ruling) => {
      const uncounted: Uncounted | null =
        ruling.tier === null ? "unvouched" : unvouchedContests ? "contested-by-unvouched" : null;
      return {
        id: ruling.id,
        verdict: ruling.record.verdict,
        authority: ruling.tier ?? "contested-authority",
        principals: ruling.principals,
        names: ruling.principals.map((principal) => shownPrincipal(opened.allowedSigners, principal)),
        ...(uncounted === null ? {} : { uncounted }),
      };
    });
    return {
      statement: renderedTextOf((indexed.record as ClaimRecord).rendering),
      label: status.label,
      reason: status.label === "open" ? status.reason : null,
      short: shortIdOf(indexed.slot),
      via: status.comparison.via,
      ...(detail !== undefined ? { detail } : {}),
      ...(hint !== undefined ? { hint } : {}),
      ...(moves !== undefined ? { moves } : {}),
      ...(rulings.length > 0 ? { rulings } : {}),
      runs: await Promise.all(
        runIds.map((id) => whyRun(opened, runs, id as RecordId, agreeingRuns.has(id as RecordId))),
      ),
      ...(changed === undefined ? {} : { changed }),
      ...(rerun === undefined ? {} : { rerun }),
      ...(input.full === true && derivation !== null ? { derivation } : {}),
      ...(narrowing === undefined ? {} : { narrowing: whyNarrowing(narrowing, runs) }),
      ...(control === undefined ? {} : { control }),
      ...(notes.length === 0 ? {} : { notes }),
      ...(elsewhere === undefined ? {} : { elsewhere }),
    };
  };

  // Read structurally off the rulings and the floor, never by matching the comparison's wording.
  const winningRuling = rulingsById.get(status.comparison.winner);
  const winningFloor =
    !winningRuling && opened.floor && status.comparison.winner === opened.floor.id ? opened.floor : undefined;
  const winningArgument = winningRuling || winningFloor ? undefined : argumentsById.get(status.comparison.winner);

  // Nothing decided an open claim, so a walk from its comparison's winner would read as decided.
  if (status.label === "open") {
    return answer(null);
  }
  if (!winningRuling && !winningFloor && !winningArgument) {
    throw new Error(`claim ${indexed.slot}: no winning argument for a ${status.label} status`);
  }

  let source: DerivationSource;

  if (winningFloor) {
    // The floor names no principal or reason, so its rival is an evidence hop, not a set-aside.
    const floorId = winningFloor.id;
    const rivalArgument = status.comparison.rival ? argumentsById.get(status.comparison.rival) : undefined;
    const rivalRunId = rivalArgument ? runIdByArgumentId.get(rivalArgument.id) : undefined;
    // From the store, not the fold: this call's own check may have minted the run.
    const rivalRun = rivalRunId ? ((await opened.store.read(rivalRunId, "run")) as RunRecord) : undefined;

    source = {
      nodeOf(id) {
        if (id === indexed.slot) {
          return {
            kind: "claim",
            decidedBy: status.comparison.via,
            beat: status.comparison.rival,
            childIds: [floorId],
          };
        }
        if (id === floorId) {
          return {
            kind: FLOOR_HOP_LABEL,
            decidedBy: formatFloorDecision(winningFloor.commit),
            beat: null,
            childIds: rivalArgument ? [rivalArgument.id] : [],
          };
        }
        if (rivalArgument && id === rivalArgument.id) {
          return {
            kind: "evidence",
            decidedBy: rivalArgument.evidenceKind,
            beat: null,
            childIds: rivalRunId ? [rivalRunId] : [],
          };
        }
        if (rivalRunId && id === rivalRunId) {
          return { kind: "run", decidedBy: rivalRun!.runKind, beat: null, childIds: [] };
        }
        throw new Error(`claim ${indexed.slot}: no derivation node for id: ${id}`);
      },
    };
  } else if (winningRuling) {
    // A ruling's children are the records it was decided over and the rulings it superseded.
    const rulingId = status.comparison.winner;
    const rivalArgument = status.comparison.rival ? argumentsById.get(status.comparison.rival) : undefined;
    const rivalRunId = rivalArgument ? runIdByArgumentId.get(rivalArgument.id) : undefined;

    // Who ruled lives on the attestations; the one vouching stands for the ruling's time.
    const attestations = attestationsByRulingId.get(rulingId) ?? [];
    const vouching = vouchingAttestation(
      { id: rulingId },
      attestations,
      await grantsOf(opened, attestations),
      ANY_SCOPE,
    );
    const primaryAttestation = vouching?.attestation ?? null;
    const authorityLabel = vouching?.class ?? "contested-authority";

    // Evidence alone reaches holds, so a ruling conflicting with that sets the rival run aside.
    const setAside =
      rivalRunId && primaryAttestation && rulingConflicts(winningRuling.verdict, "holds")
        ? mintSetAside(
            { id: rulingId, principal: primaryAttestation.principal, decidedAt: primaryAttestation.at },
            rivalRunId,
            renderedTextOf(winningRuling.reason),
          )
        : null;

    // A ruling rests on its claim and on testimony's attestations too, so a read need not be a run.
    const readIds = winningRuling.reads;
    const readRecords = new Map<RecordId, MusaiRecord>();
    for (const readId of readIds) {
      readRecords.set(readId, opened.read(readId));
    }
    // A named ruling's reads are not walked: it decided nothing that stands.
    const namedRulings = await rulingsNamedBeneath(
      opened,
      indexed.slot,
      rulingId as RecordId,
      winningRuling.supersedes,
    );
    const namedBeneath = (supersedes: readonly RecordId[]) => supersedes.filter((name) => namedRulings.has(name));

    const shown = (principal: string): string => shownPrincipal(opened.allowedSigners, principal);
    source = {
      nodeOf(id) {
        if (id === indexed.slot) {
          return {
            kind: "claim",
            decidedBy: status.comparison.via,
            beat: status.comparison.rival,
            childIds: [rulingId],
          };
        }
        if (id === rulingId) {
          return {
            kind: RULING_HOP_LABEL,
            decidedBy: formatRulingDecision(
              authorityLabel,
              attestations.map((attestation) => shown(attestation.principal)),
            ),
            beat: null,
            childIds: [...readIds, ...namedBeneath(winningRuling.supersedes)],
          };
        }
        const named = namedRulings.get(id);
        if (named !== undefined) {
          return named.retired
            ? {
                kind: SUPERSEDED_HOP_LABEL,
                decidedBy: formatRulingVerdict(named.record.verdict, named.authority, named.principals.map(shown)),
                beat: null,
                childIds: namedBeneath(named.record.supersedes),
              }
            : {
                kind: RULING_HOP_LABEL,
                decidedBy: formatRulingDecision(named.authority, named.principals.map(shown)),
                beat: null,
                childIds: namedBeneath(named.record.supersedes),
              };
        }
        const readRecord = readRecords.get(id as RecordId);
        if (readRecord !== undefined) {
          if (setAside && id === rivalRunId) {
            return {
              kind: SET_ASIDE_HOP_LABEL,
              decidedBy: formatSetAsideDecision(shown(setAside.principal), setAside.reason),
              beat: null,
              childIds: [],
            };
          }
          // A claim or an attestation carries no `runKind`, so it reads as its record kind.
          const decidedBy = readRecord.kind === "run" ? readRecord.runKind : "read by the ruling";
          return { kind: readRecord.kind, decidedBy, beat: null, childIds: [] };
        }
        throw new Error(`claim ${indexed.slot}: no derivation node for id: ${id}`);
      },
    };
  } else {
    const winner = winningArgument!;
    const runId = runIdByArgumentId.get(winner.id);
    if (runId === undefined) {
      throw new Error(`claim ${indexed.slot}: the winning node ${winner.id} names no run to walk down to`);
    }
    const run = runs.get(runId)!;
    const agreeing = new Map(
      status.comparison.corroborated.map((argumentId) => {
        const agreeingRunId = runIdByArgumentId.get(argumentId)!;
        return [argumentId, { runId: agreeingRunId, run: runs.get(agreeingRunId)! }] as const;
      }),
    );
    const agreeingByRun = new Map([...agreeing.values()].map((entry) => [entry.runId as string, entry.run]));

    // A claim never stands as its own loser; the hop below names what beat it.
    source = {
      nodeOf(id) {
        if (id === indexed.slot) {
          const beat = status.comparison.rival === indexed.slot ? null : status.comparison.rival;
          return { kind: "claim", decidedBy: status.comparison.via, beat, childIds: [winner.id, ...agreeing.keys()] };
        }
        const agreeingArgument = agreeing.get(id);
        if (agreeingArgument !== undefined) {
          const evidenceKind = argumentsById.get(id)!.evidenceKind;
          return { kind: "evidence", decidedBy: evidenceKind, beat: null, childIds: [agreeingArgument.runId] };
        }
        const agreeingRun = agreeingByRun.get(id);
        if (agreeingRun !== undefined) {
          return { kind: "run", decidedBy: agreeingRun.runKind, beat: null, childIds: [] };
        }
        if (id === winner.id) {
          return {
            kind: "evidence",
            decidedBy: winner.evidenceKind,
            beat: status.comparison.rival,
            childIds: [runId],
          };
        }
        if (id === runId) {
          return { kind: "run", decidedBy: run.runKind, beat: null, childIds: [] };
        }
        throw new Error(`claim ${indexed.slot}: no derivation node for id: ${id}`);
      },
    };
  }

  return answer(renderJson(walkWitnesses(labelling, source, indexed.slot)));
}
