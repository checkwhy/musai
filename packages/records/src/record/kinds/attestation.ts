import { isRecordId, type RecordId } from "../../canonical/canonicalize.js";
import { isTimestamp, TIMESTAMP_FORM, type Timestamp } from "../../canonical/numbers.js";
import { isPlainObject } from "../../canonical/plain-object.js";
import type { DraftResult, KindContract } from "../contract.js";
import { invalid, parseRecordIdList } from "../fields.js";
import { keyPrincipalProblem } from "../principal.js";
import { misusedPseudonymPrefix } from "../pseudonym.js";

/** Whether the principal is a person or an agent acting for one. */
export type PrincipalClass = "person" | "agent";

export const PRINCIPAL_CLASSES: readonly PrincipalClass[] = ["person", "agent"];

export function isPrincipalClass(value: unknown): value is PrincipalClass {
  return typeof value === "string" && (PRINCIPAL_CLASSES as readonly string[]).includes(value);
}

/** A disputing is a writer's word that it read the subject's source and did not write it alike. */
export const ATTESTATION_PURPOSES = ["made", "asserted", "disputed"] as const;

export type AttestationPurpose = (typeof ATTESTATION_PURPOSES)[number];

/** A SHA-1 or SHA-256 commit id, as git prints it. */
const TRUST_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** What an attestation minted before attestations named their trust commit is read as naming: a
 * commit no repository holds, so its authority is read at the trust branch's tip. */
export const NO_TRUST_COMMIT = "0".repeat(40);

export function isTrustCommit(value: unknown): value is string {
  return typeof value === "string" && TRUST_COMMIT.test(value);
}

/** How the answer arrived; a relayed channel, `model` or `process`, never yields a person-class
 * ruling: the channel is the check, the class is the claim. */
export const VIA_CHANNELS = ["elicitation", "tty", "signature", "model", "process"] as const;

export type ViaChannel = (typeof VIA_CHANNELS)[number];

export function isViaChannel(value: unknown): value is ViaChannel {
  return typeof value === "string" && (VIA_CHANNELS as readonly string[]).includes(value);
}

/** A relayed channel's answer is an agent's and provisional, whatever principal it names. */
export function isRelayedChannel(via: ViaChannel): boolean {
  return via === "model" || via === "process";
}

interface AttestationFields {
  kind: "attestation";
  schemaVersion: number;
  subject: RecordId;
  principal: string;
  principalClass: PrincipalClass;
  via: ViaChannel;
  at: Timestamp;
  /** The trust branch commit it was made under, where its principal's key and roles are read. */
  trust: string;
  /** The records this one replaces; a correction is a successor, never an edit. */
  supersedes: RecordId[];
}

/** The harness session a principal's key acted for, by the harness's own word; it decides nothing,
 * since one key serves every session a workspace's operator starts. */
export interface AttestingSession {
  harness: string;
  id: string;
  /** The model the harness ran, where it says; what it wrote reads as that model's reading. */
  model?: string;
}

const SESSION_FIELD_LIMIT = 200;

function isControl(character: string): boolean {
  const code = character.codePointAt(0)!;
  return code < 0x20 || code === 0x7f;
}

/** Why a session is malformed, else null: printable bounded strings a listing can show. */
function sessionProblem(session: unknown): string | null {
  const fields = isPlainObject(session) ? Object.keys(session).sort().join() : "";
  if (fields !== "harness,id" && fields !== "harness,id,model") {
    return "attestation.session names a harness and an id, and may name the model";
  }
  for (const field of ["harness", "id", ...(fields.endsWith("model") ? ["model"] : [])] as const) {
    const value = (session as Record<string, unknown>)[field];
    if (
      typeof value !== "string" ||
      value.length === 0 ||
      value.length > SESSION_FIELD_LIMIT ||
      [...value].some(isControl)
    ) {
      return `attestation.session.${field} is a non-empty printable string of at most ${SESSION_FIELD_LIMIT} characters`;
    }
  }
  return null;
}

/** The only kind that puts a signature behind a principal. The class is required, since a
 * testimony run's evidence kind is derived from it. */
export interface AttestationRecord extends AttestationFields {
  purpose: AttestationPurpose;
  /** Absent where no harness named a session, so the id of such an attestation is unchanged. */
  session?: AttestingSession;
}

export type AttestationDraft = Omit<AttestationRecord, "schemaVersion">;

function validateAttestation(fields: Record<string, unknown>): DraftResult<AttestationDraft> {
  const { subject, principal, principalClass, via, purpose, at, trust } = fields;
  const supersedes = parseRecordIdList(
    fields["supersedes"],
    "attestation",
    "supersedes",
    "empty when nothing is replaced",
  );
  if (!supersedes.ok) {
    return invalid(supersedes.error);
  }
  if (!isRecordId(subject)) {
    return invalid("attestation.subject must be a record id");
  }
  if (typeof principal !== "string") {
    return invalid("attestation.principal must be a string");
  }
  const misusedPrefix = misusedPseudonymPrefix(principal, "attestation.principal");
  if (misusedPrefix !== null) {
    return invalid(misusedPrefix);
  }
  if (!isPrincipalClass(principalClass)) {
    return invalid(
      `attestation.principalClass must be one of ${PRINCIPAL_CLASSES.join(", ")}, got ${String(principalClass)}`,
    );
  }
  if (!isViaChannel(via)) {
    return invalid(`attestation.via must be one of ${VIA_CHANNELS.join(", ")}, got ${String(via)}`);
  }
  if (typeof purpose !== "string" || !(ATTESTATION_PURPOSES as readonly string[]).includes(purpose)) {
    return invalid(`attestation.purpose must be one of ${ATTESTATION_PURPOSES.join(", ")}`);
  }
  if (!isTimestamp(at)) {
    return invalid(`attestation.at must be ${TIMESTAMP_FORM}`);
  }
  if (!isTrustCommit(trust)) {
    return invalid("attestation.trust must be the trust branch commit it was made under, as git's lowercase hex");
  }
  if ("session" in fields) {
    const problem = sessionProblem(fields["session"]);
    if (problem !== null) {
      return invalid(problem);
    }
  }
  const record: AttestationDraft = {
    kind: "attestation",
    subject,
    principal,
    principalClass,
    via,
    purpose: purpose as AttestationPurpose,
    at,
    trust,
    supersedes: supersedes.ids,
  };
  if ("session" in fields) {
    const { harness, id, model } = fields["session"] as AttestingSession;
    record.session = { harness, id, ...(model === undefined ? {} : { model }) };
  }
  return { ok: true, record };
}

export const attestationContract: KindContract<"attestation", AttestationDraft> = {
  kind: "attestation",
  version: 6,
  normalizers: {
    2: (fields) => ({ ...fields, supersedes: [], trust: NO_TRUST_COMMIT }),
    3: (fields) => ({ ...fields, trust: NO_TRUST_COMMIT }),
    4: (fields) => ({ ...fields, trust: NO_TRUST_COMMIT }),
    5: (fields) => ({ ...fields, trust: NO_TRUST_COMMIT }),
  },
  currentRefusal: ({ principal }) =>
    typeof principal === "string" ? keyPrincipalProblem(principal, "attestation.principal") : null,
  numberPolicy: { schemaVersion: "measured", at: "exact" },
  sealedPaths: new Set(),
  packMayDraft: false,
  saltable: false,
  validate: validateAttestation,
};
