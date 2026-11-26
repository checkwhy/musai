import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { type OperationContext, openWorkspace, runHandler } from "@musai/api-core";
import type { PerformedRunRecord, RecordId } from "@musai/records";
import { type Checkout, fixedClock, fixWorkspaceKey, makeCheckout } from "@musai/test-support";
import { afterEach, expect, onTestFinished, test } from "vitest";
import { labelledClaim } from "../src/claim.js";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { claimStatus } from "../src/ops/claim.js";
import { workspaceInit } from "../src/ops/workspace.js";

const scope = "default";
const now = fixedClock("2026-11-07T00:00:00.000Z");
const SRC_SAYS_HELLO = ["node", "-e", "process.exit(require('fs').readFileSync('src/a.txt','utf8')==='hello'?0:1)"];

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

/** The readings the run deciding `slot` cites, each with whether the workspace holds it. */
async function citedReadings(context: OperationContext, slot: string): Promise<[RecordId, boolean][]> {
  const opened = await openWorkspace(context);
  try {
    const receipt = (await labelledClaim(opened, slot, "recorded")).concluded!.runs[0]!;
    const run = opened.read(receipt) as PerformedRunRecord;
    return run.observation.reads.map(({ key }) => [
      key as RecordId,
      opened.index.recordById(key as RecordId) !== undefined,
    ]);
  } finally {
    opened.close();
  }
}

/** A workspace in a checkout whose `src/a.txt` says hello, and its context. */
async function workspace(): Promise<{ readonly dir: string; readonly context: OperationContext }> {
  const checkout = await makeCheckout("hello");
  checkouts.push(checkout);
  const context: OperationContext = {
    core: MUSAI_CORE,
    workspace: checkout.dir,
    scope,
    now,
    principalName: "operator",
  };
  await runHandler(workspaceInit, { workspace: checkout.dir }, context);
  await fixWorkspaceKey(checkout.dir);
  await mkdir(join(checkout.dir, "src"));
  await writeFile(join(checkout.dir, "src", "a.txt"), "hello");
  return { dir: checkout.dir, context };
}

test("a run that status performs again holds every reading it cites", async () => {
  const { dir, context } = await workspace();
  const checked = await runHandler(
    checkRun,
    { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["subtree:src"] },
    context,
  );
  expect(checked.label).toBe("holds");
  const first = await citedReadings(context, checked.slot);

  await writeFile(join(dir, "src", "b.txt"), "a second file under src");
  expect((await runHandler(claimStatus, { claim: checked.slot }, context)).label).toBe("holds");
  const again = await citedReadings(context, checked.slot);

  expect(again).toHaveLength(1);
  expect(again[0]![0]).not.toBe(first[0]![0]);
  expect(again).toEqual([[again[0]![0], true]]);
});

test("a read without performing reads a tree-only input again, and reads one it would fetch unmeasured", async () => {
  const { dir, context } = await workspace();
  const server = createServer((_request, response) => response.writeHead(200, { etag: '"one"' }).end("hello"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/greeting`;
  const subtree = await runHandler(
    checkRun,
    { statement: "the source says hello", command: SRC_SAYS_HELLO, input: ["subtree:src"] },
    context,
  );
  const fetched = await runHandler(
    checkRun,
    { statement: "the source says hello, as served", command: SRC_SAYS_HELLO, input: [`http:${url}`] },
    context,
  );
  expect([subtree.label, fetched.label]).toEqual(["holds", "holds"]);
  const planned = (claim: string) => runHandler(claimStatus, { claim }, { ...context, mode: "plan" });

  expect((await planned(subtree.slot)).label).toBe("holds");
  const unmeasured = await planned(fetched.slot);
  expect(unmeasured).toMatchObject({ label: "open", reason: "unmeasured" });
  expect(unmeasured.detail).toMatch(/http.*last read at .*a read that may run nothing \(plan\) does not read it again/);
  expect(unmeasured.moves).toEqual([
    {
      subject: expect.stringMatching(/\/http\(/),
      cause: "unmeasured",
      cited: expect.stringMatching(/^sha256:/),
      now: null,
    },
  ]);

  await writeFile(join(dir, "src", "b.txt"), "a second file under src");
  const moved = await planned(subtree.slot);
  expect(moved).toMatchObject({ label: "open", reason: "stale" });
  expect((await runHandler(claimStatus, { claim: fetched.slot }, context)).label).toBe("holds");
});
