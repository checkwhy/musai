import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { type Checkout, fixedClock, makeCheckout } from "@musai/test-support";
import { afterEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { configSet } from "../src/ops/config.js";
import { view } from "../src/ops/view.js";
import { workspaceInit } from "../src/ops/workspace.js";

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

async function workspace(): Promise<{ readonly dir: string; readonly context: OperationContext }> {
  const checkout = await makeCheckout("hello");
  checkouts.push(checkout);
  const context: OperationContext = {
    core: MUSAI_CORE,
    workspace: checkout.dir,
    scope: "default",
    now: fixedClock("2026-10-05T12:00:00.000Z"),
  };
  await runHandler(workspaceInit, { workspace: checkout.dir }, context);
  return { dir: checkout.dir, context };
}

describe("view: the claims here as a page a person reads", () => {
  test("writes each claim with its verdict, the command behind it and how to ask why, escaping what was said", async () => {
    const { dir, context } = await workspace();
    await runHandler(checkRun, { statement: "<b>true</b> holds", command: ["true"] }, context);
    await runHandler(checkRun, { statement: "false holds", command: ["false"] }, context);
    const out = join(dir, "page.html");

    const output = await runHandler(view, { out }, context);
    const page = await readFile(out, "utf8");
    await rm(out);

    expect(output).toMatchObject({ file: out, claims: 2, holds: 1, loosened: [] });
    expect(page).toContain("&#60;b&#62;true&#60;/b&#62; holds");
    expect(page).not.toContain("<b>true</b>");
    expect(page).toMatch(/<li class="fails"><span class="label">fails<\/span><span class="sentence">false holds/);
    expect(page).toMatch(/<code>musai why [0-9a-f]{12}<\/code>/);
  }, 120_000);

  test("heads the page with every loosened gate", async () => {
    const { dir, context } = await workspace();
    await runHandler(configSet, { key: "gates", value: '{"stop.ci":"off"}' }, { ...context, via: "tty" });
    const out = join(dir, "page.html");

    const output = await runHandler(view, { out }, context);

    expect(output.loosened).toEqual(["stop.ci off"]);
    expect(await readFile(out, "utf8")).toContain("Loosened gates: stop.ci off");
    await rm(out);
  }, 120_000);
});

describe("view: a world beside the claims", () => {
  test("shows a world's overview and counts its statements no person attested", async () => {
    const { dir, context } = await workspace();
    await runHandler(workspaceInit, { workspace: dir, modules: ["musai.world"] }, context);
    const out = join(dir, "page.html");

    const output = await runHandler(view, { out, world: "empty" }, context);
    const page = await readFile(out, "utf8");
    await rm(out);

    expect(output).toMatchObject({ claims: 0, unreviewed: 0 });
    expect(page).toContain("world empty · 0 statements, 0 attested by a person, 0 by none");
    expect(page).toMatch(/<pre>empty: 0 moment\(s\)/);
  }, 120_000);

  test("refuses a world where no world module is installed, naming how to install one", async () => {
    const { dir, context } = await workspace();

    await expect(runHandler(view, { out: join(dir, "page.html"), world: "empty" }, context)).rejects.toThrow(
      /musai init --modules musai.world/,
    );
  }, 120_000);
});
