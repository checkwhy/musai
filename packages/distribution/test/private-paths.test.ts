import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { fixedClock, fixWorkspaceKey } from "@musai/test-support";
import { afterEach, describe, expect, test, vi } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { REGISTRY } from "../src/index.js";
import { declarePrivateWithConfirmation } from "../src/mcp/private-tool.js";
import { checkRun } from "../src/ops/check.js";
import { privateDeclare } from "../src/ops/private.js";
import { workspaceInit } from "../src/ops/workspace.js";

const scope = "default";
const now = fixedClock("2026-10-01T00:00:00.000Z");
const scratch: string[] = [];

afterEach(async () => {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A writer's folder holding a checker, its data and a manuscript, in a workspace of its own. */
async function notebook(): Promise<{ readonly root: string; readonly context: OperationContext }> {
  const root = await mkdtemp(join(tmpdir(), "musai-private-"));
  scratch.push(root);
  const folder = join(root, "notebook");
  const workspace = join(root, "workspace");
  await mkdir(join(folder, "manuscript"), { recursive: true });
  await mkdir(workspace);
  await runHandler(workspaceInit, { workspace }, { core: MUSAI_CORE, workspace, scope, now });
  await fixWorkspaceKey(workspace);
  await writeFile(join(folder, "check.js"), "require('fs').readFileSync('canon.json');\n");
  await writeFile(join(folder, "canon.json"), "{}\n");
  await writeFile(join(folder, "manuscript", "chapter-1.txt"), "it was a dark night\n");
  return {
    root,
    context: { core: MUSAI_CORE, workspace, checkout: folder, scope, now, principalName: "author", via: "tty" },
  };
}

function refusalOf(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (error: unknown) => error as Error,
  );
}

describe("a folder's private paths are never read into a claim or carried in a bundle", () => {
  test("anyone adds a private path, in its one spelling, and only a person's elicited answer takes one off", async () => {
    const { context } = await notebook();

    const added = await runHandler(privateDeclare, { paths: ["./manuscript/"] }, { ...context, via: "model" });
    const byModel = await refusalOf(
      runHandler(privateDeclare, { paths: ["manuscript"], remove: true }, { ...context, via: "model" }),
    );
    const atTerminal = await refusalOf(runHandler(privateDeclare, { paths: ["manuscript"], remove: true }, context));
    const byPerson = await runHandler(
      privateDeclare,
      { paths: ["manuscript"], remove: true },
      { ...context, via: "elicitation" },
    );

    expect(added).toEqual({ paths: ["manuscript"], added: ["manuscript"], removed: [] });
    expect(byModel).toMatchObject({ reason: "not-authorised" });
    expect(atTerminal).toMatchObject({ reason: "not-authorised" });
    expect(atTerminal.message).toContain("the prompt an MCP client shows them");
    expect(byPerson).toEqual({ paths: [], added: [], removed: ["manuscript"] });
  }, 120_000);

  test("over MCP a path comes off only where the person confirms it on the client's prompt", async () => {
    const { context } = await notebook();
    const asking = (content: string) => ({
      elicitInput: vi.fn().mockResolvedValue({ action: "accept", content: { answer: content } }),
      getClientCapabilities: () => ({ elicitation: { form: {} } }),
    });
    const removal = { paths: ["manuscript"], remove: true };
    await declarePrivateWithConfirmation(REGISTRY, asking("remove"), context, { paths: ["manuscript"] });

    const mute = { elicitInput: vi.fn(), getClientCapabilities: () => ({}) };
    const unasked = await declarePrivateWithConfirmation(REGISTRY, mute, context, removal);
    const keeping = asking("keep");
    const kept = await declarePrivateWithConfirmation(REGISTRY, keeping, context, removal);
    const confirming = asking("remove");
    const removed = await declarePrivateWithConfirmation(REGISTRY, confirming, context, removal);

    expect(mute.elicitInput).not.toHaveBeenCalled();
    expect(unasked.structuredContent).toMatchObject({ paths: ["manuscript"], removed: [], confirmation: "unasked" });
    expect(kept.structuredContent).toMatchObject({ paths: ["manuscript"], removed: [], confirmation: "keep" });
    expect(keeping.elicitInput.mock.calls[0]![0].message).toContain("Take manuscript off the private paths?");
    expect(removed.structuredContent).toEqual({ paths: [], added: [], removed: ["manuscript"] });
  }, 120_000);

  test("refuses a check whose reads take in a private path, or that would stand on the whole folder", async () => {
    const { context } = await notebook();
    await runHandler(privateDeclare, { paths: ["manuscript"] }, context);
    const command = ["node", "check.js"];

    const whole = await refusalOf(runHandler(checkRun, { statement: "the canon reads", command }, context));
    const named = await refusalOf(
      runHandler(checkRun, { statement: "the canon reads", command, reads: ["check.js", "manuscript"] }, context),
    );
    const outside = await runHandler(
      checkRun,
      { statement: "the canon reads", command, reads: ["check.js", "canon.json"] },
      context,
    );

    expect(whole.message).toContain("it would stand on the whole folder, and manuscript is private here");
    expect(named.message).toContain("reads names manuscript, and manuscript is private here");
    expect(outside.label).toBe("holds");
  }, 120_000);
});
