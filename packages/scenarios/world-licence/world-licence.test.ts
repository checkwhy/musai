import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 600_000;

interface Said {
  readonly subject: string | null;
  readonly predicate: string | null;
  readonly value: string | null;
}

interface Reviewed {
  readonly text: string;
  readonly data: {
    readonly status: "clean" | "blocked";
    readonly reserved: readonly {
      readonly slot: string;
      readonly note: string | null;
      readonly allowed: boolean;
      readonly rows: readonly Said[];
    }[];
    readonly prose: readonly { readonly name: string; readonly verdicts: readonly { readonly sentence: string }[] }[];
    readonly plans: {
      readonly world: string;
      readonly said: readonly { readonly slot: string; readonly proposal: Said; readonly plan: Said }[];
    } | null;
    readonly next: readonly { readonly operation: string; readonly input: Record<string, unknown> }[];
  };
}

interface Read {
  readonly data: { readonly holdings: readonly { readonly subject: string; readonly values: readonly string[] }[] };
}

interface Refused {
  readonly reason: string;
  readonly detail: string;
}

describe("a licensed canon: writers submit against a published bible, and its keeper approves", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("refuses a reservation by a principal the trust grants no set-aside", () => {
    const refused = parsed<Refused>("ines-reserves");
    expect(refused.reason).toBe("not-authorised");
    expect(refused.detail).toContain("needs set-aside");
  });

  test("a proposal speaking in a reserved slot is named with the keeper's note, from the reserved moment on", () => {
    const review = parsed<Reviewed>("ines-report").data;
    expect(review.reserved.map((touch) => [touch.slot, touch.note, touch.rows.map((row) => row.value)])).toEqual([
      ["orla/fate", "what becomes of Orla after the regatta is held for the next season", ["retires to the mainland"]],
    ]);
  });

  test("a proposal's own prose answers to canon whole, the contradicting sentence quoted", () => {
    const review = parsed<Reviewed>("ines-report").data;
    expect(review.prose.map((scene) => [scene.name, scene.verdicts.map((verdict) => verdict.sentence)])).toEqual([
      ["the-apprentice", ["Wren watched Orla's green eyes narrow at the swell."]],
    ]);
  });

  test("the writer and the keeper read one report, save what the keeper's unpublished plans add", () => {
    const writer = parsed<Reviewed>("ines-report");
    const keeper = parsed<Reviewed>("owner-report-ines");
    expect(writer.data.plans).toBeNull();
    expect(writer.text).not.toContain("plans");
    expect(writer.text).not.toContain("smugglers");
    expect(keeper.text.startsWith(writer.text)).toBe(true);
    expect(keeper.data.plans?.said.map((entry) => [entry.slot, entry.proposal.value, entry.plan.value])).toEqual([
      ["hob/allegiance", "the harbour watch", "the smugglers"],
      ["orla/fate", "retires to the mainland", "lost at sea"],
    ]);
  });

  test("the plain report says what a submission adds, contradicts, touches and leaves to decide", () => {
    const text = parsed<Reviewed>("ines-report").text;
    for (const heading of [
      "## What it adds (4)",
      "## Where it contradicts canon (1)",
      "## What it touches that is reserved (1)",
      "## What the keeper decides (2)",
    ]) {
      expect(text).toContain(heading);
    }
    expect(text).toContain("merge --allow orla/fate");
  });

  test("refuses a merge speaking in a reserved slot until the keeper allows it or leaves it out", () => {
    const refused = parsed<Refused>("merge-odo-refused");
    expect(refused.detail).toContain("1 reserved slot(s) the keeper has not allowed");
    expect(refused.detail).toContain("not licensed for use outside the main series");
  });

  test("refuses --allow naming a reserved slot the proposal does not speak in", () => {
    expect(parsed<Refused>("merge-odo-loose").detail).toContain("--allow orla/fate names no reserved slot");
  });

  test("a merge leaving the reserved and planned parts out adopts the rest, canon's word standing there", () => {
    expect(parsed<Reviewed>("review-ines-leaving").data.status).toBe("clean");
    const held = parsed<Read>("canon-after").data.holdings;
    const values = (subject: string): readonly string[] | undefined =>
      held.find((holding) => holding.subject === subject)?.values;
    expect(values("wren")).toEqual(["Orla Brisk"]);
    expect(values("orla")).toEqual(["grey"]);
    expect(values("hob")).toBeUndefined();
    expect(values("the-drowned-bell")).toBeUndefined();
    expect(values("regatta")).toEqual(["a silver oar"]);
  });

  test("refuses lifting a reservation that no longer stands", () => {
    expect(parsed<Refused>("lift-none").detail).toContain("not reserved in saltmere");
  });
});
