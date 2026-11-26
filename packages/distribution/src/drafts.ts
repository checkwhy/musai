import type { Workspace } from "@musai/api-core";
import { type AppliedPlan, draftRefusal, OperationError } from "@musai/api-core";
import type { OperationPlan } from "@musai/modules";
import type { ClaimRecord } from "@musai/records";
import { admitExclusiveGroup, admittedClaimType, type PlannedClaim } from "./claim-admission.js";

/** Refuses a plan whose claims `check` and a template would refuse, so a field has one way in
 * whoever drafts it. It only reads, so a preview matches the call. */
export async function admitDrafts(
  plan: OperationPlan,
  realised: AppliedPlan,
  operation: string,
  opened: Workspace,
): Promise<void> {
  const drafts = plan.put.map((entry, index) => ({
    id: realised.minted[index]!.id,
    kind: entry.kind,
    record: realised.minted[index]!.record,
  }));
  const claims: PlannedClaim[] = drafts
    .filter((draft) => draft.kind === "claim")
    .map((draft) => ({ id: draft.id, record: draft.record as ClaimRecord }));
  for (const [index, draft] of drafts.entries()) {
    try {
      if (draft.kind !== "claim") {
        throw new OperationError({
          reason: "invalid-output",
          about: [draft.id],
          detail: `there is no admission for a ${draft.kind}, and a kind a pack may mint has one`,
        });
      }
      const claim = { id: draft.id, record: draft.record as ClaimRecord };
      admittedClaimType(claim.record, operation, opened.claimTypes);
      admitExclusiveGroup(claim, claims, operation, opened);
    } catch (error) {
      throw draftRefusal(error, operation, index, draft.kind, "its kind's admission refuses");
    }
  }
}
