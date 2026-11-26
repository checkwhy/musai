import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHandler } from "@musai/api-core";
import { initWorkspace, keyWriter, MUSAI_DIR } from "@musai/store";
import { fixedClock } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { doctorRun } from "../src/ops/doctor.js";

const KEY = "key:SHA256:3V4wNk1pXy0wNvT0j3sUFLb3CJ+l5kUcv4oR8hlD0XM";
const MACHINES = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];

describe("doctor's writers row", () => {
  let workspace: string;
  const scope = "default";
  const now = fixedClock("2026-01-01T00:00:00.000Z");

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-doctor-writers-"));
    await initWorkspace(workspace, { now });
  });

  afterEach(async () => {
    await rm(workspace, { recursive: true, force: true });
  });

  /** A writer's ref at an empty commit: the row reads refs, never what they hold. */
  async function writeAs(writer: string, scopeName: string): Promise<void> {
    const git = (...args: string[]) => execa("git", ["--git-dir", join(workspace, MUSAI_DIR), ...args], { input: "" });
    const tree = (await git("hash-object", "-t", "tree", "-w", "--stdin")).stdout;
    const commit = (
      await execa("git", ["--git-dir", join(workspace, MUSAI_DIR), "commit-tree", tree, "-m", "empty"], {
        env: {
          GIT_AUTHOR_NAME: "a",
          GIT_AUTHOR_EMAIL: "a@example.org",
          GIT_COMMITTER_NAME: "a",
          GIT_COMMITTER_EMAIL: "a@example.org",
        },
      })
    ).stdout;
    await git("update-ref", `refs/musai/${writer}/${scopeName}`, commit);
  }

  test("names one key allowed-signers lacks once, however many machines write under it", async () => {
    await writeAs(keyWriter(KEY, MACHINES[0]!), scope);
    await writeAs(keyWriter(KEY, MACHINES[1]!), "other");

    const output = await runHandler(doctorRun, {}, { workspace, scope, now });
    const rows = output.local.filter((row) => row.name === "writers");

    expect(rows).toEqual([
      {
        name: "writers",
        ok: false,
        detail: `${KEY} writes scopes default, other from 2 machines, and allowed-signers on the trust branch does not list its key; a person adds it there by a commit on main`,
      },
    ]);
  });
});
