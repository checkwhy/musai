import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario } from "@musai/test-support";
import { expect, test } from "vitest";

interface Checked {
  readonly label: string;
  readonly claim: string;
}

test("a folder that becomes a repository: its claim still holds on the same tree after the first commit", async () => {
  const run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;

  expect(parsed<{ readonly label: string }>("status-committed").label).toBe("holds");
  const why = run.raw.get("why-committed")!;
  expect(why).toContain(parsed<{ readonly tree: string }>("first-commit").tree.slice(0, 12));
  expect(parsed<Checked>("check-in-repository").claim).not.toBe(parsed<Checked>("check").claim);
  expect(parsed<{ readonly label: string }>("status-moved").label).toBe("fails");
});
