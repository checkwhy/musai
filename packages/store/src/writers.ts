import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isKeyPrincipal, KernelError, keyPrincipal } from "@musai/records";

const MACHINE_ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

const KEY_WRITER = new RegExp(`^key-([0-9a-f]{64})-${MACHINE_ID}$`);

const MACHINE_ID_PATTERN = new RegExp(`^${MACHINE_ID}$`);

const MACHINE_FILE_NAME = "writer";

/** A key's writer on one machine: one key on two machines is two writers, so neither machine moves
 * the other's ref; the fingerprint is in hex, since its base64 holds `/` and `+`. */
export function keyWriter(principal: string, machine: string): string {
  if (!isKeyPrincipal(principal)) {
    throw new KernelError({
      reason: "invalid-input",
      about: [principal],
      detail: `a writer is named by a key principal, key:SHA256:<fingerprint>, got ${JSON.stringify(principal)}`,
    });
  }
  return `key-${Buffer.from(principal.slice("key:SHA256:".length), "base64").toString("hex")}-${machine}`;
}

/** A machine signing with no key writes under its machine id alone. */
export function unkeyedWriter(machine: string): string {
  return `workspace-${machine}`;
}

/** The key principal a key writer names, or `null` for an unkeyed writer, which no key backs. */
export function principalOfWriter(writer: string): string | null {
  const match = KEY_WRITER.exec(writer);
  if (match === null) {
    return null;
  }
  return keyPrincipal(`SHA256:${Buffer.from(match[1]!, "hex").toString("base64").replace(/=+$/, "")}`);
}

const MACHINE_OF_WRITER = new RegExp(`^(?:key-[0-9a-f]{64}|workspace)-(${MACHINE_ID})$`);

/** The machine a writer writes from, or `null` for a name no writer of this shape carries. */
export function machineOfWriter(writer: string): string | null {
  return MACHINE_OF_WRITER.exec(writer)?.[1] ?? null;
}

/** This machine's id where it has minted one, read without minting it. */
export async function readMachineId(localDir: string): Promise<string | null> {
  try {
    return (await readFile(join(localDir, MACHINE_FILE_NAME), "utf8")).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/** Minted once beside the fold and never secret, so naming a writer costs neither a key file nor
 * a salt. */
export async function machineId(localDir: string): Promise<string> {
  const path = join(localDir, MACHINE_FILE_NAME);
  try {
    await writeFile(path, `${globalThis.crypto.randomUUID()}\n`, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }
  const id = (await readFile(path, "utf8")).trim();
  if (!MACHINE_ID_PATTERN.test(id)) {
    throw new KernelError({
      reason: "workspace-incomplete",
      about: [MACHINE_FILE_NAME],
      detail: `refusing ${MACHINE_FILE_NAME} under the workspace's local directory: it must hold one lowercase UUID, the id this machine writes under`,
    });
  }
  return id;
}
