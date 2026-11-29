import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { cloneCheckout, fixedClock, fixWorkspaceKey, makeCheckout } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { privateDeclare } from "../src/ops/private.js";
import { claimScript } from "../src/ops/script.js";
import { workspaceInit } from "../src/ops/workspace.js";
import { type ScriptPlan, type ScriptRun, scriptText } from "../src/script/render.js";

const scope = "default";
const now = fixedClock("2026-10-01T00:00:00.000Z");
const scratch: string[] = [];

afterEach(async () => {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function made(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}

/** A folder and a workspace beside it, the caller standing in the folder. */
async function folderWithWorkspace(): Promise<{ readonly folder: string; readonly context: OperationContext }> {
  const root = await made("musai-script-");
  const folder = join(root, "ledger");
  const workspace = join(root, "workspace");
  await mkdir(folder);
  await mkdir(workspace);
  await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });
  await fixWorkspaceKey(workspace);
  return {
    folder,
    context: { core: MUSAI_CORE, workspace, checkout: folder, scope, now, principalName: "operator" },
  };
}

const NODE_DIR = dirname(process.execPath);

/** Runs a script as a receiver would, in a directory of their own with nothing of the sender's. */
async function received(script: string, args: readonly string[] = [], path = `${NODE_DIR}${delimiter}/usr/bin:/bin`) {
  const dir = await made("musai-script-receiver-");
  await writeFile(join(dir, "check.sh"), script);
  const ran = await execa("sh", ["check.sh", ...args], {
    cwd: dir,
    reject: false,
    env: { PATH: path },
    extendEnv: false,
  });
  return Object.assign(ran, { dir });
}

describe("a claim's check as a plain script", () => {
  test("carries the files the check read as it read them and answers as the check did, with no musai", async () => {
    const { folder, context } = await folderWithWorkspace();
    await mkdir(join(folder, "bugs"));
    await writeFile(join(folder, "bugs", "proof.js"), "process.exit(require('./data.json').broken ? 0 : 1);\n");
    await writeFile(join(folder, "bugs", "data.json"), '{"broken": true}\n');
    await writeFile(join(folder, "unrelated.txt"), "never read\n");
    await runHandler(
      checkRun,
      { statement: "the parser is broken", command: ["node", "bugs/proof.js"], reads: ["bugs"] },
      context,
    );

    const output = await runHandler(claimScript, { claim: "the parser is broken" }, context);
    await writeFile(join(folder, "bugs", "data.json"), '{"broken": false}\n');
    const ran = await received(output.script!);

    expect(output.files).toStrictEqual(["bugs/data.json", "bugs/proof.js"]);
    expect(output.script).not.toContain("never read");
    expect(output.members).toStrictEqual([{ target: null, recorded: "holds" }]);
    expect(ran.exitCode).toBe(0);
    expect(ran.stderr).toContain("it holds");
  }, 120_000);

  test("unnamed, the script says nothing of what made it and still answers as the check did", async () => {
    const { folder, context } = await folderWithWorkspace();
    await writeFile(join(folder, "proof.js"), "process.exit(0);\n");
    await runHandler(checkRun, { statement: "it passes", command: ["node", "proof.js"], reads: ["proof.js"] }, context);

    const named = await runHandler(claimScript, { claim: "it passes" }, context);
    const unnamed = await runHandler(claimScript, { claim: "it passes", unnamed: true }, context);

    expect(named.script).toMatch(/^# .*musai/m);
    expect(unnamed.script).not.toMatch(/^# .*musai/m);
    expect((await received(unnamed.script!)).exitCode).toBe(0);
  }, 120_000);

  test("refuses a claim whose files moved since it ran, which no receipt answers for", async () => {
    const { folder, context } = await folderWithWorkspace();
    await writeFile(join(folder, "proof.js"), "process.exit(0);\n");
    const checked = await runHandler(
      checkRun,
      { statement: "it passes", command: ["node", "proof.js"], reads: ["proof.js"] },
      context,
    );
    await writeFile(join(folder, "proof.js"), "process.exit(1);\n");

    const refusal = await runHandler(claimScript, { claim: checked.short }, context).catch((error: unknown) => error);

    expect(refusal).toMatchObject({ reason: "invalid-input" });
    expect((refusal as Error).message).toContain("reads open (stale)");
  }, 120_000);

  test("answers each target, runs the control once, and reads a target undecided where the control does not answer as it must", async () => {
    const { folder, context } = await folderWithWorkspace();
    await writeFile(
      join(folder, "proof.js"),
      "const at = { buggy: 0, fixed: 1, broken: 0 }[process.argv[2]];\nprocess.exit(at ?? 2);\n",
    );
    await runHandler(
      checkRun,
      {
        statement: "bug 7 is present",
        command: ["node", "proof.js", "{target}"],
        reads: ["proof.js"],
        targets: ["buggy", "broken"],
        control: "fixed",
      },
      context,
    );

    const { script, members } = await runHandler(claimScript, { claim: "bug 7 is present" }, context);
    const all = await received(script!);
    const one = await received(script!, ["broken"]);
    const unknown = await received(script!, ["6.5.9"]);

    expect(members).toStrictEqual([
      { target: "broken", recorded: "holds" },
      { target: "buggy", recorded: "holds" },
    ]);
    expect(all.exitCode).toBe(0);
    expect(all.stderr.match(/== the control, fixed/g)).toHaveLength(1);
    expect(all.stderr).toContain("holds on: broken buggy");
    expect(one.exitCode).toBe(0);
    expect(one.stderr).not.toContain("== buggy");
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr).toContain("no target 6.5.9 here");
  }, 120_000);

  test("reads a failing check as exit 1 and a program missing on the receiver's PATH as undecided", async () => {
    const { folder, context } = await folderWithWorkspace();
    await writeFile(join(folder, "proof.js"), "process.exit(1);\n");
    await runHandler(
      checkRun,
      { statement: "the bug is present", command: ["node", "proof.js"], reads: ["proof.js"] },
      context,
    );

    const { script, members } = await runHandler(claimScript, { claim: "the bug is present" }, context);
    const decided = await received(script!);
    const lacking = await received(script!, [], "/usr/bin:/bin");

    expect(members).toStrictEqual([{ target: null, recorded: "fails" }]);
    expect(decided.exitCode).toBe(1);
    expect(decided.stderr).toContain("it does not hold");
    expect(lacking.exitCode).toBe(2);
    expect(lacking.stderr).toContain("this needs on PATH: node");
  }, 120_000);

  test("answers undecided, naming it, where the receiver lacks a utility the script itself runs with", async () => {
    const { folder, context } = await folderWithWorkspace();
    await writeFile(join(folder, "proof.js"), "process.exit(1);\n");
    await runHandler(
      checkRun,
      { statement: "the bug is present", command: ["node", "proof.js"], reads: ["proof.js"] },
      context,
    );
    const { script } = await runHandler(claimScript, { claim: "the bug is present" }, context);
    const bare = await made("musai-script-bare-path-");
    await symlink(process.execPath, join(bare, "node"));
    for (const program of ["sh", "awk", "cat", "env", "mkdir", "mktemp", "rm"]) {
      const found = await execa("sh", ["-c", `command -v ${program}`], { env: { PATH: "/usr/bin:/bin" } });
      await symlink(found.stdout, join(bare, program));
    }

    const lacking = await received(script!, [], bare);

    expect(lacking.exitCode).toBe(2);
    expect(lacking.stderr).toContain("this needs on PATH: sleep");
  }, 120_000);

  test("reads a printed value against the claim's expectation and tolerance", async () => {
    const { folder, context } = await folderWithWorkspace();
    await writeFile(join(folder, "p95.js"), "console.log('warming up');\nconsole.log('118.40');\n");
    await runHandler(
      checkRun,
      {
        statement: "p95 latency is 120 ms",
        command: ["node", "p95.js"],
        reads: ["p95.js"],
        expect: "120",
        within: "2%",
      },
      context,
    );

    const { script } = await runHandler(claimScript, { claim: "p95 latency is 120 ms" }, context);
    const ran = await received(script!);

    expect(ran.exitCode).toBe(0);
    expect(ran.stderr).toContain("-- read 118.40, which is 120 within 2%: holds");
  }, 120_000);

  test("refuses a file the folder keeps private, naming it", async () => {
    const { folder, context } = await folderWithWorkspace();
    await mkdir(join(folder, "notes"));
    await writeFile(join(folder, "notes", "proof.js"), "process.exit(0);\n");
    await runHandler(
      checkRun,
      { statement: "the notes check passes", command: ["node", "notes/proof.js"], reads: ["notes"] },
      context,
    );
    await runHandler(privateDeclare, { paths: ["notes/proof.js"] }, context);

    const refusal = await runHandler(claimScript, { claim: "the notes check passes" }, context).catch(
      (error: unknown) => error,
    );

    expect(refusal).toMatchObject({ reason: "invalid-input" });
    expect((refusal as Error).message).toContain("notes/proof.js is private there, never carried in a script");
  }, 120_000);

  test("a model's call writes only under the directory it stands in or the workspace, and never over a file", async () => {
    const { folder, context } = await folderWithWorkspace();
    await writeFile(join(folder, "proof.js"), "process.exit(0);\n");
    const { short } = await runHandler(
      checkRun,
      { statement: "it passes", command: ["node", "proof.js"], reads: ["proof.js"] },
      context,
    );
    const byModel: OperationContext = { ...context, via: "model" };
    const elsewhere = await made("musai-script-elsewhere-");
    await symlink(elsewhere, join(folder, "escape"));

    const outside = await runHandler(claimScript, { claim: short, out: "escape/check.sh" }, byModel).catch(
      (error: unknown) => error as Error,
    );
    const inside = await runHandler(claimScript, { claim: short, out: "bug.sh" }, byModel);
    const again = await runHandler(claimScript, { claim: short, out: "bug.sh" }, byModel).catch(
      (error: unknown) => error as Error,
    );

    expect((outside as Error).message).toContain("writes only under the directory it stands in or the workspace");
    expect(inside.path).toBe(join(folder, "bug.sh"));
    expect(await readFile(join(folder, "bug.sh"), "utf8")).toContain("sh bug.sh");
    expect((again as Error).message).toContain("already exists");
  }, 120_000);

  test("a check on a whole repository runs from the receiver's checkout and names the commit it ran at", async () => {
    const checkout = await makeCheckout("hello");
    const clone = await cloneCheckout(checkout);
    scratch.push(checkout.dir, clone.dir);
    const workspace = await made("musai-script-workspace-");
    await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });
    await fixWorkspaceKey(workspace);
    const context: OperationContext = { core: MUSAI_CORE, workspace, checkout: checkout.dir, scope, now };
    await runHandler(
      checkRun,
      {
        statement: "the tracked file says hello",
        command: ["node", "-e", "process.exit(require('fs').readFileSync('tracked.txt','utf8')==='hello'?0:1)"],
      },
      context,
    );

    const output = await runHandler(claimScript, { claim: "the tracked file says hello" }, context);
    await writeFile(join(clone.dir, "check.sh"), output.script!);
    const ran = await execa("sh", ["check.sh"], { cwd: clone.dir, reject: false });
    const outsideAny = await received(output.script!);

    expect(output.files).toStrictEqual([]);
    expect(output.checkout).toMatch(/^at commit [0-9a-f]{40}$/);
    expect(ran.exitCode).toBe(0);
    expect(outsideAny.exitCode).toBe(2);
    expect(outsideAny.stderr).toContain("run this from inside a checkout");
  }, 120_000);
});

/** One run on a single carried tree, answering yes on exit 0 and no on exit 1. */
function plainRun(command: readonly string[], overrides: Partial<ScriptRun> = {}): ScriptRun {
  return {
    command,
    workingDirectory: ".",
    environment: {},
    plain: [],
    secrets: [],
    tree: 0,
    images: [],
    deadlineSeconds: 60,
    answer: { kind: "exit", yes: 0, no: [1] },
    ...overrides,
  };
}

function planOf(run: ScriptRun, files: ScriptPlan["trees"][number], extra: Partial<ScriptPlan> = {}): ScriptPlan {
  return {
    statement: "it holds",
    checkedAt: "2026-10-01T00:00:00.000Z",
    made: "musai",
    members: [{ target: null, check: run, recorded: "holds" }],
    trees: [files],
    programs: ["sh"],
    engine: null,
    readings: [],
    ...extra,
  };
}

const text = (content: string) => new TextEncoder().encode(content);

describe("the script's own reading of a run", () => {
  test("writes every file byte for byte: binary, no final newline, a line equal to its delimiter, an executable, a link", async () => {
    const binary = new Uint8Array([0, 1, 2, 255, 10, 13]);
    const files = [
      { path: "bin.dat", mode: "100644", bytes: binary },
      { path: "short.txt", mode: "100644", bytes: text("no newline") },
      { path: "here.txt", mode: "100644", bytes: text("END_OF_FILE\n$HOME `x`\n") },
      { path: "run.sh", mode: "100755", bytes: text("#!/bin/sh\nexit 0\n") },
      { path: "link", mode: "120000", bytes: text("here.txt") },
      { path: "empty", mode: "100644", bytes: new Uint8Array() },
    ];
    const check = [
      "cmp -s bin.dat expected/bin.dat",
      "cmp -s short.txt expected/short.txt",
      "cmp -s here.txt expected/here.txt",
      "test -x run.sh",
      "test -L link",
      "test -f empty && test ! -s empty",
    ].join(" && ");
    const expected = files
      .filter(({ mode }) => mode !== "120000")
      .map(({ path, bytes }) => ({ path: `expected/${path}`, mode: "100644", bytes }));
    const plan = planOf(plainRun(["sh", "-c", check]), [...files, ...expected]);

    const ran = await received(scriptText(plan, "check.sh"));

    expect(ran.stderr).toContain("-- exit 0: holds");
    expect(ran.exitCode).toBe(0);
  }, 60_000);

  test("names a target holding shell syntax as text, never running it", async () => {
    const hostile = 'a"$(touch pwned)`touch pwned`';
    const run = plainRun(["sh", "-c", "exit 0"]);
    const plan = planOf(run, [], { members: [{ target: hostile, check: run, recorded: "holds" }] });

    const ran = await received(scriptText(plan, "check.sh"));
    const picked = await received(scriptText(plan, "check.sh"), [hostile]);

    expect(ran.exitCode).toBe(0);
    expect(ran.stderr).toContain(hostile);
    expect(picked.exitCode).toBe(0);
    expect(existsSync(join(ran.dir, "pwned"))).toBe(false);
    expect(existsSync(join(picked.dir, "pwned"))).toBe(false);
  }, 60_000);

  test("reads a run that outlives its deadline as undecided and ends it", async () => {
    const plan = planOf(plainRun(["sh", "-c", "sleep 30"], { deadlineSeconds: 1 }), []);

    const started = Date.now();
    const ran = await received(scriptText(plan, "check.sh"));

    expect(ran.exitCode).toBe(2);
    expect(ran.stderr).toContain("outlived its deadline");
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 60_000);

  test("hands a run nothing of the receiver's environment but a secret it names, and is undecided without it", async () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template
    const run = plainRun(["sh", "-c", 'test -n "$TOKEN" && test -z "${STRAY-}" && test "$MODE" = fast'], {
      secrets: ["TOKEN"],
      plain: [{ name: "MODE", value: "fast" }],
    });
    const script = scriptText(planOf(run, []), "check.sh");
    const dir = await made("musai-script-secret-");
    await writeFile(join(dir, "check.sh"), script);
    const env = { PATH: "/usr/bin:/bin", STRAY: "x" };

    const without = await execa("sh", ["check.sh"], { cwd: dir, reject: false, env, extendEnv: false });
    const given = await execa("sh", ["check.sh"], {
      cwd: dir,
      reject: false,
      env: { ...env, TOKEN: "s3cret" },
      extendEnv: false,
    });

    expect(without.exitCode).toBe(2);
    expect(without.stderr).toContain("the check reads TOKEN, a secret");
    expect(given.exitCode).toBe(0);
  }, 60_000);

  test("pins an image to the digest read, makes an absent tag, and is undecided on a moved tag unless run as tagged", async () => {
    const bin = await made("musai-script-engine-");
    const store = join(bin, "store");
    await mkdir(store);
    // An engine holding images as files named for their reference, each holding its id.
    await writeFile(
      join(bin, "docker"),
      [
        "#!/bin/sh",
        `store=${store}`,
        'key() { printf %s "$1" | tr "/:@" "___"; }',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template
        "ref=$(eval echo \\${$#})",
        'case "$1 $2" in',
        '  "image inspect") [ -f "$store/$(key "$ref")" ] || exit 1',
        '    case "$*" in *--format*) cat "$store/$(key "$ref")" ;; esac ;;',
        '  "pull "*) echo "sha256:aaa" > "$store/$(key "$ref")" ;;',
        '  "tag "*) cp "$store/$(key "$2")" "$store/$(key "$3")" ;;',
        "  *) exit 3 ;;",
        "esac",
      ].join("\n"),
    );
    await chmod(join(bin, "docker"), 0o755);
    const image = {
      tagged: "minidb:6.5.1",
      reference: "minidb@sha256:aaa",
      pulled: true,
      variable: "MUSAI_IMAGE_MINIDB",
    };
    const run = plainRun(["sh", "-c", 'test "$MUSAI_IMAGE_MINIDB" = minidb@sha256:aaa'], { images: [image] });
    const script = scriptText({ ...planOf(run, []), engine: "docker", programs: ["sh", "docker"] }, "check.sh");
    const path = `${bin}${delimiter}/usr/bin:/bin`;

    const fresh = await received(script, [], path);
    await writeFile(join(store, "minidb_6.5.1"), "sha256:bbb\n");
    const moved = await received(script, [], path);
    const asTagged = await received(script, ["--as-tagged"], path);

    expect(fresh.exitCode).toBe(0);
    expect(await readFile(join(store, "minidb_sha256_aaa"), "utf8")).toBe("sha256:aaa\n");
    expect(moved.exitCode).toBe(2);
    expect(moved.stderr).toContain("minidb:6.5.1 here is sha256:bbb, not sha256:aaa");
    expect(asTagged.exitCode).toBe(0);
  }, 60_000);
});
