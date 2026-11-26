import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type OperationContext, openWorkspace, runHandler } from "@musai/api-core";
import { type Checkout, fixedClock, makeCheckout } from "@musai/test-support";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { CHECK_CLAIM_TYPE, claimSlotNamed, namesHere, shortIdOf } from "../src/claim-ref.js";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { renderMarkdown } from "../src/ops/render.js";
import { workspaceInit } from "../src/ops/workspace.js";

const PASSES = ["node", "-e", "process.exit(0)"];

describe("one operator's workspace holding two repositories' check claims, read from a checkout of one", () => {
  let home: string;
  let ours: Checkout;
  let theirs: Checkout;
  let context: OperationContext;

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "musai-shared-workspace-"));
    ours = await makeCheckout("our repository");
    theirs = await makeCheckout("their repository");
    context = { core: MUSAI_CORE, workspace: home, scope: "default", now: fixedClock("2026-11-12T00:00:00.000Z") };
    await runHandler(workspaceInit, {}, context);
    await runHandler(checkRun, { statement: "tests pass", command: PASSES }, { ...context, checkout: ours.dir });
    await runHandler(checkRun, { statement: "tests pass", command: PASSES }, { ...context, checkout: theirs.dir });
    await runHandler(checkRun, { statement: "lint passes", command: PASSES }, { ...context, checkout: theirs.dir });
  }, 120_000);

  afterAll(async () => {
    await ours.cleanup();
    await theirs.cleanup();
    await rm(home, { recursive: true, force: true });
  });

  test("render lists the caller's repository's claims alone and counts the rest, saying where they list", async () => {
    const rendered = await runHandler(renderMarkdown, {}, { ...context, checkout: ours.dir });

    expect(rendered.claims?.map((claim) => claim.statement)).toEqual(["tests pass"]);
    expect(rendered.elsewhere).toBe(2);
    expect(rendered.markdown.split("\n").at(-1)).toBe(
      "2 claims over other repositories left out: `musai render` in a checkout of one lists its own.",
    );
  });

  test("render run in a folder outside any repository lists the folder's claims alone, counting the rest", async () => {
    const rendered = await runHandler(renderMarkdown, {}, { ...context, checkout: home });

    expect(rendered.claims).toEqual([]);
    expect(rendered.elsewhere).toBe(3);
  });

  test("a sentence both repositories check names the caller's repository's claim", async () => {
    using opened = await openWorkspace({ ...context, checkout: ours.dir });
    const subject = (await opened.repository())?.root;

    const slot = claimSlotNamed(opened.index, "tests pass", await namesHere(opened));

    const named = opened.index.claimAtSlot(slot)?.record;
    expect(named?.kind === "claim" && named.conditions["repository"]).toBe(subject);
  });

  test("a sentence both repositories check, named without a repository, is refused naming each claim's", async () => {
    using opened = await openWorkspace({ ...context, checkout: ours.dir });
    const slots = opened.index.claimSlotsRendering(CHECK_CLAIM_TYPE, "tests pass");

    expect(() => claimSlotNamed(opened.index, "tests pass")).toThrow(
      new RegExp(
        `names 2 claims as a sentence, one per repository: ${slots.map((slot) => `${shortIdOf(slot)} over git:[0-9a-f]{40}`).join(", ")}; run from a checkout of one, or name it by its short id`,
      ),
    );
  });
});
