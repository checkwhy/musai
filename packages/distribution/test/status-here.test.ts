import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { type Checkout, fixedClock, makeCheckout } from "@musai/test-support";
import { afterEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { claimStatus } from "../src/ops/claim.js";
import { workspaceInit } from "../src/ops/workspace.js";

const now = fixedClock("2026-10-01T00:00:00.000Z");
const SAYS = (file: string, word: string): string[] => [
  "node",
  "-e",
  `process.exit(require('fs').readFileSync(${JSON.stringify(file)},'utf8')===${JSON.stringify(word)}?0:1)`,
];

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

async function repository(): Promise<{ dir: string; context: OperationContext }> {
  const checkout = await makeCheckout("hello");
  checkouts.push(checkout);
  const context: OperationContext = {
    core: MUSAI_CORE,
    workspace: checkout.dir,
    scope: "default",
    now,
    principalName: "operator",
  };
  await runHandler(workspaceInit, { workspace: checkout.dir }, context);
  return { dir: checkout.dir, context };
}

describe("status over every claim here", () => {
  test("answers each check claim here, re-running only what moved, and holds only where each does", async () => {
    const { dir, context } = await repository();
    await writeFile(join(dir, "other.txt"), "hi");
    const tracked = { statement: "tracked says hello", command: SAYS("tracked.txt", "hello"), reads: ["tracked.txt"] };
    const other = { statement: "other says hi", command: SAYS("other.txt", "hi"), reads: ["other.txt"] };
    await runHandler(checkRun, tracked, context);
    await runHandler(checkRun, other, context);

    const before = await runHandler(claimStatus, {}, context);
    await writeFile(join(dir, "tracked.txt"), "goodbye");
    const after = await runHandler(claimStatus, {}, context);

    expect(before.label).toBe("holds");
    expect(before.members?.map(({ target, label }) => [target, label]).sort()).toEqual([
      ["other says hi", "holds"],
      ["tracked says hello", "holds"],
    ]);
    expect(after.label).toBe("fails");
    expect(after.members?.map(({ target, label, reran }) => [target, label, reran ?? false]).sort()).toEqual([
      ["other says hi", "holds", false],
      ["tracked says hello", "fails", true],
    ]);
  }, 120_000);

  test("holds with nothing to answer for where no claim was checked here", async () => {
    const { context } = await repository();

    const status = await runHandler(claimStatus, {}, context);

    expect(status).toMatchObject({ label: "holds", here: true, members: [] });
  }, 120_000);
});
