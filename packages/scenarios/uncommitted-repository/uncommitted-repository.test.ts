import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario } from "@musai/test-support";
import { expect, test } from "vitest";

test("a repository with no commit: checked as a folder leaving its secret-shaped file out, then holding past its first commit", async () => {
  const run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;

  expect(parsed<{ readonly label: string }>("check").label).toBe("holds");
  expect(parsed<{ readonly leftOut: unknown }>("check").leftOut).toEqual([{ path: ".env", why: "secret-shaped" }]);
  expect(parsed<{ readonly leftOut?: unknown }>("check-ignoring").leftOut).toBeUndefined();
  expect(parsed<{ readonly label: string }>("status-committed").label).toBe("holds");
});
