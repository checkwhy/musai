import { appendFile, mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { hexOfRecordId, type RecordId, rawId, type Timestamp } from "@musai/records";
import { type StepStore, stepDirectory, type Testimony, testimonyDigest } from "@musai/run";
import { signMessages, verifyAttestation } from "@musai/trust";
import type { Workspace } from "./workspace.js";
import { ownSigningKey, workspaceSignerTrust } from "./workspace-signer.js";

/** What a vouch signs: whose it is, when, and the testimony digest of each step key it covers. */
interface Vouch {
  readonly principal: string;
  readonly at: Timestamp;
  readonly steps: Readonly<Record<string, string>>;
}

/** A workspace's steps: kept beside its records, where any channel can carry them, and read only
 * where this machine made them or a vouch signed by a key the workspace trusts names them. */
export class WorkspaceSteps implements StepStore {
  private readonly files: StepStore;
  private readonly dir: string;
  private readonly localDir: string;
  private readonly trusted: Map<string, string>;
  private readonly unvouched: Map<string, string>;

  private constructor(dir: string, localDir: string, trusted: Map<string, string>, unvouched: Map<string, string>) {
    this.dir = dir;
    this.localDir = localDir;
    this.trusted = trusted;
    this.unvouched = unvouched;
    this.files = stepDirectory(join(dir, "kept"));
  }

  /** The steps directory of `opened`, every vouch in it not yet read here verified once. */
  static async of(opened: Workspace): Promise<WorkspaceSteps> {
    const dir = join(dirname(opened.localDir), "steps");
    const trusted = new Map<string, string>();
    const unvouched = new Map<string, string>();
    for (const line of (await textOf(join(opened.localDir, "steps", "trusted"))).split("\n")) {
      const [key, digest, mark] = line.split(" ");
      if (key !== undefined && digest !== undefined) {
        trusted.set(key, digest);
        if (mark === "made") {
          unvouched.set(key, digest);
        } else {
          unvouched.delete(key);
        }
      }
    }
    const steps = new WorkspaceSteps(dir, opened.localDir, trusted, unvouched);
    await steps.readVouches(opened);
    return steps;
  }

  async held(key: string): Promise<Testimony | null> {
    const digest = this.trusted.get(key);
    if (digest === undefined) {
      return null;
    }
    const testimony = await this.files.held(key);
    return testimony !== null && testimonyDigest(testimony) === digest ? testimony : null;
  }

  async keep(key: string, testimony: Testimony): Promise<void> {
    await this.files.keep(key, testimony);
    const digest = testimonyDigest(testimony);
    this.trusted.set(key, digest);
    this.unvouched.set(key, digest);
    await this.note([`${key} ${digest} made`]);
  }

  /** Signs one vouch for every step made here and not yet vouched for, so they travel. */
  async vouch(opened: Workspace): Promise<number> {
    const keyPath = await ownSigningKey(opened.localDir);
    const own = await workspaceSignerTrust(opened.localDir);
    if (this.unvouched.size === 0 || keyPath === null || own === null) {
      return 0;
    }
    const vouch: Vouch = {
      principal: own.principal,
      at: opened.now(),
      steps: Object.fromEntries([...this.unvouched].sort(([a], [b]) => (a < b ? -1 : 1))),
    };
    const bytes = new TextEncoder().encode(JSON.stringify(vouch));
    const [signature] = await signMessages([bytes], keyPath, "a vouch for steps");
    const name = sha256(bytes);
    await mkdir(join(this.dir, "vouches"), { recursive: true });
    await writeFile(join(this.dir, "vouches", name + ".sig"), signature as string);
    const path = join(this.dir, "vouches", name + ".json");
    await writeFile(path + ".part", bytes);
    await rename(path + ".part", path);
    const count = this.unvouched.size;
    await this.note([...this.unvouched].map(([key, digest]) => `${key} ${digest} vouched`).concat(`vouch ${name}`));
    this.unvouched.clear();
    return count;
  }

  private async readVouches(opened: Workspace): Promise<void> {
    const local = await textOf(join(this.localDir, "steps", "trusted"));
    const read = new Set(local.split("\n").flatMap((line) => (line.startsWith("vouch ") ? [line.slice(6)] : [])));
    const names = (await readdir(join(this.dir, "vouches")).catch(() => [] as string[]))
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -5))
      .filter((name) => !read.has(name));
    for (const name of names.sort()) {
      const bytes = await readFile(join(this.dir, "vouches", name + ".json")).catch(() => null);
      const signature = await textOf(join(this.dir, "vouches", name + ".sig"));
      const vouch = bytes === null ? null : vouchOf(bytes);
      if (bytes === null || vouch === null || signature === "" || sha256(bytes) !== name) {
        continue;
      }
      const verified = await verifyAttestation({
        attestation: { id: ("sha256:" + name) as RecordId, record: { principal: vouch.principal, at: vouch.at } },
        signedBytes: bytes,
        signature,
        allowedSignersPath: opened.allowedSignersPath,
      }).catch(() => null);
      if (verified?.good !== true) {
        continue;
      }
      for (const [key, digest] of Object.entries(vouch.steps)) {
        this.trusted.set(key, digest);
      }
      await this.note(
        Object.entries(vouch.steps)
          .map(([key, digest]) => `${key} ${digest} vouched`)
          .concat(`vouch ${name}`),
      );
    }
  }

  private async note(lines: readonly string[]): Promise<void> {
    await mkdir(join(this.localDir, "steps"), { recursive: true });
    await appendFile(join(this.localDir, "steps", "trusted"), lines.map((line) => line + "\n").join(""));
  }
}

function sha256(bytes: Uint8Array): string {
  return hexOfRecordId(rawId(bytes));
}

async function textOf(path: string): Promise<string> {
  return readFile(path, "utf8").catch(() => "");
}

function vouchOf(bytes: Uint8Array): Vouch | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as Partial<Vouch>;
    return typeof parsed.principal === "string" && typeof parsed.at === "string" && typeof parsed.steps === "object"
      ? (parsed as Vouch)
      : null;
  } catch {
    return null;
  }
}
