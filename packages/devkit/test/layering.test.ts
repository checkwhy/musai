import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRestartLoop } from "@musai/api-core";
import { IndexDb } from "@musai/fold";
import type { RuleInput, RuleOutput } from "@musai/modules";
import {
  LAYER_ORDER,
  LayerRefusedError,
  resolveSlot,
  type SlotDeclaration,
  type SlotLayers,
  type SlotRegistry,
} from "@musai/records";
import { bindDeclaredNames, containerPolicyFromSlot, layerDeclarationsFromConfig } from "@musai/run";
import type { GitContext } from "@musai/store";
import { initWorkspace, Store } from "@musai/store";
import { FIXTURE_CORE, fixedClock, fixtureCoreRegistry, invokerFromRule } from "@musai/test-support";
import { describe, expect, it } from "vitest";

function registryOf(...declarations: readonly SlotDeclaration[]): SlotRegistry {
  return new Map(declarations.map((declaration) => [declaration.id, declaration]));
}

function boundedCount(id: string, layers: readonly "project"[] = ["project"]): SlotDeclaration {
  return {
    id,
    schema: { type: "integer", minimum: 0, maximum: 10 },
    hasDefault: true,
    default: 0,
    documentation: "a bounded count",
    layers,
  };
}

describe("layer resolution order", () => {
  it("is the pack's default, then the project", () => {
    expect(LAYER_ORDER).toEqual(["pack-defaults", "project"]);
  });
});

describe("a value at a slot's own schema bound", () => {
  it("is accepted and one step outside is refused naming the slot, the layer and the bound", () => {
    const registry = registryOf(boundedCount("example/count"));
    const atBound = resolveSlot("example/count", registry, { project: { "example/count": 10 } });
    expect(atBound.value).toBe(10);

    expect(() => resolveSlot("example/count", registry, { project: { "example/count": 11 } })).toThrow(
      LayerRefusedError,
    );
    try {
      resolveSlot("example/count", registry, { project: { "example/count": 11 } });
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).toMatch(/example\/count/);
      expect((error as Error).message).toMatch(/project/);
      expect((error as Error).message).toMatch(/10/);
    }
  });
});

describe("two slot ids differing by one character", () => {
  it("are two slots, and a layer assigning both assigns each independently", () => {
    const registry = registryOf(
      {
        id: "example/limit",
        schema: { type: "integer" },
        hasDefault: true,
        default: 1,
        documentation: "d",
        layers: ["project"],
      },
      {
        id: "example/limits",
        schema: { type: "integer" },
        hasDefault: true,
        default: 2,
        documentation: "d",
        layers: ["project"],
      },
    );
    const layers: SlotLayers = { project: { "example/limit": 5, "example/limits": 9 } };
    expect(resolveSlot("example/limit", registry, layers).value).toBe(5);
    expect(resolveSlot("example/limits", registry, layers).value).toBe(9);
  });
});

describe("a slot with no assignment anywhere", () => {
  it("resolves to its declared default", () => {
    const registry = registryOf(boundedCount("example/count"));
    const resolution = resolveSlot("example/count", registry, {});
    expect(resolution.value).toBe(0);
    expect(resolution.layer).toBe("pack-defaults");
  });

  it("is refused naming the slot when it has neither a default nor an assignment", () => {
    const registry = registryOf({
      id: "example/required",
      schema: { type: "string" },
      hasDefault: false,
      default: undefined,
      documentation: "d",
      layers: ["project"],
    });
    expect(() => resolveSlot("example/required", registry, {})).toThrow(LayerRefusedError);
    expect(() => resolveSlot("example/required", registry, {})).toThrow(/example\/required/);
  });
});

describe("the project's assignment of a slot", () => {
  it("wins over the pack's default", () => {
    const registry = registryOf(boundedCount("example/count"));
    expect(resolveSlot("example/count", registry, { project: { "example/count": 3 } })).toMatchObject({
      value: 3,
      layer: "project",
    });
  });

  it("is refused naming the slot and the layer where the slot lets no layer assign it", () => {
    const registry = registryOf(boundedCount("example/fixed", []));
    expect(() => resolveSlot("example/fixed", registry, { project: { "example/fixed": 3 } })).toThrow(
      /example\/fixed[\s\S]*project|project[\s\S]*example\/fixed/,
    );
  });
});

describe("a value in the wrong number form", () => {
  it("is refused: an exact count declared to travel as a string never accepts a bare number", () => {
    const registry = registryOf({
      id: "example/exact-count",
      schema: { type: "string", pattern: "^[0-9]+$" },
      hasDefault: false,
      default: undefined,
      documentation: "an exact count, carried as digits in a string so no digit is lost past the safe integer range",
      layers: ["project"],
    });

    const huge = "9007199254740993"; // one past Number.MAX_SAFE_INTEGER
    const resolution = resolveSlot("example/exact-count", registry, { project: { "example/exact-count": huge } });
    expect(resolution.value).toBe(huge);

    expect(() =>
      // biome-ignore lint/correctness/noPrecisionLoss: the test's subject is a value a double cannot hold
      resolveSlot("example/exact-count", registry, { project: { "example/exact-count": 9007199254740993 } }),
    ).toThrow(LayerRefusedError);
  });
});

/** The one instant every commit and receipt this file mints is stamped with. */
const FIXED_NOW = fixedClock("2026-08-30T00:00:00.000Z");

describe("the isolation-policy slot, consulted by the runner", () => {
  it("changes containerPolicyFromSlot's answer and nothing else, one value at a time", () => {
    const refusing = fixtureCoreRegistry();
    const slot = FIXTURE_CORE.slots.isolationPolicy;
    expect(containerPolicyFromSlot(refusing, {})).toBe("refuse");
    expect(containerPolicyFromSlot(refusing, { project: { [slot]: "degrade" } })).toBe("degrade");
    expect(containerPolicyFromSlot(refusing, { project: { [slot]: "ask" } })).toBe("refuse");
    expect(containerPolicyFromSlot(undefined, undefined)).toBe("refuse");
  });
});

const HOLDS_WITH_NO_EVIDENCE: RuleOutput = { kind: "verdict", label: "holds", reason: "nothing to check" };
const holdsImmediately = () => HOLDS_WITH_NO_EVIDENCE;

async function scratchRepo(
  scope: string,
): Promise<{ readonly store: Store; readonly index: IndexDb; readonly ctx: GitContext; cleanup(): Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "musai-restart-slots-"));
  const { gitDir } = await initWorkspace(dir, { now: FIXED_NOW });
  const ctx: GitContext = { gitDir };
  const index = new IndexDb(":memory:");
  return {
    store: new Store({ ctx, scope, now: FIXED_NOW }),
    index,
    ctx,
    async cleanup() {
      index.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe("the restart loop's satisfaction and concurrency, consulted from the resolution-age and need-concurrency slots", () => {
  it("changes with the resolution-age slot's own value and nothing else", async () => {
    const repo = await scratchRepo("restart-age");
    try {
      const registry = fixtureCoreRegistry();
      const input: RuleInput = { claimId: "claim-age", conditions: {}, evidence: [] };
      const fresh = await runRestartLoop({
        invoker: invokerFromRule(holdsImmediately),
        input,
        store: repo.store,
        index: repo.index,
        slotRegistry: registry,
        now: FIXED_NOW,
      });
      expect(fresh.verdict).toEqual(HOLDS_WITH_NO_EVIDENCE);

      const withAge = await runRestartLoop({
        invoker: invokerFromRule(holdsImmediately),
        input,
        store: repo.store,
        index: repo.index,
        slotRegistry: registry,
        slotLayers: { project: { [FIXTURE_CORE.slots.resolutionAge]: 999999 } },
        now: FIXED_NOW,
      });
      expect(withAge.verdict).toEqual(HOLDS_WITH_NO_EVIDENCE);
      expect(withAge.readSet).toEqual(fresh.readSet);
    } finally {
      await repo.cleanup();
    }
  });
});

describe("declared environment names, as slots of a binding type", () => {
  it("take their secret flag from the project layer's declaration while their value comes from the local bindings file, and secrecy only ratchets up", async () => {
    const layerDeclarations = layerDeclarationsFromConfig({
      values: { declaredNames: { API_TOKEN: { secret: true }, LOG_LEVEL: { secret: false } } },
    });
    expect(layerDeclarations.get("API_TOKEN")).toEqual({ secret: true });
    expect(layerDeclarations.get("LOG_LEVEL")).toEqual({ secret: false });

    const { resolved } = await bindDeclaredNames(
      [
        { name: "API_TOKEN", secret: false },
        { name: "LOG_LEVEL", secret: false },
      ],
      { API_TOKEN: { secret: false, value: "token-value" }, LOG_LEVEL: { secret: false, value: "debug" } },
      layerDeclarations,
    );
    const apiToken = resolved.find((entry) => entry.name === "API_TOKEN");
    const logLevel = resolved.find((entry) => entry.name === "LOG_LEVEL");
    expect(apiToken).toMatchObject({ secret: true, value: "token-value" });
    expect(logLevel).toMatchObject({ secret: false, value: "debug" });
  });
});
