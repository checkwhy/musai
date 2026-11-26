import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_TIMEOUT = 240_000;

interface Problem {
  readonly path: string;
  readonly line: number;
  readonly words: string;
  readonly problem: string;
}

interface Built {
  readonly text: string;
  readonly data: {
    readonly problems: readonly Problem[];
    readonly landing: { readonly new: number; readonly changes: number; readonly unsays: number };
    readonly changes: readonly { readonly change: string; readonly verb: string; readonly words: string }[];
  };
}

interface Refusal {
  readonly detail: string;
}

interface Overview {
  readonly data: {
    readonly moments: readonly string[];
    readonly scenes: readonly unknown[];
    readonly predicates: readonly { readonly name: string }[];
  };
}

const COAT =
  "a smell of tar and woodsmoke that never quite washes out of it, not even in the spring rain off the dykes";

describe("every declaration gone from the canon files is unsaid by declare", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;

  beforeAll(async () => {
    run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  }, SCENARIO_TIMEOUT);

  test("reads a long value whole with full, and cut to its line without it", () => {
    expect(parsed<Built>("at-full").text).toContain(COAT);
    expect(parsed<Built>("at-cut").text).not.toContain(COAT);
    expect(parsed<Built>("at-cut").text).toContain("…");
  });

  test("refuses to unsay a predicate or a moment a statement still uses, naming the statement at its line", () => {
    const orphaned = parsed<Built>("orphaned").data;
    expect(orphaned.problems).toEqual([
      expect.objectContaining({
        path: "canon/weir.canon",
        line: 15,
        problem: expect.stringContaining("uses predicate owner, whose declaration is gone"),
      }),
      expect.objectContaining({
        path: "canon/weir.canon",
        line: 20,
        problem: expect.stringContaining("uses moment dusk, whose declaration is gone"),
      }),
    ]);
    const unsaid = orphaned.changes.filter((each) => each.change === "unsays").map((each) => each.verb);
    expect(unsaid).not.toContain("predicate");
    expect(unsaid).not.toContain("moment");
    expect(parsed<Refusal>("orphan-refused").detail).toContain("canon/weir.canon:15: uses predicate owner");
  });

  test("unsays the renamed predicate and the causes gone with their lines, keeping nothing although gone", () => {
    const renamed = parsed<Built>("renamed").data;
    expect(renamed.changes.filter((each) => each.change === "unsays").map((each) => each.verb)).toEqual(
      expect.arrayContaining(["moment", "predicate", "cause", "fact", "scene"]),
    );
    const settled = parsed<Built>("settled");
    expect(settled.text).not.toContain("kept although gone");
    expect(settled.data.landing).toEqual(expect.objectContaining({ new: 0, changes: 0, unsays: 0 }));
    const timeline = parsed<Built>("timeline").text;
    expect(timeline).toContain("why mara deeds = rows out");
    expect(timeline).not.toContain("why mara deeds = sings");
    const overview = parsed<Overview>("overview").data;
    expect(overview.moments).toEqual(["thaw", "flood"]);
    expect(overview.scenes).toEqual([]);
    const predicates = overview.predicates.map((each) => each.name);
    expect(predicates).toContain("belongs-to");
    expect(predicates).not.toContain("owner");
  });
});
