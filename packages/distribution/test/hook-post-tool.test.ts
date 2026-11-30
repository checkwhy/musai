import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { type Checkout, COMMIT_ENV, fixedClock, makeCheckout } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { hookPostTool } from "../src/ops/hook.js";
import { workspaceInit } from "../src/ops/workspace.js";

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

async function workspace(): Promise<{ dir: string; context: OperationContext }> {
  const made = await makeCheckout();
  checkouts.push(made);
  await writeFile(join(made.dir, "proof.sh"), "exit 0\n");
  await execa("git", ["-C", made.dir, "add", "proof.sh"]);
  await execa("git", ["-C", made.dir, "commit", "-qm", "proof"], { env: COMMIT_ENV });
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

function bash(command: string, cwd: string, session = "session-1") {
  return { hook: { tool_name: "Bash", tool_input: { command }, cwd, session_id: session } };
}

describe("the PostToolUse hook: a check or proof run by hand is pointed at the claim that keeps it", () => {
  test("names the check that would keep a proof's result, once per session and command", async () => {
    const { dir, context } = await workspace();

    const first = await runHandler(hookPostTool, bash("sh proof.sh 6.5.1", dir), context);
    const again = await runHandler(hookPostTool, bash("sh proof.sh 6.5.1", dir), context);
    const otherSession = await runHandler(hookPostTool, bash("sh proof.sh 6.5.1", dir, "session-2"), context);

    expect(first.hookSpecificOutput?.additionalContext).toContain(
      "musai check '<what this run shows>' -- sh proof.sh 6.5.1",
    );
    expect(again).toEqual({});
    expect(otherSession.hookSpecificOutput?.hookEventName).toBe("PostToolUse");
  }, 60_000);

  test("names the claim that already checks the command, and how to ask it", async () => {
    const { dir, context } = await workspace();
    const checked = await runHandler(
      checkRun,
      { statement: "the proof passes", command: ["sh", "proof.sh"], tool: [] },
      context,
    );

    const output = await runHandler(hookPostTool, bash("sh proof.sh", dir), context);

    expect(output.hookSpecificOutput?.additionalContext).toContain(
      `This command is what musai claim ${checked.short} checks: "the proof passes". \`musai status ${checked.short}\``,
    );
  }, 60_000);

  test.each([
    ["a command that checks nothing", "Bash", "ls -la"],
    ["a command a shell reads", "Bash", "sh proof.sh && rm -rf x"],
    ["a script named by its absolute path", "Bash", "sh /etc/proof.sh"],
    ["another tool", "Read", "sh proof.sh"],
  ])(
    "says nothing of %s",
    async (_what, tool, command) => {
      const { dir, context } = await workspace();

      const output = await runHandler(
        hookPostTool,
        { hook: { tool_name: tool, tool_input: { command }, cwd: dir, session_id: "s" } },
        context,
      );

      expect(output).toEqual({});
    },
    60_000,
  );

  function edit(tool: string, file: string, cwd: string, session = "session-1") {
    return { hook: { tool_name: tool, tool_input: { file_path: file }, cwd, session_id: session } };
  }

  test("names each claim whose reads cover an edited file, once per session until the claim is checked again", async () => {
    const { dir, context } = await workspace();
    const reading = await runHandler(
      checkRun,
      { statement: "the proof passes", command: ["sh", "proof.sh"], reads: ["proof.sh"] },
      context,
    );
    await runHandler(
      checkRun,
      { statement: "the tracked file is there", command: ["sh", "-c", "test -f tracked.txt"], reads: ["tracked.txt"] },
      context,
    );

    const first = await runHandler(hookPostTool, edit("Edit", join(dir, "proof.sh"), dir), context);
    const again = await runHandler(hookPostTool, edit("Write", join(dir, "proof.sh"), dir), context);
    await writeFile(join(dir, "proof.sh"), "true\n");
    await runHandler(
      checkRun,
      { statement: "the proof passes", command: ["sh", "proof.sh"], reads: ["proof.sh"] },
      context,
    );
    const rechecked = await runHandler(hookPostTool, edit("Edit", join(dir, "proof.sh"), dir), context);

    const told = first.hookSpecificOutput?.additionalContext ?? "";
    expect(told).toContain("This edit to proof.sh changes what a musai claim here reads, so it reads stale");
    expect(told).toContain(`- "the proof passes" · musai status ${reading.short}`);
    expect(told).not.toContain("the tracked file is there");
    expect(again).toEqual({});
    expect(rechecked.hookSpecificOutput?.hookEventName).toBe("PostToolUse");
  }, 120_000);

  test("says nothing of an edit no claim reads, or one outside the folder", async () => {
    const { dir, context } = await workspace();
    await runHandler(
      checkRun,
      { statement: "the proof passes", command: ["sh", "proof.sh"], reads: ["proof.sh"] },
      context,
    );

    expect(await runHandler(hookPostTool, edit("Edit", join(dir, "tracked.txt"), dir), context)).toEqual({});
    expect(await runHandler(hookPostTool, edit("Write", "/etc/hosts", dir), context)).toEqual({});
  }, 120_000);

  test("tells a session once that an edit leaves stale the claims standing on the whole folder", async () => {
    const { dir, context } = await workspace();
    vi.stubEnv("MUSAI_OBSERVE", "off");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    await runHandler(checkRun, { statement: "the proof passes", command: ["sh", "proof.sh"] }, context);

    const first = await runHandler(hookPostTool, edit("Edit", join(dir, "tracked.txt"), dir), context);
    const again = await runHandler(hookPostTool, edit("Edit", join(dir, "proof.sh"), dir), context);

    expect(first.hookSpecificOutput?.additionalContext).toMatch(
      /^1 musai claim here stands on the whole folder, since nothing saw which files its command reads/,
    );
    expect(again).toEqual({});
  }, 120_000);
});
