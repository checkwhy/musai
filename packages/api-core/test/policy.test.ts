import type { OperationPlan } from "@musai/modules";
import { CURRENT_SCHEMA_VERSIONS, type RecordId, recordId, versionString } from "@musai/records";
import { FIXTURE_CORE, writeTrustFile } from "@musai/test-support";
import { POLICY_FILE } from "@musai/trust";
import { describe, expect, test } from "vitest";
import { openWorkspace } from "../src/open-workspace.js";
import { type AdmittedDeclaration, admitPlan, admitPlanRecordingRefusal } from "../src/plan.js";
import type { Workspace } from "../src/workspace.js";
import { FIXTURE_CLOCK, type FixtureWorkspace, fixtureWorkspace, refusalOf } from "./fixture-distribution.js";

const FETCHING: OperationPlan = {
  put: [],
  attest: [],
  needs: [{ kind: "fetch", recipe: { locator: "https://registry.test/v2/", headers: [], names: [] } }],
};

const CONTRIBUTED: AdmittedDeclaration = {
  id: "fixture-images/read",
  version: versionString("1"),
  effect: "performs",
  authority: null,
  contributed: true,
};

async function withPolicy(workspace: FixtureWorkspace, policy: Record<string, unknown>): Promise<Workspace> {
  const ctx = { gitDir: `${workspace.dir}/.musai` };
  await writeTrustFile(ctx, POLICY_FILE, JSON.stringify(policy));
  return workspace.keep(
    await openWorkspace({ core: FIXTURE_CORE, workspace: workspace.dir, scope: workspace.scope, now: FIXTURE_CLOCK }),
  );
}

describe("the policy is checked before every mint and effect a plan asks for", () => {
  test("refuses a module's fetch before it is made unless the trust branch grants the module that host", async () => {
    const workspace = await fixtureWorkspace();
    const ungranted = await withPolicy(workspace, {});
    const refusal = await refusalOf(() => admitPlan(FETCHING, CONTRIBUTED, ungranted, undefined));
    expect(refusal).toMatchObject({ about: ["fixture-images/read@1", "modules.network"] });

    const granted = await withPolicy(workspace, { "modules.network": ["fixture-images"] });
    expect(admitPlan(FETCHING, CONTRIBUTED, granted, undefined)).toBeUndefined();
    const pinned = await withPolicy(workspace, {
      "modules.network": ["fixture-images"],
      "hosts.allow": { "fixture-images": ["mirror.test"] },
    });
    const elsewhere = await refusalOf(() => admitPlan(FETCHING, CONTRIBUTED, pinned, undefined));
    expect(elsewhere).toMatchObject({ about: ["fixture-images/read@1", "hosts.allow"] });
  });

  test("a performing call records the refusal as a record naming the policy's commit; a preview records none", async () => {
    const workspace = await fixtureWorkspace();
    const view = await withPolicy(workspace, {});

    const previewed = await refusalOf(() =>
      admitPlanRecordingRefusal(
        FETCHING,
        CONTRIBUTED,
        view,
        workspace.context({ via: "tty", mode: "plan" }),
        workspace.key.principal,
      ),
    );
    expect(previewed.about).toEqual(["fixture-images/read@1", "modules.network"]);
    const refusals = () => view.index.recordsWithHexPrefix("").filter(({ record }) => record.kind === "refusal");
    expect(refusals()).toEqual([]);

    const performed = await refusalOf(() =>
      admitPlanRecordingRefusal(
        FETCHING,
        CONTRIBUTED,
        view,
        workspace.context({ via: "tty" }),
        workspace.key.principal,
      ),
    );
    const recorded = performed.about[2] as RecordId;
    expect(performed.message).toContain(`refusal ${recorded} records it`);
    expect(view.index.recordById(recorded)?.record).toEqual({
      kind: "refusal",
      schemaVersion: CURRENT_SCHEMA_VERSIONS.refusal,
      action: "fixture-images/read@1",
      rule: "modules.network",
      actor: workspace.key.principal,
      target: { uri: "https://registry.test/v2/" },
      reason: expect.stringMatching(/^modules\.network: /),
      policy: { name: POLICY_FILE, digest: { gitCommit: view.matrix.commit } },
      supersedes: [],
    });
    expect(refusals().map(({ id }) => id)).toEqual([recorded]);
    expect(recordId(view.index.recordById(recorded)!.record)).toBe(recorded);
  });

  test("a refusal no principal is named for is recorded all the same, under the workspace's own key", async () => {
    const workspace = await fixtureWorkspace();
    const view = await withPolicy(workspace, {});

    const refusal = await refusalOf(() =>
      admitPlanRecordingRefusal(FETCHING, CONTRIBUTED, view, workspace.context({ via: "tty" }), undefined),
    );
    const recorded = refusal.about[2] as RecordId;
    expect(view.index.recordById(recorded)?.record).toMatchObject({
      kind: "refusal",
      action: "fixture-images/read@1",
      rule: "modules.network",
      actor: workspace.key.principal,
      target: { uri: "https://registry.test/v2/" },
    });
  });
});
