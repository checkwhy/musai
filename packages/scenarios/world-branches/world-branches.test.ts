import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 240_000;

interface Holding {
  readonly subject: string;
  readonly predicate: string;
  readonly values: readonly (string | null)[];
  readonly contested: boolean;
  readonly stated: readonly { readonly world: string; readonly value: string | null }[];
}

interface Change {
  readonly subject: string;
  readonly predicate: string;
  readonly was: Holding | null;
  readonly now: Holding | null;
}

interface Read {
  readonly data: { readonly holdings: readonly Holding[] };
}

interface Stale {
  readonly data: { readonly scenes: readonly { readonly name: string; readonly changes: readonly Change[] }[] };
}

interface Compared {
  readonly data: {
    readonly against: string;
    readonly own: readonly { readonly kind: string; readonly subject: string | null; readonly retract: boolean }[];
    readonly moved: readonly { readonly subject: string | null; readonly value: string | null }[];
    readonly scenes: readonly { readonly name: string; readonly changes: readonly Change[] }[];
  };
}

interface Branches {
  readonly data: {
    readonly forks: readonly {
      readonly world: string;
      readonly bases: readonly string[];
      readonly dropped: boolean;
      readonly mergedInto: readonly string[];
    }[];
  };
}

describe("what-if worlds: a fork reads its base live, says otherwise where it changes, and merges back", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
  const holding = (id: string, subject: string, predicate: string): Holding | undefined =>
    parsed<Read>(id).data.holdings.find((item) => item.subject === subject && item.predicate === predicate);
  const moved = (id: string, scene: string): string[] =>
    (parsed<Stale>(id).data.scenes.find((state) => state.name === scene)?.changes ?? []).map(
      (change) => change.subject + "/" + change.predicate,
    );

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("a fork's own fact replaces its base's in that slot, and the base holds what it held", () => {
    expect(holding("at-early", "ferry", "berth")?.values).toEqual(["south"]);
    expect(holding("at-base", "ferry", "berth")?.values).toEqual(["north"]);
  });

  test("a fork that restates a moment moves story time for itself alone", () => {
    expect(holding("at-early", "tomas", "alive")).toBeUndefined();
    expect(holding("at-base", "tomas", "alive")?.values).toEqual([null]);
  });

  test("a retraction unsays a slot in the fork and leaves the base's statement standing", () => {
    expect(holding("at-early", "mara", "hair")).toBeUndefined();
    expect(holding("at-base", "mara", "hair")?.values).toEqual(["red"]);
  });

  test("a fork's stale listing names every base scene its changes break, and the base has none", () => {
    expect(moved("stale-early", "the-quay")).toEqual(["ferry/berth", "tomas/alive"]);
    expect(moved("stale-early", "the-market")).toEqual(["mara/hair"]);
    expect(parsed<Stale>("stale-base").data.scenes).toEqual([]);
  });

  test("compare lists a fork's own changes and sets each scene's reads in both worlds side by side", () => {
    const compared = parsed<Compared>("compare-early").data;
    expect(compared.against).toBe("harbour");
    expect(compared.own.map((row) => row.kind)).toEqual(["moment", "moment", "fact", "fact"]);
    expect(compared.own.find((row) => row.subject === "mara")?.retract).toBe(true);
    expect(compared.scenes.map((scene) => scene.name)).toEqual(["the-quay", "the-market"]);
    expect(compared.moved).toEqual([]);
  });

  test("a fork reads its base live where it says nothing itself", () => {
    expect(holding("at-early-live", "mara", "purse")?.values).toEqual(["9.50"]);
    expect(holding("at-early-live", "mara", "purse")?.stated.map((statement) => statement.world)).toEqual([
      "harbour",
      "harbour",
    ]);
    expect(holding("at-early-live", "ferry", "berth")?.values).toEqual(["south"]);
  });

  test("compare names what the base said since the fork in a slot the fork changes", () => {
    expect(parsed<Compared>("compare-moved").data.moved).toMatchObject([{ subject: "ferry", value: "east" }]);
  });

  test("a fork of two what-ifs holds both, a slot they disagree on contested, a shared base counted once", () => {
    const berth = holding("at-both", "ferry", "berth");
    expect(berth?.contested).toBe(true);
    expect(berth?.values).toEqual(["south", "west"]);
    expect(holding("at-both", "mara", "purse")?.values).toEqual(["9.50"]);
  });

  test("compare against any world answers the same over MCP, and needs --against where a fork has two bases", () => {
    const compared = parsed<Compared>("compare-both").data;
    expect(compared.against).toBe("harbour");
    expect(compared.scenes.map((scene) => scene.name)).toEqual(["the-quay", "the-market"]);
    expect(run.raw.get("compare-unnamed")).toContain("name one with --against");
  });

  test("a scene relanded in a fork from the fork's brief is current there", () => {
    expect(moved("stale-early-relanded", "the-quay")).toEqual([]);
    expect(moved("stale-early-relanded", "the-market")).toEqual(["mara/hair", "mara/purse"]);
  });

  test("refuses a merge over a slot its base changed since the fork until the merge names a side", () => {
    expect(run.raw.get("review-early")).toContain("blocked: 1 slot(s) canon changed since the proposal spoke");
    expect(run.raw.get("merge-ferry-refused")).toContain("name a side for each conflict with --keep or --yield");
  });

  test("a merge naming facts adopts those over the base's own, and no moment of the fork", () => {
    expect(holding("at-merged", "ferry", "berth")?.values).toEqual(["south"]);
    expect(holding("at-merged", "ferry", "berth")?.stated.map((statement) => statement.world)).toEqual(["early-storm"]);
    expect(holding("at-merged", "tomas", "alive")?.values).toEqual([null]);
    expect(holding("at-merged", "mara", "hair")?.values).toEqual(["red"]);
    expect(moved("stale-merged", "the-quay")).toEqual(["ferry/berth"]);
  });

  test("the listing of what-ifs says which are open, merged and dropped", () => {
    expect(parsed<Branches>("branches").data.forks).toMatchObject([
      { world: "both", bases: ["dry-season", "early-storm"], dropped: false, mergedInto: [] },
      { world: "dry-season", dropped: true },
      { world: "early-storm", mergedInto: ["harbour"] },
    ]);
  });

  test("refuses a world forked from itself, directly or through its bases", () => {
    expect(run.raw.get("fork-itself")).toContain("cannot be a what-if of itself");
    expect(run.raw.get("at-loop")).toContain("is its own base through harbour");
  });

  test("refuses a retraction of one of many values that names no value", () => {
    expect(run.raw.get("retract-many")).toContain("unsays one value, named with --value");
  });
});
