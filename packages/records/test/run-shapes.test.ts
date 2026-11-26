import { describe, expect, it } from "vitest";
import { recordId } from "../src/canonical/canonicalize.js";
import { timestamp } from "../src/canonical/numbers.js";
import { RUNNER_VERSION } from "../src/canonical/version.js";
import { NO_CLAIM_TYPES } from "../src/record/claim-types.js";
import { CURRENT_SCHEMA_VERSIONS, type ValidationResult, validateRecord } from "../src/record/schema.js";

const AT = timestamp("2026-10-07T00:00:00.000Z");
const READ = { key: recordId({ marker: "read" }), consumed: { sha256: "a".repeat(64) } };

function validated(value: unknown): ValidationResult {
  return validateRecord(value, { unregisteredClaimTypes: "refuse", claimTypes: NO_CLAIM_TYPES });
}

function computed(command: string[]): Record<string, unknown> {
  return {
    kind: "run",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "evaluation",
    determinism: "deterministic",
    performer: { kind: "runner", version: RUNNER_VERSION },
    recipe: { command, substrates: [] },
    observation: { output: "{}", reads: [READ], cost: {} },
  };
}

function performed(determinism: string): Record<string, unknown> {
  return {
    kind: "run",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "run",
    determinism,
    performer: { kind: "runner", version: RUNNER_VERSION },
    recipe: {
      command: ["true"],
      workingDirectory: "/work",
      environment: {},
      declared: [],
      substrates: [],
      isolation: "hygiene",
    },
    observation: {
      resolved: [],
      isolationHeld: "hygiene",
      binaries: [],
      bindings: [],
      output: "",
      outputLossy: false,
      exitCode: 0,
      scrubbed: [],
      startedAt: AT,
      finishedAt: AT,
      reads: [],
      cost: {},
    },
  };
}

describe("a run the kernel computes carries what it computed and nothing of an environment", () => {
  it("validates an evaluation in the computed shape", () => {
    expect(validated(computed(["evaluate", "musai.core/declarative"]))).toMatchObject({ ok: true });
  });

  it.each([
    ["an instant", "observation", "startedAt", AT],
    ["an exit code", "observation", "exitCode", 0],
    ["a working directory", "recipe", "workingDirectory", "/"],
    ["an environment", "recipe", "environment", {}],
  ])("refuses a computed run carrying %s, naming the field", (_what, part, field, value) => {
    const run = computed(["evaluate", "musai.core/declarative"]);
    run[part] = { ...(run[part] as Record<string, unknown>), [field]: value };

    const result = validated(run);

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain(field);
  });

  it("refuses a computed run that is not deterministic", () => {
    const result = validated({ ...computed(["evaluate", "musai.core/declarative"]), determinism: "nondeterministic" });

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("deterministic");
  });

  it("refuses a deterministic run that carries an instant, so its id is its content", () => {
    const result = validated(performed("deterministic"));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("startedAt");
    expect(validated(performed("nondeterministic"))).toMatchObject({ ok: true });
  });
});

describe("a run written before version 4 reads in the current shape", () => {
  it("reads a version 3 deterministic command run without its instants", () => {
    const result = validated({ ...performed("nondeterministic"), schemaVersion: 3, determinism: "deterministic" });

    expect(result.ok).toBe(true);
    const observation = (result as { record: { observation: object } }).record.observation;
    expect(observation).not.toHaveProperty("startedAt");
    expect(observation).not.toHaveProperty("finishedAt");
  });

  it("reads a version 3 command run unchanged", () => {
    const current = performed("nondeterministic");

    expect(validated({ ...current, schemaVersion: 3 })).toMatchObject({
      ok: true,
      record: { recipe: current["recipe"], observation: current["observation"] },
    });
  });
});

describe("a run names the commit its checkout stood at, and whether it ran on that commit's tree", () => {
  const withCheckout = (checkout: unknown) => {
    const run = performed("nondeterministic");
    return { ...run, observation: { ...(run["observation"] as Record<string, unknown>), checkout } };
  };

  it("holds a commit as git's hex with whether the tree was that commit's", () => {
    expect(validated(withCheckout({ commit: "a".repeat(40), clean: true }))).toMatchObject({ ok: true });
    expect(validated(withCheckout({ commit: "b".repeat(64), clean: false }))).toMatchObject({ ok: true });
  });

  it.each([
    ["a branch name", { commit: "main", clean: true }],
    ["no clean", { commit: "a".repeat(40) }],
    ["a third field", { commit: "a".repeat(40), clean: true, branch: "main" }],
  ])("refuses a checkout naming %s", (_what, checkout) => {
    const result = validated(withCheckout(checkout));

    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain("checkout");
  });
});
