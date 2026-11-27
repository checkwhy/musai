import { type Attestation, keyPrincipalAt, resolveSigningKey, signAttestation, signAttestations } from "@musai/trust";
import { OperationError } from "./errors.js";
import type { Workspace } from "./workspace.js";
import { ownSigningKey } from "./workspace-signer.js";

/** The key this machine holds that is `principal`, never another, or null where it holds none. */
async function keyOf(opened: Workspace, principal: string, named: string | undefined): Promise<string | null> {
  const configured = await resolveSigningKey({
    named: undefined,
    localDir: opened.localDir,
    principal,
    allowedSigners: opened.allowedSigners,
  });
  const candidates = [named, await ownSigningKey(opened.localDir), configured?.path];
  for (const keyPath of candidates) {
    if (keyPath !== undefined && keyPath !== null && (await keyPrincipalAt(keyPath)) === principal) {
      return keyPath;
    }
  }
  return null;
}

function heldNowhere(opened: Workspace, principal: string, what: string): OperationError {
  return new OperationError({
    reason: "invalid-input",
    about: [principal],
    detail: `${what} names ${principal}, and no key this machine holds is that key: not one named at the invocation, the workspace's own in ${opened.localDir}/signing, one configured in ${opened.localDir}/signer.json, nor a pair registered for it in this workspace's allowed signers`,
  });
}

/** Signs with whichever key this machine holds is the principal the attestation names, never
 * another; always, since an unsigned attestation counts for nothing. */
export async function signatureFor(
  opened: Workspace,
  attestation: Attestation,
  named: string | undefined,
): Promise<string> {
  const { principal } = attestation.record;
  const keyPath = await keyOf(opened, principal, named);
  if (keyPath === null) {
    throw heldNowhere(opened, principal, `attestation ${attestation.id}`);
  }
  return signAttestation({ attestation, keyPath });
}

/** Each attestation's signature, in order, signed a principal's batch at a time. */
export async function signaturesFor(
  opened: Workspace,
  attestations: readonly Attestation[],
  named: string | undefined,
): Promise<string[]> {
  const byPrincipal = new Map<string, number[]>();
  for (const [at, { record }] of attestations.entries()) {
    byPrincipal.set(record.principal, [...(byPrincipal.get(record.principal) ?? []), at]);
  }
  const signatures: string[] = [];
  for (const [principal, positions] of byPrincipal) {
    const keyPath = await keyOf(opened, principal, named);
    if (keyPath === null) {
      throw heldNowhere(opened, principal, `attestation ${attestations[positions[0]!]!.id}`);
    }
    const signed = await signAttestations(
      positions.map((at) => attestations[at]!),
      keyPath,
    );
    for (const [index, at] of positions.entries()) {
      signatures[at] = signed[index]!;
    }
  }
  return signatures;
}
