import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const TOUR = fileURLToPath(new URL("../../world-module/tour/tour.mjs", import.meta.url));
const TOUR_TIMEOUT = 240_000;

describe("the world module's tour: a starter world walked through every step it promises", () => {
  let folder: string;
  let answered: { readonly exitCode: number | undefined; readonly stdout: string; readonly stderr: string };

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "musai-tour-test-"));
    const { MUSAI_WORKSPACE: _workspace, ...env } = process.env;
    const result = await execa(process.execPath, [TOUR, "--no-pause", "--dir", join(folder, "world")], {
      env,
      extendEnv: false,
      reject: false,
    });
    answered = { exitCode: result.exitCode, stdout: String(result.stdout), stderr: String(result.stderr) };
  }, TOUR_TIMEOUT);

  afterAll(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  test("runs every step offline, each command answering as the tour says it does", () => {
    expect(answered.stderr).toBe("");
    expect(answered.exitCode).toBe(0);
    for (let step = 1; step <= 9; step++) {
      expect(answered.stdout).toContain(step + "/9  ");
    }
    expect(answered.stdout).toContain("That is the tour.");
  });

  test("names the folder holding the edited world, for the reader to keep going by hand", () => {
    expect(answered.stdout).toContain("The world, its workspace and your edits are in " + join(folder, "world"));
  });
});
