import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario } from "@musai/test-support";
import { expect, test } from "vitest";

interface Checked {
  readonly label: string;
  readonly claim: string;
  readonly files?: number;
  readonly reads?: readonly string[];
  readonly hint: string | null;
}

test("a claim naming what it reads stands on those paths alone: stale only when one moves, run and scripted with nothing else, and refused a read outside them", async () => {
  const run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;

  expect(parsed<Checked>("check-whole").files).toBe(26);

  expect(parsed<Checked>("check")).toMatchObject({ label: "holds", files: 2, reads: ["canon.json", "check.js"] });
  expect(parsed<{ readonly markdown: string }>("render-unnamed").markdown).toContain("[x] ✓ the canon is consistent");
  expect(parsed<{ readonly label: string; readonly reason: string }>("status-named")).toMatchObject({
    label: "open",
    reason: "stale",
  });
  expect(parsed<{ readonly label: string }>("status-checker").label).toBe("holds");
  expect(parsed<Checked>("check-restored").claim).toBe(parsed<Checked>("check").claim);

  expect(parsed<{ readonly files: readonly string[] }>("script").files).toEqual(["canon.json", "check.js"]);

  expect(run.printed.get("absent-read")!.stderr).toContain("--reads names canon.jsn");
  expect(parsed<Checked>("peek")).toMatchObject({ label: "fails", files: 1 });
  expect(parsed<Checked>("peek").hint).toContain("its output names chapters/2.txt");
});
