import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { workspaceSignerTrust } from "@musai/api-core";
import { LOCAL_DIR, MUSAI_DIR } from "@musai/store";
import { allowedSignersLine, generateTestKey, type TestKey, writeTrustFile } from "@musai/test-support";
import { type ExecaError, execa } from "execa";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const CLI_PATH = fileURLToPath(new URL("../../dist/bin/cli.js", import.meta.url));

/** The name a call holding no key of its own acts under. */
const KEYLESS = "keyless-ruler";

interface Workspace {
  readonly dir: string;
  readonly gitDir: string;
  readonly localDir: string;
  /** The principal of the key the workspace minted for itself. */
  readonly own: string;
}

describe("a verb that mints an attestation signs it, from whichever place names a key", () => {
  let key: TestKey;

  async function freshWorkspace(name: string): Promise<Workspace> {
    const dir = await mkdtemp(join(tmpdir(), `musai-signs-${name}-`));
    await writeFile(join(dir, "fail.js"), "process.exit(1);\n");
    await execa("git", ["init", "--quiet", dir]);
    await execa("git", ["-C", dir, "add", "fail.js"]);
    await execa("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "t"]);
    await execa("node", [CLI_PATH, "--workspace", dir, "init"]);
    const gitDir = join(dir, MUSAI_DIR);
    const localDir = join(gitDir, LOCAL_DIR);
    const own = (await workspaceSignerTrust(localDir))!;
    await writeTrustFile({ gitDir }, "allowed-signers", `${own["allowed-signers"]}${allowedSignersLine(key)}`);
    await writeTrustFile({ gitDir }, "roles", `${own.principal} owner any\n${key.principal} owner any\n`);
    return { dir, gitDir, localDir, own: own.principal };
  }

  /** Rules `claim` holds, adding `args` to the call; answers what the CLI printed. */
  async function rule(
    workspace: Workspace,
    claim: string,
    args: readonly string[] = [],
    env: Record<string, string> = {},
  ): Promise<ExecaError> {
    return (await execa(
      "node",
      [
        CLI_PATH,
        "--workspace",
        workspace.dir,
        "lab",
        "rule",
        claim,
        "--verdict",
        "holds",
        "--reason",
        "ruled here",
        "--json",
        ...args,
      ],
      { reject: false, env, cwd: workspace.dir },
    )) as ExecaError;
  }

  async function tip(workspace: Workspace): Promise<string> {
    const { stdout } = await execa("git", ["--git-dir", workspace.gitDir, "rev-parse", "refs/heads/scope/default"]);
    return stdout;
  }

  /** Checks a sentence whose command fails; answers the claim record and its slot. */
  async function failedCheck(workspace: Workspace): Promise<{ claim: string; slot: string }> {
    const checked = await execa(
      "node",
      [CLI_PATH, "--workspace", workspace.dir, "check", "it passes", "--json", "--", "node", "fail.js"],
      { cwd: workspace.dir, reject: false },
    );
    return JSON.parse(checked.stdout) as { claim: string; slot: string };
  }

  async function sidecarCount(workspace: Workspace): Promise<number> {
    const { stdout } = await execa("git", [
      "--git-dir",
      workspace.gitDir,
      "ls-tree",
      "-r",
      "--name-only",
      "refs/heads/scope/default",
    ]);
    return stdout.split("\n").filter((path) => path.endsWith(".sig")).length;
  }

  beforeAll(async () => {
    key = await generateTestKey("operator");
  }, 60_000);

  afterAll(async () => {
    await rm(key.dir, { recursive: true, force: true });
  });

  test("a key named at the invocation signs the ruling's attestation, and the signature verifies on the next read", async () => {
    const workspace = await freshWorkspace("named");
    const { claim, slot } = await failedCheck(workspace);
    const before = await sidecarCount(workspace);

    const ruled = await rule(workspace, claim, ["--key", key.keyPath]);

    expect(ruled.exitCode, `${ruled.stdout}${ruled.stderr}`).toBe(0);
    expect(ruled.stdout).toContain(key.principal);
    expect(await sidecarCount(workspace)).toBe(before + 1);
    const { stdout } = await execa("node", [CLI_PATH, "--workspace", workspace.dir, "status", slot], {
      cwd: workspace.dir,
    });
    expect(stdout).toContain("holds");
    await rm(workspace.dir, { recursive: true, force: true });
  }, 60_000);

  test("a call from a process signs with the workspace's own key, never the person's key this machine configured", async () => {
    const workspace = await freshWorkspace("configured");
    await writeFile(join(workspace.localDir, "signer.json"), JSON.stringify({ keyPath: key.keyPath }), { mode: 0o600 });
    const { claim, slot } = await failedCheck(workspace);
    const before = await sidecarCount(workspace);

    const ruled = await rule(workspace, claim);

    expect(ruled.exitCode, `${ruled.stdout}${ruled.stderr}`).toBe(0);
    expect(ruled.stdout).toContain(workspace.own);
    expect(ruled.stdout).not.toContain(key.principal);
    expect(await sidecarCount(workspace)).toBe(before + 1);
    const { stdout } = await execa("node", [CLI_PATH, "--workspace", workspace.dir, "status", slot], {
      cwd: workspace.dir,
    });
    expect(stdout).toContain("holds");
    await rm(workspace.dir, { recursive: true, force: true });
  }, 60_000);

  test("with no key named or configured, the workspace's own key signs the ruling", async () => {
    const workspace = await freshWorkspace("own");
    const { claim, slot } = await failedCheck(workspace);
    const before = await sidecarCount(workspace);

    const ruled = await rule(workspace, claim, [], { MUSAI_PRINCIPAL: KEYLESS });

    expect(ruled.exitCode, `${ruled.stdout}${ruled.stderr}`).toBe(0);
    expect(ruled.stdout).toContain(workspace.own);
    expect(await sidecarCount(workspace)).toBe(before + 1);
    const { stdout } = await execa("node", [CLI_PATH, "--workspace", workspace.dir, "status", slot], {
      cwd: workspace.dir,
    });
    expect(stdout).toContain("holds");
    await rm(workspace.dir, { recursive: true, force: true });
  }, 60_000);

  test("a ruling signed by a key the trust does not list is refused before anything is written", async () => {
    const stranger = await generateTestKey("stranger");
    const workspace = await freshWorkspace("unlisted");
    const { claim } = await failedCheck(workspace);
    const before = await tip(workspace);

    const refused = await rule(workspace, claim, ["--key", stranger.keyPath]);

    expect(refused.exitCode).not.toBe(0);
    expect(JSON.parse(String(refused.stderr))).toMatchObject({
      reason: "not-authorised",
      about: [stranger.principal],
    });
    expect(await tip(workspace)).toBe(before);
    await rm(workspace.dir, { recursive: true, force: true });
    await rm(stranger.dir, { recursive: true, force: true });
  }, 60_000);

  describe("a key registered for the caller's name whose private half is not under ~/.ssh", () => {
    let halved: TestKey;
    let home: string;

    beforeAll(async () => {
      halved = await generateTestKey(KEYLESS);
      home = await mkdtemp(join(tmpdir(), "musai-signs-home-"));
      await mkdir(join(home, ".ssh"));
      await copyFile(`${halved.keyPath}.pub`, join(home, ".ssh", "id_ed25519.pub"));
    }, 60_000);

    afterAll(async () => {
      await rm(halved.dir, { recursive: true, force: true });
      await rm(home, { recursive: true, force: true });
    });

    test("leaves the ruling to the workspace's own key, never naming the key it cannot sign with", async () => {
      const workspace = await freshWorkspace("halved");
      const own = (await workspaceSignerTrust(workspace.localDir))!;
      await writeTrustFile(
        { gitDir: workspace.gitDir },
        "allowed-signers",
        `${own["allowed-signers"]}${allowedSignersLine(key)}${allowedSignersLine(halved)}`,
      );
      const { claim, slot } = await failedCheck(workspace);
      const before = await sidecarCount(workspace);

      const ruled = await rule(workspace, claim, [], { HOME: home, MUSAI_PRINCIPAL: KEYLESS });

      expect(ruled.exitCode, `${ruled.stdout}${ruled.stderr}`).toBe(0);
      expect(ruled.stdout).toContain(workspace.own);
      expect(ruled.stdout).not.toContain(halved.principal);
      expect(await sidecarCount(workspace)).toBe(before + 1);
      const { stdout } = await execa("node", [CLI_PATH, "--workspace", workspace.dir, "status", slot], {
        cwd: workspace.dir,
      });
      expect(stdout).toContain("holds");
      await rm(workspace.dir, { recursive: true, force: true });
    }, 60_000);
  });

  test("a plan previews the same ruling without reaching for a key at all", async () => {
    const workspace = await freshWorkspace("planned");
    const { claim } = await failedCheck(workspace);
    const before = await tip(workspace);
    const signatures = await sidecarCount(workspace);

    const planned = await rule(workspace, claim, ["--plan"], { MUSAI_PRINCIPAL: KEYLESS });

    expect(planned.exitCode, `${planned.stdout}${planned.stderr}`).toBe(0);
    expect(await sidecarCount(workspace)).toBe(signatures);
    expect(await tip(workspace)).toBe(before);
    await rm(workspace.dir, { recursive: true, force: true });
  }, 60_000);
});
