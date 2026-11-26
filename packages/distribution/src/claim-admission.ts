import type { Workspace } from "@musai/api-core";
import { type JsonSchema, OperationError, validateAgainstSchema } from "@musai/api-core";
import type { ClaimRecord, ClaimTypeDeclaration, ClaimTypes, RecordId } from "@musai/records";

/** The declaration a claim's type carries, with the claim checked against it. Every drafter admits
 * claims through this, so a claim of a type means one thing whoever drafted it. */
export function admittedClaimType(
  claim: Pick<ClaimRecord, "type" | "conditions" | "canonical">,
  drafter: string,
  claimTypes: ClaimTypes,
): ClaimTypeDeclaration {
  const declaration = claimTypes.get(claim.type);
  if (declaration === undefined) {
    // With no declaration nothing is known of the type's identity, so there is no slot to compute.
    throw new OperationError({
      reason: "invalid-input",
      about: [claim.type],
      detail: `claim type has no declared identity dimensions: ${claim.type}`,
    });
  }
  const missing = declaration.identityDimensions.filter((dimension) => claim.conditions[dimension] === undefined);
  if (missing.length > 0) {
    // A slot computed over missing dimensions would merge claims meant to be different.
    throw new OperationError({
      reason: "invalid-input",
      about: [drafter],
      detail: `${drafter} names a ${claim.type} claim whose conditions omit its identity: ${missing.join(", ")}`,
    });
  }
  if (declaration.canonical !== undefined) {
    const payload = validateAgainstSchema(declaration.canonical as JsonSchema, claim.canonical);
    if (!payload.ok) {
      throw new OperationError({
        reason: "invalid-input",
        about: [claim.type],
        detail: `${drafter} names a ${claim.type} claim whose canonical payload does not satisfy the schema that type declares: ${payload.errors}`,
      });
    }
  }
  return declaration;
}

/** A claim a plan writes, under the id the store writes it at. */
export interface PlannedClaim {
  readonly id: RecordId;
  readonly record: ClaimRecord;
}

/** Refuses a claim naming an exclusive group unless its plan opens that group whole, and one naming
 * none at a slot a group's member holds, since contributors whose groups differ fork their slot. */
export function admitExclusiveGroup(
  claim: PlannedClaim,
  siblings: readonly PlannedClaim[],
  drafter: string,
  opened: Workspace,
): void {
  const group = claim.record.exclusiveGroup;
  if (opened.index.recordById(claim.id) !== undefined) {
    return;
  }
  if (group === null) {
    const member = opened.index
      .contributorsAtSlot(claim.record.slot)
      .find(({ record }) => (record as ClaimRecord).exclusiveGroup !== null);
    if (member !== undefined) {
      const named = (member.record as ClaimRecord).exclusiveGroup!;
      throw new OperationError({
        reason: "invalid-input",
        about: [claim.id, named],
        detail: `${drafter} names ${claim.id} in no exclusive group, at a slot ${member.id} contributes to in the group ${named}, and a group and none at one slot fork it`,
      });
    }
    return;
  }
  const refusal = (detail: string): OperationError =>
    new OperationError({
      reason: "invalid-input",
      about: [claim.id, group],
      detail: `${drafter} names ${claim.id} in the exclusive group ${group}, ${detail}`,
    });

  const members = opened.index.claimsInGroup(group);
  if (members.length > 0) {
    throw refusal(
      `which already has members in the store (${members.map((member) => member.id).join(", ")}), and a group is closed by the commit that opens it`,
    );
  }
  const held = opened.index.contributorsAtSlot(claim.record.slot);
  if (held.length > 0) {
    throw refusal(
      `at a slot ${held.map((contributor) => contributor.id).join(", ")} already contributes to, and a group joining a slot spoken for forks it`,
    );
  }
  const others = siblings.filter((sibling) => sibling.id !== claim.id);
  const rival = others.find(
    (sibling) => sibling.record.slot === claim.record.slot && sibling.record.exclusiveGroup !== group,
  );
  if (rival !== undefined) {
    const named = rival.record.exclusiveGroup === null ? "no group" : `the group ${rival.record.exclusiveGroup}`;
    throw refusal(
      `at the slot where ${rival.id} of the same plan lands under ${named}, and one slot's contributors name one group`,
    );
  }
}
