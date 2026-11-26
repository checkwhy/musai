import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initWorkspace } from "@musai/store";
import { fixedClock } from "@musai/test-support";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { locateWorkspace } from "../src/index.js";

const now = fixedClock("2026-11-12T00:00:00.000Z");

describe("where a surface finds the workspace its caller names none of", () => {
  let root: string;
  let home: string;
  let repository: string;
  let below: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "musai-workspace-location-"));
    home = join(root, "home");
    repository = join(root, "elsewhere", "repository");
    below = join(repository, "src", "deep");
    await mkdir(home, { recursive: true });
    await mkdir(below, { recursive: true });
    vi.stubEnv("HOME", home);
    vi.stubEnv("USERPROFILE", home);
    vi.stubEnv("MUSAI_WORKSPACE", undefined);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  test("is the operator's home directory where nothing names or holds one", async () => {
    expect(await locateWorkspace(undefined, below)).toEqual(home);
  });

  test("is the nearest workspace at or above the caller's directory, as a repository keeping its own", async () => {
    await initWorkspace(home, { now });
    await initWorkspace(repository, { now });

    expect(await locateWorkspace(undefined, below)).toEqual(repository);
    expect(await locateWorkspace(undefined, repository)).toEqual(repository);
  });

  test("passes over an empty .musai/, which holds no workspace", async () => {
    await mkdir(join(repository, ".musai"));

    expect(await locateWorkspace(undefined, below)).toEqual(home);
  });

  test("is MUSAI_WORKSPACE over any workspace above the caller", async () => {
    await initWorkspace(repository, { now });
    vi.stubEnv("MUSAI_WORKSPACE", join(root, "chosen"));

    expect(await locateWorkspace(undefined, below)).toEqual(join(root, "chosen"));
  });

  test("is --workspace over MUSAI_WORKSPACE", async () => {
    vi.stubEnv("MUSAI_WORKSPACE", join(root, "chosen"));

    expect(await locateWorkspace(join(root, "flagged"), below)).toEqual(join(root, "flagged"));
  });
});
