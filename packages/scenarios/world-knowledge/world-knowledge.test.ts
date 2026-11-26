import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 240_000;

interface Belief {
  readonly knower: string;
  readonly subject: string;
  readonly predicate: string;
  readonly values: readonly (string | null)[];
  readonly from: string | null;
  readonly standing: string;
}

interface Knows {
  readonly data: {
    readonly beliefs: readonly Belief[];
    readonly later: readonly { readonly subject: string; readonly learns: readonly string[] }[];
  };
}

interface Gaps {
  readonly data: {
    readonly gaps: readonly { readonly gap: string; readonly knower: string; readonly subject: string }[];
  };
}

interface Reveals {
  readonly data: {
    readonly reveals: readonly {
      readonly told: readonly { readonly position: string; readonly value: string }[];
      readonly learned: readonly { readonly knower: string; readonly at: string }[];
    }[];
  };
}

interface Holes {
  readonly data: {
    readonly holes: readonly {
      readonly kind: string;
      readonly knower: string;
      readonly scene: string | null;
      readonly learns: readonly string[];
    }[];
  };
}

describe("a world's knowledge: what each character believes when, and what the reader has been told", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
  const belief = (id: string, subject: string): Belief | undefined =>
    parsed<Knows>(id).data.beliefs.find((item) => item.subject === subject);
  const gaps = (id: string): string[] =>
    parsed<Gaps>(id).data.gaps.map((item) => item.gap + " " + item.knower + " " + item.subject);

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("a character knows nothing before the moment they learn it, and says when they will", () => {
    expect(parsed<Knows>("knows-inspector-eve").data.beliefs).toEqual([]);
    expect(parsed<Knows>("knows-inspector-eve").data.later).toEqual([
      { subject: "letter", predicate: "location", learns: ["night"] },
      { subject: "widow", predicate: "headed", learns: ["noon"] },
    ]);
  });

  test("a belief true where it was learned reads outdated once the fact moves on", () => {
    expect(belief("knows-inspector-noon", "letter")).toMatchObject({
      values: ["under the floorboard"],
      from: "clerk",
      standing: "outdated",
    });
  });

  test("a value learned against what holds reads wrong", () => {
    expect(belief("knows-inspector-noon", "widow")).toMatchObject({ values: ["north"], standing: "wrong" });
  });

  test("a character told by another takes on the teller's belief, a wrong one included", () => {
    expect(belief("knows-innkeeper-noon", "widow")).toMatchObject({ values: ["north"], standing: "wrong" });
    expect(belief("knows-innkeeper-noon", "clerk")).toMatchObject({ values: [], standing: "unknown" });
  });

  test("the reader holds only what the telling has stated before the scene, which can mislead", () => {
    expect(belief("knows-reader-raid", "letter")).toMatchObject({
      values: ["under the floorboard"],
      standing: "wrong",
    });
    expect(belief("knows-reader-raid", "widow")).toBeUndefined();
    expect(belief("knows-reader-end", "letter")).toMatchObject({ values: ["gone with the widow"], standing: "knows" });
  });

  test("the reader knowing what a character will only learn later reads as dramatic irony", () => {
    expect(gaps("gaps-supper")).toEqual([
      "irony innkeeper clerk",
      "irony widow clerk",
      "irony clerk letter",
      "irony inspector letter",
    ]);
  });

  test("a character knowing what the reader has wrong reads as mystery, both wrong as shared misbelief", () => {
    expect(gaps("gaps-raid")).toEqual([
      "irony innkeeper clerk",
      "shared misbelief clerk letter",
      "shared misbelief inspector letter",
      "mystery widow letter",
    ]);
  });

  test("gaps narrow to the characters named", () => {
    expect(gaps("gaps-end")).toEqual(["irony inspector letter", "irony inspector widow"]);
  });

  test("a reveal lists the reader's tellings in book order and each learning in story order", () => {
    const [letter] = parsed<Reveals>("reveals-letter").data.reveals;
    expect(letter?.told.map((item) => item.position)).toEqual(["1/2", "1/9"]);
    expect(letter?.learned.map((item) => item.knower + "@" + item.at)).toEqual([
      "widow@eve",
      "clerk@night",
      "inspector@night",
      "widow@dawn",
    ]);
  });

  test("a scene where a character acts on what they cannot know yet is a hole, naming when they learn it", () => {
    const [search] = parsed<Holes>("holes").data.holes;
    expect(search).toMatchObject({ kind: "unknown", knower: "inspector", scene: "the-search", learns: ["noon"] });
  });

  test("acting on a value other than the one believed is a hole; acting on an outdated belief is not", () => {
    const holes = parsed<Holes>("holes").data.holes;
    expect(holes.map((hole) => hole.kind + " " + (hole.scene ?? hole.knower))).toEqual([
      "unknown the-search",
      "otherwise the-dawn",
      "teller innkeeper",
    ]);
  });

  test("learning it sooner closes the hole", () => {
    const scenes = parsed<Holes>("holes-after").data.holes.map((hole) => hole.scene);
    expect(scenes).not.toContain("the-search");
  });

  test("seeing what the world does not hold is a hole, listed the same over MCP", () => {
    expect(parsed<Holes>("holes-mcp").data.holes.map((hole) => hole.kind)).toEqual(["otherwise", "nothing"]);
  });

  test("refuses the reader as a character, and a character told by themselves", () => {
    expect(run.raw.get("learn-as-reader")).toContain("the reader learns from the telling");
    expect(run.raw.get("learn-from-self")).toContain("clerk cannot learn from themselves");
  });

  test("refuses a reliance that names no knower, subject and predicate", () => {
    expect(run.raw.get("relies-malformed")).toContain("--relies reads knower:subject/predicate");
  });

  test("refuses a knower who has learned nothing, and the reader with no place in the telling", () => {
    expect(run.raw.get("knows-stranger")).toContain("has learned anything as the-cook");
    expect(run.raw.get("knows-reader-untold")).toContain("give --told <position>");
  });
});
