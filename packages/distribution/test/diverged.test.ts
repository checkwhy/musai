import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { type Checkout, cloneCheckout, fixedClock, makeCheckout } from "@musai/test-support";
import { afterEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { claimStatus } from "../src/ops/claim.js";
import { workspaceInit } from "../src/ops/workspace.js";

/** Exits 0 while `tracked.txt` holds what the checkout committed. */
const TRACKED_IS_HELLO = ["node", "-e", "process.exit(require('fs').readFileSync('tracked.txt','utf8')==='hello'?0:1)"];
const STATEMENT = "tracked says hello";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

async function sharedWorkspace(): Promise<OperationContext> {
  const home = await mkdtemp(join(tmpdir(), "musai-diverged-"));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const context = { core: MUSAI_CORE, workspace: home, scope: "default", now: fixedClock("2026-11-20T00:00:00.000Z") };
  await runHandler(workspaceInit, {}, context);
  return context;
}

async function checkout(made: Promise<Checkout>): Promise<Checkout> {
  const held = await made;
  cleanups.push(() => held.cleanup());
  return held;
}

function inSession(context: OperationContext, at: Checkout, id: string): OperationContext {
  return { ...context, checkout: at.dir, session: { harness: "claude-code", id } };
}

describe("two sessions checking one claim from two trees of one repository", () => {
  test("each tree's status keeps its own verdict and lists the other session's over other bytes", async () => {
    const context = await sharedWorkspace();
    const ours = await checkout(makeCheckout());
    const theirs = await checkout(cloneCheckout(ours));
    await runHandler(
      checkRun,
      { statement: STATEMENT, command: TRACKED_IS_HELLO, reads: ["tracked.txt"] },
      inSession(context, ours, "one"),
    );
    await writeFile(join(theirs.dir, "tracked.txt"), "goodbye");

    const there = await runHandler(claimStatus, { claim: STATEMENT }, inSession(context, theirs, "two"));
    const here = await runHandler(claimStatus, { claim: STATEMENT }, inSession(context, ours, "one"));

    expect(there.label).toBe("fails");
    expect(there.diverged?.map(({ session, label }) => ({ session, label }))).toEqual([
      { session: "claude-code:one", label: "holds" },
    ]);
    expect(here.label).toBe("holds");
    expect(here.reran).toBeUndefined();
    expect(here.diverged).toEqual([
      expect.objectContaining({ session: "claude-code:two", label: "fails", exitCode: 1, clean: false }),
    ]);
    expect(claimStatus.renderText(here)).toContain(
      "another tree: claude-code:two ran this check over other bytes of what it reads",
    );
  }, 120_000);

  test("a session's own receipts over bytes its tree has left are never listed", async () => {
    const context = await sharedWorkspace();
    const ours = await checkout(makeCheckout());
    const one = inSession(context, ours, "one");
    await runHandler(checkRun, { statement: STATEMENT, command: TRACKED_IS_HELLO, reads: ["tracked.txt"] }, one);
    await writeFile(join(ours.dir, "tracked.txt"), "goodbye");

    const moved = await runHandler(claimStatus, { claim: STATEMENT }, one);

    expect(moved.label).toBe("fails");
    expect(moved.diverged).toBeUndefined();
  }, 120_000);

  test("another session over the same bytes reuses the receipt and lists nothing", async () => {
    const context = await sharedWorkspace();
    const ours = await checkout(makeCheckout());
    const theirs = await checkout(cloneCheckout(ours));
    await runHandler(
      checkRun,
      { statement: STATEMENT, command: TRACKED_IS_HELLO, reads: ["tracked.txt"] },
      inSession(context, ours, "one"),
    );

    const there = await runHandler(claimStatus, { claim: STATEMENT }, inSession(context, theirs, "two"));

    expect(there.label).toBe("holds");
    expect(there.diverged).toBeUndefined();
  }, 120_000);
});
