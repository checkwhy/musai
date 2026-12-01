import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { type Checkout, COMMIT_ENV, fixedClock, makeCheckout } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { gitRefWords } from "../src/named-programs.js";
import { draftAudit } from "../src/ops/audit.js";
import { checkRun } from "../src/ops/check.js";
import { claimStatus } from "../src/ops/claim.js";
import { hookSessionStart } from "../src/ops/hook.js";
import { workspaceInit } from "../src/ops/workspace.js";

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

describe("the words a shell text hands git that could name a ref", () => {
  test.each([
    ["git merge-base --is-ancestor feat origin/main", ["merge-base", "feat", "origin/main"]],
    ["git log main..origin/dev~2 -- src", ["log", "main", "origin/dev", "src"]],
    ["! git grep -qE 'BUG-1 \\| open' origin/plan:FINDINGS.md", ["grep", "origin/plan"]],
    ['git rev-parse "v1.2" && echo ok', ["rev-parse", "v1.2"]],
    ["git show $REF; echo git", ["show"]],
    ["make && git diff --quiet HEAD", ["diff", "HEAD"]],
  ])("%s", (text, words) => {
    expect(gitRefWords(text)).toStrictEqual(words);
  });
});

async function repository(): Promise<{ dir: string; context: OperationContext }> {
  const made = await makeCheckout();
  checkouts.push(made);
  const git = (...args: string[]) => execa("git", ["-C", made.dir, ...args], { env: COMMIT_ENV });
  await git("checkout", "-qb", "feat");
  await writeFile(join(made.dir, "feat.txt"), "feat");
  await git("add", "feat.txt");
  await git("commit", "-qm", "feat");
  await git("checkout", "-q", "main");
  await git("checkout", "-qb", "other");
  const context: OperationContext = {
    core: MUSAI_CORE,
    workspace: made.dir,
    checkout: made.dir,
    scope: "default",
    now: fixedClock("2026-10-05T11:00:00.000Z"),
    via: "model",
  };
  await runHandler(workspaceInit, { workspace: made.dir }, context);
  return { dir: made.dir, context };
}

const NOT_MERGED = ["sh", "-c", "! git merge-base --is-ancestor feat main"];

describe("a check on what git's refs hold reads each ref it names, so a move of one stales it", () => {
  test("reads each ref the command hands git, and a merge leaving the tree as it was stales the claim", async () => {
    const { dir, context } = await repository();
    const checked = await runHandler(checkRun, { statement: "feat is not merged", command: NOT_MERGED }, context);
    await execa("git", ["-C", dir, "branch", "-f", "main", "feat"]);

    const status = await runHandler(claimStatus, { claim: checked.short }, context);

    expect(checked.label).toBe("holds");
    expect(checked.refs?.map(({ input }) => input)).toStrictEqual(["ref:feat", "ref:main"]);
    expect(status.label).toBe("fails");
  }, 120_000);

  test("names no ref the repository does not hold, an object id or HEAD", async () => {
    const { context } = await repository();
    const head = (await execa("git", ["rev-parse", "HEAD"], { cwd: context.checkout! })).stdout;
    const checked = await runHandler(
      checkRun,
      { statement: "HEAD is a commit", command: ["sh", "-c", `git cat-file -e ${head} && git rev-parse HEAD gone`] },
      context,
    );

    expect(checked.refs).toBeUndefined();
  }, 120_000);

  test("an arriving session is told of a note bound outside the repository, rerun, with the note", async () => {
    const { dir, context } = await repository();
    const checked = await runHandler(checkRun, { statement: "feat is not merged", command: NOT_MERGED }, context);
    const notes = await makeCheckout();
    checkouts.push(notes);
    const memory = join(notes.dir, "MEMORY.md");
    await writeFile(memory, "- Tea is good.\n- feat is not merged.\n");
    await runHandler(draftAudit, { file: memory, bind: true }, context);
    await execa("git", ["-C", dir, "branch", "-f", "main", "feat"]);

    const started = await runHandler(hookSessionStart, { hook: { cwd: dir } }, context);

    expect(started.hookSpecificOutput?.additionalContext).toContain(
      "- 1 footnoted in notes, named below with the note",
    );
    expect(started.hookSpecificOutput?.additionalContext).toContain(
      `- fails · ${memory}:2 "feat is not merged." · musai status ${checked.short}`,
    );
  }, 120_000);
});
