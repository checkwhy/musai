import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { seatbeltHere } from "@musai/run";
import { readTrustBranch } from "@musai/store";
import { fixedClock, straceRuns } from "@musai/test-support";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { workspaceInit } from "../src/ops/workspace.js";

const scope = "default";
const now = fixedClock("2026-10-01T00:00:00.000Z");
const scratch: string[] = [];
const traceable = await straceRuns();
const enforceable = await seatbeltHere();

beforeEach(() => {
  vi.stubEnv("MUSAI_OBSERVE", undefined);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A folder holding a checker that reads one of two data files, in a workspace of its own. */
async function folder(): Promise<{ readonly workspace: string; readonly context: OperationContext }> {
  const root = await mkdtemp(join(tmpdir(), "musai-watched-"));
  scratch.push(root);
  const checkout = join(root, "folder");
  const workspace = join(root, "workspace");
  await mkdir(checkout);
  await mkdir(workspace);
  await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });
  await writeFile(join(checkout, "check.js"), "require('fs').readFileSync('used.json');\n");
  await writeFile(join(checkout, "used.json"), "{}\n");
  await writeFile(join(checkout, "unused.json"), "{}\n");
  return { workspace, context: { core: MUSAI_CORE, workspace, checkout, scope, now, via: "tty" } };
}

/** A directory holding every program on this process's `PATH` but `unshare`. */
async function pathWithoutIsolator(): Promise<string> {
  const bin = await mkdtemp(join(tmpdir(), "musai-watched-bin-"));
  scratch.push(bin);
  for (const directory of (process.env["PATH"] ?? "").split(delimiter)) {
    const names = await readdir(directory).catch(() => []);
    for (const name of names.filter((entry) => entry !== "unshare")) {
      await symlink(join(directory, name), join(bin, name)).catch(() => undefined);
    }
  }
  return bin;
}

describe.skipIf(!traceable)("a check watched where the command gets no namespace of its own", () => {
  test("still proposes the reads, and says the command could have forged its trace", async () => {
    const { context } = await folder();
    vi.stubEnv("PATH", await pathWithoutIsolator());

    const checked = await runHandler(
      checkRun,
      { statement: "the checker runs", command: ["node", "check.js"] },
      context,
    );

    expect(checked).toMatchObject({ label: "holds", reads: ["check.js", "used.json"] });
    expect(checked.observed).toMatchObject({ by: "strace", unguarded: true });
  }, 120_000);
});

describe.skipIf(!traceable)("a check watched in a namespace of its own", () => {
  test("says nothing of a forged trace", async () => {
    const { context } = await folder();

    const checked = await runHandler(
      checkRun,
      { statement: "the checker runs", command: ["node", "check.js"] },
      context,
    );

    expect(checked.observed).toMatchObject({ by: "strace" });
    expect(checked.observed).not.toHaveProperty("unguarded");
  }, 120_000);
});

describe.skipIf(!traceable)("a check naming no reads watches its run once", () => {
  test("declares on its claim the programs the watched run ran, writing nothing to the toolset", async () => {
    const { workspace, context } = await folder();
    const command = ["sh", "-c", "node check.js"];

    const checked = await runHandler(checkRun, { statement: "the checker runs", command }, context);

    expect(checked).toMatchObject({ label: "holds", reads: ["check.js", "used.json"], toolsAdded: [] });
    expect(checked.tools.map(({ name }) => name)).toEqual(["sh", "node"]);
    expect((await readTrustBranch({ gitDir: join(workspace, ".musai") })).config.values["tools"]).toBeUndefined();
  }, 120_000);

  test("checks a claim it already made on the reads it stands on, watching again only when asked", async () => {
    const { context } = await folder();
    const input = { statement: "the checker runs", command: ["node", "check.js"] };
    await runHandler(checkRun, input, context);

    const again = await runHandler(checkRun, input, context);
    const rewatched = await runHandler(checkRun, { ...input, watch: true }, context);

    expect(again.observed).toBeUndefined();
    expect(again.reads).toEqual(["check.js", "used.json"]);
    expect(rewatched.observed).toMatchObject({ by: "strace" });
  }, 120_000);

  test("refuses a watched run the caller's budget ended, and does not run it again in the folder", async () => {
    const { context } = await folder();
    const log = join(context.checkout!, "..", "runs.log");
    // Slow only while watched, as pid 1 of its namespace, so a second run there would hold.
    const slowWhenTraced =
      `require('fs').appendFileSync(${JSON.stringify(log)}, 'ran\\n');` +
      "if (process.pid === 1) setTimeout(() => {}, 60000); else require('fs').readFileSync('used.json');";

    const checked = runHandler(
      checkRun,
      { statement: "the checker is slow when watched", command: ["node", "-e", slowWhenTraced] },
      { ...context, runTimeoutMs: 3000 },
    );

    await expect(checked).rejects.toMatchObject({ reason: "over-budget" });
    expect((await readFile(log, "utf8")).split("\n").filter((line) => line !== "")).toHaveLength(1);
  }, 120_000);
});

describe.skipIf(!traceable)("a check naming reads is compared with the run it watched", () => {
  test("names each named read the run never touched, which would stale the claim for nothing", async () => {
    const { context } = await folder();

    const checked = await runHandler(
      checkRun,
      { statement: "the checker runs", command: ["node", "check.js"], reads: ["check.js", "used.json", "unused.json"] },
      context,
    );

    expect(checked).toMatchObject({ label: "holds", unusedReads: ["unused.json"] });
    expect(checked.hint).toContain("a run watched by strace never touched: unused.json");
  }, 120_000);

  test("names nothing where every named read was touched", async () => {
    const { context } = await folder();

    const checked = await runHandler(
      checkRun,
      { statement: "the checker runs", command: ["node", "check.js"], reads: ["check.js", "used.json"] },
      context,
    );

    expect(checked.label).toBe("holds");
    expect(checked).not.toHaveProperty("unusedReads");
  }, 120_000);
});

describe.runIf(enforceable)("a check naming reads is held to them by sandbox-exec", () => {
  test("names each read outside them the run was denied, as the likely cause of a failure", async () => {
    const { context } = await folder();

    const checked = await runHandler(
      checkRun,
      { statement: "the checker runs", command: ["node", "check.js"], reads: ["check.js"] },
      context,
    );

    expect(checked).toMatchObject({ label: "fails", missedReads: ["used.json"] });
    expect(checked.hint).toContain("outside --reads, which sandbox-exec denied: used.json");
  }, 120_000);

  test("names nothing where the run read only what was named", async () => {
    const { context } = await folder();

    const checked = await runHandler(
      checkRun,
      { statement: "the checker runs", command: ["node", "check.js"], reads: ["check.js", "used.json"] },
      context,
    );

    expect(checked.label).toBe("holds");
    expect(checked).not.toHaveProperty("missedReads");
  }, 120_000);
});

describe.runIf(enforceable)("a check naming no reads is watched by sandbox-exec", () => {
  test("stands on the files the watched run read", async () => {
    const { context } = await folder();

    const checked = await runHandler(
      checkRun,
      { statement: "the checker runs", command: ["node", "check.js"] },
      context,
    );

    expect(checked).toMatchObject({ label: "holds", reads: ["check.js", "used.json"] });
    expect(checked.observed).toMatchObject({ by: "sandbox-exec" });
    expect(checked.observed).not.toHaveProperty("lost");
  }, 120_000);

  test("stands on the whole folder where a run denied all else read a file the watch never saw", async () => {
    const { context } = await folder();
    const seen = join(context.checkout!, "..", "seen");
    const readsOnlyAgain =
      `const fs = require('fs'); if (fs.existsSync(${JSON.stringify(seen)})) fs.readFileSync('used.json');` +
      ` else fs.writeFileSync(${JSON.stringify(seen)}, '');`;

    const checked = await runHandler(
      checkRun,
      { statement: "the checker reads more the second time", command: ["node", "-e", readsOnlyAgain] },
      context,
    );

    expect(checked.reads).toBeUndefined();
    expect(checked.observed).toMatchObject({ by: "sandbox-exec", lost: ["used.json"] });
  }, 120_000);
});
