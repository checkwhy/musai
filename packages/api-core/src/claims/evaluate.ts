import { type PrincipalClass, type ReasonClass, reasonPrecedence, type Scope, type Timestamp } from "@musai/records";
import type { RoleMatrix } from "@musai/trust";
import type { Argument } from "./ordering.js";
import { type AttackGraph, readStatus, type StatusRead } from "./program.js";
import {
  authorityOf,
  type FloorRuling,
  type PinnedRuling,
  pinnedEvidenceMoved,
  type Ruling,
  type RulingAuthority,
  SiblingConflictError,
} from "./rulings.js";
import type { ClaimStatus, Comparison, Label, Labelling, Witness } from "./status.js";

export interface EvaluateClaim {
  readonly id: string;
  readonly applicable: boolean;
  readonly overBudget: boolean;
  readonly supportingArgumentIds: readonly string[];
  readonly stale?: boolean;
  /** A reading under its receipts outlived its window as of `now`. */
  readonly expired?: boolean;
  /** Read without performing over an input that read did not re-read. */
  readonly unmeasured?: boolean;
  /** Its rule's run ran and could not decide. */
  readonly undecided?: boolean;
  readonly forked?: boolean;
}

/** `authority` is unchecked until `evaluate` mints it; the ruling is stale once `reads` names
 * an id `currentIds` does not hold. */
export interface EvaluateRuling {
  readonly id: string;
  readonly claim: string;
  readonly principal: string;
  readonly principalClass?: PrincipalClass;
  readonly scope: Scope;
  readonly authority: RulingAuthority;
  readonly decidedAt: Timestamp;
  readonly verdict: "holds" | "fails";
  readonly reads: readonly string[];
  readonly currentIds: readonly string[];
  /** The roles at the trust commit its attestation was made under, where its tier is checked. */
  readonly matrix: RoleMatrix;
}

export interface EvaluateInput {
  readonly claims: readonly EvaluateClaim[];
  readonly arguments: ReadonlyMap<string, Argument>;
  readonly attacks: AttackGraph;
  readonly rulings: readonly EvaluateRuling[];
  readonly floor: FloorRuling | null;
}

export interface ClaimStatusEntry {
  readonly id: string;
  readonly status: ClaimStatus;
}

export interface EvaluationResult {
  readonly statuses: readonly ClaimStatusEntry[];
  readonly labelling: Labelling;
}

/** Labels a claim graph by the kernel's status program; a ruling whose authority does not check
 * refuses the whole call. */
export function evaluate(input: EvaluateInput): EvaluationResult {
  const pinned = new Map<string, PinnedRuling & { readonly claim: string }>();
  for (const ruling of input.rulings) {
    pinned.set(ruling.id, {
      id: ruling.id,
      claim: ruling.claim,
      authority: authorityOf(ruling.matrix, ruling.principal, ruling.scope, ruling.authority, ruling.principalClass),
      decidedAt: ruling.decidedAt,
      verdict: ruling.verdict,
      evidenceSnapshot: ruling.reads,
      currentEvidenceIds: ruling.currentIds,
    });
  }
  const ruled = new Set([...pinned.values()].map((ruling) => ruling.claim));
  // A floor bears only on a claim something else rules.
  const floor = input.floor === null ? [] : [...ruled].map((claim) => ({ ...input.floor!, claim }));
  const read = readStatus({
    claims: input.claims.map((claim) => ({ id: claim.id, supports: claim.supportingArgumentIds })),
    arguments: input.arguments,
    attacks: input.attacks,
    rulings: [...pinned.values(), ...floor],
  });
  const snapshots = new Map<string, PinnedRuling>([
    ...pinned,
    ...(input.floor === null ? [] : [[input.floor.id, input.floor] as const]),
  ]);
  const labels = new Map<string, Label>();
  const witnesses = new Map<string, Witness>();
  for (const id of new Set([...input.claims.map((claim) => claim.id), ...input.arguments.keys()])) {
    labels.set(id, read.label(id));
    const by = read.defeatedBy(id);
    if (by !== null) {
      witnesses.set(id, { defeatedBy: by });
    }
  }
  const statuses = [...input.claims]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((claim) => ({ id: claim.id, status: statusOf(claim, read, snapshots, input.arguments) }));
  return { statuses, labelling: { labels, witnesses } };
}

function statusOf(
  claim: EvaluateClaim,
  read: StatusRead,
  snapshots: ReadonlyMap<string, PinnedRuling>,
  args: ReadonlyMap<string, Argument>,
): ClaimStatus {
  const reasons = new Set<ReasonClass>();
  const flags: readonly [boolean | undefined, ReasonClass][] = [
    [!claim.applicable, "inapplicable"],
    [claim.overBudget, "over-budget"],
    [claim.stale, "stale"],
    [claim.expired, "expired"],
    [claim.unmeasured, "unmeasured"],
    [claim.undecided, "undecided"],
    [claim.forked, "forked-slot"],
  ];
  for (const [set, reason] of flags) {
    if (set === true) {
      reasons.add(reason);
    }
  }
  let comparison: Comparison = { winner: "(none)", rival: null, via: "no evidence", corroborated: [] };
  let decided = false;
  const own = read.label(claim.id);
  if (own === "out") {
    // A challenge that wins against the claim itself fails it, whatever evidence survives.
    comparison = {
      winner: read.defeatedBy(claim.id) as string,
      rival: claim.id,
      via: "a challenge to the claim itself",
      corroborated: [],
    };
    decided = true;
  } else if (own === "undec") {
    reasons.add("cycle");
  } else if (claim.supportingArgumentIds.length === 0) {
    reasons.add("no-evidence");
  } else {
    const inSupport = claim.supportingArgumentIds.filter((id) => read.label(id) === "in");
    if (inSupport.length === 0) {
      const undecided = claim.supportingArgumentIds.some((id) => read.label(id) === "undec");
      reasons.add(undecided ? "cycle" : "no-evidence");
    } else {
      // Two supports neither outweighs agree: the first leads and, beating neither, names no rival.
      const leads = read.leading(claim.id);
      const leading = leads.length > 0 ? leads : [...inSupport].sort();
      const winner = leading[0] as string;
      comparison = {
        winner,
        rival: leading.length > 1 ? null : (inSupport.find((id) => id !== winner) ?? null),
        via: (args.get(winner) as Argument).evidenceKind,
        corroborated: leading.slice(1),
      };
      decided = true;
    }
  }
  const ruling = read.ruling(claim.id);
  let stale = false;
  if (ruling !== null) {
    if (ruling.outcome === "contested") {
      reasons.add("contested-authority");
      comparison = {
        winner: ruling.tied[0],
        rival: ruling.tied[1],
        via: "rulings equal in authority",
        corroborated: [],
      };
    } else {
      comparison = {
        winner: ruling.winner,
        rival: decided ? comparison.winner : null,
        via: "ruling",
        corroborated: [],
      };
      const pinnedWinner = snapshots.get(ruling.winner) as PinnedRuling;
      stale = pinnedEvidenceMoved(pinnedWinner.evidenceSnapshot, pinnedWinner.currentEvidenceIds);
      // A deciding ruling fills exactly the gap that "no-evidence" names.
      reasons.delete("no-evidence");
    }
  }
  if (reasons.size > 0) {
    return { label: "open", reason: reasonPrecedence(reasons), comparison };
  }
  const label = read.status(claim.id);
  if (label === "open") {
    throw new RangeError(`the status program left claim ${claim.id} open with no reason`);
  }
  return { label, comparison, ...(stale ? { decidedOnStaleEvidence: true } : {}) };
}

export interface SiblingClaim {
  readonly id: string;
  readonly exclusiveGroup: string | null;
}

export interface SiblingRuling extends Ruling {
  readonly claim: string;
}

export interface HoldingSibling {
  readonly member: string;
  readonly derivedFrom: string;
}

/** A verdict derived from another member's ruling: a labelling fact, never a minted record. */
export interface SiblingDerivation {
  readonly claim: string;
  readonly verdict: "fails";
  readonly derivedFrom: string;
}

/** The member whose rulings and the floor resolve `holds` under the status program's ordering; a
 * contested member does not hold. */
export function holdingSibling(
  group: string,
  siblings: readonly SiblingClaim[],
  rulings: readonly SiblingRuling[],
  floor: FloorRuling | null,
): HoldingSibling | null {
  const members = [
    ...new Set(siblings.filter((sibling) => sibling.exclusiveGroup === group).map((sibling) => sibling.id)),
  ].sort();
  const ruled = members.filter((member) => rulings.some((ruling) => ruling.claim === member));
  const read = readStatus({
    claims: ruled.map((id) => ({ id, supports: [] })),
    arguments: new Map(),
    attacks: [],
    rulings: [
      ...rulings.filter((ruling) => ruled.includes(ruling.claim)),
      ...(floor === null ? [] : ruled.map((claim) => ({ ...floor, claim }))),
    ],
  });
  const holding: HoldingSibling[] = [];
  for (const member of ruled) {
    const outcome = read.ruling(member);
    if (outcome?.outcome === "decided" && outcome.verdict === "holds") {
      holding.push({ member, derivedFrom: outcome.winner });
    }
  }
  if (holding.length > 1) {
    throw new SiblingConflictError(group, holding[0]!.member, holding[1]!.member);
  }
  return holding[0] ?? null;
}

/** Every member but the holder fails from the holder's ruling; nothing is minted for them. */
export function deriveSiblingVerdicts(
  group: string,
  siblings: readonly SiblingClaim[],
  rulings: readonly SiblingRuling[],
  floor: FloorRuling | null,
): readonly SiblingDerivation[] {
  const holder = holdingSibling(group, siblings, rulings, floor);
  if (holder === null) {
    return [];
  }
  const members = new Set(siblings.filter((sibling) => sibling.exclusiveGroup === group).map((sibling) => sibling.id));
  return [...members]
    .filter((member) => member !== holder.member)
    .sort()
    .map((member) => ({ claim: member, verdict: "fails" as const, derivedFrom: holder.derivedFrom }));
}
