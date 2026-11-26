import type { RecordId } from "../../canonical/canonicalize.js";
import type { DraftResult, KindContract } from "../contract.js";
import { cloneDescriptor, isResourceDescriptor, type ResourceDescriptor } from "../descriptor.js";
import { invalid, parseRecordIdList } from "../fields.js";
import { attestingPrincipalProblem } from "../principal.js";
import { isSealedValue, type SealableText } from "../sealed.js";

/** A policy saying no to an actor over one target, kept as the actor's own log of it. */
export interface RefusalRecord {
  kind: "refusal";
  schemaVersion: number;
  /** The operation refused, by its id. */
  action: string;
  /** The policy key that refused it. */
  rule: string;
  actor: string;
  /** What the actor asked to act on, so two refused merges are two records. */
  target: ResourceDescriptor;
  reason: SealableText;
  /** The policy that refused, by locator and the digest of the trust branch it was read from. */
  policy: ResourceDescriptor;
  /** The refusals this one replaces; a correction is a successor, never an edit. */
  supersedes: RecordId[];
}

export type RefusalDraft = Omit<RefusalRecord, "schemaVersion">;

const NAME = /^\S+$/;

function validateRefusal(fields: Record<string, unknown>): DraftResult<RefusalDraft> {
  const { action, rule, actor, target, reason, policy } = fields;
  if (typeof action !== "string" || !NAME.test(action)) {
    return invalid("refusal.action must name the refused operation with no whitespace");
  }
  if (typeof rule !== "string" || !NAME.test(rule)) {
    return invalid("refusal.rule must name the policy key that refused with no whitespace");
  }
  if (typeof actor !== "string") {
    return invalid("refusal.actor must name the principal refused");
  }
  const actorProblem = attestingPrincipalProblem(actor, "refusal.actor");
  if (actorProblem !== null) {
    return invalid(actorProblem);
  }
  if (!isResourceDescriptor(target)) {
    return invalid("refusal.target must be a resource descriptor naming what the actor asked to act on");
  }
  if (typeof reason !== "string" && !isSealedValue(reason)) {
    return invalid("refusal.reason must be a string or a sealed value");
  }
  if (!isResourceDescriptor(policy)) {
    return invalid("refusal.policy must be a resource descriptor naming a locator or a digest");
  }
  const supersedes = parseRecordIdList(fields["supersedes"], "refusal", "supersedes", "empty when nothing is replaced");
  if (!supersedes.ok) {
    return invalid(supersedes.error);
  }
  return {
    ok: true,
    record: {
      kind: "refusal",
      action,
      rule,
      actor,
      target: cloneDescriptor(target),
      reason: reason as SealableText,
      policy: cloneDescriptor(policy),
      supersedes: supersedes.ids,
    },
  };
}

export const refusalContract: KindContract<"refusal", RefusalDraft> = {
  kind: "refusal",
  version: 2,
  normalizers: {},
  numberPolicy: { schemaVersion: "measured" },
  sealedPaths: new Set(["$.reason"]),
  packMayDraft: false,
  saltable: false,
  validate: validateRefusal,
};
