import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type OperationContext, openWorkspace, runHandler } from "@musai/api-core";
import { type ClaimRecord, claimTypesFrom, invarianceConditions, type PerformedRunRecord } from "@musai/records";
import { MUSAI_DIR, Store } from "@musai/store";
import { type Checkout, COMMIT_ENV, fixedClock, makeCheckout } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, describe, expect, test } from "vitest";
import { labelledClaim, measureTreeNow } from "../src/claim.js";
import { DECLARATIVE_RULE, MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { claimStatus } from "../src/ops/claim.js";
import { claimImpact, patchPaths } from "../src/ops/impact.js";
import { workspaceInit } from "../src/ops/workspace.js";

const scope = "default";
const now = fixedClock("2026-11-20T10:00:00.000Z");
const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

async function committed(dir: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  await execa("git", ["-C", dir, "add", "-A"]);
  await execa("git", ["-C", dir, "commit", "-qm", "files"], { env: COMMIT_ENV });
}

async function workspace(): Promise<{ readonly dir: string; readonly context: OperationContext }> {
  const made = await makeCheckout("hello");
  checkouts.push(made);
  await committed(made.dir, {
    ".gitignore": "build/\n",
    "proof.sh": "exit 0\n",
    "docs/guide.md": "a guide\n",
    "pkg.lock": "lock 1\n",
  });
  const context: OperationContext = {
    core: MUSAI_CORE,
    workspace: made.dir,
    checkout: made.dir,
    scope,
    now,
    via: "model",
  };
  await runHandler(workspaceInit, { workspace: made.dir }, context);
  return { dir: made.dir, context };
}

const GUIDE_THERE = ["sh", "-c", "test -f docs/guide.md"];

function check(context: OperationContext, statement: string, more: Record<string, unknown>) {
  return runHandler(checkRun, { statement, command: ["sh", "proof.sh"], ...more }, context);
}

describe("a planned change names the claims it would leave stale, running nothing", () => {
  test("names a claim whose reads cover a file and one standing on the whole folder, never one reading elsewhere", async () => {
    const { context } = await workspace();
    const reading = await check(context, "the proof passes", { reads: ["proof.sh"] });
    const whole = await check(context, "the folder's proof passes", {});
    await check(context, "the guide is there", { command: GUIDE_THERE, reads: ["docs"] });

    const impact = await runHandler(claimImpact, { changes: ["proof.sh"] }, context);

    expect(impact.breaks.map(({ short, now, because }) => [short, now, because.map((cause) => cause.via)])).toEqual(
      [
        [reading.short, "holds", ["tree"]],
        [whole.short, "holds", ["tree"]],
      ].sort(([a], [b]) => ((a as string) < (b as string) ? -1 : 1)),
    );
    expect(impact.breaks.find(({ short }) => short === whole.short)?.because[0]).toMatchObject({ reads: "whole" });
    expect(impact.untouched).toBe(1);
  }, 120_000);

  test("a directory reaches every claim reading a path inside it", async () => {
    const { context } = await workspace();
    const guide = await check(context, "the guide is there", { command: GUIDE_THERE, reads: ["docs/guide.md"] });
    await check(context, "the proof passes", { reads: ["proof.sh"] });

    const impact = await runHandler(claimImpact, { changes: ["docs"] }, context);

    expect(impact.breaks.map(({ short }) => short)).toEqual([guide.short]);
  }, 120_000);

  test("a file git ignores moves no measured tree", async () => {
    const { context } = await workspace();
    await check(context, "the folder's proof passes", {});

    const impact = await runHandler(claimImpact, { changes: ["build/out.js"] }, context);

    expect(impact).toMatchObject({ breaks: [], untouched: 1 });
  }, 120_000);

  test("an input the receipt read is reached by its path and by its own spelling", async () => {
    const { context } = await workspace();
    const locked = await check(context, "the proof passes on the lock", {
      reads: ["proof.sh"],
      input: ["lockfile:pkg.lock"],
    });

    const byPath = await runHandler(claimImpact, { changes: ["pkg.lock"] }, context);
    const bySpelling = await runHandler(claimImpact, { changes: ["lockfile:pkg.lock"] }, context);

    for (const impact of [byPath, bySpelling]) {
      expect(impact.breaks).toHaveLength(1);
      expect(impact.breaks[0]).toMatchObject({ short: locked.short });
      expect(impact.breaks[0]!.because.some((cause) => cause.via === "input")).toBe(true);
    }
  }, 120_000);

  test("a patch touches every file its headers name", async () => {
    const { dir, context } = await workspace();
    const reading = await check(context, "the proof passes", { reads: ["proof.sh"] });
    await writeFile(
      join(dir, "change.patch"),
      "diff --git a/proof.sh b/proof.sh\n--- a/proof.sh\n+++ b/proof.sh\n@@ -1 +1 @@\n-exit 0\n+exit 1\n",
    );

    const impact = await runHandler(claimImpact, { patch: "change.patch" }, context);

    expect(impact.changes).toEqual(["proof.sh"]);
    expect(impact.breaks.map(({ short }) => short)).toEqual([reading.short]);
  }, 120_000);

  test("a claim already stale is named with how it reads now", async () => {
    const { dir, context } = await workspace();
    const reading = await check(context, "the proof passes", { reads: ["proof.sh"] });
    await writeFile(join(dir, "proof.sh"), "true\n");

    const impact = await runHandler(claimImpact, { changes: ["proof.sh"] }, context);

    expect(impact.breaks).toEqual([
      expect.objectContaining({ short: reading.short, now: expect.stringMatching(/^open \(stale/) }),
    ]);
  }, 120_000);

  test("says apart the claims the change would break from those already not holding", async () => {
    const { dir, context } = await workspace();
    const holding = await check(context, "the proof passes", { reads: ["proof.sh"] });
    const broken = await check(context, "the guide is there", { command: GUIDE_THERE, reads: ["docs"] });
    await writeFile(join(dir, "docs/guide.md"), "a guide, edited\n");

    const impact = await runHandler(claimImpact, { changes: ["proof.sh", "docs"] }, context);
    const text = claimImpact.renderText(impact);

    expect(text).toMatch(
      new RegExp(
        `^1 claim holding now would go stale after this change:\n- "the proof passes" · holds now · musai status ${holding.short}`,
      ),
    );
    expect(text).toContain(
      `1 claim the change also reaches already does not hold:\n- "the guide is there" · open (stale`,
    );
    expect(text).toContain(`musai status ${broken.short}`);
  }, 120_000);

  test("a claim defended by one the change reaches follows it", async () => {
    const { dir, context } = await workspace();
    const defended = await check(context, "the guide is there", { command: GUIDE_THERE, reads: ["docs"] });
    const before = await openWorkspace(context);
    const receipt = (await labelledClaim(before, defended.slot, "recorded")).concluded!.runs[0]!;
    before.close();
    await writeFile(join(dir, "docs/guide.md"), "a guide, edited\n");
    const defence = await check(context, "the proof still passes", { reads: ["proof.sh"] });
    const opened = await openWorkspace(context);
    const held = opened.index.claimAtSlot(defence.slot)!;
    const run = opened.read(receipt) as PerformedRunRecord;
    const position = run.recipe.substrates.findIndex((declared) => declared.uri === "musai:tree");
    const move = {
      from: run.observation.resolved[position]!.digest!.gitTree!,
      to: (await measureTreeNow(opened, run.recipe.substrates[position]!))!,
    };
    const declaration = opened.claimTypes.get(held.type)!;
    opened.close();
    const record = held.record as ClaimRecord;
    await new Store({
      ctx: { gitDir: join(dir, MUSAI_DIR) },
      scope,
      now,
      claimTypes: claimTypesFrom([declaration]),
    }).putMany([
      {
        kind: "claim",
        value: {
          ...record,
          supersedes: [held.id],
          conditions: {
            ...record.conditions,
            ...invarianceConditions({ rule: DECLARATIVE_RULE, defends: receipt, covers: { moves: [move] } }),
          },
        },
      },
    ]);
    await runHandler(claimStatus, { claim: defence.slot }, context);
    const plan = { ...context, mode: "plan" as const };
    expect((await runHandler(claimStatus, { claim: defended.slot }, plan)).label).toBe("holds");

    const impact = await runHandler(claimImpact, { changes: ["proof.sh"] }, context);

    expect(impact.breaks.find(({ short }) => short === defended.short)?.because).toEqual([
      { via: "defence", claim: defence.short },
    ]);
  }, 120_000);

  test("refuses a path outside the repository and an input it cannot spell", async () => {
    const { context } = await workspace();

    await expect(runHandler(claimImpact, { changes: ["../elsewhere.txt"] }, context)).rejects.toMatchObject({
      reason: "invalid-input",
    });
    await expect(runHandler(claimImpact, { changes: ["image:no-tag"] }, context)).rejects.toMatchObject({
      reason: "invalid-input",
    });
    await expect(runHandler(claimImpact, {}, context)).rejects.toMatchObject({ reason: "invalid-input" });
  }, 120_000);
});

describe("a patch's files", () => {
  test("are read from both sides of each header, a new or deleted file from its one side", () => {
    const patch = [
      "--- a/src/old.ts",
      "+++ b/src/new.ts",
      "--- /dev/null",
      "+++ b/added.md\t2026-11-20 10:00:00",
      "--- a/gone.txt",
      "+++ /dev/null",
    ].join("\n");

    expect(patchPaths(patch)).toEqual(["added.md", "gone.txt", "src/new.ts", "src/old.ts"]);
  });
});
