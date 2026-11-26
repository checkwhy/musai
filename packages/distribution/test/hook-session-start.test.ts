import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { type Checkout, COMMIT_ENV, fixedClock, makeCheckout } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { draftAudit } from "../src/ops/audit.js";
import { checkRun } from "../src/ops/check.js";
import { claimCite } from "../src/ops/cite.js";
import { hookSessionStart } from "../src/ops/hook.js";
import { workspaceInit } from "../src/ops/workspace.js";

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

const STEADY = ["node", "-e", "require('fs').readFileSync('other.txt')"];
const IS_HELLO = ["node", "-e", "process.exit(require('fs').readFileSync('tracked.txt','utf8')==='hello'?0:1)"];

async function workspace(): Promise<{ dir: string; context: OperationContext }> {
  const made = await makeCheckout();
  checkouts.push(made);
  await writeFile(join(made.dir, "other.txt"), "steady");
  await execa("git", ["-C", made.dir, "add", "other.txt"]);
  await execa("git", ["-C", made.dir, "commit", "-qm", "other"], { env: COMMIT_ENV });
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

describe("the SessionStart hook: an arriving session is told which claims here no longer hold", () => {
  test("names each claim that went stale since its receipt, with the status call that says why", async () => {
    const { dir, context } = await workspace();
    const stale = await runHandler(
      checkRun,
      { statement: "the tracked file says hello", command: IS_HELLO, reads: ["tracked.txt"] },
      context,
    );
    await runHandler(checkRun, { statement: "node runs", command: STEADY, reads: ["other.txt"] }, context);
    await writeFile(join(dir, "tracked.txt"), "goodbye");

    const started = await runHandler(hookSessionStart, { hook: { cwd: dir, source: "startup" } }, context);

    expect(started.hookSpecificOutput?.hookEventName).toBe("SessionStart");
    const told = started.hookSpecificOutput!.additionalContext;
    expect(told).toContain("of the 2 claims checked here, 1 no longer holds as recorded");
    expect(told).toContain(`the tracked file says hello · musai status ${stale.short}`);
    expect(told).not.toContain("node runs");
  }, 120_000);

  test("says in a line that every claim here holds, and says nothing where none was checked", async () => {
    const { dir, context } = await workspace();

    const none = await runHandler(hookSessionStart, { hook: { cwd: dir } }, context);
    await runHandler(checkRun, { statement: "node runs", command: ["node", "-e", "0"] }, context);
    const holding = await runHandler(hookSessionStart, { hook: { cwd: dir } }, context);

    expect(none).toEqual({});
    expect(holding.hookSpecificOutput?.additionalContext).toBe(
      "musai: the 1 claim checked here holds as its receipt reads; claim_status by sentence answers one before you repeat it.",
    );
  }, 120_000);

  test("asks a URL a claim reads whether it moved, by its entity tag, days on, and names it where it did", async () => {
    const asked: (string | undefined)[] = [];
    let current = '"v1"';
    const server = createServer((request, response) => {
      asked.push(request.headers["if-none-match"]);
      response.writeHead(request.headers["if-none-match"] === current ? 304 : 200, { etag: current });
      response.end("page");
    });
    await new Promise<void>((done) => server.listen(0, "localhost", done));
    try {
      const url = `http://localhost:${(server.address() as AddressInfo).port}/page`;
      const { dir, context } = await workspace();
      const checked = await runHandler(
        checkRun,
        { statement: "the page is served", command: ["node", "-e", "0"], input: [`http:${url}`] },
        context,
      );

      const days = { ...context, now: fixedClock("2026-10-08T11:00:00.000Z") };
      const unmoved = await runHandler(hookSessionStart, { hook: { cwd: dir } }, days);
      current = '"v2"';
      const moved = await runHandler(hookSessionStart, { hook: { cwd: dir } }, context);

      expect(unmoved.hookSpecificOutput?.additionalContext).toContain("the 1 claim checked here holds");
      expect(asked.slice(1)).toStrictEqual(['"v1"', '"v1"']);
      expect(moved.hookSpecificOutput?.additionalContext).toContain(
        `- open (stale) · moved: the URL ${url} · the page is served · musai status ${checked.short}`,
      );
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  }, 120_000);

  test("says nothing in a folder no workspace stands over", async () => {
    const dir = await mkdtemp(join(tmpdir(), "musai-session-start-bare-"));
    try {
      const context: OperationContext = {
        core: MUSAI_CORE,
        workspace: dir,
        scope: "default",
        now: fixedClock("2026-10-05T11:00:00.000Z"),
      };
      expect(await runHandler(hookSessionStart, { hook: { cwd: dir } }, context)).toEqual({});
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("names each footnoted sentence of a memory file whose claim no longer holds as bound", async () => {
    const { dir, context } = await workspace();
    const cited = await runHandler(claimCite, { statement: "the other file is steady", from: ["other.txt"] }, context);
    await mkdir(join(dir, ".claude", "memory"), { recursive: true });
    const memory = join(dir, ".claude", "memory", "notes.md");
    await writeFile(memory, "Remember that the other file is steady. Nothing else.\n");
    await runHandler(draftAudit, { file: memory, bind: true }, context);
    const bound = await runHandler(hookSessionStart, { hook: { cwd: dir } }, context);
    await writeFile(join(dir, "other.txt"), "moved");

    const started = await runHandler(hookSessionStart, { hook: { cwd: dir } }, context);

    expect(bound.hookSpecificOutput?.additionalContext).not.toContain("memory files");
    expect(started.hookSpecificOutput?.additionalContext).toContain(
      `- stale · .claude/memory/notes.md:1 "Remember that the other file is steady." · musai status ${cited.short}`,
    );
  }, 120_000);
});
