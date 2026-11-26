import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type OperationContext, openWorkspace, runHandler, type Workspace } from "@musai/api-core";
import {
  type ClaimRecord,
  claimTypesFrom,
  invarianceConditions,
  type PerformedRunRecord,
  type RecordId,
  TREE_SUBJECT,
} from "@musai/records";
import { MUSAI_DIR, Store } from "@musai/store";
import { type Checkout, fixedClock, fixWorkspaceKey, makeCheckout } from "@musai/test-support";
import { afterEach, expect, test } from "vitest";
import { labelledClaim, measureTreeNow } from "../src/claim.js";
import { DECLARATIVE_RULE, MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { claimStatus } from "../src/ops/claim.js";
import { claimWhy } from "../src/ops/why.js";
import { workspaceInit } from "../src/ops/workspace.js";

const scope = "default";
const now = fixedClock("2026-11-06T00:00:00.000Z");
const TRACKED_IS_HELLO = ["node", "-e", "process.exit(require('fs').readFileSync('tracked.txt','utf8')==='hello'?0:1)"];
const TRACKED_STILL_HELLO = [
  "node",
  "-e",
  "process.exit(require('fs').readFileSync('tracked.txt','utf8').startsWith('hello')?0:1)",
];

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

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
  return { dir: checkout.dir, context };
}

/** The tree `receipt` recorded, and the tree as the kernel measures it now. */
async function treeMove(opened: Workspace, receipt: RecordId): Promise<{ from: string; to: string }> {
  const run = opened.read(receipt) as PerformedRunRecord;
  const position = run.recipe.substrates.findIndex((declared) => declared.uri === "musai:tree");
  const measured = await measureTreeNow(opened, run.recipe.substrates[position]!);
  return { from: run.observation.resolved[position]!.digest!.gitTree!, to: measured! };
}

/** The claim checked as `statement`, succeeded by one defending `receipt` against the tree's move
 * from what it recorded to what it measures now. */
async function defending(dir: string, context: OperationContext, statement: string, receipt: RecordId) {
  const checked = await runHandler(checkRun, { statement, command: TRACKED_STILL_HELLO }, context);
  const opened = await openWorkspace(context);
  const held = opened.index.claimAtSlot(checked.slot)!;
  const declaration = opened.claimTypes.get(held.type)!;
  const move = await treeMove(opened, receipt);
  opened.close();
  const record = held.record as ClaimRecord;
  const claim: ClaimRecord = {
    ...record,
    supersedes: [held.id],
    conditions: {
      ...record.conditions,
      ...invarianceConditions({
        rule: DECLARATIVE_RULE,
        defends: receipt,
        covers: { moves: [move] },
      }),
    },
  };
  const store = new Store({
    ctx: { gitDir: join(dir, MUSAI_DIR) },
    scope,
    now,
    claimTypes: claimTypesFrom([declaration]),
  });
  await store.putMany([{ kind: "claim", value: claim }]);
  return checked.slot;
}

test("a holding invariance claim over the tree leaves a recorded read holding, defended, where it would read stale", async () => {
  const { dir, context } = await workspace();
  const checked = await runHandler(
    checkRun,
    { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
    context,
  );
  const before = await openWorkspace(context);
  const receipt = (await labelledClaim(before, checked.slot, "recorded")).concluded!.runs[0]!;
  before.close();

  await writeFile(join(dir, "untracked-notes.md"), "a note the check never reads\n");
  const undefended = await openWorkspace(context);
  const stale = await labelledClaim(undefended, checked.slot, "recorded");
  undefended.close();
  expect(stale.status).toMatchObject({ label: "open", reason: "stale" });
  expect(stale.defendedBy).toBeUndefined();

  const defence = await defending(dir, context, "the tracked file still says hello", receipt);
  expect((await runHandler(claimStatus, { claim: defence }, context)).label).toBe("holds");
  const reread = await openWorkspace(context);
  const defended = await labelledClaim(reread, checked.slot, "recorded");
  const defenceId = reread.index.claimAtSlot(defence)!.id;
  reread.close();
  expect(defended.status.label).toBe("holds");
  expect(defended.defendedBy).toEqual([defenceId]);
  expect(defended.detail).toMatch(/^holds, defended: what moved under its receipts is covered by /);
});

test("a read without performing names each move as a field: the tree's two digests, and the defence covering it", async () => {
  const { dir, context } = await workspace();
  const checked = await runHandler(
    checkRun,
    { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
    context,
  );
  const before = await openWorkspace(context);
  const receipt = (await labelledClaim(before, checked.slot, "recorded")).concluded!.runs[0]!;
  before.close();
  await writeFile(join(dir, "untracked-notes.md"), "a note the check never reads\n");
  const plan = { ...context, mode: "plan" as const };

  const stale = await runHandler(claimStatus, { claim: checked.slot }, plan);
  const opened = await openWorkspace(context);
  const move = await treeMove(opened, receipt);
  opened.close();
  const tree = { subject: TREE_SUBJECT, cause: "moved", cited: move.from, now: move.to };
  expect(stale).toMatchObject({ label: "open", reason: "stale", moves: [tree] });

  const defence = await defending(dir, context, "the tracked file still says hello", receipt);
  await runHandler(claimStatus, { claim: defence }, context);
  const reread = await openWorkspace(context);
  const defenceId = reread.index.claimAtSlot(defence)!.id;
  reread.close();
  const defended = await runHandler(claimStatus, { claim: checked.slot }, plan);
  expect(defended).toMatchObject({ label: "holds", moves: [{ ...tree, defendedBy: [defenceId] }] });
  expect((await runHandler(claimWhy, { claim: checked.slot }, plan)).moves).toEqual(defended.moves);
});

test("claims labelled at once read the same defence as each labelled alone", async () => {
  const { dir, context } = await workspace();
  const checked = await runHandler(
    checkRun,
    { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
    context,
  );
  const before = await openWorkspace(context);
  const receipt = (await labelledClaim(before, checked.slot, "recorded")).concluded!.runs[0]!;
  before.close();
  await writeFile(join(dir, "untracked-notes.md"), "a note the check never reads\n");
  const defence = await defending(dir, context, "the tracked file still says hello", receipt);
  await runHandler(claimStatus, { claim: defence }, context);

  const reread = await openWorkspace(context);
  const together = await Promise.all([
    labelledClaim(reread, checked.slot, "recorded"),
    labelledClaim(reread, checked.slot, "recorded"),
  ]);
  reread.close();
  expect(together.map(({ status, defendedBy }) => [status.label, defendedBy?.length])).toEqual([
    ["holds", 1],
    ["holds", 1],
  ]);
});

test("a defence covers the one move it names, so a second move of the tree reads stale again", async () => {
  const { dir, context } = await workspace();
  const checked = await runHandler(
    checkRun,
    { statement: "the tracked file says hello", command: TRACKED_IS_HELLO },
    context,
  );
  const before = await openWorkspace(context);
  const receipt = (await labelledClaim(before, checked.slot, "recorded")).concluded!.runs[0]!;
  before.close();
  await writeFile(join(dir, "untracked-notes.md"), "a note the check never reads\n");
  const defence = await defending(dir, context, "the tracked file still says hello", receipt);
  await runHandler(claimStatus, { claim: defence }, context);

  await writeFile(join(dir, "untracked-notes.md"), "the note, rewritten\n");
  const reread = await openWorkspace(context);
  const moved = await labelledClaim(reread, checked.slot, "recorded");
  reread.close();
  expect(moved.status).toMatchObject({ label: "open", reason: "stale" });
  expect(moved.defendedBy).toBeUndefined();
});
