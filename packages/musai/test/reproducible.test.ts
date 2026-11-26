import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const REPOSITORY = fileURLToPath(new URL("../../../", import.meta.url));

type Packed = { tarball: Buffer; files: Record<string, string> };

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A clone of this checkout: its tracked files as they stand and any new one git would keep. */
async function cloneOfCheckout(into: string): Promise<void> {
  const { stdout } = await execa("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: REPOSITORY,
  });
  const present = stdout.split("\0").filter((path) => path !== "" && existsSync(join(REPOSITORY, path)));
  for (const path of present) {
    await mkdir(dirname(join(into, path)), { recursive: true });
    await copyFile(join(REPOSITORY, path), join(into, path));
  }
  await execa("git", ["init", "--quiet"], { cwd: into });
}

/** Builds a clone as a publisher does and packs it as `pnpm publish` would. */
async function buildAndPack(clone: string): Promise<Packed> {
  await cloneOfCheckout(clone);
  await execa("pnpm", ["install", "--frozen-lockfile", "--offline"], { cwd: clone });
  await execa("pnpm", ["build"], { cwd: clone });
  const packed = join(clone, "packed");
  await execa("pnpm", ["pack", "--pack-destination", packed], { cwd: join(clone, "packages", "musai") });
  const [name] = (await readdir(packed)).filter((file) => file.endsWith(".tgz"));
  const tarball = await readFile(join(packed, name!));
  const unpacked = join(clone, "unpacked");
  await mkdir(unpacked);
  await execa("tar", ["-xzf", join(packed, name!), "-C", unpacked]);
  const files: Record<string, string> = {};
  for (const entry of await readdir(unpacked, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      files[path.slice(unpacked.length + 1).replaceAll("\\", "/")] = sha256(await readFile(path));
    }
  }
  return { tarball, files };
}

describe("the package rebuilds byte for byte from its tree on one toolchain", () => {
  let scratch: string;
  let first: Packed;
  let second: Packed;

  beforeAll(async () => {
    scratch = await mkdtemp(join(tmpdir(), "musai-rebuild-"));
    [first, second] = await Promise.all([
      buildAndPack(join(scratch, "one")),
      buildAndPack(join(scratch, "a-clone-at-another-path")),
    ]);
  }, 300_000);

  afterAll(async () => {
    await rm(scratch, { recursive: true, force: true });
  });

  test("two clones of one tree, built at different paths, pack the same tarball", () => {
    expect(second.files).toEqual(first.files);
    expect(createHash("sha512").update(second.tarball).digest("base64")).toBe(
      createHash("sha512").update(first.tarball).digest("base64"),
    );
  });
});
