import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 240_000;

interface Applied {
  readonly expansion: string | null;
  readonly minted: readonly { readonly item: string; readonly claim: string; readonly slot: string }[];
  readonly vanished: readonly { readonly item: string; readonly claim: string; readonly slot: string }[];
  readonly unchanged: number;
}

interface Coverage {
  readonly holds: number;
  readonly fails: number;
  readonly stale: number;
  readonly open: number;
  readonly items: readonly { readonly item: string; readonly label: string; readonly short: string }[];
}

const LOCALES = ["cs", "da", "de", "en", "es", "fr", "it", "nl", "pl", "pt", "ro", "sv"].map(
  (locale) => `strings/${locale}.json`,
);

describe("templates: one declaration over a tree's locale files mints, checks, retires and counts a claim per file", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
  const labelOf = (id: string, item: string): string | undefined =>
    parsed<Coverage>(id).items.find((each) => each.item === item)?.label;

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("apply mints one claim per matching file, each at its own slot, after a run that listed the tree", () => {
    const applied = parsed<Applied>("apply");
    expect(applied.minted.map((each) => each.item)).toEqual(LOCALES);
    expect(new Set(applied.minted.map((each) => each.slot)).size).toBe(LOCALES.length);
    expect(applied.expansion).not.toBeNull();
    expect(run.receipts.has(applied.expansion!)).toBe(true);
  });

  test("once checked, every claim holds, and the coverage reads the same without running anything", () => {
    expect(parsed<Coverage>("check")).toMatchObject({ holds: 12, fails: 0, stale: 0, open: 0 });
    expect(parsed<Coverage>("coverage")).toMatchObject({ holds: 12, fails: 0, stale: 0, open: 0 });
  });

  test("with nothing adopted, an edit to one locale file stales every claim, since each reads the whole tree", () => {
    expect(parsed<Coverage>("coverage-edited")).toMatchObject({ holds: 0, fails: 0, stale: 12, open: 0 });
  });

  test("a file removed retires its claim, which leaves the coverage, and mints nothing", () => {
    const applied = parsed<Applied>("apply-removed");
    expect(applied.minted).toEqual([]);
    expect(applied.vanished.map((each) => each.item)).toEqual(["strings/sv.json"]);
    expect(applied.unchanged).toBe(11);
    expect(labelOf("coverage-added", "strings/sv.json")).toBeUndefined();
  });

  test("re-applying after a file is added mints that one claim, and the coverage names it failing", () => {
    const applied = parsed<Applied>("apply-added");
    expect(applied.minted.map((each) => each.item)).toEqual(["strings/fi.json"]);
    expect(applied.vanished).toEqual([]);
    expect(parsed<Coverage>("coverage-added")).toMatchObject({ holds: 11, fails: 1, stale: 0, open: 0 });
    expect(labelOf("coverage-added", "strings/fi.json")).toBe("fails");
    expect(run.raw.get("coverage-added")).toContain("strings/fi.json");
  });

  test("a template over a list mints a claim for each item listed, with no run to list a tree", () => {
    const applied = parsed<Applied>("apply-source");
    expect(applied.expansion).toBeNull();
    expect(applied.minted.map((each) => each.item)).toEqual(["strings/en.json"]);
    expect(parsed<Coverage>("check-source")).toMatchObject({ holds: 1, fails: 0, stale: 0, open: 0 });
  });

  test("a template over a query follows another template's live items", () => {
    const items = [...LOCALES, "strings/fi.json"].sort();
    expect(parsed<Applied>("apply-reviewed").minted.map((each) => each.item)).toEqual(items);
    expect(parsed<Coverage>("coverage-reviewed")).toMatchObject({ holds: 0, fails: 0, stale: 0, open: 13 });
  });

  test("a file that returns after its claim was retired gets a claim at the same slot again", () => {
    const applied = parsed<Applied>("apply-returned");
    expect(applied.minted.map((each) => each.item)).toEqual(["strings/sv.json"]);
    expect(applied.minted[0]!.slot).toBe(parsed<Applied>("apply-removed").vanished[0]!.slot);
  });

  test("a template whose items would share one slot is refused, naming both", () => {
    expect(JSON.parse(run.raw.get("apply-collides")!)).toMatchObject({
      reason: "invalid-input",
      about: ["fixture-strings/collides", "strings/en.json", "strings/fr.json"],
    });
  });

  test("re-applying over an unchanged set mints and retires nothing", () => {
    expect(parsed<Applied>("apply-again")).toMatchObject({ minted: [], vanished: [], unchanged: 13 });
  });
});
