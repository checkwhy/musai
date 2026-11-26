import { type ContributionEntry, type ModuleManifest, versionString } from "@musai/records";
import { describe, expect, test } from "vitest";
import { renderContributedText } from "../src/contributed.js";
import type { NamedManifest } from "../src/contribution.js";
import { installedOperations, kernelCommandNames } from "../src/registry.js";
import { fixtureDistribution } from "./fixture-distribution.js";

function operation(id: string, version = "1"): ContributionEntry {
  return {
    kind: "operation",
    id,
    version: versionString(version),
    input: { type: "object", additionalProperties: false, properties: {} },
    output: true,
    documentation: id,
    effect: "read",
    authority: null,
  };
}

function named(moduleName: string, contributions: readonly ContributionEntry[]): NamedManifest {
  return { moduleName, manifest: { contributions } as unknown as ModuleManifest };
}

function reader(id: string): ContributionEntry {
  return {
    kind: "reader",
    id,
    version: versionString("1"),
    input: { type: "object", additionalProperties: false, properties: {} },
    output: true,
    documentation: id,
  };
}

const KERNEL = new Set(["help", "lab", "check"]);

describe("a module's operations projected as verbs", () => {
  test("hang under the module's own name, by module then verb, whatever order the manifests came in", () => {
    const { projected, collisions } = installedOperations(
      [named("zeta", [operation("zeta/report")]), named("alpha", [operation("alpha/b"), operation("alpha/a")])],
      KERNEL,
    );

    expect(projected.map(({ moduleName, verb }) => `${moduleName} ${verb}`)).toEqual([
      "alpha a",
      "alpha b",
      "zeta report",
    ]);
    expect(collisions).toEqual([]);
  });

  test("project a module's readers beside its operations, and neither where both claim one verb", () => {
    const { projected, collisions } = installedOperations(
      [
        named("world", [
          operation("world/fact"),
          reader("world/at"),
          reader("world/report"),
          operation("world/report"),
        ]),
      ],
      KERNEL,
    );

    expect(projected.map(({ verb, entry }) => `${verb}:${entry.kind}`)).toEqual(["at:reader", "fact:operation"]);
    expect(collisions.map((collision) => collision.command)).toEqual(["world report"]);
  });

  test("project no verb of a module named for a kernel command, and name every claimant", () => {
    const { projected, collisions } = installedOperations([named("lab", [operation("lab/report")])], KERNEL);

    expect(projected).toEqual([]);
    expect(collisions).toEqual([
      { command: "lab", claimants: ["the kernel's own command lab", "module lab's lab/report@1"] },
    ]);
  });

  test("project neither of two versions claiming one verb, nor a verb the help command holds", () => {
    const { projected, collisions } = installedOperations(
      [named("pack", [operation("pack/help"), operation("pack/report", "1"), operation("pack/report", "2")])],
      KERNEL,
    );

    expect(projected).toEqual([]);
    expect(collisions.map((collision) => collision.command)).toEqual(["pack help", "pack report"]);
    expect(collisions[1]!.claimants).toEqual(["module pack's pack/report@1", "module pack's pack/report@2"]);
  });

  test("skip a module that contributes no operation, so it claims no command", () => {
    const query = { ...operation("check/rows"), kind: "query", effect: undefined, authority: undefined };

    expect(installedOperations([named("check", [query])], KERNEL)).toEqual({ projected: [], collisions: [] });
  });
});

describe("the commands a distribution spells first", () => {
  test("are each public verb or its group, lab for every other operation, and help", () => {
    const distribution = fixtureDistribution();
    const names = kernelCommandNames(distribution.registry, new Set());

    expect([...names].sort()).toEqual(["help", "lab"]);
  });
});

describe("a contributed operation's text form", () => {
  test("is a table of what it minted, then its receipts", () => {
    const text = renderContributedText({
      minted: [
        { id: "sha256:aa", kind: "claim", record: {} },
        { id: "sha256:bb", kind: "attestation", record: {} },
      ],
      receipts: ["sha256:cc"],
    });

    expect(text.split("\n")).toEqual([
      "kind         id",
      "claim        sha256:aa",
      "attestation  sha256:bb",
      "receipt sha256:cc",
    ]);
  });

  test("counts the records by kind past a few, and points at the form that lists them", () => {
    const minted = Array.from({ length: 6 }, (_, index) => ({
      id: `sha256:${index}` as const,
      kind: index < 3 ? ("claim" as const) : ("attestation" as const),
      record: {},
    }));
    expect(renderContributedText({ minted, receipts: [] })).toBe(
      "minted 3 claims, 3 attestations; --json lists every id",
    );
  });

  test("says it minted nothing where its plan put nothing", () => {
    expect(renderContributedText({ minted: [], receipts: [] })).toBe("minted nothing");
  });
});
