import { type OperationContext, openWorkspace, runHandler } from "@musai/api-core";
import { type ClaimRecord, type ContributionEntry, recordId, versionString } from "@musai/records";
import { type Checkout, fixedClock, fixWorkspaceKey, installModuleRecord, makeCheckout } from "@musai/test-support";
import { afterEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { claimStatus } from "../src/ops/claim.js";
import { templateCoverage } from "../src/ops/coverage.js";
import { templateApply, templateCheck } from "../src/ops/template.js";
import { workspaceInit } from "../src/ops/workspace.js";

const scope = "default";
const now = fixedClock("2026-11-06T00:00:00.000Z");
const MODULE = "fixture-apply";
const TEMPLATE = `${MODULE}/each`;
/** Named as a condition key, as a claim names the rule that judges it. */
const RULE = `${MODULE}/judges`;

const checkouts: Checkout[] = [];

afterEach(async () => {
  for (const checkout of checkouts.splice(0)) {
    await checkout.cleanup();
  }
});

async function workspaceWithTemplate(list: readonly string[], draft: Draft = {}) {
  const checkout = await makeCheckout("hello");
  checkouts.push(checkout);
  const context: OperationContext = {
    core: MUSAI_CORE,
    workspace: checkout.dir,
    scope,
    now,
    principalName: "operator",
  };
  await runHandler(workspaceInit, { workspace: checkout.dir }, context);
  await fixWorkspaceKey(checkout.dir);
  await install(checkout.dir, list, draft);
  return context;
}

let revision = 0;

/** What a test changes of the drafted claim, beside the list. */
interface Draft {
  readonly rendering?: string;
  readonly object?: string;
  readonly canonical?: unknown;
  readonly about?: readonly string[];
  readonly note?: string;
}

function template(list: readonly string[], draft: Draft): ContributionEntry {
  revision += 1;
  const object = draft.object ?? "$item";
  return {
    kind: "claim-template",
    id: TEMPLATE,
    version: versionString("1"),
    input: {
      over: { list: [...list] },
      claim: {
        type: "triple@1",
        conditions: {
          subject: "fixture",
          predicate: "is listed",
          object,
          note: draft.note ?? "$item",
          [RULE]: "$item",
        },
        canonical: draft.canonical ?? { object },
        rendering: draft.rendering ?? "$item is listed",
        about: [...(draft.about ?? [])],
      },
    },
    output: true,
    // Each install a record of its own, so one listing a set again re-pins the module.
    documentation: `one claim per listed item, revision ${revision}`,
  };
}

async function install(workspace: string, list: readonly string[], draft: Draft = {}) {
  await installModuleRecord(workspace, scope, MODULE, [template(list, draft)], now);
}

async function apply(context: OperationContext) {
  return runHandler(templateApply, { template: TEMPLATE }, context);
}

describe("template.apply@1", () => {
  test("re-applying an unchanged template over an unchanged set writes nothing", async () => {
    const context = await workspaceWithTemplate(["a", "b"]);
    expect((await apply(context)).minted.map(({ item }) => item)).toEqual(["a", "b"]);

    expect(await apply(context)).toMatchObject({ minted: [], vanished: [], unchanged: 2 });
  });

  test.each<[string, Draft]>([
    ["its rendering", { rendering: "$item is listed, reworded" }],
    ["its canonical payload", { canonical: { object: "$item", reworded: true } }],
    ["what it is about", { about: ["https://example.test/$item"] }],
    ["a condition outside its identity", { note: "reworded $item" }],
  ])("a template whose drafted claim changed in %s mints a successor for every item", async (_, draft) => {
    const context = await workspaceWithTemplate(["a", "b"]);
    const first = await apply(context);
    await install(context.workspace, ["a", "b"], draft);

    const second = await apply(context);

    expect(second.unchanged).toBe(0);
    expect(second.minted.map(({ slot }) => slot)).toEqual(first.minted.map(({ slot }) => slot));
    using opened = await openWorkspace(context);
    for (const [at, { claim }] of second.minted.entries()) {
      expect(opened.read(claim)).toMatchObject({ supersedes: [first.minted[at]!.claim] });
    }
  });

  test("an item that leaves the set is retired, and one that returns supersedes its retirement", async () => {
    const context = await workspaceWithTemplate(["a", "b"]);
    const first = await apply(context);
    await install(context.workspace, ["a"]);
    const gone = await apply(context);
    expect(gone.vanished.map(({ item }) => item)).toEqual(["b"]);
    using retiring = await openWorkspace(context);
    const witness = retiring.index.contributionById(TEMPLATE)!.moduleRecord;
    const retired = retiring.read(gone.vanished[0]!.claim);
    expect(retired).toMatchObject({ supersedes: [first.minted[1]!.claim], conditions: { vanished: witness } });
    expect(retired).not.toHaveProperty(["conditions", RULE]);

    await install(context.workspace, ["a", "b"]);
    const back = await apply(context);

    expect(back.minted.map(({ item }) => item)).toEqual(["b"]);
    expect(back.minted[0]!.slot).toBe(first.minted[1]!.slot);
    using opened = await openWorkspace(context);
    expect(opened.read(back.minted[0]!.claim)).toMatchObject({ supersedes: [gone.vanished[0]!.claim] });
    expect(opened.read(back.minted[0]!.claim)).not.toHaveProperty("conditions.vanished");
  });

  test("refuses two items drafting one slot, and writes nothing", async () => {
    const context = await workspaceWithTemplate(["a", "b"]);
    await install(context.workspace, ["a", "b"], { rendering: "every item is listed", object: "every item" });

    await expect(apply(context)).rejects.toMatchObject({
      reason: "invalid-input",
      about: [TEMPLATE, "a", "b"],
      detail: expect.stringContaining("draft claims at one slot"),
    });
    using opened = await openWorkspace(context);
    expect(opened.index.claimSlotsOfType("triple@1")).toEqual([]);
  });
});

describe("a template's declared inputs", () => {
  const declared = (object: string) => ({
    recipes: [
      {
        name: "reads",
        kind: "run",
        recipe: {
          command: ["node", "-e", "", object],
          workingDirectory: ".",
          environment: {},
          declared: [],
          substrates: [{ name: "tree", uri: "musai:tree" }],
          isolation: "hygiene",
        },
      },
    ],
    expectations: [{ kind: "exitCodeIs", recipe: "reads", value: 0 }],
  });

  function withInputs(conditions: Record<string, unknown>): ContributionEntry {
    return {
      kind: "claim-template",
      id: TEMPLATE,
      version: versionString("1"),
      input: {
        over: { list: ["a.lock"] },
        claim: {
          type: "triple@1",
          conditions: { subject: "fixture", predicate: "is read", object: "$item", ...conditions },
          canonical: { object: "$item" },
          rendering: "$item is read",
        },
        inputs: ["lockfile:$item", "lockfile:shared.lock"],
      },
      output: true,
      documentation: "one claim per listed item, read with its inputs",
    };
  }

  test("are named on the declarative rule's run as probe substrates, one per input, and never as a condition", async () => {
    const context = await workspaceWithTemplate(["a.lock"]);
    await installModuleRecord(
      context.workspace,
      scope,
      MODULE,
      [withInputs({ [MUSAI_CORE.declarativeRule]: declared("$item") })],
      now,
    );

    const { minted } = await apply(context);

    using opened = await openWorkspace(context);
    const claim = opened.read(minted[0]!.claim) as { conditions: Record<string, string> };
    expect(Object.keys(claim.conditions)).not.toContain("inputs");
    const { recipes } = JSON.parse(claim.conditions[MUSAI_CORE.declarativeRule]!) as {
      recipes: { recipe: { substrates: { name?: string; annotations?: Record<string, string> }[] } }[];
    };
    expect(recipes[0]!.recipe.substrates.map((substrate) => substrate.name)).toEqual([
      "tree",
      "lockfile:a.lock",
      "lockfile:shared.lock",
    ]);
    expect(recipes[0]!.recipe.substrates[1]!.annotations).toMatchObject({
      subject: expect.stringContaining('lockfile({"path":"a.lock"})'),
    });
  });

  test("stand on a tree named with the repository of each apply, so two repositories' recipes never share an id", async () => {
    const context = await workspaceWithTemplate(["a.lock"]);
    await installModuleRecord(
      context.workspace,
      scope,
      MODULE,
      [withInputs({ [MUSAI_CORE.declarativeRule]: declared("$item") })],
      now,
    );
    const elsewhere = await makeCheckout("another repository");
    checkouts.push(elsewhere);

    const minted = [...(await apply(context)).minted, ...(await apply({ ...context, checkout: elsewhere.dir })).minted];

    using opened = await openWorkspace(context);
    const recipes = minted.map(({ claim }) => {
      const { conditions } = opened.read(claim) as { conditions: Record<string, string> };
      const {
        recipes: [{ recipe }],
      } = JSON.parse(conditions[MUSAI_CORE.declarativeRule]!) as {
        recipes: [{ recipe: { substrates: { annotations?: Record<string, string> }[] } }];
      };
      expect(recipe.substrates[0]!.annotations).toEqual({ repository: conditions["repository"] });
      return recordId(recipe);
    });
    expect(new Set(recipes).size).toBe(2);
  });

  test("are refused where the claim names no declarative run to read them on, and nothing is written", async () => {
    const context = await workspaceWithTemplate(["a.lock"]);
    await installModuleRecord(context.workspace, scope, MODULE, [withInputs({ [RULE]: "$item" })], now);

    await expect(apply(context)).rejects.toMatchObject({
      reason: "invalid-input",
      detail: expect.stringContaining("names no"),
    });
    using opened = await openWorkspace(context);
    expect(opened.index.claimSlotsOfType("triple@1")).toEqual([]);
  });
});

describe("template.apply@1 names the repository its expansion ran in", () => {
  test("every claim carries the repository the caller stands in, which a read from another repository finds inapplicable", async () => {
    const context = await workspaceWithTemplate(["a"]);
    const elsewhere = await makeCheckout("another repository");
    checkouts.push(elsewhere);
    const applied = await apply(context);

    using opened = await openWorkspace(context);
    const named = (opened.read(applied.minted[0]!.claim) as ClaimRecord).conditions["repository"] as string;
    const here = await opened.repository();
    expect(named).toBe(here!.root);

    const fromElsewhere = await runHandler(
      claimStatus,
      { claim: applied.minted[0]!.slot },
      { ...context, checkout: elsewhere.dir },
    );
    expect(fromElsewhere).toMatchObject({ label: "open", reason: "inapplicable" });
    expect(fromElsewhere.detail).toContain(named);
  });

  test("coverage and check list only the caller's repository's claims and count the rest", async () => {
    const context = await workspaceWithTemplate(["a", "b"]);
    const elsewhere = await makeCheckout("another repository");
    checkouts.push(elsewhere);
    await apply(context);
    const away = { ...context, checkout: elsewhere.dir };

    const here = await runHandler(templateCoverage, { template: TEMPLATE }, context);
    const readAway = await runHandler(templateCoverage, { template: TEMPLATE }, away);
    const checkedAway = await runHandler(templateCheck, { template: TEMPLATE }, away);

    expect(here.items.map(({ item }) => item)).toEqual(["a", "b"]);
    expect(here.elsewhere).toBeUndefined();
    for (const answer of [readAway, checkedAway]) {
      expect(answer).toMatchObject({ holds: 0, fails: 0, stale: 0, open: 0, items: [], elsewhere: 2 });
    }
  });

  test("one template applied in two repositories of one workspace mints two claims, each live", async () => {
    const context = await workspaceWithTemplate(["a"]);
    const elsewhere = await makeCheckout("another repository");
    checkouts.push(elsewhere);
    const away = { ...context, checkout: elsewhere.dir };
    const here = await apply(context);

    const there = await apply(away);

    expect(there.minted.map(({ item }) => item)).toEqual(["a"]);
    expect(there.minted[0]!.slot).not.toBe(here.minted[0]!.slot);
    using opened = await openWorkspace(context);
    expect(opened.index.claimAtSlot(here.minted[0]!.slot)!.id).toBe(here.minted[0]!.claim);
    expect(opened.index.claimAtSlot(there.minted[0]!.slot)!.id).toBe(there.minted[0]!.claim);
    expect(await apply(context)).toMatchObject({ minted: [], vanished: [], unchanged: 1 });
    expect(await apply(away)).toMatchObject({ minted: [], vanished: [], unchanged: 1 });
    expect((await runHandler(templateCoverage, { template: TEMPLATE }, away)).elsewhere).toBe(1);
  });
});
