import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type OperationContext, runHandler, validateOperationOutput } from "@musai/api-core";
import { type PerformedRunRecord, performedRun, type RunRecord, textOf } from "@musai/records";
import { MUSAI_DIR, Store } from "@musai/store";
import { CLEAN_MODULE_RULE, copyCleanModule, fixedClock, makeCheckout, receiptIds } from "@musai/test-support";
import { describe, expect, onTestFinished, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { moduleBuild, moduleTest } from "../src/ops/module.js";
import { workspaceInit } from "../src/ops/workspace.js";

const now = fixedClock("2026-10-11T00:00:00.000Z");
const SCOPE = "default";
const RULE = CLEAN_MODULE_RULE;
const SHIPPED_COMMAND = "process.stdout.write('ok')";
const SHIPPED_REASON = "the run exited cleanly";
const PRINTS_CWD = "process.stdout.write(process.cwd())";
const WRITES_INTO_TREE = "require('fs').writeFileSync('written.txt', 'x')";
const STATEMENT = "the module's command exits cleanly";

/** A project's workspace with a module installed from its source edited to run `command`. */
async function installedBesideProject(command = PRINTS_CWD) {
  const checkout = await makeCheckout("hello");
  onTestFinished(() => checkout.cleanup());
  const moduleDir = await copyCleanModule();
  onTestFinished(() => rm(moduleDir, { recursive: true, force: true }));
  const author: OperationContext = {
    core: MUSAI_CORE,
    workspace: checkout.dir,
    scope: SCOPE,
    now,
    principalName: "operator",
  };
  await runHandler(workspaceInit, { workspace: checkout.dir }, author);

  const source = join(moduleDir, "module.ts");
  await writeFile(source, (await readFile(source, "utf8")).replace(SHIPPED_COMMAND, command));
  await runHandler(moduleBuild, { dir: moduleDir }, { ...author, via: "tty" });

  const gitDir = join(checkout.dir, MUSAI_DIR);
  const store = new Store({ ctx: { gitDir }, scope: SCOPE, now });
  return { project: checkout.dir, gitDir, store, author };
}

async function cwdRuns(store: Store): Promise<PerformedRunRecord[]> {
  const runs = await Promise.all(
    (await receiptIds(store)).map(async (id) => performedRun(id, (await store.read(id, "run")) as RunRecord)),
  );
  return runs.filter((run) => run.recipe.command[2] === PRINTS_CWD);
}

describe("a module edited and installed from its source judges a claim checked by its rule", () => {
  test("its run stands in the project's working tree, never the filesystem root", async () => {
    const { store, author } = await installedBesideProject();

    const checked = await runHandler(checkRun, { statement: STATEMENT, rule: RULE }, author);

    expect([checked.label, checked.reason]).toEqual(["holds", null]);
    const [run] = await cwdRuns(store);
    expect(run!.recipe.workingDirectory).toBe(".");
    expect(textOf(run!.observation.output, "the module's run's cwd")).toBe("[path:run]");
  }, 240_000);

  test("a hint names what the rule's run wrote into the tree it read", async () => {
    const { author } = await installedBesideProject(WRITES_INTO_TREE);

    const checked = await runHandler(checkRun, { statement: STATEMENT, rule: RULE }, author);

    expect(checked.label).toBe("holds");
    expect(checked.hint).toContain("the tree moved while the command ran");
    expect(checked.hint).toContain("written.txt");
  }, 240_000);
});

describe("a module test's answer", () => {
  test("is held to its closed output schema, which refuses a stray field at any depth", async () => {
    const checkout = await makeCheckout("hello");
    onTestFinished(() => checkout.cleanup());
    const moduleDir = await copyCleanModule();
    onTestFinished(() => rm(moduleDir, { recursive: true, force: true }));
    const author: OperationContext = {
      core: MUSAI_CORE,
      workspace: checkout.dir,
      scope: SCOPE,
      now,
      principalName: "operator",
    };
    await runHandler(workspaceInit, { workspace: checkout.dir }, author);

    const passed = await runHandler(moduleTest, { dir: moduleDir }, author);
    const source = join(moduleDir, "module.ts");
    await writeFile(source, (await readFile(source, "utf8")).replace(SHIPPED_REASON, "a reason its golden lacks"));
    const tested = await runHandler(moduleTest, { dir: moduleDir }, author);
    const failed = tested.results.find((candidate) => candidate.mismatches.length > 0)!;

    expect(passed.ok).toBe(true);
    expect(tested.ok).toBe(false);
    expect(failed.mismatches[0]).toMatchObject({ half: "response", path: "$.reason" });
    expect(validateOperationOutput(moduleTest, passed)).toEqual({ ok: true });
    expect(validateOperationOutput(moduleTest, tested)).toEqual({ ok: true });
    for (const stray of [
      { ...tested, stray: 1 },
      { ...tested, results: [{ ...failed, mismatches: [{ ...failed.mismatches[0]!, stray: 1 }] }] },
    ]) {
      expect(validateOperationOutput(moduleTest, stray)).toMatchObject({ ok: false });
    }
  }, 240_000);
});
