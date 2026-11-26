import type { AttestationRecord, RecordId, Timestamp } from "@musai/records";
import type { Store } from "@musai/store";
import { verifyAttestation } from "@musai/trust";
import type { TrustAt, TrustHistory } from "./trust-history.js";

/** `failure` is null where the attestation has no sidecar at all; a good one names the trust its
 * principal's key and roles are read at. */
export type SignatureCheck =
  | { readonly good: true; readonly trust: TrustAt }
  | { readonly good: false; readonly failure: string | null };

/** What a signature is checked against: the store's sidecars and the trust branch's history. */
export interface SignatureChecker {
  readonly store: Store;
  readonly history: TrustHistory;
}

/** What a check reads of an attestation: who it names, when, and the trust it was made under. */
export interface CheckedAttestation {
  readonly id: RecordId;
  readonly record: { readonly principal: string; readonly at: Timestamp; readonly trust: string };
}

/** Only a maker's or asserter's attestation qualifies: a re-share never speaks for the
 * principal's own class. */
export function givesPrincipalClass(record: AttestationRecord): boolean {
  return record.purpose === "made" || record.purpose === "asserted";
}

/** One writer per key, class and harness session: a repeat by the same writer is no second
 * reading, so it counts once. */
export function writerOf(record: AttestationRecord): string {
  const session = "session" in record ? record.session : undefined;
  return JSON.stringify([record.principal, record.principalClass, session?.harness, session?.id, session?.model]);
}

/** The maker's attestation, an asserter's only where nobody attests making the subject. */
export function makerFirst<T extends { readonly record: AttestationRecord }>(found: readonly T[]): T | null {
  return found.find(({ record }) => record.purpose === "made") ?? found[0] ?? null;
}

/** Verifies against the allowed signers of the trust commit the attestation names, answered from
 * the cache where those bytes verified it before; a key the tip revokes signs nothing. */
export async function signatureCheck(
  opened: SignatureChecker,
  attestation: CheckedAttestation,
): Promise<SignatureCheck> {
  const { principal, trust: commit } = attestation.record;
  if (opened.history.revoked.has(principal)) {
    return { good: false, failure: `the trust branch revokes ${principal}` };
  }
  const trust = await opened.history.at(commit);
  if (trust === null) {
    return { good: false, failure: `it names the trust commit ${commit}, held here off the trust branch` };
  }
  if (trust.attestationVerification.has(attestation.id)) {
    return { good: true, trust };
  }
  const signature = await opened.store.readSidecar(attestation.id);
  if (signature === null) {
    return { good: false, failure: null };
  }
  const signedBytes = await opened.store.readBytes(attestation.id, "attestation");
  const result = await verifyAttestation({
    attestation,
    signedBytes,
    signature,
    allowedSignersPath: trust.allowedSignersPath,
  });
  await trust.attestationVerification.record(attestation.id, result);
  return result.good ? { good: true, trust } : { good: false, failure: `${result.failureReason}` };
}
