import { chmod, copyFile, cp, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MUSAI_DIR } from "@musai/store";
import { CLEAN_MODULE_SOURCE, derivationNodes, makeCheckout } from "@musai/test-support";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const CLI_PATH = fileURLToPath(new URL("../../dist/bin/cli.js", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const CORE_MODULE = join(REPO_ROOT, "packages", "core-module");
const INSTANT = "2026-03-04T05:06:07.000Z";

interface Derivation {
  readonly label: string;
  readonly id: string;
  readonly decidedBy: string;
  readonly children: readonly Derivation[];
}

/** Gives `to` the trust branch and own key of `from`, as a second clone of one workspace holds
 * them: a record pinning the trust commit differs between workspaces minting their own keys. */
async function shareTrust(from: string, to: string): Promise<void> {
  for (const file of ["key", "key.pub"]) {
    await copyFile(join(from, MUSAI_DIR, "local", "signing", file), join(to, MUSAI_DIR, "local", "signing", file));
  }
  await chmod(join(to, MUSAI_DIR, "local", "signing", "key"), 0o600);
  await execa("git", [
    "--git-dir",
    join(to, MUSAI_DIR),
    "fetch",
    "--quiet",
    "--update-head-ok",
    join(from, MUSAI_DIR),
    "+refs/heads/main:refs/heads/main",
  ]);
}

async function musai(args: readonly string[], workspace: string): Promise<string> {
  const { stdout } = await execa("node", [CLI_PATH, ...args, "--workspace", workspace, "--json"], {
    cwd: workspace,
    env: { ...process.env, MUSAI_NOW: INSTANT },
  });
  return stdout;
}

describe("MUSAI_NOW — against the built binary", () => {
  let first: string;
  let second: string;

  beforeAll(async () => {
    first = (await makeCheckout("hello", { committedAt: INSTANT })).dir;
    second = (await makeCheckout("hello", { committedAt: INSTANT })).dir;
    for (const workspace of [first, second]) {
      await execa("node", [CLI_PATH, "--workspace", workspace, "init"], {
        env: { ...process.env, MUSAI_NOW: INSTANT },
      });
    }
    await shareTrust(first, second);
    for (const workspace of [first, second]) {
      await musai(["lab", "module", "build", CORE_MODULE, "--source-git-dir", join(REPO_ROOT, ".git")], workspace);
    }
  }, 120_000);

  afterAll(async () => {
    await rm(first, { recursive: true, force: true });
    await rm(second, { recursive: true, force: true });
  });

  test("two workspaces initialised under one instant carry one scope head, committed at that instant", async () => {
    const parent = await mkdtemp(join(tmpdir(), "musai-clock-init-"));
    try {
      const heads: string[] = [];
      for (const name of ["a", "b"]) {
        const workspace = join(parent, name);
        await execa("node", [CLI_PATH, "--workspace", workspace, "init"], {
          env: { ...process.env, MUSAI_NOW: INSTANT },
        });
        const { stdout } = await execa("git", [
          "--git-dir",
          join(workspace, MUSAI_DIR),
          "log",
          "-1",
          "--format=%H %cI",
          "refs/heads/scope/default",
        ]);
        const [head, committed] = stdout.trim().split(" ");
        // Git dates commits to the second, so only the date shows the pinned instant was used.
        expect(new Date(committed!).toISOString()).toBe(INSTANT);
        heads.push(head!);
      }
      expect(heads[0]).toBe(heads[1]);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  }, 120_000);

  test("a check performed in two workspaces under one instant mints the same receipt", async () => {
    const outputs: string[] = [];
    for (const workspace of [first, second]) {
      const checked = await execa(
        "node",
        [CLI_PATH, "--workspace", workspace, "check", "it passes", "--json", "--", "node", "-e", "process.exit(0)"],
        { cwd: workspace, env: { ...process.env, MUSAI_NOW: INSTANT } },
      );
      const { slot } = JSON.parse(checked.stdout) as { slot: string };
      outputs.push(await musai(["why", slot, "--full"], workspace));
    }
    expect(outputs[0]).toBe(outputs[1]);
    const evidence = derivationNodes((JSON.parse(outputs[0]!) as { derivation: Derivation }).derivation).filter(
      (node) => node.label === "evidence",
    );
    expect(evidence.length).toBeGreaterThan(0);
  }, 120_000);

  test("a module built and tested in two workspaces under one instant has one module record id and one recorded test receipt", async () => {
    // A build receipt captures its source path, so one scratch directory is reused for both builds.
    const parent = await mkdtemp(join(tmpdir(), "musai-clock-module-"));
    const dir = join(parent, "clock-module");
    try {
      const ids: string[] = [];
      const receiptFiles: string[][] = [];
      for (const workspace of [first, second]) {
        await cp(CLEAN_MODULE_SOURCE, dir, { recursive: true });
        const built = JSON.parse(
          await musai(["lab", "module", "build", dir, "--source-git-dir", join(REPO_ROOT, ".git")], workspace),
        ) as { moduleRecordId: string };
        ids.push(built.moduleRecordId);
        // Deleting the shipped receipt makes this run, and the golden it rewrites, show the clock.
        await rm(join(dir, "records"), { recursive: true, force: true });
        await musai(["lab", "module", "test", dir, "--record", "--update"], workspace);
        const receipts = (await readdir(join(dir, "records", "run"), { recursive: true }))
          .filter((entry) => entry.endsWith(".json"))
          .sort();
        receiptFiles.push(receipts);
        await rm(dir, { recursive: true, force: true });
      }
      expect(ids[0]).toBe(ids[1]);
      expect(receiptFiles[0]!.length).toBeGreaterThan(0);
      expect(receiptFiles[0]).toEqual(receiptFiles[1]);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("a malformed MUSAI_NOW — against the built binary", () => {
  test("refuses `musai init` as a mistake in the invocation, naming the variable, before anything is written", async () => {
    const parent = await mkdtemp(join(tmpdir(), "musai-clock-malformed-"));
    const workspace = join(parent, "w");
    try {
      const result = await execa("node", [CLI_PATH, "--workspace", workspace, "init"], {
        env: { ...process.env, MUSAI_NOW: "bogus" },
        reject: false,
      });

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain("MUSAI_NOW");
      expect(result.stderr).toContain("bogus");
      await expect(stat(join(workspace, MUSAI_DIR))).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  }, 120_000);
});
