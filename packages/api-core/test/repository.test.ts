import { access, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixedClock } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { namesAmong, repositoryHolding, subjectOf, type WorkspaceHolding } from "../src/repository.js";

describe("the place a caller stands in", () => {
  let root: string;
  let holding: WorkspaceHolding;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "musai-place-")));
    await mkdir(join(root, "local"));
    holding = { localDir: join(root, "local"), now: fixedClock("2026-11-12T00:00:00.000Z") };
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const subjectAt = async (directory: string) => subjectOf((await repositoryHolding(directory, holding))!);

  test("names two plain folders apart, by names that carry neither path", async () => {
    await mkdir(join(root, "one"));
    await mkdir(join(root, "two"));

    const one = await subjectAt(join(root, "one"));

    expect(one).toMatch(/^folder:[0-9a-f]{64}$/);
    expect(one).not.toBe(await subjectAt(join(root, "two")));
  });

  test("stands a folder's subdirectory in that subdirectory, as git init there would", async () => {
    await mkdir(join(root, "folder", "src"), { recursive: true });

    expect((await repositoryHolding(join(root, "folder", "src"), holding))?.top).toBe(join(root, "folder", "src"));
  });

  test("names a repository with no commit as the folder it was before git init", async () => {
    await mkdir(join(root, "folder"));
    const before = await subjectAt(join(root, "folder"));
    await execa("git", ["init", "--quiet", join(root, "folder")]);

    expect(await subjectAt(join(root, "folder"))).toBe(before);
  });

  test("answers a repository with a commit to its root commit and to its folder's name", async () => {
    const top = join(root, "folder");
    await mkdir(top);
    const folder = await subjectAt(top);
    await execa("git", ["init", "--quiet", top]);
    await execa("git", [
      "-C",
      top,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "first",
    ]);
    const first = `git:${(await execa("git", ["-C", top, "rev-list", "--max-parents=0", "HEAD"])).stdout}`;

    const repository = (await repositoryHolding(top, holding))!;

    expect(await subjectOf(repository)).toBe(first);
    expect(await namesAmong(repository, [first, folder, `folder:${"0".repeat(64)}`])).toEqual([first, folder]);
  });

  test("reads no workspace key for a repository with a commit while no claim names a folder", async () => {
    const top = join(root, "repository");
    await execa("git", ["init", "--quiet", top]);
    await execa("git", [
      "-C",
      top,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@t",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "first",
    ]);
    const repository = (await repositoryHolding(top, holding))!;

    await namesAmong(repository, [repository.root!]);

    await expect(access(join(holding.localDir, "keys.json"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("stands nowhere on a filesystem root", async () => {
    expect(await repositoryHolding("/", holding)).toBeNull();
  });
});
