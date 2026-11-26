import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { sentenceBindingLine, sentenceDigest } from "@musai/records";
import { MUSAI_DIR, Store } from "@musai/store";
import { type Checkout, fixedClock, makeCheckout } from "@musai/test-support";
import { afterEach, describe, expect, onTestFinished, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { renderMarkdown } from "../src/ops/render.js";
import { claimWhy } from "../src/ops/why.js";
import { workspaceInit } from "../src/ops/workspace.js";

const scope = "default";
const now = fixedClock("2026-10-01T00:00:00.000Z");
const TRACKED_IS_HELLO = ["node", "-e", "process.exit(require('fs').readFileSync('tracked.txt','utf8')==='hello'?0:1)"];

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

async function checkedRepository(
  statement: string,
): Promise<{ dir: string; context: OperationContext; claim: string }> {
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
  const checked = await runHandler(checkRun, { statement, command: TRACKED_IS_HELLO }, context);
  return { dir: checkout.dir, context, claim: checked.claim };
}

/** A receipts section citing `claim` under `label`, bound to `sentence`. */
function boundReceipts(label: string, claim: string, sentence: string): string {
  return `\n## Receipts\n\n[^${label}]: ${claim}\n${sentenceBindingLine(label, sentenceDigest(sentence))}\n`;
}

async function runCount(workspace: string): Promise<number> {
  return (await new Store({ ctx: { gitDir: join(workspace, MUSAI_DIR) }, scope, now }).list("run")).length;
}

describe("why over a name holding a #", () => {
  test("why reads a name holding a # as a claim, so a check's sentence holding a # names it", async () => {
    const { context } = await checkedRepository("Fixes #42 on 6.4.1");

    const why = await runHandler(claimWhy, { claim: "Fixes #42 on 6.4.1" }, context);

    expect(why).toMatchObject({ label: "holds", statement: "Fixes #42 on 6.4.1" });
    expect(why).not.toHaveProperty("footnote");
  }, 120_000);
});

describe("render: what the receipts say, marked, never performed", () => {
  test("render marks a moved tree's claim stale without running it", async () => {
    const { dir, context } = await checkedRepository("the tracked file says hello");
    const before = await runHandler(renderMarkdown, {}, context);
    const runs = await runCount(dir);

    await writeFile(join(dir, "tracked.txt"), "goodbye");
    const after = await runHandler(renderMarkdown, {}, context);

    expect(before.markdown).toMatch(
      /^- \[x\] ✓ the tracked file says hello · `node -e '.+'` — `musai why [0-9a-f]{12}`$/,
    );
    expect(after.markdown).toMatch(
      /^- \[ \] ◌ the tracked file says hello \(stale\) · `node -e '.+'` — `musai why [0-9a-f]{12}`$/,
    );
    expect(await runCount(dir)).toBe(runs);
  }, 120_000);

  test("the checklist names each claim's sentence, label and short id, line for line", async () => {
    const { dir, context } = await checkedRepository("the tracked file says hello");
    await writeFile(join(dir, "tracked.txt"), "goodbye");
    await runHandler(checkRun, { statement: "the tracked file is never empty", command: ["true"] }, context);

    const rendered = await runHandler(renderMarkdown, {}, context);

    const lines = rendered.markdown.split("\n");
    expect(rendered.claims).toHaveLength(lines.length);
    for (const [index, claim] of (rendered.claims ?? []).entries()) {
      expect(lines[index]).toContain(claim.statement);
      expect(lines[index]).toContain(`\`musai why ${claim.short}\``);
      expect(lines[index]).toContain(
        claim.label === "open" ? `(${claim.reason})` : claim.label === "holds" ? "✓" : "✗",
      );
    }
    expect(rendered.claims?.map(({ label, reason }) => `${label} ${reason}`).sort()).toEqual([
      "holds null",
      "open stale",
    ]);
  }, 120_000);

  test("a sentence carrying a line break or markup renders as text", async () => {
    const { context } = await checkedRepository("two\nlines, **bold** and <b>");

    const rendered = await runHandler(renderMarkdown, {}, context);

    expect(rendered.markdown.split("\n")).toHaveLength(1);
    expect(rendered.markdown).toContain("two\\u000alines, \\*\\*bold\\*\\* and \\<b\\>");
  }, 120_000);

  test("a checklist line shows beside a check's verdict the command its deciding run ran", async () => {
    const { context } = await checkedRepository("the tracked file says hello");
    await runHandler(checkRun, { statement: "tests pass", command: ["true"] }, context);

    const rendered = await runHandler(renderMarkdown, {}, context);

    expect(rendered.markdown).toContain("✓ tests pass · `true` — `musai why ");
  }, 120_000);

  test("a command carrying backticks or markup renders inside one code span, as written", async () => {
    const { context } = await checkedRepository("the tracked file says hello");
    const command = ["node", "-e", "console.log('`**not bold**` <b>')"];
    await runHandler(checkRun, { statement: "it prints", command }, context);

    const rendered = await runHandler(renderMarkdown, {}, context);

    expect(rendered.markdown).toContain("✓ it prints · ``node -e 'console.log('\\''`**not bold**` <b>'\\'')'`` — ");
  }, 120_000);

  test("a markdown file's footnote resolving to a checked claim is marked, and the rest is left as written", async () => {
    const { context, claim } = await checkedRepository("the tracked file says hello");
    const label = claim.slice("sha256:".length, "sha256:".length + 12);
    // Outside the checked tree, which a new file inside would move.
    const notes = await mkdtemp(join(tmpdir(), "musai-render-notes-"));
    onTestFinished(() => rm(notes, { recursive: true, force: true }));
    const file = join(notes, "NOTES.md");
    const body = `The tracked file says hello.[^${label}] Nothing else is claimed.[^ffffffffffff]\n`;
    const receipts = boundReceipts(label, claim, "The tracked file says hello. Nothing else is claimed.");
    await writeFile(file, body + receipts);

    const rendered = await runHandler(renderMarkdown, { file }, context);

    expect(rendered.markdown).toBe(
      `The tracked file says hello.✓[^${label}] Nothing else is claimed.[^ffffffffffff]\n${receipts}`,
    );
    expect(rendered.claims).toBeUndefined();
  }, 120_000);

  test("a footnote is marked wherever the grammar reads it, even after an unclosed bracket", async () => {
    const { context, claim } = await checkedRepository("the tracked file says hello");
    const label = claim.slice("sha256:".length, "sha256:".length + 12);
    const notes = await mkdtemp(join(tmpdir(), "musai-render-notes-"));
    onTestFinished(() => rm(notes, { recursive: true, force: true }));
    const file = join(notes, "NOTES.md");
    const receipts = boundReceipts(label, claim, "A stray [^ opens here; the tracked file says hello.");
    await writeFile(file, `A stray [^ opens here; the tracked file says hello.[^${label}]\n${receipts}`);

    const rendered = await runHandler(renderMarkdown, { file }, context);

    expect(rendered.markdown).toBe(`A stray [^ opens here; the tracked file says hello.✓[^${label}]\n${receipts}`);
  }, 120_000);

  test("a footnote whose sentence was rewritten, or that no line binds, carries the unchecked mark in place of its claim's", async () => {
    const { context, claim } = await checkedRepository("the tracked file says hello");
    const label = claim.slice("sha256:".length, "sha256:".length + 12);
    const notes = await mkdtemp(join(tmpdir(), "musai-render-notes-"));
    onTestFinished(() => rm(notes, { recursive: true, force: true }));
    const rewritten = join(notes, "REWRITTEN.md");
    const unbound = join(notes, "UNBOUND.md");
    const rewrittenReceipts = boundReceipts(label, claim, "The tracked file says hello.");
    const unboundReceipts = `\n## Receipts\n\n[^${label}]: ${claim}\n`;
    await writeFile(rewritten, `The tracked file says goodbye.[^${label}]\n${rewrittenReceipts}`);
    await writeFile(unbound, `The tracked file says hello.[^${label}]\n${unboundReceipts}`);

    const marked = [
      await runHandler(renderMarkdown, { file: rewritten }, context),
      await runHandler(renderMarkdown, { file: unbound }, context),
    ];

    expect(marked.map((rendered) => rendered.markdown)).toEqual([
      `The tracked file says goodbye.◇[^${label}]\n${rewrittenReceipts}`,
      `The tracked file says hello.◇[^${label}]\n${unboundReceipts}`,
    ]);
  }, 120_000);
});
