import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { type Checkout, COMMIT_ENV, fixedClock, makeCheckout } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { docsCheck } from "../src/ops/docs.js";
import { workspaceInit } from "../src/ops/workspace.js";

const now = fixedClock("2026-11-22T10:00:00.000Z");
const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

/** Holds where the example says "good", fails where it says "bad", and cannot tell otherwise; on
 * target "old" every example holds, and each example it is handed lists the page's earlier ones. */
const RUNNER = [
  "const [target, raw] = process.argv.slice(2);",
  "const example = JSON.parse(raw);",
  'console.log("after " + example.before.length + ", shows " + (example.shows ?? "nothing"));',
  'if (target === "old" || example.code.includes("good")) process.exit(0);',
  'process.exit(example.code.includes("bad") ? 1 : 3);',
].join("\n");

const PAGE = [
  "# Guide",
  "",
  "```sql",
  "good one",
  "```",
  "",
  "```sql",
  "bad two",
  "```",
  "",
  "```text",
  "2 rows",
  "```",
].join("\n");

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
    "runner.mjs": RUNNER,
    "docs/guide.md": PAGE,
    "docs/_build/skipped.md": "```sql\nbad\n```\n",
  });
  const context: OperationContext = {
    core: MUSAI_CORE,
    workspace: made.dir,
    checkout: made.dir,
    scope: "default",
    now,
    via: "model",
  };
  await runHandler(workspaceInit, { workspace: made.dir }, context);
  return { dir: made.dir, context };
}

const RUN = { lang: ["sql"], command: ["node", "runner.mjs", "new"], reads: ["runner.mjs"], tool: ["node"] };
const ON_TARGETS = { ...RUN, command: ["node", "runner.mjs", "{target}"], targets: ["old", "new"] };

describe("each example of a docs tree is a claim that it runs as the page shows", () => {
  test("checks each example on each target, handing the runner the page's earlier examples and the output shown", async () => {
    const { context } = await workspace();
    const output = await runHandler(docsCheck, { in: ["docs"], ...ON_TARGETS }, context);
    expect(output.pages).toBe(1);
    expect(
      output.examples.map(({ file, line, checks }) => [
        file,
        line,
        checks.map(({ target, state }) => `${target} ${state}`),
      ]),
    ).toEqual([
      ["docs/guide.md", 3, ["old holds", "new holds"]],
      ["docs/guide.md", 7, ["old holds", "new fails"]],
    ]);
    expect(output.examples[1]!.checks[1]!.said).toEqual(["after 1, shows 2 rows"]);
    expect(output.label).toBe("fails");
  });

  test("tells a line per example as it settles, naming each target's state", async () => {
    const { context } = await workspace();
    const told: string[] = [];
    await runHandler(
      docsCheck,
      { in: ["docs"], ...ON_TARGETS },
      { ...context, reportProgress: (line) => void told.push(line) },
    );
    expect(told).toEqual(["docs/guide.md:3 old holds, new holds", "docs/guide.md:7 old holds, new fails"]);
  });

  test("checks the code a page includes from a file as the file holds it", async () => {
    const { dir, context } = await workspace();
    await committed(dir, {
      "docs/included.md": "```{literalinclude} ../code/q.sql\n:start-after: -- shown\n```\n",
      "code/q.sql": "-- setup\n-- shown\nSELECT good;\n",
    });
    const output = await runHandler(docsCheck, { in: ["docs/included.md"], ...RUN }, context);
    expect(output.examples.map(({ code, checks }) => [code, checks[0]!.state])).toEqual([["SELECT good;", "holds"]]);
  });

  test("reads each example as last checked when no runner is named, running nothing", async () => {
    const { context } = await workspace();
    await runHandler(docsCheck, { in: ["docs/guide.md"], ...RUN }, context);
    const listed = await runHandler(docsCheck, { in: ["docs/guide.md"], lang: ["sql"] }, context);
    expect(listed.ran).toBe(false);
    expect(listed.examples.map(({ checks }) => checks[0]!.state)).toEqual(["holds", "fails"]);
  });

  test("reads an example the page has since edited as changed, and runs it again once a runner is named", async () => {
    const { dir, context } = await workspace();
    await runHandler(docsCheck, { in: ["docs"], ...RUN }, context);
    await committed(dir, { "docs/guide.md": PAGE.replace("good one", "good one, edited") });
    const rerun = await runHandler(docsCheck, { in: ["docs"], ...RUN }, context);
    expect(rerun.examples.map(({ statement, checks }) => [statement, checks[0]!.state])).toEqual([
      ['the sql example "good one, edited" in docs/guide.md runs as the page shows', "holds"],
      ['the sql example "bad two" in docs/guide.md runs as the page shows', "fails"],
    ]);
  });

  test("an example the runner cannot decide reads open, and the report names each example that does not hold", async () => {
    const { dir, context } = await workspace();
    await committed(dir, { "docs/guide.md": `${PAGE}\n\n\`\`\`sql\nneeds data\n\`\`\`\n` });
    const output = await runHandler(docsCheck, { in: ["docs"], ...RUN, out: "report.md" }, context);
    expect(output.examples.map(({ checks }) => checks[0]!.state)).toEqual(["holds", "fails", "open"]);
    const report = await readFile(join(dir, "report.md"), "utf8");
    expect(report).toContain("3 examples on 1 pages: 1 holds, 1 fails, 1 open.");
    expect(report).toContain("### Line 7: fails");
    expect(report).toContain("### Line 15: open");
    expect(report).not.toContain("### Line 3");
    expect(report).toContain(`musai why ${output.examples[1]!.checks[0]!.claim}`);
  });
});
