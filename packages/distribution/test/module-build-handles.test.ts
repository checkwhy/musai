import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runHandler } from "@musai/api-core";
import { IndexDb } from "@musai/fold";
import { fixedClock } from "@musai/test-support";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { moduleBuild } from "../src/ops/module.js";
import { workspaceInit } from "../src/ops/workspace.js";
import { repoGitDir } from "./repo-git-dir.js";

const RENDERS_FIXTURE_DIR = fileURLToPath(new URL("./fixtures/renders", import.meta.url));

describe("module.build@1", () => {
  let workspace: string;
  const scope = "default";
  const now = fixedClock("2026-10-12T00:00:00.000Z");

  beforeEach(async () => {
    workspace = await mkdtemp(join(tmpdir(), "musai-module-build-handles-"));
    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(workspace, { recursive: true, force: true });
  });

  async function build(
    dir = RENDERS_FIXTURE_DIR,
  ): Promise<{ readonly settled: "built" | "refused"; readonly leftOpen: unknown[] }> {
    const folded = vi.spyOn(IndexDb.prototype, "fold");
    const closed = vi.spyOn(IndexDb.prototype, "close");
    const settled = await runHandler(
      moduleBuild,
      { dir, sourceGitDir: await repoGitDir() },
      { core: MUSAI_CORE, workspace, scope, now, via: "tty", principalName: "builder" },
    ).then(
      () => "built" as const,
      () => "refused" as const,
    );
    const opened = new Set<unknown>(folded.mock.contexts);
    const released = new Set<unknown>(closed.mock.contexts);
    return { settled, leftOpen: [...opened].filter((index) => !released.has(index)) };
  }

  test("closes every index it opens when the build succeeds", async () => {
    expect(await build()).toEqual({ settled: "built", leftOpen: [] });
  }, 120_000);

  test("closes every index it opens when the build is refused", async () => {
    expect(await build(join(workspace, "no-module-here"))).toEqual({ settled: "refused", leftOpen: [] });
  }, 120_000);
});
