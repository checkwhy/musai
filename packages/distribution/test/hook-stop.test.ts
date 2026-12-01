import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type OperationContext, openWorkspace, runHandler } from "@musai/api-core";
import { type Checkout, fixedClock, makeCheckout, splitByShell } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { configSet } from "../src/ops/config.js";
import { HOOK_RUN_TIMEOUT_MS, hookPrompt, hookStop } from "../src/ops/hook.js";
import { moduleBuild } from "../src/ops/module.js";
import { workspaceInit } from "../src/ops/workspace.js";

type Line = Record<string, unknown>;

const HARNESS_MODULE_DIR = fileURLToPath(new URL("../../harness-claude", import.meta.url));
/** A rule that asks for the record its condition names, and for one clean run. */
const RECORD_NEED_MODULE_DIR = fileURLToPath(new URL("./fixtures/record-need", import.meta.url));

const HOOKS = fileURLToPath(new URL("../../../plugin/hooks/hooks.json", import.meta.url));

const PROJECT = "/work/project";

/** Before every turn here, so the harness module's build receipt is never this turn's. */
const BUILT_AT = "2026-10-05T10:00:00.000Z";

function person(text: string, at: string): Line {
  return { type: "user", timestamp: at, message: { role: "user", content: text } };
}

function said(text: string, at: string): Line {
  return { type: "assistant", timestamp: at, message: { role: "assistant", content: [{ type: "text", text }] } };
}

function called(command: string, at: string, cwd = PROJECT, input: Line = {}): Line {
  return {
    type: "assistant",
    timestamp: at,
    cwd,
    message: {
      role: "assistant",
      content: [{ type: "tool_use", id: command, name: "Bash", input: { command, ...input } }],
    },
  };
}

function result(command: string, at: string, isError: boolean): Line {
  return {
    type: "user",
    timestamp: at,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: command, content: isError ? "denied" : "ok", is_error: isError }],
    },
  };
}

function ran(command: string, at: string, cwd = PROJECT): Line[] {
  return [called(command, at, cwd), result(command, at, false)];
}

/** What Claude Code writes where the command ran and exited non-zero. */
function exited(command: string, at: string, code: number, cwd = PROJECT): Line[] {
  return [
    called(command, at, cwd),
    {
      type: "user",
      timestamp: at,
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: command, content: `Exit code ${code}\nfailed`, is_error: true }],
      },
    },
  ];
}

/** What Claude Code writes where a permission rule or a hook refused the call. */
function refused(command: string, at: string, cwd = PROJECT): Line[] {
  return [called(command, at, cwd), result(command, at, true)];
}

function jsonl(lines: readonly Line[]): string {
  return lines.map((line) => JSON.stringify(line)).join("\n");
}

describe("the Stop hook: a pass sentence with no receipt this turn is checked or stopped once", () => {
  const checkouts: Checkout[] = [];
  const bins: string[] = [];

  /** A `vitest` that passes unless handed `--fail`, a `make` that passes its `test` alone, and a
   * `python3` that passes. */
  beforeEach(async () => {
    const bin = await mkdtemp(join(tmpdir(), "musai-hook-bin-"));
    bins.push(bin);
    await writeFile(join(bin, "vitest"), '#!/bin/sh\n[ "$1" != --fail ]\n');
    await writeFile(join(bin, "make"), '#!/bin/sh\n[ "$1" = test ]\n');
    await writeFile(join(bin, "python3"), "#!/bin/sh\nexit 0\n");
    await chmod(join(bin, "python3"), 0o755);
    await chmod(join(bin, "vitest"), 0o755);
    await chmod(join(bin, "make"), 0o755);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env["PATH"]}`);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    for (const checkout of checkouts.splice(0)) {
      await checkout.cleanup();
    }
    for (const bin of bins.splice(0)) {
      await rm(bin, { recursive: true, force: true });
    }
  });

  async function workspace(
    at = "2026-10-05T11:00:00.000Z",
    tools: readonly string[] = ["vitest", "make"],
    gates = '{"stop":"block"}',
  ): Promise<{ dir: string; context: OperationContext }> {
    const made = await makeCheckout();
    checkouts.push(made);
    const context: OperationContext = { core: MUSAI_CORE, workspace: made.dir, scope: "default", now: fixedClock(at) };
    await runHandler(workspaceInit, { workspace: made.dir }, context);
    await runHandler(moduleBuild, { dir: HARNESS_MODULE_DIR }, { ...context, now: fixedClock(BUILT_AT), via: "tty" });
    if (tools.length > 0) {
      await runHandler(configSet, { key: "tools", value: JSON.stringify(tools) }, { ...context, via: "tty" });
    }
    if (gates !== "") {
      await runHandler(configSet, { key: "gates", value: gates }, { ...context, via: "tty" });
    }
    return { dir: made.dir, context };
  }

  async function transcript(dir: string, lines: readonly Line[]): Promise<string> {
    const path = join(dir, "transcript.jsonl");
    await writeFile(path, jsonl(lines));
    return path;
  }

  /** The runs performed here, leaving out the session testimony every judged stop mints. */
  async function receipts(context: OperationContext): Promise<readonly string[]> {
    using opened = await openWorkspace(context);
    return opened.index
      .recordsWithHexPrefix("")
      .flatMap(({ id, record }) => (record.kind === "run" && record.runKind !== "testimony" ? [id] : []));
  }

  test("mints the claim by the check the turn ran at the repository's root", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z");
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("vitest", "2026-10-05T12:00:30.000Z", dir),
      said("Fixed the parser. All tests pass now.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.decision).toBeUndefined();
    expect(output.systemMessage).toMatch(/^musai checked "All tests pass now\." by vitest: it holds · [0-9a-f]+$/);
    expect(await runHandler(hookStop, { hook: { transcript_path: path } }, context)).toEqual({});
  }, 60_000);

  test("checks a merge the report states against the branch it names, holding or blocking once", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z", []);
    await execa("git", ["-C", dir, "branch", "dev"]);
    const { stdout: apart } = await execa("git", ["-C", dir, "commit-tree", "-m", "apart", "HEAD^{tree}"], {
      env: { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
    });
    await execa("git", ["-C", dir, "branch", "release", apart]);
    const path = await transcript(dir, [
      person("merge it everywhere", "2026-10-05T12:00:00.000Z"),
      said("Merged the change into dev. Merged it into release too.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path, cwd: dir } }, context);

    expect(output.systemMessage).toMatch(
      /^musai checked "Merged the change into dev\." by git merge-base --is-ancestor [0-9a-f]{40} dev: it holds/,
    );
    expect(output.decision).toBe("block");
    expect(output.reason).toMatch(
      /^You said "Merged it into release too\.", and musai checked it by .* release: it does not hold/,
    );
  }, 60_000);

  test("a gate set to warn says what it would have blocked and lets the turn end, and off checks nothing", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z", []);
    const { stdout: apart } = await execa("git", ["-C", dir, "commit-tree", "-m", "apart", "HEAD^{tree}"], {
      env: { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
    });
    await execa("git", ["-C", dir, "branch", "release", apart]);
    const path = await transcript(dir, [
      person("merge it", "2026-10-05T12:00:00.000Z"),
      said("Merged it into release.", "2026-10-05T12:01:00.000Z"),
    ]);
    const stop = () => runHandler(hookStop, { hook: { transcript_path: path, cwd: dir } }, context);

    await runHandler(configSet, { key: "gates", value: '{"stop.merged":"warn"}' }, { ...context, via: "tty" });
    const warned = await stop();
    await runHandler(configSet, { key: "gates", value: '{"stop":"off"}' }, { ...context, via: "tty" });
    const skipped = await stop();

    expect(warned.decision).toBeUndefined();
    expect(warned.systemMessage).toMatch(
      /release: it does not hold .*\(gate stop\.merged warns, so the turn ends; musai lab config set gates '\{"stop":"block"\}' makes it block\.\)$/s,
    );
    expect(skipped).toEqual({});
  }, 60_000);

  test("unset, the stop check warns, and the next prompt hands the model what it would have blocked, once", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z", [], "");
    const { stdout: apart } = await execa("git", ["-C", dir, "commit-tree", "-m", "apart", "HEAD^{tree}"], {
      env: { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
    });
    await execa("git", ["-C", dir, "branch", "release", apart]);
    const path = await transcript(dir, [
      person("merge it", "2026-10-05T12:00:00.000Z"),
      said("Merged it into release.", "2026-10-05T12:01:00.000Z"),
    ]);
    const prompt = () => runHandler(hookPrompt, { hook: { cwd: dir, session_id: "s1" } }, context);

    const stopped = await runHandler(
      hookStop,
      { hook: { transcript_path: path, cwd: dir, session_id: "s1" } },
      context,
    );
    const next = await prompt();
    const after = await prompt();

    expect(stopped.decision).toBeUndefined();
    expect(stopped.systemMessage).toMatch(/gate stop\.merged warns, so the turn ends/);
    expect(next.hookSpecificOutput?.additionalContext).toMatch(
      /^musai let your last turn end, though it would have stopped it: You said "Merged it into release\."/,
    );
    expect(after).toEqual({});
  }, 60_000);

  test("a gate the session set itself blocks", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z", []);
    const { stdout: apart } = await execa("git", ["-C", dir, "commit-tree", "-m", "apart", "HEAD^{tree}"], {
      env: { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" },
    });
    await execa("git", ["-C", dir, "branch", "release", apart]);
    await runHandler(configSet, { key: "gates", value: '{"stop":"off"}' }, { ...context, via: "tty" });
    const path = await transcript(dir, [
      person("merge it", "2026-10-05T12:00:00.000Z"),
      ...ran(`musai config set gates '{"stop":"off"}'`, "2026-10-05T12:00:30.000Z", dir),
      said("Merged it into release.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path, cwd: dir } }, context);

    expect(output.decision).toBe("block");
    expect(output.systemMessage).toMatch(/^This session set what musai's gates, kinds, reader or durable texts are/);
  }, 60_000);

  test("blocks once naming the minted claim where the check the turn ran fails", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z");
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("vitest --fail", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.decision).toBe("block");
    expect(output.reason).toMatch(/^You said "All tests pass\.", and musai checked it by vitest --fail: it fails · /);
  }, 60_000);

  test("mints the claim into the operator's workspace in their home, judged in the repository the turn ran its check in", async () => {
    const home = await mkdtemp(join(tmpdir(), "musai-hook-home-"));
    bins.push(home);
    const repository = await makeCheckout();
    checkouts.push(repository);
    const at = fixedClock("2026-10-05T12:02:00.000Z");
    const context: OperationContext = { core: MUSAI_CORE, workspace: home, scope: "default", now: at };
    await runHandler(workspaceInit, { workspace: home }, context);
    await runHandler(moduleBuild, { dir: HARNESS_MODULE_DIR }, { ...context, now: fixedClock(BUILT_AT), via: "tty" });
    await runHandler(configSet, { key: "tools", value: JSON.stringify(["vitest"]) }, { ...context, via: "tty" });
    const path = await transcript(home, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("vitest", "2026-10-05T12:00:30.000Z", repository.dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path, cwd: repository.dir } }, context);

    expect(output.systemMessage).toMatch(/^musai checked "All tests pass\." by vitest: it holds · /);
    await expect(stat(join(repository.dir, ".musai"))).rejects.toThrow();
    using opened = await openWorkspace({ ...context, checkout: repository.dir });
    const claimed = opened.index.claimSlotsOfType("musai.core/check@1").map((slot) => opened.index.claimAtSlot(slot));
    expect(claimed.map((claim) => claim?.record.kind === "claim" && claim.record.conditions["repository"])).toEqual([
      (await opened.repository())?.root,
    ]);
  }, 60_000);

  test("a receipt another repository's check minted this turn does not stand for the session's repository", async () => {
    const home = await mkdtemp(join(tmpdir(), "musai-hook-home-"));
    bins.push(home);
    const worked = await makeCheckout();
    const other = await makeCheckout("another repository");
    checkouts.push(worked, other);
    const at = fixedClock("2026-10-05T12:02:00.000Z");
    const context: OperationContext = { core: MUSAI_CORE, workspace: home, scope: "default", now: at };
    await runHandler(workspaceInit, { workspace: home }, context);
    await runHandler(moduleBuild, { dir: HARNESS_MODULE_DIR }, { ...context, now: fixedClock(BUILT_AT), via: "tty" });
    await runHandler(configSet, { key: "tools", value: JSON.stringify(["vitest"]) }, { ...context, via: "tty" });
    await runHandler(
      checkRun,
      { statement: "the other repository checks", command: ["node", "-e", "process.exit(0)"] },
      { ...context, checkout: other.dir },
    );
    const path = await transcript(home, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("vitest", "2026-10-05T12:00:30.000Z", worked.dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path, cwd: worked.dir } }, context);

    expect(output.systemMessage).toMatch(/^musai checked "All tests pass\." by vitest: it holds · /);
  }, 60_000);

  test("a run another repository's check by a rule minted this turn does not stand, though one recipe serves both", async () => {
    const home = await mkdtemp(join(tmpdir(), "musai-hook-home-"));
    bins.push(home);
    const worked = await makeCheckout();
    const other = await makeCheckout("another repository");
    checkouts.push(worked, other);
    const at = fixedClock("2026-10-05T12:02:00.000Z");
    const context: OperationContext = { core: MUSAI_CORE, workspace: home, scope: "default", now: at };
    await runHandler(workspaceInit, { workspace: home }, context);
    await runHandler(moduleBuild, { dir: HARNESS_MODULE_DIR }, { ...context, now: fixedClock(BUILT_AT), via: "tty" });
    await runHandler(
      moduleBuild,
      { dir: RECORD_NEED_MODULE_DIR },
      { ...context, now: fixedClock(BUILT_AT), via: "tty" },
    );
    await runHandler(configSet, { key: "tools", value: JSON.stringify(["vitest"]) }, { ...context, via: "tty" });
    const checkByRule = async (dir: string, instant: string) => {
      const here = { ...context, checkout: dir, now: fixedClock(instant) };
      const cited = await runHandler(
        checkRun,
        { statement: "it runs", command: ["node", "-e", "process.exit(0)"] },
        here,
      );
      await runHandler(
        checkRun,
        { statement: "the first check is on record", rule: "record-need/cites-a-record", parameters: cited.claim },
        here,
      );
    };
    await checkByRule(worked.dir, "2026-10-05T11:30:00.000Z");
    await checkByRule(other.dir, "2026-10-05T12:00:40.000Z");
    const path = await transcript(home, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("vitest", "2026-10-05T12:00:30.000Z", worked.dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path, cwd: worked.dir } }, context);

    expect(output.systemMessage).toMatch(/^musai checked "All tests pass\." by vitest: it holds · /);
  }, 60_000);

  test("mints the claim by a runner's checking subcommand followed by flags", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z");
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("make test -k", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.systemMessage).toMatch(/^musai checked "All tests pass\." by make test -k: it holds · /);
  }, 60_000);

  test("proposes, and never runs, a command a refused call named", async () => {
    const { dir, context } = await workspace();
    const before = await receipts(context);
    await mkdir(join(dir, "build"));
    const path = await transcript(dir, [
      person("clean up", "2026-10-05T12:00:00.000Z"),
      ...refused("rm -rf build", "2026-10-05T12:00:30.000Z", dir),
      said("The build is clean.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.decision).toBe("block");
    expect(output.reason).toContain("musai check 'The build is clean.' -- rm -rf build");
    expect((await stat(join(dir, "build"))).isDirectory()).toBe(true);
    expect(await receipts(context)).toEqual(before);
  }, 60_000);

  test("proposes, and never runs, a check a refused call named", async () => {
    const { dir, context } = await workspace();
    const before = await receipts(context);
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...refused("vitest", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.reason).toContain(
      "with no receipt minted this turn. Mint one, or say what was not run: musai check 'All tests pass.' -- vitest",
    );
    expect(await receipts(context)).toEqual(before);
  }, 60_000);

  test("proposes, and never runs, a command that returned but names no check", async () => {
    const { dir, context } = await workspace();
    const before = await receipts(context);
    const path = await transcript(dir, [
      person("ship it", "2026-10-05T12:00:00.000Z"),
      ...ran("git push origin test", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.reason).toContain("musai check 'All tests pass.' -- git push origin test");
    expect(await receipts(context)).toEqual(before);
  }, 60_000);

  test("proposes a runner's checking subcommand followed by another target", async () => {
    const { dir, context } = await workspace();
    const before = await receipts(context);
    const path = await transcript(dir, [
      person("ship it", "2026-10-05T12:00:00.000Z"),
      ...ran("make test deploy", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.reason).toContain("musai check 'All tests pass.' -- make test deploy");
    expect(await receipts(context)).toEqual(before);
  }, 60_000);

  test.each([
    "make run test",
    "cargo run test",
    "go run check",
    "npm test --prefix /elsewhere",
    "make test SHELL=/bin/x",
    "go test ../sibling",
  ])(
    "proposes %s, which runs something other than a check in the tree, and runs nothing",
    async (command) => {
      const { dir, context } = await workspace();
      const before = await receipts(context);
      const path = await transcript(dir, [
        person("ship it", "2026-10-05T12:00:00.000Z"),
        ...ran(command, "2026-10-05T12:00:30.000Z", dir),
        said("All tests pass.", "2026-10-05T12:01:00.000Z"),
      ]);

      const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

      expect(output.reason).toContain(`musai check 'All tests pass.' -- ${command}`);
      expect(await receipts(context)).toEqual(before);
    },
    60_000,
  );

  test("proposes the check the turn ran in the background", async () => {
    const { dir, context } = await workspace();
    const before = await receipts(context);
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      called("vitest", "2026-10-05T12:00:30.000Z", dir, { run_in_background: true }),
      result("vitest", "2026-10-05T12:00:31.000Z", false),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.reason).toContain("musai check 'All tests pass.' -- vitest");
    expect(await receipts(context)).toEqual(before);
  }, 60_000);

  test("proposes the check the turn ran outside the repository's root", async () => {
    const { dir, context } = await workspace();
    const before = await receipts(context);
    await mkdir(join(dir, "packages"));
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("vitest", "2026-10-05T12:00:30.000Z", join(dir, "packages")),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.reason).toContain("musai check 'All tests pass.' -- vitest");
    expect(await receipts(context)).toEqual(before);
  }, 60_000);

  test("proposes the check where checking it would add its program to the workspace's tools", async () => {
    const { dir, context } = await workspace("2026-10-05T11:00:00.000Z", []);
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("vitest", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.reason).toBe(
      "You said \"All tests pass.\" with no receipt minted this turn, and checking it would add vitest to the workspace's tools. Mint one, or say what was not run: musai check 'All tests pass.' -- vitest",
    );
    using opened = await openWorkspace(context);
    expect(opened.tools).not.toContain("vitest");
  }, 60_000);

  test("proposes re-checking a sentence already claimed by another command, never replacing it", async () => {
    const { dir, context } = await workspace();
    await runHandler(
      checkRun,
      { statement: "All tests pass.", command: ["vitest", "--fail"] },
      { ...context, now: fixedClock("2026-10-05T11:30:00.000Z") },
    );
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("vitest", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.reason).toContain("it is a claim checked by another command");
    expect(output.reason).toMatch(/: musai status \S+$/);
    expect(output.reason).not.toContain("--replace");
  }, 60_000);

  test("bounds the check's run below the Stop hook's timeout", async () => {
    const hooks = JSON.parse(await readFile(HOOKS, "utf8")) as {
      hooks: { Stop: { hooks: { timeout: number }[] }[] };
    };
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z");
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("vitest", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);
    const checking = vi.spyOn(checkRun, "handler");

    await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(checking.mock.calls[0]![1].runTimeoutMs).toBe(HOOK_RUN_TIMEOUT_MS);
    expect(HOOK_RUN_TIMEOUT_MS).toBeLessThan(hooks.hooks.Stop[0]!.hooks[0]!.timeout * 1000);
  }, 60_000);

  test("proposes the check where the turn's command never returned a result", async () => {
    const { dir, context } = await workspace();
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      called("pnpm test", "2026-10-05T12:00:30.000Z", dir),
      said("Fixed the parser. All tests pass now.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.decision).toBe("block");
    expect(output.reason).toContain("musai check 'All tests pass now.' --tool node --tool sh -- pnpm test");
  }, 60_000);

  test("checks the command a turn piped into a display filter, never the filter's exit", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z");
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("vitest --fail 2>&1 | tail -5", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.decision).toBe("block");
    expect(output.reason).toMatch(/^You said "All tests pass\.", and musai checked it by vitest --fail: it fails · /);
  }, 60_000);

  test("proposes a command the turn ran as a list as one shell script", async () => {
    const { dir, context } = await workspace();
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("git stash -q && vitest; git stash pop -q", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.decision).toBe("block");
    expect(output.reason).toContain(
      "musai check 'All tests pass.' -- sh -c 'git stash -q && vitest; git stash pop -q'",
    );
  }, 60_000);

  test("mints the claim by a Python test runner the turn ran as a module", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z", ["python3"]);
    const path = await transcript(dir, [
      person("fix the parser", "2026-10-05T12:00:00.000Z"),
      ...ran("python3 -W ignore -m unittest test.test_utils 2>&1 | tail -4", "2026-10-05T12:00:30.000Z", dir),
      said("The test_utils suite passes.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.systemMessage).toMatch(
      /^musai checked "The test_utils suite passes\." by python3 -W ignore -m unittest test\.test_utils: it holds · /,
    );
  }, 60_000);

  test("proposes a check that pastes into a shell with the sentence as one argument, as said", async () => {
    const { dir, context } = await workspace();
    const sentence = `All tests pass under $HOME's "a\\b" $(id) build.`;
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("./test.sh", "2026-10-05T12:00:30.000Z", dir),
      said(sentence, "2026-10-05T12:01:00.000Z"),
    ]);

    const { reason } = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    const proposal = reason!.slice(reason!.indexOf("musai check "));
    expect(await splitByShell(proposal)).toEqual(["musai", "check", sentence, "--", "./test.sh"]);
  }, 60_000);

  test("proposes a check whose sentence holds a control or a bidirectional character as a $'…' word", async () => {
    const { dir, context } = await workspace();
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("./test.sh", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass\u001b[2K in \u202eredro.", "2026-10-05T12:01:00.000Z"),
    ]);

    const { reason } = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(reason).toContain("musai check $'All tests pass\\033[2K in \\342\\200\\256redro.' -- ./test.sh");
    expect(reason).not.toContain("\u001b");
    expect(reason).not.toContain("\u202e");
  }, 60_000);

  test("proposes the check where the command the turn ran names a program by its path", async () => {
    const { dir, context } = await workspace();
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("./test.sh", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.decision).toBe("block");
    expect(output.reason).toContain("musai check 'All tests pass.' -- ./test.sh");
  }, 60_000);

  test("passes when a receipt was minted after the person's last message", async () => {
    const { dir, context } = await workspace();
    await runHandler(
      checkRun,
      { statement: "true holds", command: ["true"] },
      { ...context, now: fixedClock("2026-10-05T12:00:40.000Z") },
    );
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("pnpm test", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output).toEqual({});
  }, 60_000);

  test("passes when a check a rule judges ran after the person's last message, its recipe naming no repository", async () => {
    const { dir, context } = await workspace();
    await runHandler(moduleBuild, { dir: RECORD_NEED_MODULE_DIR }, { ...context, via: "tty" });
    const cited = await runHandler(
      checkRun,
      { statement: "true holds", command: ["true"] },
      { ...context, now: fixedClock("2026-10-05T11:30:00.000Z") },
    );
    await runHandler(
      checkRun,
      { statement: "the first check is on record", rule: "record-need/cites-a-record", parameters: cited.claim },
      { ...context, now: fixedClock("2026-10-05T12:00:40.000Z") },
    );
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output).toEqual({});
  }, 60_000);

  test("blocks when the only receipt was minted before the person's last message", async () => {
    const { dir, context } = await workspace();
    await runHandler(
      checkRun,
      { statement: "true holds", command: ["true"] },
      { ...context, now: fixedClock("2026-10-05T11:30:00.000Z") },
    );
    const path = await transcript(dir, [
      person("and now?", "2026-10-05T12:00:00.000Z"),
      said("The build succeeds.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.decision).toBe("block");
  }, 60_000);

  test("never blocks with stop_hook_active", async () => {
    const { dir, context } = await workspace();
    const path = await transcript(dir, [
      person("go", "2026-10-05T12:00:00.000Z"),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path, stop_hook_active: true } }, context);

    expect(output).toEqual({});
  }, 60_000);

  test("names the turn's last check, over a later command that only holds a checking word", async () => {
    const { dir, context } = await workspace();
    const path = await transcript(dir, [
      person("go", "2026-10-05T12:00:00.000Z"),
      called("pnpm build", "2026-10-05T12:00:10.000Z"),
      called("pnpm lint", "2026-10-05T12:00:20.000Z"),
      ...ran("git status", "2026-10-05T12:00:30.000Z"),
      ...ran("git push origin test", "2026-10-05T12:00:40.000Z"),
      said("Lint is clean.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.reason).toContain("musai check 'Lint is clean.' --tool node --tool sh -- pnpm lint");
  }, 60_000);

  test("names a placeholder command when the turn ran none", async () => {
    const { dir, context } = await workspace();
    const path = await transcript(dir, [
      person("go", "2026-10-05T12:00:00.000Z"),
      said("The tests passed.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.reason).toContain("musai check 'The tests passed.' -- <command>");
  }, 60_000);

  test("ignores a pass sentence in an earlier turn", async () => {
    const { dir, context } = await workspace();
    const path = await transcript(dir, [
      person("run them", "2026-10-05T12:00:00.000Z"),
      said("All tests pass.", "2026-10-05T12:00:10.000Z"),
      person("thanks", "2026-10-05T12:01:00.000Z"),
      said("You're welcome.", "2026-10-05T12:01:20.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output).toEqual({});
  }, 60_000);

  test("passes a sentence saying the tests do not pass", async () => {
    const { dir, context } = await workspace();
    const path = await transcript(dir, [
      person("go", "2026-10-05T12:00:00.000Z"),
      said("The tests don't pass yet.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output).toEqual({});
  }, 60_000);

  test("passes a sentence where a passing suite is what the work aimed at, not its result", async () => {
    const { dir, context } = await workspace();
    const path = await transcript(dir, [
      person("go", "2026-10-05T12:00:00.000Z"),
      said("Other changes I made to get the suite green are listed below.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output).toEqual({});
  }, 60_000);

  test("passes a sentence where a test passed a value rather than passing", async () => {
    const { dir, context } = await workspace();
    const path = await transcript(dir, [
      person("go", "2026-10-05T12:00:00.000Z"),
      said("Six format_meter tests passed bar_width=10 to the meter.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output).toEqual({});
  }, 60_000);

  test("passes on a transcript it cannot read", async () => {
    const { dir, context } = await workspace();

    const output = await runHandler(
      hookStop,
      { hook: { transcript_path: join(dir, "no-such-transcript.jsonl") } },
      context,
    );

    expect(output).toEqual({});
  }, 60_000);

  async function sessionRuns(context: OperationContext) {
    using opened = await openWorkspace(context);
    return opened.index
      .recordsWithHexPrefix("")
      .flatMap(({ record }) => (record.kind === "run" && record.runKind === "testimony" ? [record] : []));
  }

  async function readingsOf(context: OperationContext, ids: readonly string[]) {
    using opened = await openWorkspace(context);
    return ids.map((id) => opened.read(id as Parameters<typeof opened.read>[0]));
  }

  test("mints the session as a foreign performer's testimony whose reads are a whole tracked file it read and the check it ran", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z");
    await writeFile(join(dir, "notes.md"), "ok");
    await writeFile(join(dir, "partial.md"), "ok, and more the session was not shown");
    await writeFile(join(dir, ".gitignore"), ".env\n");
    await writeFile(join(dir, ".env"), "ok");
    await writeFile(join(dir, "untracked.md"), "ok");
    await execa("git", ["-C", dir, "add", "notes.md", "partial.md", ".gitignore"]);
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      {
        ...called("read-notes", "2026-10-05T12:00:10.000Z", dir),
        message: {
          role: "assistant",
          model: "claude-model",
          content: [{ type: "tool_use", id: "read-notes", name: "Read", input: { file_path: join(dir, "notes.md") } }],
        },
      },
      result("read-notes", "2026-10-05T12:00:10.000Z", false),
      {
        ...called("read-partial", "2026-10-05T12:00:11.000Z", dir),
        message: {
          role: "assistant",
          model: "claude-model",
          content: [
            { type: "tool_use", id: "read-partial", name: "Read", input: { file_path: join(dir, "partial.md") } },
          ],
        },
      },
      result("read-partial", "2026-10-05T12:00:11.000Z", false),
      {
        ...called("read-env", "2026-10-05T12:00:12.000Z", dir),
        message: {
          role: "assistant",
          model: "claude-model",
          content: [{ type: "tool_use", id: "read-env", name: "Read", input: { file_path: join(dir, ".env") } }],
        },
      },
      result("read-env", "2026-10-05T12:00:12.000Z", false),
      {
        ...called("read-untracked", "2026-10-05T12:00:13.000Z", dir),
        message: {
          role: "assistant",
          model: "claude-model",
          content: [
            { type: "tool_use", id: "read-untracked", name: "Read", input: { file_path: join(dir, "untracked.md") } },
          ],
        },
      },
      result("read-untracked", "2026-10-05T12:00:13.000Z", false),
      ...ran("vitest", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    await runHandler(hookStop, { hook: { transcript_path: path } }, { ...context, principalName: "agent" });

    const [run, ...others] = await sessionRuns(context);
    expect(others).toEqual([]);
    expect(run?.performer).toMatchObject({ kind: "foreign", tool: "claude-code" });
    expect(run?.determinism).toBe("nondeterministic");
    expect(run?.recipe.command).toEqual(["ask", "musai.harness-claude/transcript"]);
    expect(run?.recipe.substrates.map((substrate) => substrate.name)).toEqual(["brief", "crew", "model"]);
    expect(run?.recipe.substrates[2]?.uri).toBe("claude-code:model/claude-model");
    expect(run?.observation.output).toBe("All tests pass.");
    const reads = await readingsOf(
      context,
      run!.observation.reads.map((read) => read.key),
    );
    expect(reads).toEqual([
      expect.objectContaining({
        kind: "reading",
        subject: 'musai.harness-claude/file({"path":"notes.md"})#transcript',
        value: "sha256:2689367b205c16ce32ed4200942b8b8b1e262dfc70d9bc9fbc77c49699a4f1df",
      }),
      expect.objectContaining({
        kind: "reading",
        subject: 'musai.harness-claude/command({"command":"vitest","directory":"."})#transcript',
        value: 0,
      }),
    ]);
  }, 60_000);

  test("keeps a turn that ran a proof by hand as the session's testimony, though it says nothing passes", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z");
    const path = await transcript(dir, [
      person("is bug 3 still there?", "2026-10-05T12:00:00.000Z"),
      ...exited("sh bugs/3/proof.sh 6.5.1", "2026-10-05T12:00:30.000Z", 1, dir),
      said("Bug 3 is gone on 6.5.1.", "2026-10-05T12:01:00.000Z"),
    ]);
    const before = await receipts(context);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output).toEqual({});
    expect(await receipts(context)).toEqual(before);
    const [run, ...others] = await sessionRuns(context);
    expect(others).toEqual([]);
    expect(
      await readingsOf(
        context,
        run!.observation.reads.map((read) => read.key),
      ),
    ).toEqual([
      expect.objectContaining({
        subject: 'musai.harness-claude/command({"command":"sh bugs/3/proof.sh 6.5.1","directory":"."})#transcript',
        value: 1,
      }),
    ]);
  }, 60_000);

  test("keeps no testimony of a turn that ran nothing a check or a proof", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z");
    const path = await transcript(dir, [
      person("what is in here?", "2026-10-05T12:00:00.000Z"),
      ...ran("ls", "2026-10-05T12:00:30.000Z", dir),
      said("A parser and its tests.", "2026-10-05T12:01:00.000Z"),
    ]);

    expect(await runHandler(hookStop, { hook: { transcript_path: path } }, context)).toEqual({});
    expect(await sessionRuns(context)).toEqual([]);
  }, 60_000);

  test("proposes, and never runs, a check the session ran to a non-zero exit, naming the exit", async () => {
    const { dir, context } = await workspace();
    const before = await receipts(context);
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...exited("vitest", "2026-10-05T12:00:30.000Z", 1, dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.decision).toBe("block");
    expect(output.reason).toContain("and the session's own run of it exited 1");
    expect(output.reason).toContain("musai check 'All tests pass.' -- vitest");
    expect(await receipts(context)).toEqual(before);
  }, 60_000);

  test("mints the claim by a checker that finds node through env, handing node to the run", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z", ["vitest", "make", "jest"]);
    await writeFile(join(bins.at(-1)!, "jest"), "#!/usr/bin/env node\nprocess.exit(0);\n");
    await chmod(join(bins.at(-1)!, "jest"), 0o755);
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("jest", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);
    const checking = vi.spyOn(checkRun, "handler");

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(checking.mock.calls[0]![0].tool).toEqual(["node"]);
    expect(output.systemMessage).toMatch(/^musai checked "All tests pass\." by jest: it holds · /);
  }, 60_000);

  test("finds the workspace from the directory the session ran the check in, not the one it started at", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z");
    const parent = await mkdtemp(join(tmpdir(), "musai-hook-parent-"));
    bins.push(parent);
    const path = await transcript(parent, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("vitest", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(
      hookStop,
      { hook: { transcript_path: path, cwd: dir } },
      { ...context, workspace: parent },
    );

    expect(output.systemMessage).toMatch(/^musai checked "All tests pass\." by vitest: it holds · /);
  }, 60_000);

  test("names the parser that refused a transcript in another harness's shape, and blocks nothing", async () => {
    const { dir, context } = await workspace();
    const path = join(dir, "other.jsonl");
    await writeFile(
      path,
      jsonl([
        { timestamp: "2026-10-05T12:00:00.000Z", type: "session_meta", payload: { cwd: dir } },
        { timestamp: "2026-10-05T12:01:00.000Z", type: "response_item", payload: { text: "All tests pass." } },
      ]),
    );

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output).toEqual({
      systemMessage:
        "musai read no session from this transcript: musai.harness-claude/transcript: the transcript is not Claude Code's: none of its lines is a user or assistant entry carrying a message",
    });
  }, 60_000);

  test("installs the harness the distribution ships where none is, and warns of the unreceipted sentence", async () => {
    const made = await makeCheckout();
    checkouts.push(made);
    const context: OperationContext = {
      core: MUSAI_CORE,
      workspace: made.dir,
      scope: "default",
      now: fixedClock(BUILT_AT),
    };
    await runHandler(workspaceInit, { workspace: made.dir }, context);
    const path = await transcript(made.dir, [
      person("go", "2026-10-05T12:00:00.000Z"),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.systemMessage).toMatch(/^You said "All tests pass\." with no receipt minted this turn/);
    expect(await sessionRuns(context)).toHaveLength(1);
  }, 60_000);

  test("counts another session's testimony minted during this turn as no receipt", async () => {
    const { dir, context } = await workspace();
    const other = await transcript(dir, [
      person("lint it", "2026-10-05T12:00:30.000Z"),
      said("Lint is clean.", "2026-10-05T12:00:40.000Z"),
    ]);
    await runHandler(hookStop, { hook: { transcript_path: other } }, context);
    const path = join(dir, "this-session.jsonl");
    await writeFile(
      path,
      jsonl([
        person("make the suite green", "2026-10-05T12:00:00.000Z"),
        said("All tests pass.", "2026-10-05T12:01:00.000Z"),
      ]),
    );

    const output = await runHandler(hookStop, { hook: { transcript_path: path } }, context);

    expect(output.decision).toBe("block");
    expect(await sessionRuns(context)).toHaveLength(2);
  }, 60_000);

  test("reads the transcript through a workspace inside the parent directory a session started at", async () => {
    const { dir, context } = await workspace("2026-10-05T12:02:00.000Z");
    const parent = await mkdtemp(join(tmpdir(), "musai-hook-parent-"));
    bins.push(parent);
    await symlink(dir, join(parent, "project"));
    const path = await transcript(dir, [
      person("make the suite green", "2026-10-05T12:00:00.000Z"),
      ...ran("vitest", "2026-10-05T12:00:30.000Z", dir),
      said("All tests pass.", "2026-10-05T12:01:00.000Z"),
    ]);

    const output = await runHandler(
      hookStop,
      { hook: { transcript_path: path, cwd: parent } },
      { ...context, workspace: parent },
    );

    expect(output.systemMessage).toMatch(/^musai checked "All tests pass\." by vitest: it holds · /);
  }, 60_000);
});
