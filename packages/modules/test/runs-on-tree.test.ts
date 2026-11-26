import { type RunsOnTree, TREE_SUBSTRATE_URI, versionString } from "@musai/records";
import { describe, expect, test } from "vitest";
import { invokerFromModuleHost, type ModuleHost } from "../src/module/hosts.js";
import { kernelPoint } from "../src/rule/envelope.js";

const RULE_ID = "fixture/judges";

function recipeOn(substrates: readonly unknown[]) {
  return { command: ["true"], workingDirectory: ".", environment: {}, declared: [], substrates };
}

const ON_TREE = recipeOn([{ name: "tree", uri: TREE_SUBSTRATE_URI }]);
const ON_NOTHING = recipeOn([]);

/** A host answering every invocation with a request for one run of `recipe`. */
function requesting(recipe: unknown): ModuleHost<null> {
  return {
    load: async () => null,
    invoke: async (_, request) => ({
      response: { ok: true, output: { kind: "request", needs: [{ kind: "run", recipe }] }, diagnostics: [] },
      readLog: { claimId: (request.input as { claimId: string }).claimId, reads: new Set() },
    }),
  };
}

async function outputOf(runsOnTree: RunsOnTree, recipe: unknown, conditions: Record<string, string> = {}) {
  const entry = {
    kind: "rule",
    id: RULE_ID,
    version: versionString("1"),
    input: true,
    output: true,
    documentation: "a rule",
    runsOnTree,
  };
  const invoker = invokerFromModuleHost(requesting(recipe), null, {
    id: RULE_ID,
    version: versionString("1"),
    entry,
    point: kernelPoint("rule")!,
  });
  return (await invoker.invoke({ claimId: "claim", conditions, evidence: [] })).output;
}

const RECIPES_ON_TREE = {
  "fixture/interpreted": JSON.stringify({ recipes: [{ name: "check", recipe: ON_TREE }] }),
};

describe("a rule's request for a run on the working tree is held to its declaration", () => {
  test("refuses a rule declaring its runs stand on no working tree that asks for one, naming the declaration", async () => {
    expect(await outputOf("never", ON_TREE)).toEqual({
      kind: "error",
      error: {
        code: "invalid-output",
        data: { entry: RULE_ID, runsOnTree: "never" },
        message: `${RULE_ID} requested a run on the working tree and declares runsOnTree "never", where a rule whose runs stand on the caller's working tree declares "always"`,
      },
    });
  });

  test("refuses a rule whose runs stand where its recipes do asking for a tree no recipe in the claim stands on", async () => {
    const output = await outputOf("when-its-recipes-do", ON_TREE);

    expect(output).toMatchObject({ kind: "error", error: { code: "invalid-output" } });
    expect(output.kind === "error" && output.error.message).toBe(
      `${RULE_ID} requested a run on the working tree and declares runsOnTree "when-its-recipes-do", and no recipe in the claim's conditions stands on one`,
    );
  });

  test.each([
    ["always, asking for a run on the tree", "always", ON_TREE, {}],
    ["never, asking for a run on nothing", "never", ON_NOTHING, {}],
    ["its recipes, which stand on the tree", "when-its-recipes-do", ON_TREE, RECIPES_ON_TREE],
  ] as const)("hands on the request of a rule declaring %s", async (_, runsOnTree, recipe, conditions) => {
    expect(await outputOf(runsOnTree, recipe, conditions)).toEqual({
      kind: "request",
      needs: [{ kind: "run", recipe }],
    });
  });
});
