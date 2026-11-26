import type { IndexedRulingOnSlot } from "@musai/fold";
import {
  ANY_SCOPE,
  type AttestationRecord,
  type ClaimRecord,
  type RecordId,
  type RulingRecord,
  type Timestamp,
} from "@musai/records";
import { may, type RoleMatrix } from "@musai/trust";
import { type CheckedAuthority, maySupersede, vouchingAttestation } from "./claims/rulings.js";
import { grantsOf, verifiedAttestationsFor } from "./open-workspace.js";
import type { Workspace } from "./workspace.js";

/** A ruling as every reader weighs it: who stands behind it, at what tier, and what retired it. */
export interface WeighedRuling {
  readonly id: RecordId;
  readonly record: RulingRecord;
  readonly attestations: readonly AttestationRecord[];
  readonly principals: readonly string[];
  /** The attestation granted the strongest tier, `null` where nothing within the matrix vouches. */
  readonly vouchedBy: AttestationRecord | null;
  /** `null` where nothing within the matrix vouches for it. */
  readonly tier: CheckedAuthority | null;
  /** The roles at the trust commit the vouching attestation names, `null` where none vouches. */
  readonly matrix: RoleMatrix | null;
  readonly decidedAt: Timestamp | null;
  /** The successor whose succession counts: the earliest by the record order the rule admits. */
  readonly retiredBy: RecordId | null;
}

/** Why a successor would not retire a name, or that it would. */
export type Retirement =
  | { readonly retires: true }
  | { readonly retires: false; readonly why: "not-on-slot" }
  | { readonly retires: false; readonly why: "retired"; readonly by: RecordId }
  | { readonly retires: false; readonly why: "outranked"; readonly name: WeighedRuling };

/** The successor a reader weighs: its principal, its checked tier, and the slot it rules on. */
export interface Successor {
  readonly principal: string;
  readonly tier: CheckedAuthority | null;
  readonly slot: string;
  /** The roles its attestation was made under; absent, the tip's, for one not yet written. */
  readonly matrix?: RoleMatrix;
}

type Standing = Pick<WeighedRuling, "attestations" | "principals" | "vouchedBy" | "tier" | "decidedAt" | "matrix">;

async function standingOf(opened: Workspace, id: RecordId): Promise<Standing> {
  const attestations = (await verifiedAttestationsFor(opened, id)) as readonly AttestationRecord[];
  const matrixOf = await grantsOf(opened, attestations);
  const vouching = vouchingAttestation({ id }, attestations, matrixOf, ANY_SCOPE);
  return {
    matrix: vouching === null ? null : matrixOf(vouching.attestation),
    attestations,
    principals: attestations.map((attestation) => attestation.principal),
    vouchedBy: vouching?.attestation ?? null,
    tier: vouching?.class ?? null,
    decidedAt: (vouching?.attestation ?? attestations[0])?.at ?? null,
  };
}

function admits(opened: Workspace, successor: Successor, name: Standing): boolean {
  if (successor.tier === null) {
    return false;
  }
  return maySupersede(
    { principal: successor.principal, authority: successor.tier },
    { principals: name.principals, authority: name.tier },
    may(successor.matrix ?? opened.matrix, successor.principal, "override-person", ANY_SCOPE),
  );
}

function slotRuledBy(opened: Workspace, record: RulingRecord): string | null {
  return "claim" in record.over ? (opened.read(record.over.claim) as ClaimRecord).slot : null;
}

async function firstCountingSuccessor(
  opened: Workspace,
  name: IndexedRulingOnSlot,
  standing: Standing,
  slot: string,
): Promise<RecordId | null> {
  if (!("claim" in name.record.over)) {
    return null;
  }
  for (const { successor: id, kind } of name.successors) {
    if (kind !== "ruling") {
      continue;
    }
    const record = opened.read(id) as RulingRecord;
    if (slotRuledBy(opened, record) !== slot) {
      continue;
    }
    const successor = await standingOf(opened, id);
    const principal = successor.vouchedBy?.principal;
    const granted = successor.matrix ?? opened.matrix;
    if (
      principal !== undefined &&
      admits(opened, { principal, tier: successor.tier, slot, matrix: granted }, standing)
    ) {
      return id;
    }
  }
  return null;
}

/** Every ruling on the slot's live claims, each weighed under the one succession rule. */
export async function weighedRulingsFor(opened: Workspace, slot: string): Promise<readonly WeighedRuling[]> {
  const weighed: WeighedRuling[] = [];
  for (const ruling of opened.index.rulingsFor(slot, opened.dimensions)) {
    const standing = await standingOf(opened, ruling.id);
    const retiredBy = await firstCountingSuccessor(opened, ruling, standing, slot);
    weighed.push({ id: ruling.id, record: ruling.record, ...standing, retiredBy });
  }
  return weighed;
}

/** Whether a successor not yet written would retire `name`, as `weighedRulingsFor` reads it. */
export async function retirementOf(opened: Workspace, name: RecordId, successor: Successor): Promise<Retirement> {
  const named = (await weighedRulingsFor(opened, successor.slot)).find((ruling) => ruling.id === name);
  if (named === undefined || !("claim" in named.record.over)) {
    return { retires: false, why: "not-on-slot" };
  }
  if (named.retiredBy !== null) {
    return { retires: false, why: "retired", by: named.retiredBy };
  }
  return admits(opened, successor, named) ? { retires: true } : { retires: false, why: "outranked", name: named };
}
