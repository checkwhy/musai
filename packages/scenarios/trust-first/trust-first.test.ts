import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario } from "@musai/test-support";
import { expect, test } from "vitest";

test("trust-first: a model in a fresh folder checks, builds and installs its own pack, and has a claim judged by its rule, with no init and no key named", async () => {
  const run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  const judged = JSON.parse(run.raw.get("judged")!) as { readonly label: string };

  expect(judged.label).toBe("holds");
});
