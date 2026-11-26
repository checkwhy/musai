import type { IndexedContribution } from "@musai/fold";
import { type ContributionEntry, type RecordId, versionString } from "@musai/records";
import { describe, expect, test } from "vitest";
import {
  ClaimTemplateRefusedError,
  claimForItem,
  claimTemplateFor,
  claimTemplateFromRow,
  inputsForItem,
} from "../src/module/template-registry.js";

const MODULE_RECORD = `sha256:${"0".repeat(64)}` as RecordId;

function row(input: unknown, id = "fixture-templates/each"): IndexedContribution {
  const entry: ContributionEntry = {
    kind: "claim-template",
    id,
    version: versionString("1"),
    input,
    output: true,
    documentation: "a template under test",
  };
  return { entry, moduleName: "fixture-templates", moduleVersion: "1.0.0", moduleRecord: MODULE_RECORD };
}

const CLAIM = {
  type: "triple@1",
  conditions: {
    subject: "fixture",
    predicate: "parses",
    object: "$item",
    "fixture-templates/parses": { recipes: [{ command: ["node", "parse.js", "$item"] }] },
  },
  canonical: { object: "$item" },
  rendering: "$item parses",
};

describe("a claim template", () => {
  test("drafts one claim per item, $item replaced everywhere and a structured condition spelled canonically", () => {
    const template = claimTemplateFromRow(row({ over: { glob: "src/*.json" }, claim: CLAIM }));

    expect(claimForItem(template, "src/a.json")).toEqual({
      type: "triple@1",
      conditions: {
        subject: "fixture",
        predicate: "parses",
        object: "src/a.json",
        "fixture-templates/parses": '{"recipes":[{"command":["node","parse.js","src/a.json"]}]}',
        template: "fixture-templates/each",
        item: "src/a.json",
      },
      canonical: { object: "src/a.json" },
      rendering: "src/a.json parses",
      about: [],
    });
  });

  test("names each item's inputs with $item replaced, and never as a condition of its claim", () => {
    const template = claimTemplateFromRow(
      row({ over: { list: ["a"] }, claim: CLAIM, inputs: ["lockfile:$item", "lockfile:shared.lock", "lockfile:a"] }),
    );
    expect(inputsForItem(template, "a")).toEqual(["lockfile:a", "lockfile:shared.lock"]);
    expect(Object.keys(claimForItem(template, "a").conditions)).not.toContain("inputs");
  });

  test("an item quoting JSON stays one string inside a structured condition", () => {
    const template = claimTemplateFromRow(row({ over: { list: ['a"b'] }, claim: CLAIM }));
    const parsed = JSON.parse(claimForItem(template, 'a"b').conditions["fixture-templates/parses"]!);
    expect(parsed.recipes[0].command[2]).toBe('a"b');
  });

  test("is refused when no condition names $item, since every item would share one slot", () => {
    const claim = { ...CLAIM, conditions: { subject: "fixture", predicate: "parses", object: "everything" } };
    expect(() => claimTemplateFromRow(row({ over: { list: ["a"] }, claim }))).toThrow(/names \$item/);
  });

  test("is refused when its claim carries a condition the kernel writes", () => {
    const claim = { ...CLAIM, conditions: { ...CLAIM.conditions, item: "$item" } };
    expect(() => claimTemplateFromRow(row({ over: { list: ["a"] }, claim }))).toThrow(ClaimTemplateRefusedError);
  });

  test("is refused when it names more than one source of items", () => {
    expect(() => claimTemplateFromRow(row({ over: { glob: "*", list: ["a"] }, claim: CLAIM }))).toThrow(
      /what it expands over/,
    );
  });

  test("named but not installed is refused as no such record, listing those that are", () => {
    const template = claimTemplateFromRow(row({ over: { list: ["a"] }, claim: CLAIM }));
    try {
      claimTemplateFor("fixture-templates/other", { templates: [template], refused: [] });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ClaimTemplateRefusedError);
      expect((error as ClaimTemplateRefusedError).reason).toBe("no-such-record");
      expect((error as ClaimTemplateRefusedError).detail).toContain("fixture-templates/each");
    }
  });
});
