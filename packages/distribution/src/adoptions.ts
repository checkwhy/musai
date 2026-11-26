import {
  grantsOf,
  OperationError,
  readsOutside,
  verifiedAttestationsFor,
  vouchingAttestation,
  type Workspace,
} from "@musai/api-core";
import { latestOf } from "@musai/fold";
import {
  type AdoptedClaim,
  type AdoptionRecord,
  ANY_SCOPE,
  type AttestationRecord,
  type ClaimRecord,
  type PerformedRunRecord,
  type RecordId,
} from "@musai/records";
import { namesTree, tracedValue, traceSubject } from "@musai/run";
import { shortIdOf } from "./claim-ref.js";
import { MUSAI_CORE } from "./core.js";

/** An adoption a person's attestation vouches for. */
export interface StandingAdoption {
  readonly id: RecordId;
  readonly record: AdoptionRecord;
}

/** The adoptions that count: those no counted adoption superseded, and those one did, each with
 * the adoption that withdrew or replaced it. */
export interface StandingAdoptions {
  readonly live: readonly StandingAdoption[];
  readonly retired: readonly (StandingAdoption & { readonly by: RecordId })[];
}

/** A narrowing of a claim's inputs: adopted by the adoption named, lapsed where that adoption's
 * evidence no longer stands for the receipts the claim rests on, or withdrawn by it. */
export interface Narrowing {
  readonly state: "adopted" | "lapsed" | "withdrawn";
  readonly adoption: RecordId;
  readonly subjects: readonly string[];
  /** Why a lapsed adoption no longer stands, and what restores it. */
  readonly reason?: string;
}

/** Why a trace is no evidence for what an adoption names, as the refusal reason it earns. */
interface EvidenceGap {
  readonly reason: "no-evidence" | "undeclared-read";
  readonly about: readonly string[];
  readonly why: string;
}

/** Why `trace` is no evidence for adopting `subjects` of a claim resting on `receipts`, or `null`:
 * a trace of that claim, on the tree every receipt ran on, every path it read covered. */
function evidenceGap(
  opened: Workspace,
  adopted: Omit<AdoptedClaim, "trace"> & { readonly trace: RecordId | undefined },
  receipts: readonly PerformedRunRecord[],
): EvidenceGap | null {
  const indexed = adopted.trace === undefined ? undefined : opened.index.readingById(adopted.trace);
  const trace = indexed === undefined ? null : tracedValue(indexed.record);
  if (trace === null || indexed!.record.subject !== traceSubject(adopted.claim, MUSAI_CORE.module)) {
    return { reason: "no-evidence", about: [adopted.claim], why: "nothing traced what its run reads" };
  }
  const trees = new Set(
    receipts.map(
      ({ recipe, observation }) => observation.resolved[recipe.substrates.findIndex(namesTree)]?.digest?.gitTree,
    ),
  );
  if (trees.size === 0 || [...trees].some((tree) => tree !== trace.tree)) {
    return {
      reason: "no-evidence",
      about: [adopted.claim],
      why: `its trace ran on tree ${trace.tree}, and the receipt it rests on ran on ${[...trees].join(", ") || "none"}, so the trace predates what it reads now`,
    };
  }
  const outside = readsOutside(adopted.subjects, trace.read);
  return outside.length === 0
    ? null
    : {
        reason: "undeclared-read",
        about: [adopted.claim, ...outside],
        why: `its trace read ${outside.join(", ")}, which none of ${adopted.subjects.join(", ")} covers`,
      };
}

/** The refusal `evidenceGap` earns an adoption the verb would mint, naming the claim by `short`. */
export function evidenceRefusal(
  opened: Workspace,
  adopted: Omit<AdoptedClaim, "trace"> & { readonly trace: RecordId | undefined },
  receipts: readonly PerformedRunRecord[],
  short: string,
): OperationError | null {
  const gap = evidenceGap(opened, adopted, receipts);
  if (gap === null) {
    return null;
  }
  const remedy =
    gap.reason === "no-evidence"
      ? `, and a narrowing rests on what it read; run musai lab trace ${short}`
      : "; check it with --input naming what it reads, and narrow it again";
  return new OperationError({
    reason: gap.reason,
    about: gap.about,
    detail: `refusing to narrow ${short}: ${gap.why}${remedy}`,
  });
}

/** Whether the verified attestation of a person or an agent vouches for an adoption. */
async function vouched(opened: Workspace, id: RecordId): Promise<boolean> {
  const attestations = (await verifiedAttestationsFor(opened, id)) as readonly AttestationRecord[];
  return vouchingAttestation({ id }, attestations, await grantsOf(opened, attestations), ANY_SCOPE) !== null;
}

export async function standingAdoptions(opened: Workspace): Promise<StandingAdoptions> {
  const counted: StandingAdoption[] = [];
  for (const { id, record } of opened.index.recordsOfKind("adoption")) {
    if (await vouched(opened, id)) {
      counted.push({ id, record: record as AdoptionRecord });
    }
  }
  const countedIds = new Set(counted.map(({ id }) => id));
  const live: StandingAdoption[] = [];
  const retired: (StandingAdoption & { by: RecordId })[] = [];
  for (const adoption of counted) {
    const by = opened.index.successorsOf(adoption.id).find(({ successor }) => countedIds.has(successor))?.successor;
    if (by === undefined) {
      live.push(adoption);
    } else {
      retired.push({ ...adoption, by });
    }
  }
  return { live, retired };
}

/** The narrowing of `claim` resting on `receipts`: the latest live adoption naming it, lapsed
 * where its evidence no longer stands, else the latest withdrawn, as `latestNaming` orders them. */
export function narrowingOf(
  opened: Workspace,
  standing: StandingAdoptions,
  claim: RecordId,
  receipts: readonly PerformedRunRecord[],
): Narrowing | null {
  const named = (adoption: StandingAdoption) => adoption.record.claims.find((entry) => entry.claim === claim);
  const live = latestNaming(standing.live, named);
  if (live !== undefined) {
    const entry = named(live)!;
    const gap = evidenceGap(opened, entry, receipts);
    if (gap === null) {
      return { state: "adopted", adoption: live.id, subjects: entry.subjects };
    }
    const short = shortIdOf((opened.read(claim) as ClaimRecord).slot);
    return {
      state: "lapsed",
      adoption: live.id,
      subjects: entry.subjects,
      reason: `${gap.why}; run musai lab trace ${short}, then musai lab narrow ${short}`,
    };
  }
  const withdrawn = latestNaming(standing.retired, named);
  return withdrawn === undefined
    ? null
    : { state: "withdrawn", adoption: withdrawn.by, subjects: named(withdrawn)!.subjects };
}

/** Of the adoptions naming a claim, the latest by what the records carry: one superseding another,
 * then the lower id, never landing nor the instant a vouching attestation asserts. */
export function latestNaming<T extends StandingAdoption>(
  adoptions: readonly T[],
  named: (adoption: T) => unknown,
): T | undefined {
  const naming = adoptions.filter((adoption) => named(adoption) !== undefined);
  return latestOf(
    naming.map((adoption) => ({ id: adoption.id, supersedes: adoption.record.supersedes, instant: null, adoption })),
  )?.adoption;
}
