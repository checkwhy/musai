import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildModule } from "@musai/devkit";
import { IndexDb } from "@musai/fold";
import {
  DEFAULT_MEMORY_LIMIT_MB,
  DEFAULT_TIME_LIMIT_MS,
  invocationLimitsFromSlots,
  readSlotDeclarations,
} from "@musai/modules";
import { resolveSlot, type SlotRegistry } from "@musai/records";
import { type GitContext, initWorkspace, Store } from "@musai/store";
import { blobStoreOf, fixedClock } from "@musai/test-support";
import { afterEach, describe, expect, it } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { repoGitDir } from "./repo-git-dir.js";

const CORE_MODULE_DIR = fileURLToPath(new URL("../../core-module", import.meta.url));

const FIXED_NOW = fixedClock("2026-08-30T00:00:00.000Z");

/** The slot registry of the real core module, built and folded as an install is. */
async function coreModuleSlotRegistry(): Promise<{ readonly registry: SlotRegistry; cleanup(): Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "musai-core-module-slots-"));
  const { gitDir } = await initWorkspace(dir, { now: FIXED_NOW });
  const ctx: GitContext = { gitDir };
  const store = new Store({ ctx, scope: "slots", now: FIXED_NOW });
  const sourceGitDir = await repoGitDir();
  using index = new IndexDb(":memory:");
  await index.fold(store);
  await buildModule(CORE_MODULE_DIR, store, {
    blobs: blobStoreOf(dir),
    index,
    sourceGitDir,
    now: FIXED_NOW,
  });
  await index.fold(store);
  return {
    registry: readSlotDeclarations(index, MUSAI_CORE),
    async cleanup() {
      await rm(dir, { recursive: true, force: true });
    },
  };
}

const ALL_FIVE_SLOT_IDS = [
  "musai.core/invocation-limits",
  "musai.core/isolation-policy",
  "musai.core/need-concurrency",
  MUSAI_CORE.slots.packIrreversible,
  "musai.core/resolution-age",
];

describe("the core module's own five slots", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it("declares five settings and no more", async () => {
    const { registry, cleanup } = await coreModuleSlotRegistry();
    cleanups.push(cleanup);
    expect([...registry.keys()].sort()).toEqual([...ALL_FIVE_SLOT_IDS].sort());
  });

  it("holds no kernel-side default for any of the five: resolving with an empty project layer matches the slot's own declared default", async () => {
    const { registry, cleanup } = await coreModuleSlotRegistry();
    cleanups.push(cleanup);
    const limits = resolveSlot("musai.core/invocation-limits", registry, {}).value as {
      timeLimitMs: number;
      memoryLimitMb: number;
    };
    expect(limits).toEqual({ timeLimitMs: DEFAULT_TIME_LIMIT_MS, memoryLimitMb: DEFAULT_MEMORY_LIMIT_MB });
    expect(resolveSlot("musai.core/isolation-policy", registry, {}).value).toBe("refuse");
    expect(resolveSlot("musai.core/resolution-age", registry, {}).value).toBe(0);
    expect(resolveSlot("musai.core/need-concurrency", registry, {}).value).toBe(1);
    expect(resolveSlot(MUSAI_CORE.slots.packIrreversible, registry, {}).value).toBe(false);
    for (const slotId of ALL_FIVE_SLOT_IDS) {
      expect(resolveSlot(slotId, registry, {}).layer).toBe("pack-defaults");
    }
  });

  it("resolves the invocation-limits slot's own value through invocationLimitsFromSlots", async () => {
    const { registry, cleanup } = await coreModuleSlotRegistry();
    cleanups.push(cleanup);
    expect(invocationLimitsFromSlots(registry)).toEqual({
      timeLimitMs: DEFAULT_TIME_LIMIT_MS,
      memoryLimitMb: DEFAULT_MEMORY_LIMIT_MB,
    });
    expect(
      invocationLimitsFromSlots(registry, {
        project: { "musai.core/invocation-limits": { timeLimitMs: 200, memoryLimitMb: 32 } },
      }),
    ).toEqual({ timeLimitMs: 200, memoryLimitMb: 32 });
  });

  it("takes a value the project layer assigns, naming the project as its layer", async () => {
    const { registry, cleanup } = await coreModuleSlotRegistry();
    cleanups.push(cleanup);
    const slot = MUSAI_CORE.slots.packIrreversible;
    expect(resolveSlot(slot, registry, { project: { [slot]: true } })).toMatchObject({ value: true, layer: "project" });
  });
});
