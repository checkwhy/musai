import { type OperationContext, openWorkspace, runHandler } from "@musai/api-core";
import { type ShippedModule, versionString } from "@musai/records";
import { type Checkout, fixedClock, makeCheckout } from "@musai/test-support";
import { afterEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { checkRun } from "../src/ops/check.js";
import { claimStatus } from "../src/ops/claim.js";
import { workspaceInit } from "../src/ops/workspace.js";

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

/** This musai as a later release sees it: the same modules, the core under another version. */
async function laterRelease(): Promise<readonly ShippedModule[]> {
  const shipped = (await MUSAI_CORE.shipped?.()) ?? [];
  return shipped.map((module) => (module.name === "musai.core" ? { ...module, version: versionString("9") } : module));
}

async function claimedThenUpgraded(): Promise<{ readonly later: OperationContext; readonly notices: string[] }> {
  const checkout = await makeCheckout("hello");
  checkouts.push(checkout);
  const now = fixedClock("2026-10-05T12:00:00.000Z");
  const context: OperationContext = { core: MUSAI_CORE, workspace: checkout.dir, scope: "default", now };
  await runHandler(workspaceInit, { workspace: checkout.dir }, context);
  await runHandler(checkRun, { statement: "true holds", command: ["true"] }, context);
  const notices: string[] = [];
  const later: OperationContext = {
    ...context,
    core: { ...MUSAI_CORE, shipped: laterRelease },
    reportNotice: (notice) => {
      notices.push(notice);
    },
  };
  return { later, notices };
}

describe("a musai upgraded over a workspace an earlier release made", () => {
  test("reads its claims by this build's core, installed as it opens, and says so", async () => {
    const { later, notices } = await claimedThenUpgraded();

    const status = await runHandler(claimStatus, {}, later);

    expect(status.members?.map(({ label }) => label)).toEqual(["holds"]);
    expect(notices).toEqual(["installed this musai's build of musai.core over the other build held here"]);
    using opened = await openWorkspace(later);
    expect(opened.index.installedModuleRecords().find(({ name }) => name === "musai.core")?.version).toBe("9");
  });

  test("a plan installs nothing and names the other build and musai init", async () => {
    const { later, notices } = await claimedThenUpgraded();

    using opened = await openWorkspace({ ...later, mode: "plan" });

    expect(opened.index.installedModuleRecords().find(({ name }) => name === "musai.core")?.version).not.toBe("9");
    expect(notices).toEqual(["musai.core here is another build than this musai ships; musai init installs this one"]);
  });
});
