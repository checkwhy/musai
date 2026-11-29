import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KernelError } from "@musai/records";
import { execa } from "execa";
import type { Attestation } from "./attestation.js";
import { sealMessage, sealText } from "./seal.js";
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

/** Files per `ssh-keygen` call, so the command line stays inside Windows' 32,767 characters. */
const FILES_PER_SIGNING = 200;

export interface SignAttestationInput {
  readonly attestation: Attestation;
  readonly keyPath: string;
}

/** Seals one attestation with ssh-keygen and returns the sidecar's text. */
export async function signAttestation(input: SignAttestationInput): Promise<string> {
  const [signature] = await signAttestations([input.attestation], input.keyPath);
  return signature!;
}

/** One seal over every attestation, signed by one key at once: each attestation's sidecar is the
 * same text, which git keeps as one blob. */
export async function signAttestations(attestations: readonly Attestation[], keyPath: string): Promise<string[]> {
  if (attestations.length === 0) {
    return [];
  }
  const ids = attestations.map(({ id }) => id);
  const [signature] = await signMessages(
    [sealMessage(ids)],
    keyPath,
    attestations.length === 1 ? "an attestation" : `${attestations.length} attestations`,
  );
  const seal = sealText(ids, signature!);
  return attestations.map(() => seal);
}

/** One sidecar per message, in order; ssh-keygen signs every file it is named, each on its own. */
export async function signMessages(messages: readonly Uint8Array[], keyPath: string, what: string): Promise<string[]> {
  if (messages.length === 0) {
    return [];
  }
  const half = await signingHalf(keyPath);
  if (half === null) {
    throw new SigningKeyError(
      `the signing key ${keyPath} is not a file, and no ssh-agent at SSH_AUTH_SOCK holds the key at ${keyPath}.pub, so nothing here can sign with it`,
    );
  }
  const tmpDir = await mkdtemp(join(tmpdir(), "musai-sign-"));
  try {
    const paths = messages.map((_, at) => join(tmpDir, `message-${at}.json`));
    await Promise.all(messages.map((bytes, at) => writeFile(paths[at]!, bytes)));
    for (let from = 0; from < paths.length; from += FILES_PER_SIGNING) {
      const args = [
        "-Y",
        "sign",
        "-f",
        half.path,
        "-n",
        SIGNATURE_NAMESPACE,
        ...paths.slice(from, from + FILES_PER_SIGNING),
      ];
      try {
        // The agent's socket alone is added: a key it holds signs through it, asking for a touch.
        await execa("ssh-keygen", args, { env: agentEnv(), extendEnv: false });
      } catch {
        throw new KernelError({ reason: "tool-unavailable", detail: `signing ${what} failed` });
      }
    }
    return await Promise.all(paths.map(async (path) => (await readFile(`${path}.sig`)).toString("utf8")));
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}
