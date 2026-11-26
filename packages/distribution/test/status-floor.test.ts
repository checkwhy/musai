import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { MUSAI_DIR } from "@musai/store";
import { type Checkout, fixedClock, fixWorkspaceKey, makeCheckout, writeTrustFile } from "@musai/test-support";
import { afterEach, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { claimStatus } from "../src/ops/claim.js";
import { workspaceInit } from "../src/ops/workspace.js";

const now = fixedClock("2026-11-07T00:00:00.000Z");
const TRACKED_IS_HELLO = ["node", "-e", "process.exit(require('fs').readFileSync('tracked.txt','utf8')==='hello'?0:1)"];
const MAIN_REQUIRES_HERMETIC = JSON.stringify({ "floor.refs": { "refs/heads/main": { requires: "hermetic" } } });

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

/** A workspace whose trust branch holds `policy`, and one claim checked in it. */
async function checked(policy: string): Promise<{ readonly context: OperationContext; readonly slot: string }> {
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
  await fixWorkspaceKey(checkout.dir);
  await writeTrustFile({ gitDir: join(checkout.dir, MUSAI_DIR) }, "policy.json", policy);
  const { slot } = await runHandler(
    checkRun,
    { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
    context,
  );
  return { context, slot };
}

test("a status asked for no ref carries no floor verdict", async () => {
  const { context, slot } = await checked(MAIN_REQUIRES_HERMETIC);
  const status = await runHandler(claimStatus, { claim: slot }, context);
  expect(status.label).toBe("holds");
  expect(status.floor).toBeUndefined();
});

test("a status asked for a ref whose floor requires a hermetic receipt refuses the run that decided it, read below hermetic", async () => {
  const { context, slot } = await checked(MAIN_REQUIRES_HERMETIC);
  const status = await runHandler(claimStatus, { claim: slot, ref: "refs/heads/main" }, context);
  expect(status.label).toBe("holds");
  expect(status.floor).toMatchObject({ ok: false, key: "floor.refs" });
  expect(status.floor?.ok === false && status.floor.reason).toMatch(
    /the floor at refs\/heads\/main, as floor\.refs\["refs\/heads\/main"\] sets it, counts only hermetic/,
  );
});

test("a status asked for a ref no floor entry matches admits the run that decided it", async () => {
  const { context, slot } = await checked(MAIN_REQUIRES_HERMETIC);
  const status = await runHandler(claimStatus, { claim: slot, ref: "refs/heads/topic" }, context);
  expect(status.floor).toEqual({ ok: true });
});
