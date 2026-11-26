import { join } from "node:path";
import { EVALUATE_COMMAND, type Workspace } from "@musai/api-core";
import {
  type ClaimRecord,
  type PerformedRunRecord,
  type RecordId,
  readCovers,
  readsOf,
  repositoryNamedBy,
  revertedOf,
  slotReadKey,
} from "@musai/records";
import { inputMovesWith, namesTree, type PlannedTouch, probeSubject } from "@musai/run";
import { gitCheckIgnored } from "@musai/store";
import { type LabelledClaim, labelledClaim, labelledClaims } from "./claim.js";
import { CHECK_CLAIM_TYPE, namesHere, shortIdOf } from "./claim-ref.js";

/** One planned change in the spelling a reply names it by, with what it touches. */
export interface PlannedChange {
  readonly change: string;
  readonly touch: PlannedTouch;
}

/** Why a claim would read stale: what a receipt it rests on read, or a claim it leans on. */
export type ImpactCause =
  | { readonly via: "tree"; readonly change: string; readonly receipt: RecordId; readonly reads: "whole" | "named" }
  | { readonly via: "input"; readonly change: string; readonly receipt: RecordId; readonly subject: string }
  | { readonly via: "claim"; readonly claim: string }
  | { readonly via: "defence"; readonly claim: string };

export interface ImpactedClaim {
  readonly short: string;
  readonly slot: string;
  readonly statement: string;
  /** How it reads now, before the change: a claim already not holding is named, never hidden. */
  readonly now: string;
  readonly because: readonly ImpactCause[];
}

export interface Impact {
  readonly breaks: readonly ImpactedClaim[];
  /** Claims checked here that hold now and no planned change reaches. */
  readonly untouched: number;
}

function statementOf(record: ClaimRecord | undefined): string {
  return String(record?.conditions["statement"] ?? "");
}

function nowOf(labelled: LabelledClaim): string {
  const { status } = labelled;
  if (status.label === "open") {
    return `open (${status.reason})`;
  }
  return "decidedOnStaleEvidence" in status && status.decidedOnStaleEvidence
    ? `${status.label} (on stale evidence)`
    : status.label;
}

/** The receipts a check claim's conclusion read, each with its record. */
function receiptsOf(
  labelled: LabelledClaim,
): readonly { readonly id: RecordId; readonly record: PerformedRunRecord }[] {
  return labelled.ruleRuns ?? (labelled.concluded?.runs ?? []).map((id) => ({ id, record: labelled.runs.get(id)! }));
}

/** Whether a path change reaches the run's working tree: a tree read whole or through a named read
 * overlapping it, never a path it holds as at a commit, nor one git ignores. */
function treeReach(
  run: PerformedRunRecord,
  path: string,
  adopted: ReadonlySet<string> | undefined,
): "whole" | "named" | null {
  const inputs = run.recipe.substrates.flatMap((declared) => {
    const subject = probeSubject(declared);
    return subject === undefined ? [] : [subject];
  });
  if (adopted !== undefined && inputs.length > 0 && inputs.every((subject) => adopted.has(subject))) {
    return null;
  }
  for (const declared of run.recipe.substrates) {
    if (!namesTree(declared)) {
      continue;
    }
    const reverted = revertedOf(declared);
    if (reverted !== undefined && readCovers(reverted.paths, path)) {
      continue;
    }
    const reads = readsOf(declared);
    if (reads === undefined) {
      return "whole";
    }
    if (readCovers(reads, path) || reads.some((read) => readCovers([path], read))) {
      return "named";
    }
  }
  return null;
}

function directCauses(
  run: { readonly id: RecordId; readonly record: PerformedRunRecord },
  changes: readonly PlannedChange[],
  adopted: ReadonlySet<string> | undefined,
  ignored: ReadonlySet<string>,
): ImpactCause[] {
  const causes: ImpactCause[] = [];
  for (const { change, touch } of changes) {
    if ("path" in touch && !ignored.has(touch.path)) {
      const reads = treeReach(run.record, touch.path, adopted);
      if (reads !== null) {
        causes.push({ via: "tree", change, receipt: run.id, reads });
      }
    }
    for (const declared of run.record.recipe.substrates) {
      const subject = probeSubject(declared);
      if (subject !== undefined && inputMovesWith(subject, touch)) {
        causes.push({ via: "input", change, receipt: run.id, subject });
      }
    }
  }
  return causes;
}

/** The slots of claims whose evaluation reads the claim at `slot`, so its going stale moves
 * them. */
function leaningOn(opened: Workspace, slot: string): string[] {
  const leaning = new Set<string>();
  for (const { reader } of opened.index.readersOf(slotReadKey(slot))) {
    const run = opened.index.recordById(reader)?.record;
    const [command, , evaluated] = run?.kind === "run" && run.runKind === "evaluation" ? run.recipe.command : [];
    if (command === EVALUATE_COMMAND && evaluated !== undefined && evaluated !== slot) {
      leaning.add(evaluated);
    }
  }
  return [...leaning].sort();
}

/** The paths of `changes` git ignores in the repository at `top`, which no measured tree holds. */
async function ignoredPaths(top: string, changes: readonly PlannedChange[]): Promise<Set<string>> {
  const ignored = new Set<string>();
  for (const { touch } of changes) {
    if ("path" in touch && (await gitCheckIgnored(join(top, touch.path), top)) === "ignored") {
      ignored.add(touch.path);
    }
  }
  return ignored;
}

/** The claims checked here the planned changes would leave stale, from what each receipt recorded
 * reading, running nothing; one leaning on or defended by a reached claim follows it. */
export async function impactOf(opened: Workspace, changes: readonly PlannedChange[]): Promise<Impact> {
  const repository = await opened.repository();
  const names = await namesHere(opened);
  const slots = opened.index.claimSlotsOfType(CHECK_CLAIM_TYPE).filter((slot) => {
    const claim = opened.index.claimAtSlot(slot);
    return claim?.record.kind === "claim" && names.includes(repositoryNamedBy(claim.record.conditions) ?? "");
  });
  const labelled = await labelledClaims(opened, slots, "recorded");
  const ignored = repository === null ? new Set<string>() : await ignoredPaths(repository.top, changes);
  const causes = new Map<string, ImpactCause[]>();
  const cause = (slot: string, found: readonly ImpactCause[]) => {
    if (found.length > 0) {
      causes.set(slot, [...(causes.get(slot) ?? []), ...found]);
    }
  };
  slots.forEach((slot, at) => {
    const claim = labelled[at]!;
    const adopted = claim.narrowing?.state === "adopted" ? new Set(claim.narrowing.subjects) : undefined;
    for (const run of receiptsOf(claim)) {
      cause(slot, directCauses(run, changes, adopted, ignored));
    }
  });
  const queue = [...causes.keys()];
  while (queue.length > 0) {
    const stale = queue.shift()!;
    const followers: [string, ImpactCause][] = leaningOn(opened, stale).map((slot) => [
      slot,
      { via: "claim", claim: shortIdOf(stale) },
    ]);
    const staleId = opened.index.claimAtSlot(stale)?.id;
    slots.forEach((slot, at) => {
      const defended = (labelled[at]!.moves ?? []).some((move) => move.defendedBy?.includes(staleId!) === true);
      if (defended) {
        followers.push([slot, { via: "defence", claim: shortIdOf(stale) }]);
      }
    });
    for (const [slot, found] of followers) {
      if (!causes.has(slot)) {
        queue.push(slot);
      }
      cause(slot, [found]);
    }
  }
  const labelledAt = new Map(slots.map((slot, at) => [slot, labelled[at]!]));
  const breaks: ImpactedClaim[] = [];
  for (const [slot, because] of [...causes.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const held = labelledAt.get(slot) ?? (await labelledClaim(opened, slot, "recorded"));
    const record = opened.index.claimAtSlot(slot)?.record as ClaimRecord | undefined;
    breaks.push({ short: shortIdOf(slot), slot, statement: statementOf(record), now: nowOf(held), because });
  }
  const untouched = slots.filter((slot, at) => !causes.has(slot) && labelled[at]!.status.label === "holds").length;
  return { breaks, untouched };
}
