import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { commandLine } from "@musai/run";
import { type Checkout, fixedClock, makeCheckout } from "@musai/test-support";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { claimWhy } from "../src/ops/why.js";
import { workspaceInit } from "../src/ops/workspace.js";

const TRACKED_IS_HELLO = ["node", "-e", "process.exit(require('fs').readFileSync('tracked.txt','utf8')==='hello'?0:1)"];

describe("why over a claim whose files moved under it", () => {
  let home: string;
  let checkout: Checkout;
  let at: (instant: string) => OperationContext;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "musai-why-changed-"));
    checkout = await makeCheckout("hello");
    at = (instant) => ({
      core: MUSAI_CORE,
      workspace: home,
      scope: "default",
      checkout: checkout.dir,
      now: fixedClock(instant),
    });
    await runHandler(workspaceInit, {}, at("2026-11-29T10:00:00.000Z"));
    await runHandler(
      checkRun,
      { statement: "tracked says hello", command: TRACKED_IS_HELLO },
      at("2026-11-29T10:00:00.000Z"),
    );
    await runHandler(checkRun, { statement: "node runs", command: ["node", "-e", ""] }, at("2026-11-29T10:00:00.000Z"));
    const { stdout: tip } = await execa("git", ["-C", checkout.dir, "rev-parse", "HEAD"]);
    await execa("git", ["-C", checkout.dir, "branch", "dev"]);
    await runHandler(
      checkRun,
      { statement: "the first commit is on dev", command: ["git", "merge-base", "--is-ancestor", tip, "dev"] },
      at("2026-11-29T10:00:00.000Z"),
    );
    const { stdout: apart } = await execa("git", ["-C", checkout.dir, "commit-tree", "-m", "apart", "HEAD^{tree}"], {
      env: { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
    });
    await execa("git", ["-C", checkout.dir, "update-ref", "refs/heads/dev", apart]);
    await writeFile(join(checkout.dir, "tracked.txt"), "goodbye");
  }, 120_000);

  afterAll(async () => {
    await checkout.cleanup();
    await rm(home, { recursive: true, force: true });
  });

  test("names the receipt that last answered otherwise and the file that moved since, with the command to rerun", async () => {
    const why = await runHandler(claimWhy, { claim: "tracked says hello" }, at("2026-11-29T11:00:00.000Z"));

    expect(why.label).toBe("fails");
    expect(why.changed).toMatchObject({ exitCode: 0, files: [{ path: "tracked.txt", change: "changed" }] });
    expect(why.rerun).toBe(commandLine(TRACKED_IS_HELLO));
    expect(claimWhy.renderText(why)).toContain("since then tracked.txt changed");
  });

  test("names the ref that moved where the tree stayed as it was", async () => {
    const why = await runHandler(claimWhy, { claim: "the first commit is on dev" }, at("2026-11-29T11:00:00.000Z"));

    expect(why.label).toBe("fails");
    expect(why.changed?.readings).toHaveLength(1);
    expect(claimWhy.renderText(why)).toContain("since then the ref dev moved");
    expect(why.changed?.readings[0]?.to).toMatch(/^"[0-9a-f]{40}"$/);
    expect(claimWhy.renderText(why)).not.toContain("nothing it reads moved");
  });

  test("names nothing changed where every receipt answered alike", async () => {
    const why = await runHandler(claimWhy, { claim: "node runs" }, at("2026-11-29T11:00:00.000Z"));

    expect(why.label).toBe("holds");
    expect(why.changed).toBeUndefined();
    expect(why.rerun).toBe("node -e ''");
  });
});
