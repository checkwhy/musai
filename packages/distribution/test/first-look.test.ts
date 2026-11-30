import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { type Checkout, COMMIT_ENV, fixedClock, makeCheckout } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { type ClaimStatusOutput, claimStatus } from "../src/ops/claim.js";
import { workspaceInit } from "../src/ops/workspace.js";

const now = fixedClock("2026-11-29T10:00:00.000Z");
const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

const README = [
  "# tiny",
  "",
  "```js",
  "import {double} from 'tiny';",
  "",
  "double(2);",
  "//=> 4",
  "```",
  "",
  "```js",
  "double(5);",
  "//=> 10",
  "```",
  "",
  "```sh",
  "npm install tiny",
  "```",
].join("\n");

async function commit(dir: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await writeFile(join(dir, path), text);
  }
  await execa("git", ["-C", dir, "add", "-A"]);
  await execa("git", ["-C", dir, "commit", "-qm", "files"], { env: COMMIT_ENV });
}

/** A repository of a package whose README states what `double` gives, and `double` as `body`. */
async function repository(body: string): Promise<{ readonly dir: string; readonly context: OperationContext }> {
  const made = await makeCheckout("hello");
  checkouts.push(made);
  await commit(made.dir, {
    "package.json": JSON.stringify({ name: "tiny", type: "module", exports: "./index.js" }),
    "index.js": `export const double = ${body};\n`,
    "README.md": README,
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

async function statusHere(context: OperationContext): Promise<ClaimStatusOutput> {
  return (await runHandler(claimStatus, {}, context)) as ClaimStatusOutput;
}

describe("status, asked of nothing, checks the examples a repository's README states a result for", () => {
  test("holds where every stated result is what the code gives, making no claim", async () => {
    const { context } = await repository("(n) => n * 2");

    const answer = await statusHere(context);

    expect(answer.label).toBe("holds");
    expect(answer.members).toEqual([]);
    expect(answer.examples).toEqual({ pages: ["README.md"], holds: 2, fails: 0, open: 0 });
  }, 120_000);

  test("an example the code no longer gives fails as a claim, naming the page's line and what it gave", async () => {
    const { context } = await repository("(n) => n * 3");

    const answer = await statusHere(context);

    expect(answer.label).toBe("fails");
    expect(answer.examples).toMatchObject({ holds: 0, fails: 2 });
    expect(answer.members?.map(({ example }) => example)).toEqual([
      { at: "README.md:11", said: "double(5) gives 15, where the page says 10" },
      { at: "README.md:6", said: "double(2) gives 6, where the page says 4" },
    ]);
  }, 120_000);

  test("fixing the code makes the claim hold, and an example taken off the page leaves the screen", async () => {
    const { dir, context } = await repository("(n) => n * 3");
    await statusHere(context);
    await commit(dir, {
      "index.js": "export const double = (n) => n * 2;\n",
      "README.md": README.replace("```js\ndouble(5);\n//=> 10\n```\n", ""),
    });

    const answer = await statusHere(context);

    expect(answer.label).toBe("holds");
    expect(answer.examples).toMatchObject({ holds: 1, fails: 0 });
    expect(answer.members?.map(({ label, target }) => [label, target])).toEqual([
      ["holds", `the js example "import {double} from 'tiny';" in README.md gives what the page says`],
    ]);
  }, 180_000);
});
