import { readdir } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import { landedScenarios } from "../landing-order.js";

describe("the landing-order shards", () => {
  test("cover every scenario, one file each", async () => {
    const shards = (await readdir(import.meta.dirname))
      .filter((name) => name.endsWith(".test.ts") && name !== "every-scenario.test.ts")
      .map((name) => name.slice(0, -".test.ts".length))
      .sort();
    expect(shards).toEqual(await landedScenarios());
  });
});
