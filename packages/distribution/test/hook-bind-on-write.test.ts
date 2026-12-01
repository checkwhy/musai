import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { type Checkout, COMMIT_ENV, fixedClock, makeCheckout } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { hookPostTool, hookSessionStart } from "../src/ops/hook.js";
import { workspaceInit } from "../src/ops/workspace.js";

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

async function git(dir: string, ...args: string[]): Promise<string> {
  return (await execa("git", ["-C", dir, ...args], { env: COMMIT_ENV })).stdout.trim();
}

/** A repository on `dev` holding a merged branch `fix-a` and an unmerged `fix-b`. */
async function repository(): Promise<{ dir: string; merged: string; context: OperationContext }> {
  const made = await makeCheckout();
  checkouts.push(made);
  const { dir } = made;
  await git(dir, "checkout", "-qb", "dev");
  await git(dir, "checkout", "-qb", "fix-a");
  await git(dir, "commit", "-q", "--allow-empty", "-m", "fix a");
  const merged = (await git(dir, "rev-parse", "HEAD")).slice(0, 10);
  await git(dir, "checkout", "-q", "dev");
  await git(dir, "merge", "-q", "--no-ff", "fix-a", "-m", "merge fix a");
  await git(dir, "checkout", "-qb", "fix-b");
  await git(dir, "commit", "-q", "--allow-empty", "-m", "fix b");
  await git(dir, "checkout", "-q", "dev");
  const context: OperationContext = {
    core: MUSAI_CORE,
    workspace: dir,
    checkout: dir,
    scope: "default",
    now: fixedClock("2026-10-05T11:00:00.000Z"),
    via: "model",
  };
  await runHandler(workspaceInit, { workspace: dir }, context);
  return { dir, merged, context };
}

async function written(dir: string, path: string, text: string, context: OperationContext) {
  await mkdir(join(dir, path, ".."), { recursive: true });
  await writeFile(join(dir, path), text);
  const hook = { tool_name: "Write", tool_input: { file_path: join(dir, path) }, cwd: dir, session_id: "s" };
  return (await runHandler(hookPostTool, { hook }, context)).hookSpecificOutput?.additionalContext ?? "";
}

describe("a durable text is bound to the checks behind its sentences when an agent writes it", () => {
  test("footnotes each sentence naming what it speaks of, and names those naming nothing", async () => {
    const { dir, merged, context } = await repository();

    const said = await written(
      dir,
      "memory/handoff.md",
      `# Handoff\n\nThe parser fix is on dev at ${merged}.\n\nBranch fix-b is not merged into dev yet.\n\nMerged into dev.\n`,
      context,
    );
    const text = await readFile(join(dir, "memory/handoff.md"), "utf8");

    expect(said).toContain("musai footnoted 2 sentences of memory/handoff.md");
    expect(said).toContain('- "Merged into dev."');
    expect(text).toMatch(/on dev at [0-9a-f]+\.\[\^[0-9a-f]+\]/);
    expect(text).toMatch(/not merged into dev yet\.\[\^[0-9a-f]+\]/);
    expect(text).toContain("## Receipts");
  }, 120_000);

  test("says at once which sentence of a durable text does not hold as written", async () => {
    const { dir, context } = await repository();

    const said = await written(dir, "CLAUDE.md", "Branch fix-a is not merged into dev.\n", context);

    expect(said).toContain('A sentence of CLAUDE.md does not hold as written:\n- fails · "Branch fix-a is not merged');
    expect(await readFile(join(dir, "CLAUDE.md"), "utf8")).not.toContain("[^");
  }, 120_000);

  test("binds no text outside the durable paths", async () => {
    const { dir, context } = await repository();

    expect(await written(dir, "docs/notes.md", "Branch fix-b is not merged into dev.\n", context)).toBe("");
  }, 120_000);

  test("a later session is told of a bound line that fails now, and not of one still true after the ref moved", async () => {
    const { dir, merged, context } = await repository();
    await written(
      dir,
      "memory/handoff.md",
      `The parser fix is on dev at ${merged}.\n\nBranch fix-b is not merged into dev yet.\n`,
      context,
    );
    await git(dir, "merge", "-q", "--no-ff", "fix-b", "-m", "merge fix b");

    const started = await runHandler(hookSessionStart, { hook: { cwd: dir } }, context);
    const told = started.hookSpecificOutput?.additionalContext ?? "";

    expect(told).toContain('- fails · memory/handoff.md:3 "Branch fix-b is not merged into dev yet."');
    expect(told).not.toContain("parser fix");
  }, 120_000);
});
