import { chmod, copyFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Clock } from "@musai/records";
import { gitCheckIgnored, type WorkspaceStore } from "@musai/store";
import {
  isFile,
  keyPrincipalOf,
  mintedKeyPair,
  operatorTrustFiles,
  parseAllowedSigners,
  principalsOf,
  publicKeyBeside,
} from "@musai/trust";
import { OperationError } from "./errors.js";

const SIGNER_DIR_NAME = "signing";

/** The comment `ssh-keygen` writes on the workspace's own public half. */
const SIGNER_COMMENT = "musai-workspace";

/** The private half of the workspace's own key, `null` where this machine holds none. */
export async function ownSigningKey(localDir: string): Promise<string | null> {
  const keyPath = join(localDir, SIGNER_DIR_NAME, "key");
  return (await isFile(keyPath)) && (await isFile(`${keyPath}.pub`)) ? keyPath : null;
}

/** The workspace's own key and the trust files that register it, `null` before it is minted. */
export async function workspaceSignerTrust(
  localDir: string,
): Promise<{ readonly principal: string; readonly "allowed-signers": string; readonly roles: string } | null> {
  const publicKey = await publicKeyBeside(join(localDir, SIGNER_DIR_NAME, "key"));
  if (publicKey === null) {
    return null;
  }
  const principal = keyPrincipalOf(publicKey);
  return { principal, ...operatorTrustFiles(principal, null, publicKey) };
}

/** Whether the trust files name no signer, or only the one `files` registers. */
export function namesNoOtherSigner(
  trust: { readonly allowedSigners: string; readonly roles: string },
  files: { readonly "allowed-signers": string; readonly roles: string } | null,
): boolean {
  const empty = trust.allowedSigners.trim().length === 0 && trust.roles.trim().length === 0;
  return empty || (files !== null && trust.allowedSigners === files["allowed-signers"] && trust.roles === files.roles);
}

/** The variable naming a pair a workspace made here takes as its own instead of minting one, for a
 * runner that makes its workspace afresh each time and must keep one key. */
export const WORKSPACE_KEY_VARIABLE = "MUSAI_WORKSPACE_KEY";

/** The pair `MUSAI_WORKSPACE_KEY` names, copied owner-only into `dir` where none stands yet;
 * `null` where the variable is unset. */
async function providedPair(dir: string): Promise<string | null> {
  const provided = process.env[WORKSPACE_KEY_VARIABLE];
  if (provided === undefined || provided === "") {
    return null;
  }
  const keyPath = join(dir, "key");
  if (await isFile(`${keyPath}.pub`)) {
    return keyPath;
  }
  if (!(await isFile(provided)) || (await publicKeyBeside(provided)) === null) {
    throw new OperationError({
      reason: "invalid-input",
      about: [WORKSPACE_KEY_VARIABLE],
      detail: `${WORKSPACE_KEY_VARIABLE} names ${provided}, where no key pair ssh-keygen reads stands, a private key with its public half beside it: name one, or unset it and the workspace mints its own`,
    });
  }
  await mkdir(dir, { recursive: true });
  await copyFile(`${provided}.pub`, `${keyPath}.pub`);
  await copyFile(provided, keyPath);
  await chmod(keyPath, 0o600);
  return keyPath;
}

/** Mints the workspace's own key and registers it as owner where the trust names no signer yet,
 * so no workspace made here has an empty trust; answers whether the trust lists it. */
export async function ownSigner(
  storage: WorkspaceStore,
  now: Clock,
): Promise<{ readonly principal: string; readonly listed: boolean }> {
  const { localDir } = storage;
  // The pair is a secret, which a working tree not ignoring `local/` would stage.
  if ((await gitCheckIgnored(localDir, dirname(dirname(localDir)))) === "not-ignored") {
    throw new OperationError({
      reason: "workspace-incomplete",
      about: [localDir],
      detail: `refusing to mint a signing key in ${localDir}: it sits in a git working tree that does not ignore it; add it to that tree's ignore file`,
    });
  }
  const keyPath =
    (await providedPair(join(localDir, SIGNER_DIR_NAME))) ??
    (await mintedKeyPair(join(localDir, SIGNER_DIR_NAME), SIGNER_COMMENT));
  const own = await workspaceSignerTrust(localDir);
  if (own === null) {
    throw new OperationError({
      reason: "workspace-incomplete",
      about: [keyPath],
      detail: `the workspace's signing key at ${keyPath} has no public half ssh-keygen reads at ${keyPath}.pub; move ${dirname(keyPath)} aside and the next call mints a fresh pair`,
    });
  }
  const trust = await storage.trust();
  if (trust.allowedSigners.trim().length === 0 && trust.roles.trim().length === 0) {
    await storage.writeTrust({ "allowed-signers": own["allowed-signers"], roles: own.roles }, now);
  }
  const signers = parseAllowedSigners((await storage.trust()).allowedSigners);
  return { principal: own.principal, listed: signers.some((signer) => principalsOf(signer).includes(own.principal)) };
}
