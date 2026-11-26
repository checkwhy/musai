import { describe, expect, it } from "vitest";
import { recordId } from "../src/canonical/canonicalize.js";
import { NO_CLAIM_TYPES } from "../src/record/claim-types.js";
import { referencesOf } from "../src/record/references.js";
import { CURRENT_SCHEMA_VERSIONS, PACK_MINTABLE_KINDS, validateRecord } from "../src/record/schema.js";

const OPTIONS = { unregisteredClaimTypes: "refuse", claimTypes: NO_CLAIM_TYPES } as const;

function refusal(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "refusal",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.refusal,
    action: "merge.floor@1",
    rule: "floor.refs",
    actor: `key:SHA256:${"a".repeat(43)}`,
    target: { uri: "git:refs/pull/7/head", digest: { gitCommit: "7".repeat(40) } },
    reason: "the merge floor admits only defended claims",
    policy: { uri: "trust:policy/merge-floor.json", digest: { gitCommit: "c".repeat(40) } },
    supersedes: [],
    ...fields,
  };
}

describe("a policy's refusal is a record naming the operation, the rule, the actor, the target, the reason and the policy", () => {
  it("validates to the record it was given", () => {
    expect(validateRecord(refusal(), OPTIONS)).toEqual({ ok: true, record: refusal() });
  });

  it("names its actor as an attestation names a principal, never by a bare name", () => {
    expect(validateRecord(refusal({ actor: `pseudonym:workspace-key:${"0f".repeat(32)}` }), OPTIONS)).toMatchObject({
      ok: true,
    });
    expect(validateRecord(refusal({ actor: "florin" }), OPTIONS)).toMatchObject({
      ok: false,
      error: expect.stringContaining("refusal.actor"),
    });
  });

  it("refuses an action with whitespace, a reason that is no text and a policy naming neither locator nor digest", () => {
    for (const [field, value] of [
      ["action", "merge floor"],
      ["action", ""],
      ["rule", "floor refs"],
      ["rule", ""],
      ["reason", 7],
      ["policy", { name: "merge-floor" }],
    ] as const) {
      expect(validateRecord(refusal({ [field]: value }), OPTIONS), field).toMatchObject({
        ok: false,
        error: expect.stringContaining(`refusal.${field}`),
      });
    }
  });

  it("gives two refusals of one actor under one policy two ids when they refuse two targets", () => {
    const other = refusal({ target: { uri: "git:refs/pull/8/head", digest: { gitCommit: "8".repeat(40) } } });
    expect(recordId(other)).not.toBe(recordId(refusal()));
  });

  it("names the refused operation and the policy key apart, so every refusal by one rule is found by that field", () => {
    const { rule: _rule, ...unruled } = refusal();
    expect(validateRecord(unruled, OPTIONS)).toMatchObject({
      ok: false,
      error: expect.stringContaining("refusal.rule"),
    });
    expect(recordId(refusal({ rule: "floor.requires" }))).not.toBe(recordId(refusal()));
  });

  it("refuses a refusal naming no target", () => {
    const { target: _target, ...untargeted } = refusal();
    expect(validateRecord(untargeted, OPTIONS)).toMatchObject({
      ok: false,
      error: expect.stringContaining("refusal.target"),
    });
  });

  it("cites only the refusals it replaces, reading its policy's digest as data", () => {
    const replaced = recordId(refusal());
    expect(referencesOf(refusal({ supersedes: [replaced] }) as never).citations).toEqual([
      { path: "$.supersedes[*]", id: replaced, kinds: ["refusal"] },
    ]);
  });

  it("is no kind a pack's plan may put, nor a reading, since either would vouch for itself", () => {
    expect(PACK_MINTABLE_KINDS).not.toContain("refusal");
    expect(PACK_MINTABLE_KINDS).not.toContain("reading");
  });
});
