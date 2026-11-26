import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalBytes, KernelError } from "@musai/records";
import { execa } from "execa";
import type { Attestation } from "./attestation.js";
import { agentEnv, SigningKeyError, signingHalf } from "./signing-key.js";

/** The namespace every attestation is signed and verified under, so a signature made for another
 * purpose cannot verify here. */
export const SIGNATURE_NAMESPACE = "musai" as const;

/** The trust files naming `principal` a workspace's first operator: its key, and owner anywhere. */
export function operatorTrustFiles(
  principal: string,
  name: string | null,
  publicKey: string,
): { readonly "allowed-signers": string; readonly roles: string } {
  return {
    "allowed-signers": `${name === null ? principal : `${name},${principal}`} namespaces="${SIGNATURE_NAMESPACE}" ${publicKey}\n`,
    roles: `${principal} owner any\n`,
  };
}

/** A minimal environment for ssh-keygen, inheriting nothing a verifier elsewhere would lack. */
export function opensshEnv(): Record<string, string> {
  return {
    PATH: process.env["PATH"] ?? "",
    HOME: process.env["HOME"] ?? "",
  };
}

function buildSignArgs(keyPath: string, messagePath: string): string[] {
  return ["-Y", "sign", "-f", keyPath, "-n", SIGNATURE_NAMESPACE, messagePath];
}

export interface SignAttestationInput {
  readonly attestation: Attestation;
  readonly keyPath: string;
}

/** Signs an attestation's canonical bytes with ssh-keygen and returns the sidecar's text. */
export function signAttestation(input: SignAttestationInput): Promise<string> {
  return signBytes(canonicalBytes(input.attestation.record), input.keyPath, "an attestation");
}

/** Signs `bytes` under the attestations' namespace, as `what` names them in a failure, and
 * returns the sidecar's text. */
export async function signBytes(bytes: Uint8Array, keyPath: string, what: string): Promise<string> {
  const half = await signingHalf(keyPath);
  if (half === null) {
    throw new SigningKeyError(
      `the signing key ${keyPath} is not a file, and no ssh-agent at SSH_AUTH_SOCK holds the key at ${keyPath}.pub, so nothing here can sign with it`,
    );
  }
  const tmpDir = await mkdtemp(join(tmpdir(), "musai-sign-"));
  try {
    const messagePath = join(tmpDir, "attestation.json");
    await writeFile(messagePath, bytes);
    const args = buildSignArgs(half.path, messagePath);
    try {
      // The agent's socket alone is added: a key it holds signs through it, asking for a touch.
      await execa("ssh-keygen", args, { env: agentEnv(), extendEnv: false });
    } catch {
      throw new KernelError({ reason: "tool-unavailable", detail: `signing ${what} failed` });
    }
    const sigBytes = await readFile(`${messagePath}.sig`);
    return sigBytes.toString("utf8");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}
