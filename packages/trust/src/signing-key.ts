import type { Stats } from "node:fs";
import { chmod, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { isKernelError, isPlainObject, KernelError } from "@musai/records";
import { execa } from "execa";
import { type AllowedSigner, keyPrincipalOf, principalsOf } from "./allowed-signers.js";

/** Raised when a named or configured signing key is not there to sign with. */
export class SigningKeyError extends KernelError {
  constructor(message: string) {
    super({ reason: "workspace-incomplete", detail: message });
    this.name = "SigningKeyError";
  }
}

/** Where a signing key was found, so a refusal can say where it looked. */
export type SigningKeySource = "named" | "workspace" | "allowed-signers";

export interface ResolvedSigningKey {
  readonly path: string;
  readonly source: SigningKeySource;
}

/** Owner-only, like every file under `local/`. */
const SIGNER_FILE_MODE = 0o600;

const SIGNER_FILE_NAME = "signer.json";

export function signerFilePath(localDir: string): string {
  return join(localDir, SIGNER_FILE_NAME);
}

/** This machine's signer: a private key path, never key material. It lives in the uncommitted
 * `local/`, so people sharing a workspace each sign with their own key. */
export interface SignerConfig {
  readonly keyPath?: string;
}

/** Reads the local signer configuration; a workspace that never named a key reads as none. */
export async function readSignerConfig(localDir: string): Promise<SignerConfig> {
  const path = signerFilePath(localDir);
  let stats: Stats;
  try {
    stats = await stat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw error;
  }
  const mode = stats.mode & 0o777;
  if (mode !== SIGNER_FILE_MODE) {
    throw new SigningKeyError(
      `refusing ${path}: its mode is ${mode.toString(8)}, expected ${SIGNER_FILE_MODE.toString(8)}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new SigningKeyError(`refusing ${path}: it is not valid JSON`);
  }
  if (!isPlainObject(parsed)) {
    throw new SigningKeyError(`refusing ${path}: it must hold an object naming a key path`);
  }
  const keyPath = parsed["keyPath"];
  if (keyPath === undefined) {
    return {};
  }
  if (typeof keyPath !== "string" || keyPath.length === 0) {
    throw new SigningKeyError(`refusing ${path}: keyPath must be a non-empty string naming a private key`);
  }
  return { keyPath };
}

/** The public line `ssh-keygen` wrote beside a private key; `null` where neither the private half
 * nor an `ssh-agent` holding the key is there, or the public half is no key `ssh-keygen` reads. */
export async function publicKeyBeside(keyPath: string): Promise<string | null> {
  try {
    await execa("ssh-keygen", ["-l", "-f", `${keyPath}.pub`]);
    const publicKey = (await readFile(`${keyPath}.pub`, "utf8")).trim();
    return (await signingHalf(keyPath)) === null ? null : publicKey;
  } catch {
    return null;
  }
}

/** The environment `ssh-add` and a signing `ssh-keygen` reach the agent through, and no more. */
export function agentEnv(): Record<string, string> {
  const socket = process.env["SSH_AUTH_SOCK"];
  return {
    PATH: process.env["PATH"] ?? "",
    HOME: process.env["HOME"] ?? "",
    ...(socket === undefined || socket === "" ? {} : { SSH_AUTH_SOCK: socket }),
  };
}

/** How long `ssh-add -L` may go unanswered before the key's file, where there is one, signs. */
export const AGENT_ANSWER_TIMEOUT_MS = 3_000;

/** Whether the `ssh-agent` at `SSH_AUTH_SOCK` holds the key whose public half is `publicKey`. */
async function agentHolds(publicKey: string): Promise<"holds" | "lacks" | "silent"> {
  const env = agentEnv();
  if (env["SSH_AUTH_SOCK"] === undefined) {
    return "lacks";
  }
  const [keyType, key] = publicKey.trim().split(/\s+/);
  const listed = await execa("ssh-add", ["-L"], {
    env,
    extendEnv: false,
    reject: false,
    timeout: AGENT_ANSWER_TIMEOUT_MS,
  }).catch(() => null);
  if (listed?.timedOut === true) {
    return "silent";
  }
  const holds =
    listed?.exitCode === 0 &&
    listed.stdout.split("\n").some((line) => {
      const [heldType, held] = line.trim().split(/\s+/);
      return heldType === keyType && held === key;
    });
  return holds ? "holds" : "lacks";
}

/** Who signs for a key: an `ssh-agent` holding it, alone or beside its private file, or that file,
 * where no agent holds the key or the agent did not answer in time. */
export type KeyCustody = "agent-alone" | "agent-beside-file" | "file" | "file-agent-silent";

export interface SigningHalf {
  /** What `ssh-keygen -Y sign -f` takes. */
  readonly path: string;
  readonly custody: KeyCustody;
}

/** The half that signs for `keyPath`: the public one where an `ssh-agent` holds the key, since the
 * agent may ask for a touch, else the private one where it is a file here. */
export async function signingHalf(keyPath: string): Promise<SigningHalf | null> {
  const publicPath = `${keyPath}.pub`;
  const publicKey = await readFile(publicPath, "utf8").catch(() => null);
  const agent = publicKey === null ? "lacks" : await agentHolds(publicKey);
  const file = await isFile(keyPath);
  if (agent === "holds") {
    return { path: publicPath, custody: file ? "agent-beside-file" : "agent-alone" };
  }
  return file ? { path: keyPath, custody: agent === "silent" ? "file-agent-silent" : "file" } : null;
}

/** Who signs for the key at `keyPath`, or `null` where nothing here can. */
export async function keyCustody(keyPath: string): Promise<KeyCustody | null> {
  return (await signingHalf(keyPath))?.custody ?? null;
}

/** Whether only an `ssh-agent` holds the key at `keyPath`, its private half being no file here. */
export async function agentHeld(keyPath: string): Promise<boolean> {
  return (await keyCustody(keyPath)) === "agent-alone";
}

const PAIR_FILE_NAME = "key";

/** Runs the system `ssh-keygen`, refusing with the remedy where it is not installed. */
async function sshKeygen(args: readonly string[]): Promise<string> {
  try {
    return (await execa("ssh-keygen", args)).stdout;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
    throw new KernelError({
      reason: "tool-unavailable",
      about: ["ssh-keygen"],
      detail:
        "a workspace signs every attestation with a key of its own, which ssh-keygen mints, and ssh-keygen is not on PATH: install OpenSSH and run the call again",
    });
  }
}

/** Refuses where `ssh-keygen` is not installed, before a workspace that could sign nothing. */
export async function requireSshKeygen(): Promise<void> {
  try {
    await sshKeygen(["-l", "-f", "/dev/null"]);
  } catch (error) {
    if (isKernelError(error)) {
      throw error;
    }
  }
}

/** The private half of the ed25519 pair in `dir`, which `ssh-keygen` makes there when it is absent;
 * the pair lands by renaming its directory, so two callers racing keep the first. */
export async function mintedKeyPair(dir: string, comment: string): Promise<string> {
  const keyPath = join(dir, PAIR_FILE_NAME);
  if (await isFile(`${keyPath}.pub`)) {
    return keyPath;
  }
  if ((await stat(dir).catch(() => null))?.isDirectory() === true) {
    await completedPair(keyPath, comment);
    return keyPath;
  }
  const staging = await mkdtemp(join(dirname(dir), `.${basename(dir)}-`));
  try {
    await sshKeygen(["-q", "-t", "ed25519", "-N", "", "-C", comment, "-f", join(staging, PAIR_FILE_NAME)]);
    await rename(staging, dir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EEXIST" && code !== "ENOTEMPTY") {
      throw error;
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return keyPath;
}

/** A directory left holding no public half gets one: derived from the private half where that is
 * there, else a pair is minted in place, since nothing there signs yet. */
async function completedPair(keyPath: string, comment: string): Promise<void> {
  if (await isFile(keyPath)) {
    const publicLine = (await sshKeygen(["-y", "-f", keyPath])).trim();
    await writeFile(`${keyPath}.pub`, `${publicLine} ${comment}\n`);
    return;
  }
  await sshKeygen(["-q", "-t", "ed25519", "-N", "", "-C", comment, "-f", keyPath]);
}

/** Names the key this machine signs with in this workspace. */
export async function writeSignerConfig(localDir: string, config: Required<SignerConfig>): Promise<void> {
  const path = signerFilePath(localDir);
  await writeFile(path, `${JSON.stringify(config)}\n`, { mode: SIGNER_FILE_MODE });
  await chmod(path, SIGNER_FILE_MODE);
}

/** The principal the public half beside a private key names it by; null where none is there. */
export async function keyPrincipalAt(keyPath: string): Promise<string | null> {
  let publicKey: string;
  try {
    publicKey = await readFile(`${keyPath}.pub`, "utf8");
  } catch {
    return null;
  }
  try {
    return keyPrincipalOf(publicKey);
  } catch {
    return null;
  }
}

/** Exact membership only: OpenSSH's wildcard and negation forms are not implemented. */
function speaksFor(signer: AllowedSigner, principal: string): boolean {
  return principalsOf(signer).includes(principal);
}

/** The private key file whose `<name>.pub` holds this key type and key, as OpenSSH writes pairs:
 * a public half alone signs nothing. */
async function privateKeyBeside(sshDir: string, keyType: string, key: string): Promise<string | null> {
  let entries: string[];
  try {
    entries = await readdir(sshDir);
  } catch {
    return null;
  }
  for (const entry of entries.filter((name) => name.endsWith(".pub")).sort()) {
    let content: string;
    try {
      content = await readFile(join(sshDir, entry), "utf8");
    } catch {
      continue;
    }
    const [foundType, foundKey] = content.trim().split(/\s+/);
    const privatePath = join(sshDir, entry.slice(0, -".pub".length));
    if (foundType === keyType && foundKey === key && (await isFile(privatePath))) {
      return privatePath;
    }
  }
  return null;
}

export async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isFile() === true;
}

export interface ResolveSigningKeyInput {
  /** A key named at the invocation; it outranks every other source. */
  readonly named?: string | undefined;
  /** The workspace's local directory, holding this machine's configured key. */
  readonly localDir: string;
  /** Matched against the allowed signers' principals; absent, no key pair is discovered. */
  readonly principal: string | undefined;
  /** The allowed signers on the trust branch. */
  readonly allowedSigners: readonly AllowedSigner[];
  /** Where discovery looks for key pairs; defaults to `~/.ssh`. */
  readonly sshDir?: string | undefined;
}

/** The signing key named at the invocation, else configured on this machine, else the pair
 * matching the principal's registered key; `null` when none names one. */
export async function resolveSigningKey(input: ResolveSigningKeyInput): Promise<ResolvedSigningKey | null> {
  if (input.named !== undefined && input.named.length > 0) {
    return { path: input.named, source: "named" };
  }

  const configured = await readSignerConfig(input.localDir);
  if (configured.keyPath !== undefined) {
    return { path: configured.keyPath, source: "workspace" };
  }

  const { principal } = input;
  if (principal === undefined) {
    return null;
  }
  const sshDir = input.sshDir ?? join(homedir(), ".ssh");
  for (const signer of input.allowedSigners.filter((candidate) => speaksFor(candidate, principal))) {
    const found = await privateKeyBeside(sshDir, signer.keyType, signer.key);
    if (found !== null) {
      return { path: found, source: "allowed-signers" };
    }
  }
  return null;
}
