import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 600_000;

interface Hole {
  readonly kind: string;
  readonly subject: string;
  readonly predicate: string;
  readonly at: string;
}

interface Break {
  readonly law: string | null;
  readonly at: string;
  readonly subjects: readonly string[];
  readonly because: readonly { readonly sentence: string | null }[];
}

interface Overview {
  readonly plot?: number;
  readonly laws?: number;
  readonly breaks?: number;
}

interface Belief {
  readonly subject: string;
  readonly predicate: string;
  readonly values: readonly string[];
}

interface Verdict {
  readonly sentence: string;
  readonly hearing?: string;
  readonly verdict?: string;
}

interface Line {
  readonly kind: string;
  readonly line: string;
  readonly slot: string;
}

describe("one world through every reader: declared, broken by its laws, reasoned over, forked and merged", () => {
  let run: ScenarioRun;
  const data = <T>(id: string): T => (JSON.parse(run.raw.get(id)!) as { readonly data: T }).data;
  const text = (id: string): string => (JSON.parse(run.raw.get(id)!) as { readonly text: string }).text;
  const holes = (id: string): string[] =>
    data<{ readonly holes: readonly Hole[] }>(id).holes.map((hole) =>
      [hole.kind, hole.subject, hole.predicate, hole.at].join(" "),
    );
  const breaks = (id: string): readonly Break[] => data<{ readonly breaks: readonly Break[] }>(id).breaks;

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("a journey too short for the road breaks the travel law, and prose claiming it meets the break", () => {
    expect(breaks("laws-kept")).toEqual([]);
    expect(breaks("laws-broken").map((found) => [found.law, found.subjects, found.at])).toEqual([
      ["road", ["odile"], "night"],
    ]);
    const met = breaks("check-night");
    expect(met.map((found) => found.law)).toEqual(["road"]);
    expect(met[0]?.because.some((cited) => cited.sentence === "Odile was in Marrow by nightfall.")).toBe(true);
  });

  test("the overview counts the laws and breaks the laws reader lists, beside the plot holes plot lists", () => {
    for (const [overview, laws, plot] of [
      ["overview", "laws-broken", "plot"],
      ["overview-merged", "laws-merged", "plot-merged"],
    ] as const) {
      const counted = data<Overview>(overview);
      expect(counted.laws).toBe(data<{ readonly laws: readonly unknown[] }>(laws).laws.length);
      expect(counted.breaks).toBe(breaks(laws).length);
      expect(counted.plot).toBe(holes(plot).length);
    }
  });

  test("a correction that mends a law break takes the change it corrected out of plot as well", () => {
    expect(holes("plot")).toContain("uncaused odile in night");
    expect(breaks("laws-mended")).toEqual([]);
    expect(holes("plot-mended")).not.toContain("uncaused odile in night");
  });

  test("a character's sealed mind holds only what they learn, and saying the rest is a leak", () => {
    const beliefs = data<{ readonly beliefs: readonly Belief[] }>("mind-wren").beliefs;
    expect(beliefs.map((belief) => belief.subject + "/" + belief.predicate)).toEqual([
      "vase/location",
      "wren/suspects",
    ]);
    expect(text("said-wren")).toContain('LEAK  "Bram owes money."');
  });

  test("a cause acting on what the character cannot know is a plot hole, and why marks the step unknown", () => {
    expect(holes("plot")).toContain("unknown wren suspects market");
    expect(text("why-suspicion")).toContain("wren acting on bram in = Marrow  (UNKNOWN");
  });

  test("a what-if lists a law it adds as a law, and breaks it in its own world alone", () => {
    const own = data<{ readonly own: readonly { readonly kind: string; readonly name: string | null }[] }>(
      "compare-latch",
    ).own;
    expect(own.map((row) => [row.kind, row.name])).toEqual([
      ["fact", null],
      ["law", "shelf"],
    ]);
    expect(text("compare-latch")).toContain("  law shelf bound over coin");
    expect(breaks("laws-latch").map((found) => found.law)).toEqual(["shelf"]);
    expect(breaks("laws-mended")).toEqual([]);
  });

  test("a review names a writer's learning and cause as what they are, each in a slot of its own", () => {
    const changes = data<{ readonly changes: readonly Line[] }>("review-ana").changes;
    expect(changes.map((change) => [change.kind, change.slot, change.line])).toEqual([
      ["learn", "learn:wren/bram/in", "wren learns bram in at market"],
      ["cause", "cause:bram/in@market", "cause of bram in at market: because bram/debt=owing"],
    ]);
  });

  test("a merged proposal's learning and cause close the holes it was written for, in every reader", () => {
    expect(holes("ana-plot")).toEqual(holes("plot-merged"));
    expect(holes("plot-merged")).toEqual(["unpaid kiln latch firing", "uncaused odile in market"]);
    expect(text("why-merged")).toContain("bram in = Marrow at market: bram carts the vase to market to pay his debt");
    const beliefs = data<{ readonly beliefs: readonly Belief[] }>("mind-merged").beliefs;
    expect(beliefs.find((belief) => belief.subject === "bram")?.values).toEqual(["Marrow"]);
    expect(breaks("laws-merged")).toEqual([]);
  });

  test("prose landed before the merge still holds against the merged canon", () => {
    for (const id of ["check-market", "check-merged"]) {
      const verdicts = data<{ readonly verdicts: readonly Verdict[] }>(id).verdicts;
      expect(verdicts.map((verdict) => verdict.sentence)).toEqual(["Bram sold a blue vase in Marrow."]);
    }
    expect(text("check-merged")).toContain("1 holds");
  });
});
