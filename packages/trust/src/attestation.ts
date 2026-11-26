import type { Timestamp } from "@musai/records";
import {
  ATTESTATION_PURPOSES,
  type AttestationPurpose,
  type AttestationRecord,
  type AttestingSession,
  CURRENT_SCHEMA_VERSIONS,
  isPrincipalClass,
  isTrustCommit,
  isViaChannel,
  keyPrincipalProblem,
  type PrincipalClass,
  type RecordId,
  recordId,
  type ViaChannel,
} from "@musai/records";

export function isAttestationPurpose(value: unknown): value is AttestationPurpose {
  return typeof value === "string" && (ATTESTATION_PURPOSES as readonly string[]).includes(value);
}

/** An attestation record with the id the kernel computed for it. */
export interface Attestation {
  readonly id: RecordId;
  readonly record: AttestationRecord;
}

export interface MintAttestationInput {
  readonly subject: RecordId;
  readonly principal: string;
  readonly principalClass: PrincipalClass;
  readonly via: ViaChannel;
  readonly purpose: AttestationPurpose;
  readonly at: Timestamp;
  /** The trust branch commit the attestation is made under: the tip its maker read. */
  readonly trust: string;
  /** The attestations this one replaces. */
  readonly supersedes?: readonly RecordId[];
  /** The harness session the key acted for, by the harness's word. */
  readonly session?: AttestingSession;
}

/** Mints an attestation record and its id. */
export function mintAttestation(input: MintAttestationInput): Attestation {
  if (!isAttestationPurpose(input.purpose)) {
    throw new RangeError(`not an attestation purpose: ${input.purpose}`);
  }
  const principalProblem = keyPrincipalProblem(input.principal, "an attestation's principal");
  if (principalProblem !== null) {
    throw new RangeError(principalProblem);
  }
  if (!isTrustCommit(input.trust)) {
    throw new RangeError(`not a trust branch commit: ${JSON.stringify(input.trust)}`);
  }
  if (!isPrincipalClass(input.principalClass)) {
    throw new RangeError(`not a principal class: ${input.principalClass}`);
  }
  if (!isViaChannel(input.via)) {
    throw new RangeError(`not a via channel: ${String(input.via)}`);
  }
  const record: AttestationRecord = {
    kind: "attestation",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.attestation,
    subject: input.subject,
    principal: input.principal,
    principalClass: input.principalClass,
    via: input.via,
    purpose: input.purpose,
    at: input.at,
    trust: input.trust,
    supersedes: [...(input.supersedes ?? [])],
    ...(input.session === undefined
      ? {}
      : {
          session: {
            harness: input.session.harness,
            id: input.session.id,
            ...(input.session.model === undefined ? {} : { model: input.session.model }),
          },
        }),
  };
  return { id: recordId(record), record };
}
