import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario } from "@musai/test-support";
import { expect, test } from "vitest";

interface Why {
  readonly label: string;
  readonly runs: readonly { readonly policy?: string }[];
}

test("policy: a floor requiring hermetic names its key in why", async () => {
  const run = await runScenario(dirname(fileURLToPath(import.meta.url)));

  const why = JSON.parse(run.raw.get("why")!) as Why;
  expect(why.label).toBe("holds");
  expect(why.runs.map((entry) => entry.policy?.split(":")[0])).toEqual(["floor.requires"]);
});
