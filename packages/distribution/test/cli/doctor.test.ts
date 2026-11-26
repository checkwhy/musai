import { access, constants as fsConstants, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CANARY_CHANNELS } from "@musai/run";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const CLI_PATH = fileURLToPath(new URL("../../dist/bin/cli.js", import.meta.url));

/** A directory holding only a `git` symlink: as a child's whole `PATH` it reaches no interpreter,
 * the one condition under which the canary refuses. */
async function gitOnlyPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "musai-cli-git-only-"));
  for (const entry of (process.env["PATH"] ?? "").split(delimiter).filter((part) => part.length > 0)) {
    const candidate = join(entry, "git");
    try {
      await access(candidate, fsConstants.X_OK);
      await symlink(candidate, join(directory, "git"));
      return directory;
    } catch {
      // this directory holds no executable git, so the search moves on
    }
  }
  throw new Error("no executable git anywhere on this machine's PATH");
}

describe("doctor — against the built binary", () => {
  let workspace: string;

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-cli-doctor-"));
    await execa("node", [CLI_PATH, "--workspace", workspace, "init"]);
  });

  afterAll(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  test("doctor prints a complete report and exits 0, byte-identical under --json across two runs at one head", async () => {
    const first = await execa("node", [CLI_PATH, "doctor", "--workspace", workspace, "--json"], { cwd: workspace });
    const second = await execa("node", [CLI_PATH, "doctor", "--workspace", workspace, "--json"], { cwd: workspace });
    expect(first.exitCode).toBe(0);
    expect(second.exitCode).toBe(0);
    expect(first.stdout).toBe(second.stdout);

    const report = JSON.parse(first.stdout) as { exitCodes: Array<{ code: number }> };
    expect(report.exitCodes.map((row) => row.code)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  test("doctor reports one local check per ambient channel a run under hygiene is probed for", async () => {
    const { stdout } = await execa("node", [CLI_PATH, "doctor", "--workspace", workspace, "--json"], {
      cwd: workspace,
    });
    const report = JSON.parse(stdout) as { local: Array<{ name: string; detail: string }> };
    const names = report.local.map((check) => check.name);
    for (const channel of CANARY_CHANNELS) {
      expect(names).toContain(`canary-${channel}`);
    }
  });

  test("a canary refusal is one failed check carrying the refusal's own detail, and doctor still exits 0", async () => {
    const pathDirectory = await gitOnlyPath();
    try {
      const { exitCode, stdout } = await execa(
        process.execPath,
        [CLI_PATH, "doctor", "--workspace", workspace, "--json"],
        { cwd: workspace, env: { PATH: pathDirectory } },
      );
      expect(exitCode).toBe(0);

      const report = JSON.parse(stdout) as { local: Array<{ name: string; ok: boolean; detail: string }> };
      const canary = report.local.filter((check) => check.name.startsWith("canary"));
      expect(canary).toEqual([
        { name: "canary", ok: false, detail: "no binary named node was found on the invoking process's own PATH" },
      ]);
    } finally {
      await rm(pathDirectory, { recursive: true, force: true });
    }
  });

  test("each canary check says, in plain words, what a check's run was probed for", async () => {
    const { stdout } = await execa("node", [CLI_PATH, "doctor", "--workspace", workspace, "--json"], {
      cwd: workspace,
    });
    const report = JSON.parse(stdout) as { local: Array<{ name: string; detail: string }> };
    const home = report.local.find((check) => check.name === "canary-home");
    expect(home?.detail).toMatch(/^a check's run .*your home directory/);
  });

  test("a container engine whose binary resolves but does not answer is a failed check naming what it costs", async () => {
    const pathDirectory = await gitOnlyPath();
    try {
      await symlink(join(pathDirectory, "git"), join(pathDirectory, "docker"));
      const { exitCode, stdout } = await execa(
        process.execPath,
        [CLI_PATH, "doctor", "--workspace", workspace, "--json"],
        { cwd: workspace, env: { PATH: [pathDirectory, dirname(process.execPath)].join(delimiter) } },
      );
      expect(exitCode).toBe(0);

      const report = JSON.parse(stdout) as { local: Array<{ name: string; ok: boolean; detail: string }> };
      const engine = report.local.find((check) => check.name === "container-engine");
      expect(engine?.ok).toBe(false);
      expect(engine?.detail).toContain("a run declaring an image is refused");
    } finally {
      await rm(pathDirectory, { recursive: true, force: true });
    }
  });

  test("a machine without ssh-keygen is a failed machine row naming what it costs, and doctor still exits 0", async () => {
    const pathDirectory = await gitOnlyPath();
    try {
      const { exitCode, stdout } = await execa(
        process.execPath,
        [CLI_PATH, "doctor", "--workspace", workspace, "--json"],
        { cwd: workspace, env: { PATH: [pathDirectory, dirname(process.execPath)].join(delimiter) } },
      );
      expect(exitCode).toBe(0);

      const report = JSON.parse(stdout) as { local: Array<{ name: string; ok: boolean; detail: string }> };
      const row = report.local.find((check) => check.name === "ssh-keygen");
      expect(row?.ok).toBe(false);
      expect(row?.detail).toContain("did not start");
      expect(row?.detail).toContain("install OpenSSH");
    } finally {
      await rm(pathDirectory, { recursive: true, force: true });
    }
  });

  test("an ssh-keygen that resolves but does not sign is a failed machine row saying what it answered", async () => {
    const pathDirectory = await gitOnlyPath();
    try {
      await symlink(join(pathDirectory, "git"), join(pathDirectory, "ssh-keygen"));
      const { exitCode, stdout } = await execa(
        process.execPath,
        [CLI_PATH, "doctor", "--workspace", workspace, "--json"],
        { cwd: workspace, env: { PATH: [pathDirectory, dirname(process.execPath)].join(delimiter) } },
      );
      expect(exitCode).toBe(0);

      const report = JSON.parse(stdout) as { local: Array<{ name: string; ok: boolean; detail: string }> };
      const row = report.local.find((check) => check.name === "ssh-keygen");
      expect(row?.ok).toBe(false);
      expect(row?.detail).toMatch(/exited \d+/);
    } finally {
      await rm(pathDirectory, { recursive: true, force: true });
    }
  });

  test("doctor's text form prints the exit-code table", async () => {
    const { stdout } = await execa("node", [CLI_PATH, "doctor", "--workspace", workspace], { cwd: workspace });
    expect(stdout).toContain("Exit codes");
    expect(stdout).toContain("install something");
  });

  test("key --help lists both key.list@1 and key.rotate@1", async () => {
    const { stdout } = await execa("node", [CLI_PATH, "lab", "key", "--help"]);
    expect(stdout).toContain("list");
    expect(stdout).toContain("rotate");
  });

  test("a command line this kernel cannot parse exits 2, the code that asks the caller to fix the invocation", async () => {
    const misuses = [["lab", "progress"], ["lab", "module", "build"], ["not-a-verb"], ["doctor", "--not-a-flag"]];
    for (const argv of misuses) {
      const result = await execa("node", [CLI_PATH, ...argv, "--workspace", workspace], { reject: false });
      expect({ argv, exitCode: result.exitCode }).toEqual({ argv, exitCode: 2 });
    }
  });

  test("the code a refusal exits with is the one doctor's own table names for its class", async () => {
    const { stdout } = await execa("node", [CLI_PATH, "doctor", "--workspace", workspace, "--json"], {
      cwd: workspace,
    });
    const report = JSON.parse(stdout) as { exitCodes: Array<{ code: number; class: string | null }> };
    const invocation = report.exitCodes.find((row) => row.class === "invocation");
    expect(invocation).toBeDefined();

    const refused = await execa("node", [CLI_PATH, "why", "not-a-record-id", "--workspace", workspace], {
      reject: false,
    });
    expect(refused.exitCode).toBe(invocation!.code);
  });

  test("help is not a misuse and exits 0", async () => {
    const result = await execa("node", [CLI_PATH, "--help"], { reject: false });
    expect(result.exitCode).toBe(0);
  });
});
