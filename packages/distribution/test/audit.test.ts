import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { parseReceiptsSection } from "@musai/records";
import { type Checkout, fixedClock, makeCheckout } from "@musai/test-support";
import { afterEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { draftAudit } from "../src/ops/audit.js";
import { checkRun } from "../src/ops/check.js";
import { claimCite } from "../src/ops/cite.js";
import { claimStatus } from "../src/ops/claim.js";
import { claimDrop } from "../src/ops/drop.js";
import { workspaceInit } from "../src/ops/workspace.js";

const now = fixedClock("2026-11-20T00:00:00.000Z");
const ADD = "function add(a, b) {\n  return a + b;\n}\n";
const CHECKED = "the tracked file says hello";
const CITED = "add returns the sum of its two arguments";

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

/** A folder holding one checked and one cited claim. */
async function claimedFolder(): Promise<{ dir: string; context: OperationContext; checked: string; cited: string }> {
  const checkout = await makeCheckout("hello");
  checkouts.push(checkout);
  await writeFile(join(checkout.dir, "lib.js"), ADD);
  const context: OperationContext = {
    core: MUSAI_CORE,
    workspace: checkout.dir,
    scope: "default",
    now,
    principalName: "operator",
  };
  await runHandler(workspaceInit, { workspace: checkout.dir }, context);
  const checked = await runHandler(
    checkRun,
    {
      statement: CHECKED,
      command: ["node", "-e", "process.exit(require('fs').readFileSync('tracked.txt','utf8')==='hello'?0:1)"],
      reads: ["tracked.txt"],
    },
    context,
  );
  const cited = await runHandler(claimCite, { statement: CITED, from: ["lib.js#L1-L3"] }, context);
  return { dir: checkout.dir, context, checked: checked.short, cited: cited.short };
}

describe("a draft audited before it leaves", () => {
  test("finds a claim whose sentence the draft holds, says a read backs it, and leaves the rest unclaimed", async () => {
    const { context, checked, cited } = await claimedFolder();
    const text = `Fixes the greeting. Now the tracked file says hello. Also ${CITED}.\n`;

    const audit = await runHandler(draftAudit, { text }, context);

    expect(audit.sentences).toMatchObject([
      {
        sentence: "Fixes the greeting.",
        state: "no claim",
        next: [{ operation: "check.run" }, { operation: "claim.cite" }],
      },
      { state: "holds", via: "match", claim: checked, backedBy: "run" },
      { state: "holds", via: "match", claim: cited, backedBy: "read" },
    ]);
    expect(audit.counts).toMatchObject({ holds: 2, "no claim": 1 });
    expect(audit.label).toBe("holds");
  });

  test("holding every sentence to a claim leaves a draft open while one has none", async () => {
    const { context } = await claimedFolder();

    const backed = await runHandler(draftAudit, { text: `Now ${CHECKED}.\n`, every: true }, context);
    const unbacked = await runHandler(
      draftAudit,
      { text: `Merged, tests green. Now ${CHECKED}.\n`, every: true },
      context,
    );

    expect(backed.label).toBe("holds");
    expect(unbacked).toMatchObject({ label: "open", every: true, counts: { holds: 1, unbacked: 1 } });
    expect(unbacked.sentences[0]).toMatchObject({
      state: "unbacked",
      via: "read",
      next: [{ operation: "check.run" }, { operation: "claim.cite" }],
    });
  });

  test("finds a short claim only where a sentence of the draft is that claim's sentence", async () => {
    const { context } = await claimedFolder();
    const short = await runHandler(
      checkRun,
      { statement: "tests pass", command: ["node", "-e", "process.exit(0)"], reads: ["tracked.txt"] },
      context,
    );
    const text = "Tests pass. No tests pass on Windows.\n";

    const audit = await runHandler(draftAudit, { text }, context);

    expect(audit.sentences).toMatchObject([
      { sentence: "Tests pass.", state: "holds", via: "match", claim: short.short },
      { sentence: "No tests pass on Windows.", state: "no claim" },
    ]);
  });

  test("finds a claim a code fence names, leaving out its other lines and never footnoting inside it", async () => {
    const { dir, context, checked } = await claimedFolder();
    const file = join(dir, "REPORT.md");
    const draft = [
      "Checked before sending.",
      "",
      "```sh",
      `musai check "${CHECKED}" -- node check.js`,
      "ls -la",
      "```",
      "",
    ];
    await writeFile(file, draft.join("\n"));

    const audit = await runHandler(draftAudit, { file, bind: true }, context);

    expect(audit.sentences).toMatchObject([
      { sentence: "Checked before sending.", state: "no claim" },
      { line: 4, state: "holds", via: "match", claim: checked },
    ]);
    expect((await readFile(file, "utf8")).split("\n").slice(2, 6)).toEqual(draft.slice(2, 6));
  });

  test("places the caller's pairs, reporting what none backs and what the draft does not hold", async () => {
    const { context, checked } = await claimedFolder();
    const text = "Greeting fixed: the file greets. The parser is faster.\n";

    const audit = await runHandler(
      draftAudit,
      {
        text,
        pairs: [
          { sentence: "Greeting fixed: the file greets.", claim: checked },
          { sentence: "The parser is faster.", claim: null },
          { sentence: "Docs are updated.", claim: checked },
        ],
      },
      context,
    );

    expect(audit.sentences).toMatchObject([
      { state: "holds", via: "pair", claim: checked, statement: CHECKED },
      { state: "no claim", next: [{ operation: "check.run", input: { statement: "The parser is faster." } }, {}] },
    ]);
    expect(audit.unplaced).toMatchObject([{ sentence: "Docs are updated." }]);
    expect(audit.label).toBe("open");
  });

  test("reports a read whose lines changed as stale, with the cite that backs it again", async () => {
    const { dir, context, cited } = await claimedFolder();
    await writeFile(join(dir, "lib.js"), ADD.replace("a + b", "a * b"));

    const audit = await runHandler(draftAudit, { text: `In short, ${CITED}.` }, context);

    expect(audit.sentences).toMatchObject([
      {
        state: "stale",
        claim: cited,
        reason: "stale",
        next: [
          { operation: "claim.cite", input: { statement: CITED, from: ["lib.js#L1-L3"] } },
          { operation: "claim.drop", input: { claim: cited } },
        ],
      },
    ]);
    expect(audit.label).toBe("open");
  });

  test("binds each holding sentence by footnote, and reads a reworded one unchecked until paired again", async () => {
    const { dir, context, checked } = await claimedFolder();
    const file = join(dir, "PR.md");
    await writeFile(file, `## Summary\n\nNow the tracked file says hello.\n`);

    const bound = await runHandler(draftAudit, { file, bind: true }, context);
    const written = await readFile(file, "utf8");
    expect(bound.bound).toBe(written);
    expect(written).toMatch(/says hello\.\[\^[0-9a-f]{12}\]\n/);
    expect(written).toContain("## Receipts");
    expect([...parseReceiptsSection(written).keys()]).toHaveLength(1);
    expect((await runHandler(draftAudit, { file }, context)).sentences).toMatchObject([
      { state: "holds", via: "footnote", claim: checked },
    ]);

    await writeFile(file, written.replace("Now the tracked file says hello.", "The file greets."));
    const reworded = await runHandler(draftAudit, { file, bind: true }, context);
    expect(reworded.sentences).toMatchObject([{ state: "unchecked", via: "footnote" }]);
    expect(await readFile(file, "utf8")).toBe(written.replace("Now the tracked file says hello.", "The file greets."));

    const label = [...parseReceiptsSection(written).keys()][0]!;
    await runHandler(
      draftAudit,
      { file, bind: true, pairs: [{ sentence: "The file greets.", claim: checked }] },
      context,
    );
    expect((await runHandler(draftAudit, { file }, context)).sentences).toMatchObject([
      { sentence: `The file greets.[^${label}]`, state: "holds", via: "footnote" },
    ]);
  });

  test("refuses a draft named neither or twice", async () => {
    const { context } = await claimedFolder();
    await expect(runHandler(draftAudit, {}, context)).rejects.toThrow(/one of --file or --text/);
    await expect(runHandler(draftAudit, { file: "PR.md", text: "x" }, context)).rejects.toThrow(/one of/);
  });
});

describe("a claim dropped", () => {
  test("leaves no verb answering for it, and checking its sentence again makes it afresh", async () => {
    const { context, checked, cited } = await claimedFolder();

    const dropped = await runHandler(claimDrop, { claim: CHECKED }, context);

    expect(dropped).toMatchObject({ statement: CHECKED, dropped: [checked] });
    const here = await runHandler(claimStatus, {}, context);
    expect(here.members!.map(({ short }) => short)).toEqual([cited]);
    await expect(runHandler(claimStatus, { claim: checked }, context)).rejects.toThrow(/was dropped by sha256:/);
    const audit = await runHandler(draftAudit, { text: `Now ${CHECKED}.\n` }, context);
    expect(audit.sentences).toMatchObject([{ state: "no claim" }]);

    const again = await runHandler(
      checkRun,
      { statement: CHECKED, command: ["node", "-e", "process.exit(0)"], reads: ["tracked.txt"] },
      context,
    );
    expect(again).toMatchObject({ label: "holds", short: checked });
    await expect(runHandler(claimDrop, { claim: "no such sentence" }, context)).rejects.toThrow(/names no live claim/);
  });
});
