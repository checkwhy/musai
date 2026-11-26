import { describe, expect, test } from "vitest";
import { scaleWorld } from "./scale-world.js";
import { readWorld } from "./world-in-process.js";

const SEED = 7;

/** The build reader over an invented world, timed from the call to its answer. */
async function timedBuild(files: Readonly<Record<string, string>>) {
  const started = performance.now();
  const { text } = await readWorld("story", "build", { sources: ["canon"] }, files);
  return { text, ms: performance.now() - started };
}

function statementsIn(text: string): number {
  return Number(/story: (\d+) statement\(s\)/.exec(text)?.[1] ?? 0);
}

describe("a world build holds the language's bounds on size", () => {
  test("builds a world of 500 statements and 20 knowers in two seconds", async () => {
    const world = scaleWorld(SEED, { people: 20, places: 12, things: 10, scenes: 125 });
    const { text, ms } = await timedBuild(world.files);
    expect(statementsIn(text)).toBeGreaterThanOrEqual(500);
    expect(text).toContain("0 line(s) unread");
    expect(ms).toBeLessThan(2000);
  });

  test("builds a world of 50,000 statements and 500 knowers in a minute, naming every planted journey", async () => {
    const world = scaleWorld(SEED, { people: 500, places: 60, things: 200, scenes: 14_000 });
    const { text, ms } = await timedBuild(world.files);
    expect(statementsIn(text)).toBeGreaterThanOrEqual(50_000);
    expect(text).toContain("0 line(s) unread");
    for (const journey of world.impossible) {
      const [who, , place, , at] = journey.split(" ");
      expect(text).toContain("law roads breaks at " + at + ": " + who + " goes ");
      expect(text).toContain(" to " + place + ", ");
    }
    expect(ms).toBeLessThan(60_000);
  }, 120_000);
});
