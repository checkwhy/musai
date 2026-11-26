import { EVALUATE_COMMAND, type RuleVerdict, rulesNamedBy, type Workspace, withClockRead } from "@musai/api-core";
import type { IndexDb, IndexedContribution } from "@musai/fold";
import {
  type ClaimRecord,
  type ComputedRecipe,
  type ComputedRunRecord,
  CURRENT_SCHEMA_VERSIONS,
  canonicalBytes,
  hexOfRecordId,
  type ReadEntry,
  type RecordId,
  recipeOfReadKey,
  recordId,
  type Timestamp,
} from "@musai/records";
import { RUNNER_PERFORMER } from "@musai/run";
import type { HeldWrites } from "@musai/store";

/** An evaluation's recipe: the rule by its module's digest, over the claim at a slot, so every
 * evaluation of one claim by one build of its rule shares it. */
export function evaluationRecipe(contribution: IndexedContribution, slot: string): ComputedRecipe {
  return {
    command: [EVALUATE_COMMAND, contribution.entry.id, slot],
    substrates: [
      {
        name: "rule",
        digest: { sha256: hexOfRecordId(contribution.moduleRecord) },
        annotations: { version: contribution.entry.version },
      },
    ],
  };
}

function textOf(value: unknown): string {
  return new TextDecoder().decode(canonicalBytes(value));
}

/** Mints an evaluation only where the claim's latest read or concluded otherwise, in one commit
 * with the receipts its loop `performed` and the `clock` reading a time-bound verdict rests on. */
export async function mintEvaluation(
  opened: Workspace,
  performed: HeldWrites,
  recipe: ComputedRecipe,
  handed: readonly ReadEntry[],
  verdict: RuleVerdict,
  clock: Timestamp | null,
): Promise<RecordId | null> {
  const clocked = clock === null ? null : withClockRead(handed, clock);
  const reads = clocked?.reads ?? handed;
  const observation = {
    output: textOf({ label: verdict.label, reason: verdict.reason }),
    reads: [...reads],
    cost: {},
  };
  const latest = opened.index.receiptByRecipe(recordId(recipe));
  if (latest !== undefined) {
    const held = (latest.record as ComputedRunRecord).observation;
    if (textOf({ reads: held.reads, output: held.output }) === textOf({ reads, output: observation.output })) {
      await performed.land([]);
      return null;
    }
  }
  const run: ComputedRunRecord = {
    kind: "run",
    supersedes: latest === undefined ? [] : [latest.recordId],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "evaluation",
    performer: RUNNER_PERFORMER,
    determinism: "deterministic",
    recipe,
    observation,
  };
  const minted = await performed.land([
    ...(clocked === null ? [] : [{ kind: "reading" as const, value: clocked.reading }]),
    { kind: "run", value: run },
  ]);
  return minted.at(-1)!;
}

export interface IndexedEvaluation {
  readonly id: RecordId;
  readonly run: ComputedRunRecord;
}

/** The evaluation's reads that have moved since: the fold's first hop, per read. */
export function movedReads(index: IndexDb, evaluation: IndexedEvaluation): readonly ReadEntry[] {
  return evaluation.run.observation.reads.filter((read) => index.readMoved(evaluation.id, read));
}

/** An evaluation's verdict and the receipts its run and fetch needs rested on, read back
 * with no rule invoked. */
export function recordedEvaluation(evaluation: IndexedEvaluation): {
  readonly verdict: RuleVerdict;
  readonly receipts: readonly RecordId[];
} {
  const { label, reason } = JSON.parse(evaluation.run.observation.output as string) as Omit<RuleVerdict, "kind">;
  const receipts = evaluation.run.observation.reads
    .filter((read) => recipeOfReadKey(read.key) !== undefined)
    .map((read) => `sha256:${read.consumed.sha256}` as RecordId);
  return { verdict: { kind: "verdict", label, reason }, receipts };
}

/** The evaluation a check is read from as of the records `landed` holds: the latest by its
 * rule's build installed then, what a read answers from. */
export function checkEvaluation(
  index: IndexDb,
  claim: Pick<ClaimRecord, "slot" | "conditions">,
  landed: (id: RecordId) => boolean,
): { readonly rule: IndexedContribution; readonly evaluation: IndexedEvaluation } | null {
  const [rule] = rulesNamedBy(index, claim.conditions, landed);
  if (rule === undefined) {
    return null;
  }
  const recipe = recordId(evaluationRecipe(rule, claim.slot));
  const latest = index.receiptsByRecipe(recipe).find((receipt) => landed(receipt.recordId));
  return latest === undefined
    ? null
    : { rule, evaluation: { id: latest.recordId, run: latest.record as ComputedRunRecord } };
}

/** The rule a check rests on, the verdict it concluded and the receipts it concluded on. */
export interface ConcludedCheck {
  readonly rule: string;
  readonly verdict: "holds" | "fails";
  readonly receipts: readonly RecordId[];
}

/** The rule, verdict and receipts of the evaluation a check is read from, where it concluded. */
export function concludedCheck(
  index: IndexDb,
  claim: Pick<ClaimRecord, "slot" | "conditions">,
  landed: (id: RecordId) => boolean,
): ConcludedCheck | null {
  const chosen = checkEvaluation(index, claim, landed);
  if (chosen === null) {
    return null;
  }
  const { verdict, receipts } = recordedEvaluation(chosen.evaluation);
  return verdict.label === "open" ? null : { rule: chosen.rule.entry.id, verdict: verdict.label, receipts };
}
