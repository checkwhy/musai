import { describe, expect, it } from "vitest";
import { recordId } from "../src/canonical/canonicalize.js";
import { NO_CLAIM_TYPES } from "../src/record/claim-types.js";
import { referencesOf } from "../src/record/references.js";
import { CURRENT_SCHEMA_VERSIONS, PACK_MINTABLE_KINDS, validateRecord } from "../src/record/schema.js";
import { namedSubject } from "../src/record/subject.js";

const OPTIONS = { unregisteredClaimTypes: "refuse", claimTypes: NO_CLAIM_TYPES } as const;
const CLAIM_A = `sha256:${"a".repeat(64)}`;
const CLAIM_B = `sha256:${"b".repeat(64)}`;
const TRACE = `sha256:${"7".repeat(64)}`;
const SRC = namedSubject("musai.core", "subtree", { path: "src" }, "git-tree");
const LOCK = namedSubject("musai.core", "lockfile", { path: "uv.lock" }, "sha256");

function adoption(fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "adoption",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.adoption,
    claims: [{ claim: CLAIM_A, subjects: [LOCK, SRC].sort(), trace: TRACE }],
    supersedes: [],
    ...fields,
  };
}

describe("an adoption names the claims narrowed, the subjects adopted for each and the trace it rests on", () => {
  it("validates to the record it was given", () => {
    expect(validateRecord(adoption(), OPTIONS)).toEqual({ ok: true, record: adoption() });
  });

  it("carries nothing the attestation carries, and no pack drafts one", () => {
    const validated = validateRecord(adoption(), OPTIONS) as { readonly record: object };
    expect(Object.keys(validated.record).sort()).toEqual(["claims", "kind", "schemaVersion", "supersedes"]);
    expect(PACK_MINTABLE_KINDS).not.toContain("adoption");
  });

  it("has one spelling: subjects distinct and sorted, claims once each in id order", () => {
    const entry = (subjects: string[], claim = CLAIM_A) => ({ claim, subjects, trace: TRACE });
    for (const claims of [
      [entry([SRC, LOCK].sort().reverse())],
      [entry([SRC, SRC])],
      [entry([SRC], CLAIM_B), entry([SRC], CLAIM_A)],
      [entry([SRC]), entry([SRC])],
    ]) {
      expect(validateRecord(adoption({ claims }), OPTIONS).ok, JSON.stringify(claims)).toBe(false);
    }
  });

  it("refuses a claim with no subject, a subject the kernel cannot read, and a missing trace", () => {
    for (const claims of [
      [{ claim: CLAIM_A, subjects: [], trace: TRACE }],
      [{ claim: CLAIM_A, subjects: ["src"], trace: TRACE }],
      [{ claim: CLAIM_A, subjects: [SRC] }],
      [{ claim: CLAIM_A, subjects: [SRC], trace: TRACE, note: "x" }],
    ]) {
      expect(validateRecord(adoption({ claims }), OPTIONS).ok, JSON.stringify(claims)).toBe(false);
    }
  });

  it("names what it supersedes once each, in code-unit order of id", () => {
    const [first, second] = [recordId(adoption()), recordId(adoption({ claims: [], supersedes: [CLAIM_A] }))].sort();
    expect(validateRecord(adoption({ supersedes: [first, second] }), OPTIONS).ok).toBe(true);
    expect(validateRecord(adoption({ supersedes: [second, first] }), OPTIONS).ok).toBe(false);
    expect(validateRecord(adoption({ supersedes: [first, first] }), OPTIONS).ok).toBe(false);
  });

  it("names no claim only where it withdraws what it supersedes", () => {
    expect(validateRecord(adoption({ claims: [] }), OPTIONS).ok).toBe(false);
    expect(validateRecord(adoption({ claims: [], supersedes: [recordId(adoption())] }), OPTIONS).ok).toBe(true);
  });

  it("cites its claims, its traces and the adoptions it supersedes", () => {
    const withdrawn = recordId(adoption());
    const record = adoption({ supersedes: [withdrawn] });
    expect(referencesOf(record as never).citations).toEqual([
      { path: "$.claims[*].claim", id: CLAIM_A, kinds: ["claim"] },
      { path: "$.claims[*].trace", id: TRACE, kinds: ["reading"] },
      { path: "$.supersedes[*]", id: withdrawn, kinds: ["adoption"] },
    ]);
  });
});
