import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 240_000;

interface Break {
  readonly law: string | null;
  readonly form: string;
  readonly subjects: readonly string[];
  readonly follows: string | null;
  readonly at: string;
  readonly reason: string;
  readonly because: readonly { readonly says: string; readonly sentence: string | null }[];
}

interface Laws {
  readonly data: { readonly laws: readonly { readonly name: string }[]; readonly breaks: readonly Break[] };
}

describe("a world's laws, kept or broken by arithmetic over story time and facts", () => {
  let run: ScenarioRun;
  const breaks = (id: string): readonly Break[] => (JSON.parse(run.raw.get(id)!) as Laws).data.breaks;
  const found = (id: string, law: string, subject: string): Break | undefined =>
    breaks(id).find((each) => each.law === law && each.subjects.includes(subject));

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("a world whose journeys, ages, sums and spells all fit its laws breaks none", () => {
    expect(breaks("laws-kept")).toEqual([]);
  });

  test("a prose claim that outruns the roads breaks the travel law, its sentence quoted", () => {
    const [only, ...rest] = breaks("prose-harrow");
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ law: "roads", subjects: ["ilsa"], at: "council" });
    expect(only?.because.map((cited) => cited.sentence)).toContain("By evening Ilsa was back in Harrow.");
  });

  test("a prose claim the roads allow breaks nothing", () => {
    expect(breaks("prose-corrin")).toEqual([]);
  });

  test("a journey given less story time than its fastest route breaks the travel law", () => {
    const journey = found("laws-broken", "roads", "ilsa");
    expect(journey?.at).toBe("vell");
    expect(journey?.reason).toContain("at least 2d");
    expect(journey?.because.map((cited) => cited.says)).toContain("moment ford comes 12h after depart");
  });

  test("two stays no story order sets apart, too close for either journey, break the travel law", () => {
    expect(found("laws-broken", "roads", "bren")?.reason).toContain("too little between them for either journey");
  });

  test("an age the calendar contradicts breaks the elapsed law, counted from the birth date", () => {
    expect(found("laws-broken", "age", "ilsa")?.reason).toContain("born 1630-05-01");
  });

  test("a running sum below its least breaks the bound once, where it first falls", () => {
    expect(breaks("laws-broken").filter((each) => each.law === "oil-floor")).toMatchObject([
      { subjects: ["ilsa"], at: "vell" },
    ]);
  });

  test("holding a predicate without what it needs breaks the law requiring it, and only there", () => {
    expect(
      breaks("laws-broken")
        .filter((each) => each.law === "lens")
        .flatMap((each) => each.subjects),
    ).toEqual(["bren"]);
  });

  test("checking prose runs the world's laws beside its lookup, the breaking sentence quoted", () => {
    const checked = JSON.parse(run.raw.get("check-harrow")!) as Laws;
    expect(checked.data.breaks.map((each) => [each.law, each.subjects])).toEqual([["roads", ["ilsa"]]]);
    expect(checked.data.breaks[0]?.because.map((cited) => cited.sentence)).toContain(
      "By evening Ilsa was back in Harrow.",
    );
  });

  test("a law's break that survives setting the broken calendar aside follows from nothing", () => {
    expect(breaks("laws-broken").every((each) => each.follows === null)).toBe(true);
  });

  test("the laws reader narrows to one law, the same over MCP as on the command line", () => {
    expect(new Set(breaks("laws-mcp").map((each) => each.law))).toEqual(new Set(["roads"]));
    expect(breaks("laws-mcp")).toHaveLength(2);
  });
});
