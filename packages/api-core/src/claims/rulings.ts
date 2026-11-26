import type { AttestationRecord, PrincipalClass, Scope } from "@musai/records";
import {
  isPlainObject,
  isRelayedChannel,
  KernelError,
  type Timestamp,
  TrustFileError,
  timestamp,
} from "@musai/records";
import type { WorkspaceConfig } from "@musai/store";
import { may, type RoleMatrix } from "@musai/trust";

/** The tiers a ruling record may declare; the floor is not one of them. */
export const RULING_AUTHORITIES = ["person", "policy", "delegate"] as const;

export type RulingAuthority = (typeof RULING_AUTHORITIES)[number];

export function isRulingAuthority(value: unknown): value is RulingAuthority {
  return typeof value === "string" && (RULING_AUTHORITIES as readonly string[]).includes(value);
}

/** Outranks every ruling; only `floorFrom` mints it, from configuration, never from a record. */
export const FLOOR_AUTHORITY = "floor" as const;

type ComparableAuthority = RulingAuthority | "floor";

const AUTHORITY_ORDER: readonly ComparableAuthority[] = [FLOOR_AUTHORITY, "person", "policy", "delegate"];

/** Refuses an unranked value, which `indexOf` would place above the floor. */
function authorityRank(authority: ComparableAuthority): number {
  const rank = AUTHORITY_ORDER.indexOf(authority);
  if (rank < 0) {
    throw new RangeError(`not an authority the ordering ranks: ${String(authority)}`);
  }
  return rank;
}

declare const checkedAuthorityBrand: unique symbol;

/** An authority checked by `authorityOf` or `floorFrom`; a record's declared field never is. */
export type CheckedAuthority = ComparableAuthority & { readonly [checkedAuthorityBrand]: true };

export interface Ruling {
  readonly id: string;
  readonly authority: CheckedAuthority;
  readonly decidedAt: Timestamp;
  readonly verdict: "holds" | "fails";
}

/** Stale once its snapshot names an id `currentEvidenceIds` does not hold. */
export interface PinnedRuling extends Ruling {
  readonly evidenceSnapshot: readonly string[];
  readonly currentEvidenceIds: readonly string[];
}

export const FLOOR_CONFIG_KEY = "floor";

/** Never compared: the floor's tier outranks every other before time is weighed. */
const FLOOR_DECIDED_AT = timestamp("1970-01-01T00:00:00.000Z");

/** A floor pins no evidence, so it is never stale; `commit` is where its configuration was read. */
export interface FloorRuling extends PinnedRuling {
  readonly authority: CheckedAuthority;
  readonly commit: string;
}

function isFloorDeclaration(value: unknown): value is { readonly verdict: "holds" | "fails" } {
  return isPlainObject(value) && (value["verdict"] === "holds" || value["verdict"] === "fails");
}

/** Reads the floor from configuration; a malformed one is refused rather than read as no floor. */
export function floorFrom(config: WorkspaceConfig): FloorRuling | null {
  const declared = config.values[FLOOR_CONFIG_KEY];
  if (declared === undefined) {
    return null;
  }
  if (!isFloorDeclaration(declared)) {
    throw TrustFileError.atKey(
      FLOOR_CONFIG_KEY,
      `refusing to read the workspace floor from ${FLOOR_CONFIG_KEY} at ${config.commit}: expected {"verdict": "holds" | "fails"}`,
    );
  }
  return {
    id: `floor@${config.commit}`,
    authority: FLOOR_AUTHORITY as CheckedAuthority,
    decidedAt: FLOOR_DECIDED_AT,
    verdict: declared.verdict,
    evidenceSnapshot: [],
    currentEvidenceIds: [],
    commit: config.commit,
  };
}

/** Checks a declared tier against the principal's grants and attested class; the only way a
 * declared tier becomes a `CheckedAuthority`. */
export function authorityOf(
  matrix: RoleMatrix,
  principal: string,
  scope: Scope,
  declared: RulingAuthority,
  principalClass?: PrincipalClass,
): CheckedAuthority {
  if (!isRulingAuthority(declared)) {
    throw new RangeError(`${principal} declares an authority no ruling may carry: ${String(declared)}`);
  }
  if (principalClass === "agent" && declared !== "delegate") {
    throw new RangeError(`${principal} is attested as an agent and cannot rule as ${declared}`);
  }
  if (declared === "delegate") {
    if (!may(matrix, principal, "rule", scope)) {
      throw new RangeError(`${principal} holds no role granting rule and cannot rule as delegate`);
    }
    return declared as CheckedAuthority;
  }
  if (!may(matrix, principal, "set-aside", scope)) {
    throw new RangeError(`${principal} holds no role beyond delegate and cannot rule as ${declared}`);
  }
  return declared as CheckedAuthority;
}

/** `authority` is `null` where nothing vouches for the ruling or its tier is no longer granted. */
export interface RetiredRuling {
  readonly principals: readonly string[];
  readonly authority: CheckedAuthority | null;
}

/** The one succession rule a writer and a reader both apply, so it reads no matrix of its own. */
export function maySupersede(
  successor: { readonly principal: string; readonly authority: CheckedAuthority },
  predecessor: RetiredRuling,
  overridesPerson: boolean,
): boolean {
  if (predecessor.authority !== null) {
    const successorRank = authorityRank(successor.authority);
    const predecessorRank = authorityRank(predecessor.authority);
    if (successorRank < predecessorRank) {
      return true;
    }
    if (
      successorRank === predecessorRank &&
      predecessor.principals.length > 0 &&
      predecessor.principals.every((principal) => principal === successor.principal)
    ) {
      return true;
    }
  }
  return successor.authority === "person" && overridesPerson;
}

/** `provisional` when the attestation came through a channel a model could forge. */
export interface RulingAuthorityEvaluation {
  readonly class: CheckedAuthority | null;
  readonly withinAuthority: boolean;
  readonly provisional: boolean;
}

/** A model's channel never yields person tier; a grant revoked since the ruling reads as outside
 * authority, not as a malformed ruling. */
export function authorityFromAttestation(
  ruling: { readonly id: string },
  attestation: AttestationRecord | null,
  matrix: RoleMatrix,
  scope: Scope,
): RulingAuthorityEvaluation | null {
  if (attestation === null) {
    return null;
  }
  if (attestation.subject !== ruling.id) {
    throw new RangeError(`attestation ${JSON.stringify(attestation)} does not stand behind ruling ${ruling.id}`);
  }
  const provisional = isRelayedChannel(attestation.via);
  const declaredTier: RulingAuthority = provisional || attestation.principalClass === "agent" ? "delegate" : "person";
  try {
    const checked = authorityOf(matrix, attestation.principal, scope, declaredTier, attestation.principalClass);
    return { class: checked, withinAuthority: true, provisional };
  } catch {
    return { class: null, withinAuthority: false, provisional };
  }
}

/** The attestation granted the strongest tier under the roles `matrixOf` reads for it, the first
 * by id among equals, so a co-attestation sorting first never lowers what a person decided. */
export function vouchingAttestation(
  ruling: { readonly id: string },
  attestations: readonly AttestationRecord[],
  matrixOf: (attestation: AttestationRecord) => RoleMatrix,
  scope: Scope,
): { readonly attestation: AttestationRecord; readonly class: CheckedAuthority } | null {
  let vouching: { attestation: AttestationRecord; class: CheckedAuthority } | null = null;
  for (const attestation of attestations) {
    const tier = authorityFromAttestation(ruling, attestation, matrixOf(attestation), scope)?.class ?? null;
    if (tier !== null && (vouching === null || authorityRank(tier) < authorityRank(vouching.class))) {
      vouching = { attestation, class: tier };
    }
  }
  return vouching;
}

/** Agreement mints nothing: only a ruling that challenges the evidence is a set-aside. */
export function rulingConflicts(rulingVerdict: "holds" | "fails", receiptVerdict: "holds" | "fails"): boolean {
  return rulingVerdict !== receiptVerdict;
}

/** A ruling standing over a run it conflicts with; the run stays in the graph. */
export interface SetAside {
  readonly ruling: string;
  readonly run: string;
  readonly reason: string;
  readonly ruledAt: Timestamp;
  readonly principal: string;
}

export interface SetAsideSource {
  readonly id: string;
  readonly principal: string;
  readonly decidedAt: Timestamp;
}

export function mintSetAside(ruling: SetAsideSource, run: string, reason: string): SetAside {
  if (reason.trim().length === 0) {
    throw new RangeError("a ruling conflicting with a receipt must carry a non-empty reason to mint a set-aside");
  }
  return { ruling: ruling.id, run, reason, ruledAt: ruling.decidedAt, principal: ruling.principal };
}

/** Whether the snapshot has diverged; the ruling's own verdict never moves. */
export function pinnedEvidenceMoved(
  evidenceSnapshot: readonly string[],
  currentEvidenceIds: readonly string[],
): boolean {
  const current = new Set(currentEvidenceIds);
  return evidenceSnapshot.some((id) => !current.has(id));
}

/** A second member of an exclusive group would hold; the kernel enforces it. */
export class SiblingConflictError extends KernelError {
  readonly group: string;
  readonly holdingMember: string;

  constructor(group: string, holdingMember: string, attemptedMember: string) {
    super({
      reason: "sibling-conflict",
      detail: `claim ${attemptedMember} cannot hold: sibling ${holdingMember} already holds in exclusive group ${group}`,
      about: [group, holdingMember],
    });
    this.name = "SiblingConflictError";
    this.group = group;
    this.holdingMember = holdingMember;
  }
}
