import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { writeMainFiles } from "@musai/store";
import { fixedClock } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, describe, expect, test } from "vitest";

const CLI_PATH = fileURLToPath(new URL("../dist/bin/cli.js", import.meta.url));

const folders: string[] = [];

afterEach(async () => {
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A folder whose ledger its own git repository tracks, the index left out, as a world's is. */
async function trackedWorld(): Promise<{
  dir: string;
  musai: (args: readonly string[], env?: Record<string, string>) => ReturnType<typeof execa>;
  git: (args: readonly string[]) => Promise<void>;
  scopeTip: () => Promise<string>;
}> {
  const dir = await mkdtemp(join(tmpdir(), "musai-index-rebuild-"));
  folders.push(dir);
  const home = join(dir, ".home");
  await mkdir(home);
  const env = { PATH: process.env["PATH"] ?? "", HOME: home, MUSAI_NOW: "2026-11-26T00:00:00Z" };
  const git = async (args: readonly string[]) => {
    await execa("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, env, extendEnv: false });
  };
  const musai = (args: readonly string[], extra: Record<string, string> = {}) =>
    execa("node", [CLI_PATH, ...args], { cwd: dir, env: { ...env, ...extra }, extendEnv: false, reject: false });
  await writeFile(join(dir, ".gitignore"), ".home/\n.musai/local/\n");
  await git(["init", "-q", "-b", "main"]);
  expect((await musai(["init", "."])).exitCode).toBe(0);
  await writeFile(join(dir, "notes.txt"), "the lamp is lit\nthe door is shut\nthe well is dry\n");
  const scopeTip = async () =>
    (await execa("git", ["--git-dir", join(dir, ".musai"), "rev-parse", "refs/heads/scope/default"])).stdout;
  return { dir, musai, git, scopeTip };
}

async function cite(world: Awaited<ReturnType<typeof trackedWorld>>, sentence: string, line: number): Promise<void> {
  expect((await world.musai(["check", sentence, "--from", `notes.txt#L${line}-L${line}`])).exitCode).toBe(0);
}

async function commitAll(world: Awaited<ReturnType<typeof trackedWorld>>, message: string): Promise<void> {
  await world.git(["add", "-A"]);
  await world.git(["commit", "-qm", message]);
}

function rebuiltLines(stderr: string): string[] {
  return stderr.split("\n").filter((line) => /^(rebuilt|took up) the index/.test(line));
}

describe("an index whose ledger a branch switch moved", () => {
  test("follows a tip reset to an ancestor of the commit it was folded at, saying so once", async () => {
    const world = await trackedWorld();
    await cite(world, "the lamp is lit", 1);
    await commitAll(world, "lamp");
    const ancestor = await world.scopeTip();
    await world.git(["checkout", "-qb", "feature"]);
    await cite(world, "the door is shut", 2);
    await commitAll(world, "door");
    const folded = await world.scopeTip();

    await world.git(["checkout", "-q", "main"]);
    const lamp = await world.musai(["status", "the lamp is lit"]);
    const door = await world.musai(["status", "the door is shut"]);

    expect(lamp.exitCode).toBe(0);
    expect(lamp.stdout).toContain("holds");
    expect(rebuiltLines(String(lamp.stderr))).toEqual([
      `rebuilt the index from the ledger: it was folded at ${folded}, which the scope's tip no longer descends from, and it now follows ${ancestor}`,
    ]);
    expect(door.exitCode).not.toBe(0);
    expect(rebuiltLines(String(door.stderr))).toEqual([]);
  });

  test("switched back and forth between two branches, takes up the index each one left", async () => {
    const world = await trackedWorld();
    await cite(world, "the lamp is lit", 1);
    await commitAll(world, "lamp");
    const ancestor = await world.scopeTip();
    await world.git(["checkout", "-qb", "feature"]);
    await cite(world, "the door is shut", 2);
    await commitAll(world, "door");
    const feature = await world.scopeTip();
    await world.git(["checkout", "-q", "main"]);
    await world.musai(["status", "the lamp is lit"]);

    await world.git(["checkout", "-q", "feature"]);
    const forward = await world.musai(["status", "the door is shut"]);
    await world.git(["checkout", "-q", "main"]);
    const back = await world.musai(["status", "the lamp is lit"]);

    expect([forward.exitCode, back.exitCode]).toEqual([0, 0]);
    expect(rebuiltLines(String(forward.stderr))).toEqual([]);
    expect(rebuiltLines(String(back.stderr))).toEqual([
      `took up the index set aside at ${ancestor}: it was folded at ${feature}, which the scope's tip no longer descends from, and it now follows ${ancestor}`,
    ]);
  });

  test("follows a tip moved to a sibling of the commit it was folded at, saying so once", async () => {
    const world = await trackedWorld();
    await cite(world, "the lamp is lit", 1);
    await commitAll(world, "lamp");
    await world.git(["checkout", "-qb", "feature"]);
    await cite(world, "the door is shut", 2);
    await commitAll(world, "door");
    const folded = await world.scopeTip();
    const index = join(world.dir, ".musai", "local");
    const kept = join(world.dir, ".home", "kept-index");
    await world.git(["checkout", "-q", "main"]);
    // Kept aside while main gains its own commit, so the index stays folded at the feature's tip.
    await rename(index, kept);
    await cite(world, "the well is dry", 3);
    await commitAll(world, "well");
    const sibling = await world.scopeTip();
    await rm(index, { recursive: true, force: true });
    await rename(kept, index);

    const well = await world.musai(["status", "the well is dry"]);
    const again = await world.musai(["status", "the well is dry"]);

    expect(well.exitCode).toBe(0);
    expect(well.stdout).toContain("holds");
    expect(rebuiltLines(String(well.stderr))).toEqual([
      `rebuilt the index from the ledger: it was folded at ${folded}, which the scope's tip no longer descends from, and it now follows ${sibling}`,
    ]);
    expect(rebuiltLines(String(again.stderr))).toEqual([]);
  });

  test("a module verb over a workspace that refuses to open leads with the refusal, not an unknown command", async () => {
    const world = await trackedWorld();

    const config = `${JSON.stringify({ floor: { verdict: "hold" } })}\n`;
    await writeMainFiles(
      { gitDir: join(world.dir, ".musai") },
      { "config.json": config },
      fixedClock("2026-11-26T00:00:00.000Z"),
    );

    const answered = await world.musai(["musai.world", "build"]);

    const lines = String(answered.stderr).split("\n");
    expect(answered.exitCode).not.toBe(0);
    expect(lines[0]).toContain("config.json");
    expect(lines).toContain('so no module verb could be read, "musai.world" among them');
    expect(String(answered.stderr)).not.toContain("unknown command");
  });

  test("a shipped module's verb in a workspace without it names the init that installs it", async () => {
    const world = await trackedWorld();

    const answered = await world.musai(["musai.world", "build"]);

    expect(answered.exitCode).toBe(2);
    expect(String(answered.stderr)).toContain(
      "musai.world is a module this musai ships, not installed in this workspace: musai init . --modules musai.world",
    );
  });
});
