import { dirname } from "node:path";
import type { Workspace } from "@musai/api-core";
import {
  type Argument,
  type AttackEdge,
  answeringExitsOf,
  buildAdmissionWorkspace,
  type CheckedAuthority,
  type ClaimStatus,
  citedReadingMoves,
  citedReadings,
  type Defence,
  defendMoves,
  deriveSiblingVerdicts,
  dropsTree,
  EVIDENCE_ORDER,
  type EvaluateClaim,
  type EvaluateRuling,
  type EvidenceHop,
  type EvidenceKind,
  evaluate,
  evidenceKindOf,
  type FloorRuling,
  givesPrincipalClass,
  type HeldReading,
  holdingSibling,
  installedModules,
  type Labelling,
  makerFirst,
  namesAmong,
  OperationError,
  type ReadingMove,
  type RuleVerdict,
  type RulingAuthority,
  readDeclarativeParameters,
  readingMoves,
  readsClock,
  rulesNamedBy,
  runRestartLoop,
  type SiblingClaim,
  type SiblingRuling,
  tooWide,
  type Validity,
  validity,
  verifiedAttestationFor,
  weakestLink,
  weighedRulingsFor,
} from "@musai/api-core";
import type { IndexDb, IndexedClaim, IndexedContribution, IndexedRuling } from "@musai/fold";
import { invocationLimitsFromSlots, invokerFromModuleHost, pointFor, readSlotDeclarations } from "@musai/modules";
import {
  ANY_SCOPE,
  type AttestationRecord,
  type ClaimRecord,
  type EvidenceEdge,
  exactDecimal,
  type NextCall,
  namesFolder,
  type PerformedRunRecord,
  parseInvariance,
  performedRun,
  READS_ANNOTATION,
  REVERTED_ANNOTATION,
  type RecordId,
  type ResourceDescriptor,
  type RulingRecord,
  type RunRecord,
  recipeOfReadKey,
  renderSelector,
  repositoryNamedBy,
  slotOfReadKey,
  type Timestamp,
  TREE_SUBJECT,
} from "@musai/records";
import {
  BindingError,
  checkoutBindingsFor,
  movedSecretReads,
  namesTree,
  probeSubject,
  RunRefusedError,
  readBindings,
  readingsOfResolved,
  readsCheckoutOnly,
  rereadInput,
  resolveSubstrates,
  secretReadId,
  subjectText,
} from "@musai/run";
import { listKeys, placesNamed, readKeyFile } from "@musai/store";
import { type Narrowing, narrowingOf, standingAdoptions } from "./adoptions.js";
import { isReadClaim, type ReadFreshness, readFreshness } from "./cite.js";
import {
  CHECK_CLAIM_TYPE,
  checkProgramsOf,
  claimSlotNamed,
  elsewhereText,
  forkRemedy,
  namesHere,
  shortIdOf,
} from "./claim-ref.js";
import { DECLARATIVE_RULE, DROPPED_CLAIM_TYPE } from "./core.js";
import {
  type ConcludedCheck,
  checkEvaluation,
  concludedCheck,
  evaluationRecipe,
  type IndexedEvaluation,
  mintEvaluation,
  movedReads,
  recordedEvaluation,
} from "./evaluation.js";
import { missedProgramOf, missingProgramHere, programHolderOf } from "./missing-program.js";
import { nearClaims } from "./near-claims.js";
import { CLAIM_STATUS_OPERATION, RENDER_MARKDOWN_OPERATION } from "./operation-ids.js";

/** The checks one call performed, by claim, which the fold it reads does not hold yet. */
type PerformedChecks = ReadonlyMap<RecordId, ConcludedCheck | null>;

/** What a ruling over `covered` rests on now: each claim, the runs its status reads, and each
 * attestation of a testimony maker's class, so a later landing stales it only where those move. */
export function rulingReads(
  opened: Workspace,
  covered: readonly IndexedClaim[],
  performed: PerformedChecks = new Map(),
): RecordId[] {
  const reads = covered.flatMap((claim) => {
    const record = claim.record as ClaimRecord;
    const own = performed.get(claim.id);
    const check = own === undefined ? concludedCheck(opened.index, record, () => true) : own;
    const runs = [...record.evidence.map((edge) => edge.run), ...(check?.receipts ?? [])];
    return [claim.id, ...runs.flatMap((run) => [run, ...makerAttestations(opened, run, check)])];
  });
  return [...new Set(reads)].sort();
}

/** A claim and the other members of its menu, each a ruling on one of them rests on. */
export function coveredByMenu(opened: Workspace, claim: IndexedClaim, group: string): IndexedClaim[] {
  return [claim, ...opened.index.claimsInGroup(group).filter(({ id }) => id !== claim.id)];
}

function makerAttestations(opened: Workspace, run: RecordId, check: ConcludedCheck | null): RecordId[] {
  // A check's receipt may be one this call performed, unfolded yet, and is never a testimony.
  if (check?.receipts.includes(run) || (opened.read(run) as RunRecord).runKind !== "testimony") {
    return [];
  }
  const giving = opened.index.attestationsBySubject(run).filter(({ record }) => givesPrincipalClass(record));
  const makerClass = makerFirst(giving)?.record.principalClass;
  return giving.filter(({ record }) => record.principalClass === makerClass).map(({ id }) => id);
}

/** The weight every evidence argument carries: an edge declares none, so edges compare by kind. */
export const EVIDENCE_ARGUMENT_WEIGHT = exactDecimal("1");

export interface LabelledClaim {
  readonly indexed: NonNullable<ReturnType<IndexDb["claimAtSlot"]>>;
  readonly status: ClaimStatus;
  readonly labelling: Labelling;
  readonly argumentsById: ReadonlyMap<string, Argument>;
  readonly runIdByArgumentId: ReadonlyMap<string, RecordId>;
  /** Every run `runIdByArgumentId` names, as this labelling read it. */
  readonly runs: ReadonlyMap<RecordId, PerformedRunRecord>;
  readonly rulingsById: ReadonlyMap<string, RulingRecord>;
  /** Every attestation behind each ruling; two principals agreeing on one ruling both appear. */
  readonly attestationsByRulingId: ReadonlyMap<string, readonly AttestationRecord[]>;
  /** The rule that concluded the claim and the runs its conclusion rests on, the first deciding. */
  readonly concluded?: { readonly rule: IndexedContribution; readonly runs: readonly RecordId[] };
  /** Why the claim reads open, when its gate or its own check said why, or which sibling's
   * unrun check the ruling deciding it waits on. */
  readonly detail?: string;
  /** The program the deciding run seems to have missed, where its exit and output say so. */
  readonly hint?: string;
  /** The first receipt of an open check, whose output may say why it decided nothing. */
  readonly unsettledBy?: { readonly id: RecordId; readonly record: PerformedRunRecord };
  /** Every receipt the concluding rule read, in the order its recipes are declared. */
  readonly ruleRuns?: readonly { readonly id: RecordId; readonly record: PerformedRunRecord }[];
  /** Read open without performing, its check judged by no evaluation here. */
  readonly unchecked?: true;
  /** Read without performing, the applicable check no evaluation by this installed rule judged. */
  readonly unevaluated?: { readonly rule: string };
  /** Holds, defended: the invariance claims that covered what moved under it, in id order. */
  readonly defendedBy?: readonly RecordId[];
  /** What moved, lapsed or was not read again under a stale, expired, unmeasured or defended
   * claim, per subject. */
  readonly moves?: readonly StatusMove[];
  /** The narrowing a person adopted for it, under which its freshness leaves the tree out, or
   * the one they withdrew, returning it to the whole tree. */
  readonly narrowing?: Narrowing;
}

/** `perform` runs a claim's check; `recorded` reads its packed evaluation, and `reread` so too with
 * inputs outside the tree read again, neither invoking a rule; `none` reports what is settled. */
export type Evaluation = "perform" | "recorded" | "reread" | "none";

/** A ruling an attestation vouches for, with its checked authority and when it was made. */
export interface VouchedRuling extends IndexedRuling {
  readonly authority: CheckedAuthority;
  readonly decidedAt: Timestamp;
}

/** The rulings on a slot an attestation vouches for. */
export async function vouchedRulingsFor(opened: Workspace, slot: string): Promise<readonly VouchedRuling[]> {
  const vouched: VouchedRuling[] = [];
  for (const ruling of await weighedRulingsFor(opened, slot)) {
    if (ruling.retiredBy === null && ruling.tier !== null) {
      vouched.push({ id: ruling.id, record: ruling.record, authority: ruling.tier, decidedAt: ruling.decidedAt! });
    }
  }
  return vouched;
}

/** The members of `group` that apply here; only these are on the menu. */
export async function applyingMembers(opened: Workspace, group: string): Promise<readonly IndexedClaim[]> {
  const knownClaimTypes = declaredClaimTypes(opened);
  const applying: IndexedClaim[] = [];
  for (const member of opened.index.claimsInGroup(group)) {
    const record = member.record as ClaimRecord;
    const named = ruleNamedBy(opened, member.slot, record);
    if ((await applicabilityOf(opened, record, named, knownClaimTypes)).outcome === "valid") {
      applying.push(member);
    }
  }
  return applying;
}

/** A menu's members and the vouched rulings on those that apply. */
interface GroupRulings {
  readonly group: string;
  readonly siblings: readonly SiblingClaim[];
  readonly every: readonly SiblingRuling[];
}

/** A ruling on one claim counts for a group only where that claim names it, so a contributor at a
 * member's slot naming none rules nothing on the menu. */
function rulesInGroup(opened: Workspace, ruling: RulingRecord, group: string): boolean {
  return !("claim" in ruling.over) || (opened.read(ruling.over.claim) as ClaimRecord).exclusiveGroup === group;
}

async function groupRulings(opened: Workspace, group: string): Promise<GroupRulings> {
  const every: SiblingRuling[] = [];
  for (const member of await applyingMembers(opened, group)) {
    for (const ruling of await vouchedRulingsFor(opened, member.slot)) {
      if (!rulesInGroup(opened, ruling.record, group)) {
        continue;
      }
      const sibling: SiblingRuling = {
        id: ruling.id,
        claim: member.slot,
        authority: ruling.authority,
        decidedAt: ruling.decidedAt,
        verdict: ruling.record.verdict,
      };
      every.push(sibling);
    }
  }
  const siblings = opened.index.claimsInGroup(group).map((member) => ({ id: member.slot, exclusiveGroup: group }));
  return { group, siblings, every };
}

/** The member of `group` its vouched rulings make hold, or `null`. */
export async function groupHolder(opened: Workspace, group: string): Promise<{ readonly slot: string } | null> {
  const rulings = await groupRulings(opened, group);
  const holder = holdingSibling(group, rulings.siblings, rulings.every, opened.floor);
  return holder === null ? null : { slot: holder.member };
}

/** Whether a sibling of `ownSlot` holds as this view reads the menu. */
function siblingHoldsElsewhere(menu: GroupRulings, ownSlot: string, floor: FloorRuling | null): boolean {
  return deriveSiblingVerdicts(menu.group, menu.siblings, menu.every, floor).some((entry) => entry.claim === ownSlot);
}

/** The record that dropped the claim at `slot`, where one did. */
function droppedAt(opened: Workspace, slot: string): { readonly id: RecordId; readonly statement: string } | undefined {
  const hex = HEX_SLOT.exec(slot)?.[1];
  if (hex === undefined) {
    return undefined;
  }
  for (const row of opened.index.claimsWithHexPrefix(hex).filter((held) => held.slot === slot)) {
    for (const { successor } of opened.index.successorsOf(row.id)) {
      const record = opened.index.recordById(successor)?.record;
      if (record?.kind === "claim" && record.type === DROPPED_CLAIM_TYPE) {
        return { id: successor, statement: String(record.conditions["statement"]) };
      }
    }
  }
  return undefined;
}

const HEX_SLOT = /^sha256:([0-9a-f]{64})$/;

/** Why nothing answers for a name: the claims it nearly names, each with its state and named as
 * the next call, or that none does; a superseded id names its successors. */
export async function missingClaimRefusal(opened: Workspace, named: string): Promise<OperationError> {
  const refusal = (detail: string, next: readonly NextCall[]) =>
    new OperationError({ reason: "no-such-record", about: [named], detail, next });
  const dropped = droppedAt(opened, named);
  if (dropped !== undefined) {
    return refusal(
      `${shortIdOf(named)}, ${JSON.stringify(dropped.statement)}, was dropped by ${dropped.id}, so no verb answers for it; checking the sentence again makes it afresh`,
      [],
    );
  }
  const successors = opened.index.successorsOf(named as RecordId);
  if (successors.length > 0) {
    const replacements = await Promise.all(
      successors.map(async ({ successor, kind }) => {
        if (kind !== "claim") {
          return { text: `${successor}`, next: [] };
        }
        const record = opened.read(successor) as ClaimRecord;
        const short = shortIdOf(record.slot);
        return {
          text: `${successor} at slot ${record.slot}, short id ${short}`,
          next: [{ operation: CLAIM_STATUS_OPERATION, input: { claim: short } }],
        };
      }),
    );
    return refusal(
      `${named} names a claim that was replaced, superseded by ${replacements.map(({ text }) => text).join(", ")}: ask for that instead`,
      replacements.flatMap(({ next }) => next),
    );
  }
  const near = nearClaims(opened.index, named, await namesHere(opened));
  if (near.length > 0) {
    const offered: string[] = [];
    const places = await placesNamed(opened.localDir);
    for (const { slot, short, statement, elsewhere } of near) {
      const { status } = await labelledClaim(opened, slot, "recorded");
      const state = status.label === "open" ? `open, ${status.reason}` : status.label;
      const over = elsewhere === undefined ? "" : `, ${elsewhereText(places.get(elsewhere) ?? elsewhere)}`;
      offered.push(`  ${short} (${state})${over}: ${JSON.stringify(statement)}`);
    }
    return refusal(
      [
        `no claim here has exactly the sentence ${JSON.stringify(named)}, and none was put in its place; did you mean:`,
        ...offered,
        "ask again by one of these short ids, or by its sentence exactly",
      ].join("\n"),
      near.map(({ short }) => ({ operation: CLAIM_STATUS_OPERATION, input: { claim: short } })),
    );
  }
  return refusal(
    `no claim here answers to ${JSON.stringify(named)}: no check in this workspace was made with that sentence or id, among the claims over every folder it serves, so nothing is known about it yet; checking that sentence with the command that shows it makes the first claim for it, and the step below lists the claims there are`,
    [{ operation: RENDER_MARKDOWN_OPERATION, input: {} }],
  );
}

/** Whether a secret the runs read no longer resolves to its value. A passive read spawns no
 * helper, so a name a helper binds is a credential it does not weigh; unreadable reads as moved. */
async function boundSecretsMoved(opened: Workspace, runs: readonly PerformedRunRecord[]): Promise<boolean> {
  const secret = runs.flatMap((run) =>
    run.observation.bindings.filter(
      (binding) => binding.secret && binding.keyId !== null && binding.keyedHash !== null,
    ),
  );
  if (secret.length === 0) {
    return false;
  }
  try {
    if ((await listKeys(opened.localDir)).length === 0) {
      return false;
    }
    const bindings = await readBindings(opened.localDir);
    const reads = new Set(
      secret
        .filter((binding) => bindings[binding.name]?.command === undefined)
        .map((binding) => secretReadId(binding.name, binding.keyId!, binding.keyedHash!)),
    );
    if (reads.size === 0) {
      return false;
    }
    const literal = new Map(
      Object.entries(bindings)
        .filter(([, source]) => source.value !== undefined)
        .map(([name, source]) => [name, source.value!]),
    );
    const file = await readKeyFile(opened.localDir);
    return movedSecretReads(file, reads, (name) => literal.get(name)).size > 0;
  } catch {
    return true;
  }
}

/** A working tree a run stood on that measures other than its receipt recorded. */
export interface TreeMovement {
  readonly name: string;
  readonly recorded: string | undefined;
  /** `undefined` where this machine cannot measure the tree. */
  readonly measured: string | undefined;
}

/** `declared` resolved now as a run of `substrates` would; `undefined` where it cannot be here. */
async function resolvedNow(
  opened: Workspace,
  substrates: readonly ResourceDescriptor[],
  declared: ResourceDescriptor,
): Promise<ResourceDescriptor | undefined> {
  try {
    const checkouts = await checkoutBindingsFor(substrates, opened.localDir, (await opened.repository())?.top);
    const [resolved] = await resolveSubstrates([declared], checkouts, [dirname(opened.localDir)]);
    return resolved;
  } catch (error) {
    if (!(error instanceof RunRefusedError || error instanceof BindingError)) {
      throw error;
    }
    return undefined;
  }
}

/** The tree a substrate names as it stands now; `undefined` where it cannot be measured here. */
export async function measureTreeNow(opened: Workspace, declared: ResourceDescriptor): Promise<string | undefined> {
  return (await resolvedNow(opened, [declared], declared))?.digest?.gitTree;
}

/** Each measurement a read without performing takes, per opened workspace, which writes nothing
 * into the tree, so every claim it labels is read against one moment. */
const measuredForReads = new WeakMap<Workspace, Map<string, Promise<unknown>>>();

function measuredOnce<T>(opened: Workspace, key: string, measure: () => Promise<T>): Promise<T> {
  const measured = measuredForReads.get(opened) ?? new Map<string, Promise<unknown>>();
  measuredForReads.set(opened, measured);
  const measurement = (measured.get(key) as Promise<T> | undefined) ?? measure();
  measured.set(key, measurement);
  return measurement;
}

export function measureTreeOnce(opened: Workspace, declared: ResourceDescriptor): Promise<string | undefined> {
  const reads = declared.annotations?.[READS_ANNOTATION] ?? "";
  const reverted = declared.annotations?.[REVERTED_ANNOTATION] ?? "";
  return measuredOnce(opened, `tree:${declared.name!}:${reads}:${reverted}`, () => measureTreeNow(opened, declared));
}

/** The first working tree under the runs that moved, as `measure` reads it and the kernel compares
 * it; `null` when every one reads what its receipt recorded. */
export async function treeMovement(
  opened: Workspace,
  runs: readonly PerformedRunRecord[],
  measure: (opened: Workspace, declared: ResourceDescriptor) => Promise<string | undefined>,
): Promise<TreeMovement | null> {
  for (const run of runs) {
    for (const [position, declared] of run.recipe.substrates.entries()) {
      if (!namesTree(declared)) {
        continue;
      }
      const recorded = run.observation.resolved[position]?.digest?.gitTree;
      const measured = await measure(opened, declared);
      const cited: HeldReading = { subject: TREE_SUBJECT, value: recorded ?? null };
      const latest: HeldReading = { subject: TREE_SUBJECT, value: measured ?? null };
      if (readingMoves([cited], () => latest, opened.now()).length > 0) {
        return { name: declared.name!, recorded, measured };
      }
    }
  }
  return null;
}

function describeMovement({ name, recorded, measured }: TreeMovement): string {
  return `the working tree \`${name}\` moved: its receipt recorded ${recorded}, and it measures ${measured ?? "as nothing this machine can read"}`;
}

function describeReadingMove(move: ReadingMove): string {
  if (move.cause === "expired") {
    return `the reading of ${move.cited.subject} expired at ${move.cited.validUntil}`;
  }
  return `the reading of ${move.cited.subject} moved: its receipt cited ${move.cited.id}, and it reads ${move.latest.id ?? "as nothing this machine can measure"}`;
}

/** A tree-only input's reading now, no value where it cannot be measured here. */
function inputNow(
  opened: Workspace,
  substrates: readonly ResourceDescriptor[],
  declared: ResourceDescriptor,
): Promise<HeldReading> {
  const subject = probeSubject(declared)!;
  const unmeasured: HeldReading = { subject, value: null };
  return measuredOnce(opened, `input:${subject}`, async () => {
    const resolved = await resolvedNow(opened, substrates, declared);
    const [read] = resolved === undefined ? [] : readingsOfResolved([declared], [resolved]);
    return read === undefined ? unmeasured : { id: read.id, subject, value: read.reading.value };
  });
}

/** How long a read that runs nothing spends on all the inputs outside the tree it reads again. */
const REREAD_BUDGET_MS = 10_000;

const rereadSignals = new WeakMap<Workspace, AbortSignal>();

function rereadSignal(opened: Workspace): AbortSignal {
  const signal = rereadSignals.get(opened) ?? AbortSignal.timeout(REREAD_BUDGET_MS);
  rereadSignals.set(opened, signal);
  return signal;
}

/** An input outside the tree read again, asking after what the receipt read where its template can;
 * `undefined` where it cannot be read here or in the time left. */
function outsideNow(
  opened: Workspace,
  run: PerformedRunRecord,
  declared: ResourceDescriptor,
  held: HeldReading | undefined,
): Promise<HeldReading | undefined> {
  const subject = probeSubject(declared)!;
  const readAt = run.observation.startedAt;
  return measuredOnce(opened, `outside:${subject}`, async () => {
    try {
      const resolved = await rereadInput(
        run.recipe.substrates,
        declared,
        opened.localDir,
        (await opened.repository())?.top,
        {
          ...(held === undefined ? {} : { held: { value: held.value, ...(readAt === undefined ? {} : { readAt }) } }),
          signal: rereadSignal(opened),
        },
      );
      const [read] = readingsOfResolved([declared], [resolved]);
      return read === undefined ? undefined : { id: read.id, subject, value: read.reading.value };
    } catch (error) {
      if (!(error instanceof RunRefusedError || error instanceof BindingError)) {
        throw error;
      }
      return undefined;
    }
  });
}

/** What each input of a receipt reads now, by subject: the tree-only ones always, the rest where
 * `rereading` and they can be read; an input left out stays unmeasured. */
async function inputsNow(
  opened: Workspace,
  run: PerformedRunRecord,
  rereading: boolean,
): Promise<ReadonlyMap<string, HeldReading>> {
  const now = new Map<string, HeldReading>();
  const cited = new Map(citedReadings(opened.index, run).map((reading) => [reading.subject, reading]));
  for (const declared of run.recipe.substrates) {
    const subject = probeSubject(declared);
    if (subject === undefined) {
      continue;
    }
    const read = readsCheckoutOnly(declared)
      ? await inputNow(opened, run.recipe.substrates, declared)
      : rereading
        ? await outsideNow(opened, run, declared, cited.get(subject))
        : undefined;
    if (read !== undefined) {
      now.set(subject, read);
    }
  }
  return now;
}

/** Each input reading under a receipt that moved or expired: one read again against what it reads
 * now, from now on, any other against the latest on record. */
async function inputMoves(opened: Workspace, run: PerformedRunRecord, rereading: boolean): Promise<ReadingMove[]> {
  const now = await inputsNow(opened, run, rereading);
  const cited = citedReadings(opened.index, run)
    .filter((reading) => now.has(reading.subject))
    .map(({ validUntil: _lapsed, ...reading }) => reading);
  return [
    ...readingMoves(cited, (subject) => now.get(subject)!, opened.now()),
    ...citedReadingMoves(opened.index, run, opened.now()).filter((move) => !now.has(move.cited.subject)),
  ];
}

/** Each reading under a receipt that moved or expired, with how `why` says so; under an adopted
 * narrowing the tree drops out and only its inputs are compared. */
async function receiptMoves(
  opened: Workspace,
  run: PerformedRunRecord,
  adopted: ReadonlySet<string> | undefined,
  rereading: boolean,
): Promise<{ readonly move: ReadingMove; readonly text: string }[]> {
  const readMoves = (await inputMoves(opened, run, rereading)).map((move) => ({
    move,
    text: describeReadingMove(move),
  }));
  if (dropsTree(run.recipe.substrates, adopted)) {
    return readMoves;
  }
  const tree = await treeMovement(opened, [run], measureTreeOnce);
  const treeMoves =
    tree === null
      ? []
      : [
          {
            move: {
              cause: "moved" as const,
              cited: { subject: TREE_SUBJECT, value: tree.recorded ?? null },
              latest: { subject: TREE_SUBJECT, value: tree.measured ?? null },
            },
            text: describeMovement(tree),
          },
        ];
  return [...treeMoves, ...readMoves];
}

/** The claim at `slot` labelled as recorded, `null` where the labelling asking already passes
 * through it, so two defences of each other end; `within` is that labelling's own path. */
async function defendersAt(
  opened: Workspace,
  slot: string,
  within: ReadonlySet<string>,
): Promise<LabelledClaim | null> {
  if (within.has(slot)) {
    return null;
  }
  return labelChecked(opened, await checkedClaim(opened, slot, "recorded", {}, within), new Map());
}

/** The invariance claims defending `receipt`, each with whether it holds as recorded. */
async function defencesOf(opened: Workspace, receipt: RecordId, within: ReadonlySet<string>): Promise<Defence[]> {
  const defences: Defence[] = [];
  for (const defending of opened.index.claimsDefending(receipt)) {
    const parsed = parseInvariance((defending.record as ClaimRecord).conditions);
    const labelled = parsed?.ok === true ? await defendersAt(opened, defending.slot, within) : null;
    if (parsed?.ok === true && labelled !== null) {
      defences.push({
        claim: defending.id,
        covers: parsed.invariance.covers,
        holds: labelled.status.label === "holds",
      });
    }
  }
  return defences;
}

/** What moved under a check's receipts, and the invariance claims that defended what did. */
interface CheckMove {
  readonly moved: string | null;
  /** What moved is a reading that outlived its window, not one that changed. */
  readonly expired: boolean;
  /** The inputs this read rests on and did not re-read, where nothing moved on record. */
  readonly unmeasured: string | null;
  readonly defendedBy: readonly RecordId[];
  readonly moves: readonly StatusMove[];
}

/** One subject under a claim's receipts that moved, lapsed or was not read again, as a consumer
 * reads it: a minted reading by its id, the whole tree by its git digest. */
export interface StatusMove {
  readonly subject: string;
  readonly cause: "moved" | "expired" | "unmeasured";
  readonly cited: string | null;
  /** What reads now; `null` where nothing was measured, as for an expired or unmeasured input. */
  readonly now: string | null;
  /** The holding invariance claims covering this move, in id order, where any does. */
  readonly defendedBy?: readonly RecordId[];
}

/** The open reasons a subject under the claim's receipts gives, so `moves` names them. */
const MOVED_REASONS: ReadonlySet<string> = new Set(["stale", "expired", "unmeasured"]);

function namedReading(reading: HeldReading | null): string | null {
  return reading?.id ?? (typeof reading?.value === "string" ? reading.value : null);
}

function statusMoveOf(move: ReadingMove, by: readonly RecordId[]): StatusMove {
  return {
    subject: move.cited.subject,
    cause: move.cause,
    cited: namedReading(move.cited),
    now: namedReading(move.latest),
    ...(by.length === 0 ? {} : { defendedBy: by }),
  };
}

/** What moved under the reads of the evaluation judging `slot`, or `null` where nothing did. */
function describeReadMove(index: IndexDb, evaluation: IndexedEvaluation, slot: string): string | null {
  const moved = movedReads(index, evaluation);
  if (moved.length === 0) {
    return null;
  }
  if (moved.some((read) => slotOfReadKey(read.key) === slot)) {
    return "this claim changed since its check was evaluated";
  }
  return moved.some((read) => recipeOfReadKey(read.key) !== undefined)
    ? "a newer receipt landed for a recipe this check's evaluation read"
    : "a record this check's evaluation read holds another now";
}

/** Answers a need from the latest receipt whose working trees measure what it recorded, else the
 * latest, never spawning: what a verdict read without performing rests on. */
function recordedReceipt(opened: Workspace): (recipe: unknown, recipeId: RecordId) => Promise<RecordId> {
  return async (_recipe, recipeId) => {
    const receipts = opened.index.receiptsByRecipe(recipeId);
    if (receipts.length === 0) {
      throw new RunRefusedError("no receipt of this recipe is held here, and a verdict over receipts runs nothing");
    }
    for (const receipt of receipts) {
      if ((await treeMovement(opened, [performedRun(receipt.recordId, receipt.record)], measureTreeOnce)) === null) {
        return receipt.recordId;
      }
    }
    return receipts[0]!.recordId;
  };
}

/** Whether a claim applies here: its type declared, its conditions inside its rule's scope, and a
 * repository it names the one its runs would stand in. */
async function applicabilityOf(
  opened: Workspace,
  record: ClaimRecord,
  named: IndexedContribution | null,
  knownClaimTypes: ReadonlySet<string>,
): Promise<Validity> {
  const declared = declaredApplicability(opened, record, named, knownClaimTypes);
  return declared.outcome === "valid" ? repositoryApplicability(opened, record) : declared;
}

/** A claim over another repository or folder than the caller's is left alone, since its runs would
 * read the wrong tree. */
async function repositoryApplicability(opened: Workspace, record: ClaimRecord): Promise<Validity> {
  const subject = repositoryNamedBy(record.conditions);
  if (subject === undefined) {
    return { outcome: "valid" };
  }
  const standing = await opened.repository();
  if (standing !== null && (await namesAmong(standing, [subject])).length > 0) {
    return { outcome: "valid" };
  }
  const where = standing === null ? opened.checkout : standing.top;
  if (namesFolder(subject)) {
    const madeIn = (await placesNamed(opened.localDir)).get(subject);
    const short = shortIdOf(record.slot);
    return {
      outcome: "inapplicable",
      reason:
        madeIn === undefined
          ? `it is a claim made in another folder than ${where}, one this machine has not stood in; check it again here, or run it from the folder it was made in`
          : `it is a claim made in the folder ${madeIn}, not ${where}; ask there: run \`musai status ${short}\` from ${madeIn}, or call claim_status with directory ${madeIn}`,
    };
  }
  const here =
    standing === null ? `${where} is ${tooWide(where)}` : `${where} is ${standing.root ?? "a folder with no commit"}`;
  return {
    outcome: "inapplicable",
    reason: `it is a claim over the repository ${subject}, and ${here}; run it from a checkout of that repository`,
  };
}

/** Whether a claim's type is declared and its conditions inside its rule's scope; a claim-type
 * declaration carries no signing field, so none requires a signature. */
function declaredApplicability(
  opened: Workspace,
  record: ClaimRecord,
  named: IndexedContribution | null,
  knownClaimTypes: ReadonlySet<string>,
): Validity {
  return validity(
    {
      claimType: record.type,
      signed: false,
      rule: named === null ? {} : (opened.index.ruleFor(named.entry.id)?.record.scope ?? {}),
      conditions: record.conditions,
      dimensions: opened.dimensions,
      contribution: named === null ? null : named.entry.id,
    },
    "optional",
    { knownClaimTypes, requiresSignatureFor: () => false },
  );
}

function declaredClaimTypes(opened: Workspace): ReadonlySet<string> {
  return new Set(opened.claimTypes.keys());
}

/** Whether the claim at `slot` applies here, decided as `labelledClaim` decides it. */
export function applicabilityAt(opened: Workspace, slot: string, record: ClaimRecord): Promise<Validity> {
  return applicabilityOf(opened, record, ruleNamedBy(opened, slot, record), declaredClaimTypes(opened));
}

/** The strongest of a claim's supporting kinds; a claim with no support stands at the weakest. */
function strongestEvidenceKind(kinds: readonly EvidenceKind[]): EvidenceKind {
  const floor = EVIDENCE_ORDER[EVIDENCE_ORDER.length - 1]!;
  return kinds.reduce<EvidenceKind>(
    (best, kind) => (EVIDENCE_ORDER.indexOf(kind) < EVIDENCE_ORDER.indexOf(best) ? kind : best),
    floor,
  );
}

/** The installed rule a claim's conditions name, or `null`: naming one makes the claim a check. */
function ruleNamedBy(opened: Workspace, slot: string, record: ClaimRecord): IndexedContribution | null {
  const named = rulesNamedBy(opened.index, record.conditions);
  if (named.length > 1) {
    throw new OperationError({
      reason: "invalid-input",
      about: [slot],
      detail: `claim ${slot} names more than one rule in its conditions, so nothing decides which settles it: ${named
        .map((found) => found.entry.id)
        .join(", ")}`,
    });
  }
  return named[0] ?? null;
}

export interface IndexedRun {
  readonly id: RecordId;
  readonly record: PerformedRunRecord;
}

interface CheckOutcome {
  readonly verdict: RuleVerdict;
  readonly runs: readonly IndexedRun[];
}

/** Drives a check's rule through the restart loop with one host loaded for every round, minting a
 * performed evaluation. Only run and fetch receipts return, since only those rank as evidence. */
async function performCheck(
  opened: Workspace,
  claim: IndexedClaim,
  record: ClaimRecord,
  contribution: IndexedContribution,
  perform: boolean,
  narrowing: Narrowing | null,
  bounds: PerformBounds = {},
): Promise<CheckOutcome> {
  const point = pointFor(contribution.entry.kind, opened.index);
  if (point === undefined) {
    throw new OperationError({
      reason: "no-such-record",
      about: [contribution.entry.id, contribution.entry.kind],
      detail: `the workspace holds no point named ${contribution.entry.kind}, the kind contribution ${contribution.entry.id} names`,
    });
  }
  const installed = await installedModules(opened);
  const admission = await buildAdmissionWorkspace(opened, installed);
  const slotRegistry = readSlotDeclarations(opened.index, opened.core);
  // A check's recipe declares what it spawns; a pack's rule spawns only what its module declares.
  const requirementRegistry =
    record.type === CHECK_CLAIM_TYPE && contribution.entry.id === DECLARATIVE_RULE
      ? opened.checkRequirements(checkProgramsOf(record.conditions))
      : opened.requirements();
  const host = opened.moduleHost();
  const performed = opened.store.held();
  try {
    const slotLayers = { project: opened.projectSlots };
    const invocationLimits = invocationLimitsFromSlots(slotRegistry, slotLayers);
    const loaded = await host.load(admission.modulePath(contribution.moduleName), "invoke");
    const result = await runRestartLoop({
      invoker: invokerFromModuleHost(
        host,
        loaded,
        {
          id: contribution.entry.id,
          version: contribution.entry.version,
          entry: contribution.entry,
          point,
        },
        invocationLimits,
      ),
      input: { claimId: claim.slot, conditions: record.conditions, evidence: [] },
      claim: claim.id,
      store: performed,
      index: opened.index,
      modulePath: admission.modulePath,
      moduleHost: admission.moduleHost,
      localDir: opened.localDir,
      treeRoot: (await opened.repository())?.top,
      layerDeclarations: opened.layerDeclarations,
      fetchStore: opened.fetchStore,
      slotRegistry,
      slotLayers,
      requirementRegistry,
      invocationLimits,
      runTimeoutMs: bounds.runTimeoutMs,
      ...(bounds.heldRuns === undefined ? {} : { heldRuns: bounds.heldRuns }),
      ...(record.type === CHECK_CLAIM_TYPE && contribution.entry.id === DECLARATIVE_RULE
        ? { answeringExits: answeringExitsOf(readDeclarativeParameters(DECLARATIVE_RULE, record.conditions)) }
        : {}),
      now: opened.now,
      ...(narrowing === null ? {} : { adoptedInputs: new Set(narrowing.subjects) }),
      ...(perform
        ? {}
        : {
            performRun: recordedReceipt(opened),
            performFetchNeed: recordedReceipt(opened),
          }),
    }).catch(async (error: unknown) => {
      // What the loop paid for lands where it can; the loop's own failure is the one reported.
      await performed.land([]).catch(() => undefined);
      throw error;
    });
    if (perform) {
      await mintEvaluation(
        opened,
        performed,
        evaluationRecipe(contribution, claim.slot),
        result.readSet,
        result.verdict,
        readsClock([...result.runs.values()].flatMap((run) => citedReadings(opened.index, run))) ? opened.now() : null,
      );
    }
    // As the loop read them from the store: it mints its receipts below the layer that folds.
    const runs = result.receipts
      .filter((entry) => entry.need === "run" || entry.need === "fetch")
      .map((entry) => ({ id: entry.id, record: result.runs.get(entry.id)! }));
    return { verdict: result.verdict, runs };
  } finally {
    await host.close?.();
  }
}

/** A check an evaluation decided, its receipts read back with no rule invoked. */
async function checkFromEvaluation(opened: Workspace, evaluation: IndexedEvaluation): Promise<CheckOutcome> {
  const { verdict, receipts } = recordedEvaluation(evaluation);
  const runs: IndexedRun[] = [];
  for (const id of receipts) {
    runs.push({ id, record: performedRun(id, (await opened.store.read(id, "run")) as RunRecord) });
  }
  return { verdict, runs };
}

/** A check no evaluation has judged, read with no rule invoked. */
function unevaluatedCheck(): CheckOutcome {
  return {
    verdict: {
      kind: "verdict",
      label: "open",
      reason: "nothing has evaluated this check here yet; `status` evaluates it",
    },
    runs: [],
  };
}

/** A claim's check as `labelledClaim` reads it. */
interface ReadCheck {
  readonly rule: IndexedContribution;
  readonly outcome: CheckOutcome;
  /** What moved under the evaluation a read without performing answers from. */
  readonly moved: string | null;
  /** What moved under it is a reading that outlived its window. */
  readonly expired: boolean;
  readonly unmeasured: string | null;
  /** The invariance claims that defended what moved under it, in id order. */
  readonly defendedBy: readonly RecordId[];
  readonly moves: readonly StatusMove[];
  readonly unevaluated: boolean;
  readonly performed: boolean;
  /** The narrowing adopted for it, which its freshness reads. */
  readonly narrowing: Narrowing | null;
  /** The narrowing as it stands for the receipts the check rests on, in whatever state. */
  readonly standing: Narrowing | null;
}

/** A claim found by name, whether it applies here, and its check where one is read. */
interface CheckedClaim {
  readonly slot: string;
  readonly indexed: LabelledClaim["indexed"];
  readonly gate: Validity;
  readonly check: ReadCheck | null;
  /** Whether a read claim's sources still read as they were read; `null` for any other claim. */
  readonly cited: ReadFreshness | null;
  /** The slot's live contributors where they are judged differently, so no check is read. */
  readonly fork: readonly IndexedClaim[];
}

/** The folder a claim's reads are measured in: the caller's, where the claim stands there. */
async function folderHere(opened: Workspace, record: ClaimRecord): Promise<string | null> {
  const repository = await opened.repository();
  const standing = repositoryNamedBy(record.conditions);
  if (repository === null) {
    return null;
  }
  // A pack's claim names no repository: its sources are read in the folder the call stands in.
  return standing === undefined || (await namesHere(opened)).includes(standing) ? repository.top : null;
}

async function checkedClaim(
  opened: Workspace,
  claimName: string,
  evaluation: Evaluation,
  bounds: PerformBounds,
  within: ReadonlySet<string> = new Set(),
): Promise<CheckedClaim> {
  const slot = claimSlotNamed(opened.index, claimName, await namesHere(opened));
  const indexed = opened.index.claimAtSlot(slot);
  if (!indexed) {
    throw await missingClaimRefusal(opened, slot);
  }
  if (indexed.record.kind !== "claim") {
    throw new OperationError({
      reason: "no-such-record",
      about: [slot],
      detail: `indexed record at slot ${slot} is not a claim`,
    });
  }

  // Applicability comes first; an inapplicable claim runs no check but still gets its graph.
  const named = ruleNamedBy(opened, slot, indexed.record);
  const gate = await applicabilityOf(opened, indexed.record, named, declaredClaimTypes(opened));
  const fork = opened.index.forkAtSlot(slot);
  const readBacked =
    evaluation !== "none" && gate.outcome === "valid" && fork.length === 0 && isReadClaim(indexed.record)
      ? await readFreshness(opened, indexed.record, await folderHere(opened, indexed.record), evaluation === "perform")
      : null;
  const found = { slot, indexed, gate, fork, cited: readBacked };
  const rule = evaluation !== "none" && gate.outcome === "valid" && fork.length === 0 ? named : null;
  if (rule === null) {
    return { ...found, check: null };
  }
  const evaluated = checkEvaluation(opened.index, indexed.record, () => true)?.evaluation;
  const recorded =
    evaluated === undefined
      ? undefined
      : { evaluation: evaluated, outcome: await checkFromEvaluation(opened, evaluated) };
  const adoptions = await standingAdoptions(opened);
  const standing = narrowingOf(
    opened,
    adoptions,
    indexed.id,
    (recorded?.outcome.runs ?? []).map(({ record }) => record),
  );
  // A performed check runs under the adoption its recorded receipts stand on.
  const narrowing = standing?.state === "adopted" ? standing : null;
  const read = {
    rule,
    moved: null,
    expired: false,
    unmeasured: null,
    defendedBy: [],
    moves: [],
    unevaluated: false,
    performed: false,
    narrowing,
    standing,
  };
  if (evaluation === "perform") {
    const outcome = await performCheck(opened, indexed, indexed.record, rule, true, narrowing, bounds);
    const after = narrowingOf(
      opened,
      adoptions,
      indexed.id,
      outcome.runs.map(({ record }) => record),
    );
    return { ...found, check: { ...read, standing: after, outcome, performed: true } };
  }
  if (recorded === undefined) {
    return { ...found, check: { ...read, outcome: unevaluatedCheck(), unevaluated: true } };
  }
  const { evaluation: recordedEvaluation, outcome } = recorded;
  return {
    ...found,
    check: {
      ...read,
      outcome,
      ...(await evaluationMove(opened, recordedEvaluation, outcome, slot, new Set([...within, slot]), narrowing, {
        rereading: evaluation === "reread",
      })),
    },
  };
}

/** What moved under an evaluation's reads or the readings under its receipts, a move an invariance
 * claim covers defended rather than stale. */
async function evaluationMove(
  opened: Workspace,
  evaluation: IndexedEvaluation,
  outcome: CheckOutcome,
  slot: string,
  within: ReadonlySet<string>,
  narrowing: Narrowing | null,
  { rereading }: { readonly rereading: boolean } = { rereading: false },
): Promise<CheckMove> {
  const defendedBy = new Set<RecordId>();
  const adopted = narrowing === null ? undefined : new Set(narrowing.subjects);
  const statusMoves: StatusMove[] = [];
  let first: { readonly move: ReadingMove; readonly text: string } | undefined;
  for (const { id, record } of outcome.runs) {
    const moves = await receiptMoves(opened, record, adopted, rereading);
    if (moves.length === 0) {
      continue;
    }
    const { standing, covered } = defendMoves(
      moves.map(({ move }) => move),
      await defencesOf(opened, id, within),
    );
    first ??= moves.find(({ move }) => standing.includes(move));
    for (const { move } of moves) {
      statusMoves.push(statusMoveOf(move, covered.find((entry) => entry.move === move)?.by ?? []));
    }
    for (const defender of covered.flatMap(({ by }) => by)) {
      defendedBy.add(defender);
    }
  }
  if (first !== undefined) {
    return {
      moved: first.text,
      expired: first.move.cause === "expired",
      unmeasured: null,
      defendedBy: [],
      moves: statusMoves,
    };
  }
  const moved = describeReadMove(opened.index, evaluation, slot);
  if (moved !== null) {
    return { moved, expired: false, unmeasured: null, defendedBy: [], moves: statusMoves };
  }
  const unreadReadings: (HeldReading & { readonly readAt: string | undefined })[] = [];
  for (const { record } of outcome.runs) {
    const now = await inputsNow(opened, record, rereading);
    for (const reading of citedReadings(opened.index, record)) {
      if (!now.has(reading.subject)) {
        unreadReadings.push({ ...reading, readAt: record.observation.startedAt });
      }
    }
  }
  const unread = new Set(
    unreadReadings.map(
      ({ subject, value, readAt }) =>
        `${subjectText(subject)}, last read ${readAt === undefined ? "" : `at ${readAt} `}as ${JSON.stringify(value)}`,
    ),
  );
  for (const reading of unreadReadings) {
    statusMoves.push({ subject: reading.subject, cause: "unmeasured", cited: reading.id ?? null, now: null });
  }
  // A claim resting on a defended or an unmeasured claim is so too, by weakest link.
  for (const read of evaluation.run.observation.reads) {
    const restsOn = slotOfReadKey(read.key);
    const labelled = restsOn === undefined ? null : await defendersAt(opened, restsOn, within);
    for (const defender of labelled?.defendedBy ?? []) {
      defendedBy.add(defender);
    }
    if (labelled?.status.label === "open" && labelled.status.reason === "unmeasured") {
      unread.add(`the claim ${shortIdOf(restsOn!)}'s inputs`);
    }
  }
  const then =
    outcome.verdict.kind === "verdict" && outcome.verdict.label !== "open"
      ? `, when its command last ran and it ${outcome.verdict.label === "holds" ? "held" : "failed"}`
      : "";
  const unmeasured =
    unread.size === 0
      ? null
      : `rests on ${[...unread].sort().join("; ")}${then}; ${rereading ? "reading it again here failed or ran out of time" : "a read that may run nothing (plan) does not read it again"}, so whether it moved since is unknown here: a plain \`status\` (claim_status without plan) reads it again, which runs nothing where it has not moved, and runs the command only where it has`;
  return { moved: null, expired: false, unmeasured, defendedBy: [...defendedBy].sort(), moves: statusMoves };
}

/** What moved under the claim's recorded evaluation, or `null` where nothing did or the claim does
 * not apply here, so `status` runs no check of it. */
export async function recordedEvaluationMove(
  opened: Workspace,
  ruled: { readonly id: RecordId; readonly record: ClaimRecord },
): Promise<string | null> {
  const claim = ruled.record;
  if ((await applicabilityAt(opened, claim.slot, claim)).outcome !== "valid") {
    return null;
  }
  const recorded = checkEvaluation(opened.index, claim, () => true)?.evaluation;
  if (recorded === undefined) {
    return null;
  }
  const within = new Set([claim.slot]);
  const outcome = await checkFromEvaluation(opened, recorded);
  const standing = narrowingOf(
    opened,
    await standingAdoptions(opened),
    ruled.id,
    outcome.runs.map(({ record }) => record),
  );
  const narrowing = standing?.state === "adopted" ? standing : null;
  return (await evaluationMove(opened, recorded, outcome, claim.slot, within, narrowing)).moved;
}

/** How a performed check's runs are bounded and what this call already ran for them. */
export interface PerformBounds {
  /** A run outliving it ends the call. */
  readonly runTimeoutMs?: number;
  /** Receipts this call already performed, by the id of the recipe each ran, taken whatever
   * they answered, so the command is not run again. */
  readonly heldRuns?: ReadonlyMap<RecordId, RecordId>;
}

/** A claim's status as `evaluate` computes it, and the graph behind it. */
export async function labelledClaim(
  opened: Workspace,
  claimName: string,
  evaluation: Evaluation,
  bounds: PerformBounds = {},
): Promise<LabelledClaim> {
  const [labelled] = await labelledClaims(opened, [claimName], evaluation, bounds);
  return labelled!;
}

/** Each claim's status as `labelledClaim` computes it, every check read before any is labelled,
 * so a ruling over a sibling reads what that sibling's check performed in this call. */
export async function labelledClaims(
  opened: Workspace,
  claimNames: readonly string[],
  evaluation: Evaluation,
  bounds: PerformBounds = {},
): Promise<LabelledClaim[]> {
  const checked: CheckedClaim[] = [];
  for (const name of claimNames) {
    checked.push(await checkedClaim(opened, name, evaluation, bounds));
  }
  const performed = new Map<RecordId, ConcludedCheck | null>();
  for (const { indexed, check } of checked) {
    if (check?.performed) {
      const receipts = check.outcome.runs.map((run) => run.id);
      const { label } = check.outcome.verdict;
      performed.set(indexed.id, label === "open" ? null : { rule: check.rule.entry.id, verdict: label, receipts });
    }
  }
  const labelled: LabelledClaim[] = [];
  for (const claim of checked) {
    labelled.push(await labelChecked(opened, claim, performed));
  }
  return labelled;
}

async function labelChecked(
  opened: Workspace,
  { slot, indexed, gate, check: read, fork, cited: readBacked }: CheckedClaim,
  performed: PerformedChecks,
): Promise<LabelledClaim> {
  const applicable = gate.outcome === "valid";
  const moved = read?.moved ?? null;
  const record = indexed.record as ClaimRecord;

  // Supporting nodes are kept apart: an attacker counted as support would vouch for its target.
  const argumentsById = new Map<string, Argument>();
  const attacks: AttackEdge[] = [];
  const supportingIds: string[] = [];
  const runIdByArgumentId = new Map<string, RecordId>();
  const runs = new Map<RecordId, PerformedRunRecord>();
  const supportingRuns: PerformedRunRecord[] = [];

  /** Registers an edge as a node, or `null` where its run has no kind the ladder ranks. */
  async function nodeForEdge(edge: EvidenceEdge): Promise<string | null> {
    const run = performedRun(edge.run, opened.read(edge.run) as RunRecord);
    supportingRuns.push(run);
    const attestation = await verifiedAttestationFor(opened, edge.run);
    let evidenceKind: Argument["evidenceKind"];
    try {
      evidenceKind = evidenceKindOf(run, attestation);
    } catch {
      return null;
    }
    const argumentId = `${edge.run}#${renderSelector(edge.selector)}`;
    runIdByArgumentId.set(argumentId, edge.run);
    runs.set(edge.run, run);
    argumentsById.set(argumentId, {
      id: argumentId,
      evidenceKind,
      scope: ANY_SCOPE,
      declaredWeight: EVIDENCE_ARGUMENT_WEIGHT,
    });
    return argumentId;
  }

  let openCheckReason: string | undefined;
  let unsettledBy: LabelledClaim["unsettledBy"];
  let ruleRuns: LabelledClaim["ruleRuns"];
  let concluded: LabelledClaim["concluded"];
  // A rule concludes once, so its verdict is one node that falls with any receipt under it.
  let missedProgram: string | undefined;
  if (read !== null) {
    const { rule, outcome: check } = read;
    ruleRuns = check.runs;
    const first = check.runs[0]?.record;
    missedProgram =
      check.verdict.label === "fails" && rule.entry.id === DECLARATIVE_RULE && first !== undefined
        ? await missedProgramOf(first)
        : undefined;
    if (check.verdict.label === "open" || missedProgram !== undefined) {
      openCheckReason = missedProgram ?? (check.verdict.label === "open" ? check.verdict.reason : undefined);
      unsettledBy = check.runs[0];
    }
    const holds = check.verdict.label === "holds";
    if (holds || (check.verdict.label === "fails" && missedProgram === undefined)) {
      // A shape no selector renders, so this node never merges with a stored edge's node.
      const node = `${indexed.id}#rule:${rule.entry.id}`;
      const grounds: EvidenceHop[] = [];
      for (const { id: runId, record: run } of check.runs) {
        const attestation = await verifiedAttestationFor(opened, runId);
        try {
          grounds.push({ id: runId, kind: evidenceKindOf(run, attestation, true) });
        } catch {
          continue;
        }
        if (holds) {
          supportingRuns.push(run);
        }
      }
      const decidedBy = check.runs[0];
      if (grounds.length > 0 && decidedBy !== undefined) {
        argumentsById.set(node, {
          id: node,
          evidenceKind: weakestLink(grounds).kind,
          scope: ANY_SCOPE,
          declaredWeight: EVIDENCE_ARGUMENT_WEIGHT,
        });
        // A derivation walks from a node to one run: the first recipe the rule named.
        runIdByArgumentId.set(node, decidedBy.id);
        runs.set(decidedBy.id, decidedBy.record);
        concluded = { rule, runs: check.runs.map((run) => run.id) };
        if (holds) {
          supportingIds.push(node);
        } else {
          attacks.push({ attacker: node, target: slot });
        }
      }
    }
  }

  for (const edge of opened.index.evidenceEdgesOf(slot)) {
    const argumentId = await nodeForEdge(edge);
    if (argumentId === null) {
      // A claim's own unrankable evidence is an error, not something to pass over.
      const run = opened.read(edge.run) as RunRecord;
      const attestation = await verifiedAttestationFor(opened, edge.run);
      try {
        evidenceKindOf(run, attestation);
      } catch (error) {
        const cause = error instanceof Error ? error.message : String(error);
        throw new Error(`claim ${slot}: run ${edge.run} has no evidence kind: ${cause}`);
      }
      continue;
    }
    supportingIds.push(argumentId);
  }

  // The claim stands as its best evidence, read off the evidence and never declared by the claim.
  argumentsById.set(slot, {
    id: slot,
    evidenceKind: strongestEvidenceKind(supportingIds.map((id) => argumentsById.get(id)!.evidenceKind)),
    scope: ANY_SCOPE,
    declaredWeight: EVIDENCE_ARGUMENT_WEIGHT,
  });

  // A forked slot is on no menu; a ruling on a menu's member rests on every member's evidence.
  const group = fork.length > 0 ? null : record.exclusiveGroup;
  const menu = group === null ? null : await groupRulings(opened, group);
  const covered = menu === null ? [indexed] : coveredByMenu(opened, indexed, menu.group);

  const rulingsById = new Map<string, RulingRecord>();
  const attestationsByRulingId = new Map<string, readonly AttestationRecord[]>();
  const rulings: EvaluateRuling[] = [];
  let hasUnvouchedRuling = false;
  for (const indexedRuling of await weighedRulingsFor(opened, slot)) {
    if (indexedRuling.retiredBy !== null) {
      continue;
    }
    rulingsById.set(indexedRuling.id, indexedRuling.record);

    // A ruling names no principal; who, when and through which channel live on its attestation.
    const attestations = indexedRuling.attestations;
    attestationsByRulingId.set(indexedRuling.id, attestations);
    const vouching = indexedRuling.vouchedBy;
    if (vouching === null || indexedRuling.tier === null) {
      // Nothing within the matrix vouches for it, so it decides nothing and the claim is contested.
      hasUnvouchedRuling = true;
      continue;
    }
    rulings.push({
      id: indexedRuling.id,
      claim: slot,
      principal: vouching.principal,
      principalClass: vouching.principalClass,
      scope: ANY_SCOPE,
      // An attestation yields person or delegate only, never the floor's tier.
      authority: indexedRuling.tier as RulingAuthority,
      decidedAt: vouching.at,
      verdict: indexedRuling.record.verdict,
      reads: indexedRuling.record.reads,
      currentIds: rulingReads(opened, covered, performed),
      matrix: indexedRuling.matrix ?? opened.matrix,
    });
  }

  const claim: EvaluateClaim = {
    id: slot,
    applicable,
    overBudget: false,
    stale:
      (moved !== null && read?.expired !== true) ||
      (readBacked?.moved ?? null) !== null ||
      (await boundSecretsMoved(opened, supportingRuns)),
    expired: read?.expired === true,
    unmeasured: (read?.unmeasured ?? readBacked?.unmeasured ?? null) !== null,
    undecided:
      missedProgram !== undefined ||
      (read?.outcome.verdict.label === "open" && read.outcome.verdict.undecided === true),
    forked: fork.length > 0,
    supportingArgumentIds: supportingIds,
  };
  const { statuses, labelling } = evaluate({
    claims: [claim],
    arguments: argumentsById,
    attacks,
    rulings,
    floor: opened.floor,
  });

  // An unvouched ruling leaves the claim open, whatever it cites.
  let status: ClaimStatus =
    hasUnvouchedRuling && applicable && fork.length === 0
      ? { label: "open", reason: "contested-authority", comparison: statuses[0]!.status.comparison }
      : statuses[0]!.status;

  // A menu member with no decision of its own fails once a sibling holds.
  if (status.label === "open" && applicable && menu !== null && siblingHoldsElsewhere(menu, slot, opened.floor)) {
    status = { label: "fails", comparison: status.comparison };
  }
  const forkDetail =
    fork.length > 0
      ? `its live claims ${fork
          .map(({ id }) => shortIdOf(id))
          .join(", ")} are judged differently; ${forkRemedy(fork[0]!.type)}`
      : undefined;
  const detail =
    forkDetail ??
    (gate.outcome === "valid"
      ? (moved ?? readBacked?.moved ?? read?.unmeasured ?? readBacked?.unmeasured ?? openCheckReason)
      : gate.reason);
  const deciding = read?.rule.entry.id === DECLARATIVE_RULE ? read.outcome.runs[0]?.record : undefined;
  const hint =
    typeof deciding?.observation.output === "string"
      ? await missingProgramHere(deciding.observation.exitCode, deciding.observation.output, programHolderOf(deciding))
      : null;
  const defended = status.label === "holds" ? (read?.defendedBy ?? []) : [];
  const narrowing = read?.standing ?? null;
  const allMoves: readonly StatusMove[] = [...(read?.moves ?? []), ...(readBacked?.moves ?? [])];
  const movesShown =
    allMoves.length > 0 && (defended.length > 0 || (status.label === "open" && MOVED_REASONS.has(status.reason)));

  return {
    indexed,
    status,
    labelling,
    argumentsById,
    runIdByArgumentId,
    runs,
    rulingsById,
    attestationsByRulingId,
    ...(concluded === undefined ? {} : { concluded }),
    ...(ruleRuns === undefined ? {} : { ruleRuns }),
    ...(hint === null ? {} : { hint }),
    ...(status.label === "open" && detail !== undefined ? { detail } : {}),
    ...(status.label === "open" && unsettledBy !== undefined ? { unsettledBy } : {}),
    ...(status.label === "open" && read?.unevaluated ? { unchecked: true } : {}),
    ...(read?.unevaluated ? { unevaluated: { rule: read.rule.entry.id } } : {}),
    ...(defended.length > 0 ? { defendedBy: defended, detail: defendedDetail(defended) } : {}),
    ...(movesShown ? { moves: allMoves } : {}),
    ...(narrowing === null ? {} : { narrowing }),
  };
}

function defendedDetail(defendedBy: readonly RecordId[]): string {
  return `holds, defended: what moved under its receipts is covered by ${defendedBy.map(shortIdOf).join(", ")}`;
}

/** The run a claim's status rests on, or `null` where a ruling, the floor or nothing decided it. */
export function decidingRun(labelled: LabelledClaim): IndexedRun | null {
  const id = labelled.runIdByArgumentId.get(labelled.status.comparison.winner);
  return id === undefined ? null : { id, record: labelled.runs.get(id)! };
}
