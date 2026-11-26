import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario } from "@musai/test-support";
import { expect, test } from "vitest";

interface Status {
  readonly label: string;
  readonly reason: string | null;
  readonly detail?: string;
}

interface Checked {
  readonly claim: string;
}

interface Kept {
  readonly successor: string;
  readonly supersedes: readonly string[];
}

test("keeping: the fork two scopes' checks of one sentence open at its slot is closed by the author's keep", async () => {
  const run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  const parsed = <T>(id: string): T => JSON.parse(run.outputs.get(id)!) as T;

  const here = parsed<Checked>("check-here").claim;
  const elsewhere = parsed<Checked>("check-elsewhere").claim;
  const forked = parsed<Status>("status-forked");
  expect([forked.label, forked.reason]).toEqual(["open", "forked-slot"]);

  const kept = parsed<Kept>("keep");
  expect([...kept.supersedes].sort()).toEqual([here, elsewhere].sort());
  expect(parsed<Status>("status-kept").label).toBe("holds");
});
