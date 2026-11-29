import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_TIMEOUT = 240_000;

interface Built {
  readonly data: {
    readonly problems: readonly unknown[];
    readonly findings: Readonly<Record<string, { readonly found: readonly string[] }>>;
    readonly landing: { readonly new: number; readonly changes: number; readonly unsays: number };
  };
}

interface Known {
  readonly data: {
    readonly beliefs: readonly {
      readonly subject: string;
      readonly predicate: string;
      readonly values: readonly string[];
      readonly standing: string;
    }[];
  };
}

describe("what a character learns of a predicate of many values, declared from canon", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
  const belief = (id: string, predicate: string) =>
    parsed<Known>(id).data.beliefs.find((each) => each.subject === "hob" && each.predicate === predicate);

  beforeAll(async () => {
    run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  }, SCENARIO_TIMEOUT);

  test("keeps two values learned of one slot at one moment, and lands them both once", () => {
    expect(parsed<Built>("settled").data.landing).toMatchObject({ new: 0, changes: 0, unsays: 0 });
    expect(belief("knows", "acts")?.values).toEqual(["buys a lantern", "sells the grey mare"]);
  });

  test("reads a value holding a semicolon, and a cause whose value holds a comma, when each is quoted", () => {
    expect(parsed<Built>("settled").data.problems).toEqual([]);
    expect(belief("knows-after", "in")?.values).toEqual(["Kettleby, by the mill"]);
  });

  test("names a moment nothing orders against a sibling, once, the later declared of the two", () => {
    expect(parsed<Built>("settled").data.findings["story order"]?.found).toEqual([
      "mill.canon:8: moment fair has no order against night, so story order sets them by name; " +
        "add the after that says which comes first\n    rests on mill.canon:7",
    ]);
  });

  test("settles each value an event brings about to one slot of many values", () => {
    expect(parsed<Built>("settled").data.landing).toMatchObject({ changes: 0 });
    expect(parsed<Built>("resettled").data.landing).toMatchObject({ changes: 0 });
  });

  test("keeps a value learned in a later declare beside those learned before at that moment", () => {
    expect(belief("knows-more", "acts")?.values).toEqual([
      "buys a lantern",
      "pays the smith; then the miller",
      "sells the grey mare",
    ]);
  });

  test("counts a belief true when each value it holds is one of the many that hold", () => {
    expect(belief("knows", "acts")?.standing).toBe("knows");
    expect(belief("knows", "in")?.standing).toBe("wrong");
  });

  test("unsays a learning whose line is gone, and replaces one whose value is edited", () => {
    expect(parsed<Built>("recompiled").data.landing).toMatchObject({ new: 1, unsays: 3 });
    expect(belief("knows-after", "acts")).toMatchObject({ values: ["sells the grey mare"], standing: "knows" });
    expect(belief("knows-after", "in")).toMatchObject({ standing: "knows" });
    expect(parsed<Built>("resettled").data.landing).toMatchObject({ new: 0, changes: 0, unsays: 0 });
  });
});
