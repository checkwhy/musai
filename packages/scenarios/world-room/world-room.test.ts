import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 300_000;

/** The key a writer is listed under in the room's trust, as `<name>,<principal> ...`. */
function listed(name: string): string {
  const line = readFileSync(join(SCENARIO_DIR, "trust", "allowed-signers"), "utf8")
    .split("\n")
    .find((entry) => entry.startsWith(name + ","));
  return (line ?? "").split(" ")[0]!.slice(name.length + 1);
}

const ana = listed("ana");
const ben = listed("ben");

interface Said {
  readonly world: string;
  readonly subject: string | null;
  readonly value: string | null;
  readonly author: string | null;
  readonly by: string | null;
}

interface Reviewed {
  readonly data: {
    readonly status: "clean" | "blocked";
    readonly authors: readonly string[];
    readonly changes: readonly (Said & { readonly slot: string; readonly canon: Said | null })[];
    readonly conflicts: readonly { readonly slot: string; readonly proposal: Said; readonly canon: Said }[];
    readonly prose: readonly { readonly name: string; readonly verdicts: readonly { readonly sentence: string }[] }[];
    readonly passed: readonly (Said & { readonly keeps: boolean })[];
    readonly overlaps: readonly { readonly proposal: string; readonly slot: string; readonly theirs: Said }[];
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

describe("a writers' room: writers propose against one canon, and only its keeper changes it", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
  const held = (id: string, subject: string): readonly string[] | undefined =>
    parsed<Read>(id).data.holdings.find((holding) => holding.subject === subject)?.values;

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("a review names each change's author as its signature proves it, by the name the trust gives", () => {
    const review = parsed<Reviewed>("review-ana").data;
    expect(review.authors).toEqual(["ana (" + ana + ")"]);
    expect(review.changes.map((change) => [change.slot, change.author, change.canon?.value])).toEqual([
      ["ferry/berth", ana, "north"],
    ]);
  });

  test("a writer's record in canon counts in no view, and the review names it as passed over", () => {
    expect(held("canon-hair", "mara")).toEqual(["red"]);
    const passed = parsed<Reviewed>("review-ana").data.passed;
    expect(passed.map((row) => [row.world, row.value, row.author, row.keeps])).toEqual([
      ["harbour", "green", ana, false],
    ]);
  });

  test("refuses a merge into canon by a principal the trust grants no set-aside", () => {
    const refused = parsed<Refused>("ana-merges");
    expect(refused.reason).toBe("not-authorised");
    expect(refused.detail).toContain("needs set-aside");
  });

  test("refuses a merge whose prose canon would contradict, quoting the sentence", () => {
    const review = parsed<Reviewed>("review-ana").data;
    expect(review.status).toBe("blocked");
    expect(review.prose.map((scene) => [scene.name, scene.verdicts.map((verdict) => verdict.sentence)])).toEqual([
      ["the-quay", ["The ferry lay at the north berth."]],
    ]);
    expect(parsed<Refused>("merge-ana-refused").detail).toContain("The ferry lay at the north berth.");
  });

  test("an open proposal saying otherwise in the same slot is named before either merges", () => {
    const overlaps = parsed<Reviewed>("review-ana").data.overlaps;
    expect(
      overlaps.map((overlap) => [overlap.proposal, overlap.slot, overlap.theirs.value, overlap.theirs.author]),
    ).toEqual([["ben-dye", "ferry/berth", "west", ben]]);
  });

  test("a proposal relanding the scene it breaks reviews clean and merges", () => {
    expect(parsed<Reviewed>("review-ana-clean").data.status).toBe("clean");
    expect(held("canon-merged", "ferry")).toEqual(["south"]);
  });

  test("once one proposal merges, the other conflicts where canon spoke after it, both sides quoted", () => {
    const review = parsed<Reviewed>("review-ben").data;
    expect(review.conflicts.map((conflict) => [conflict.slot, conflict.proposal.value, conflict.canon.value])).toEqual([
      ["ferry/berth", "west", "south"],
    ]);
    expect(review.conflicts[0]?.canon.author).toBe(ana);
    expect(review.next.map((call) => [call.input["keep"], call.input["yield"]])).toEqual([
      [["ferry/berth"], undefined],
      [undefined, ["ferry/berth"]],
    ]);
    expect(parsed<Refused>("merge-ben-refused").detail).toContain("name a side for each conflict");
  });

  test("refuses --keep naming a slot that is no conflict", () => {
    expect(parsed<Refused>("merge-ben-loose").detail).toContain("--keep mara names no slot");
  });

  test("yielding a conflicting slot leaves canon's word there and adopts the rest", () => {
    expect(parsed<Reviewed>("review-ben-yielding").data.status).toBe("clean");
    expect(held("canon-merged", "ferry")).toEqual(["south"]);
    expect(held("canon-merged", "mara")).toEqual(["black"]);
    expect(run.raw.get("stale-merged")).toContain("No landed scene of harbour");
  });
});
