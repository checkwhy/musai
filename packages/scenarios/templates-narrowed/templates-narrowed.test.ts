import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun, straceRuns } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 240_000;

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

// A narrowing rests on a trace, and strace runs on Linux alone.
describe.skipIf(!(await straceRuns()))("templates-narrowed: each item's traced inputs, adopted at once", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
  const labelOf = (id: string, item: string): string | undefined =>
    parsed<Coverage>(id).items.find((each) => each.item === item)?.label;

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("each locale claim's trace reads its own file and the source alone", () => {
    const traced = parsed<{ readonly traced: readonly { readonly outside: readonly string[] }[] }>("trace").traced;
    expect(traced.map(({ outside }) => outside)).toStrictEqual(LOCALES.map(() => []));
  });

  test("one adoption narrows every locale claim to its own inputs, so an edit to one locale file stales its claim alone", () => {
    const adopted = parsed<{ readonly claims: readonly { readonly subjects: readonly string[] }[] }>("adopt");
    expect(adopted.claims).toHaveLength(LOCALES.length);
    expect(
      parsed<{ readonly minted: readonly { readonly kind: string }[] }>("adopt").minted.map((m) => m.kind),
    ).toEqual(["adoption", "attestation"]);
    expect(parsed<Coverage>("coverage-edited")).toMatchObject({ holds: 11, fails: 0, stale: 1, open: 0 });
    expect(labelOf("coverage-edited", "strings/fr.json")).toBe("stale");
  });
});
