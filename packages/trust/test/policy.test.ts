import { TrustFileError } from "@musai/records";
import { describe, expect, test } from "vitest";
import {
  allow,
  DEFAULT_POLICY,
  editedPolicy,
  floorFor,
  type Policy,
  parsePolicy,
  policyValue,
  receiptGrade,
} from "../src/policy.js";

const RECEIPT = "sha256:aa";

function policy(overrides: Partial<Policy>): Policy {
  return { ...DEFAULT_POLICY, ...overrides };
}

describe("the policy file on the trust branch", () => {
  test("an absent file is the default policy, and a key the file leaves out keeps its default", () => {
    expect(parsePolicy(null, "c")).toEqual(DEFAULT_POLICY);
    expect(parsePolicy('{"floor.requires":"traced"}', "c")).toEqual(policy({ "floor.requires": "traced" }));
  });

  test("refuses a file that is no object, a key no policy names and a value its key cannot take", () => {
    expect(() => parsePolicy("[]", "c")).toThrow(TrustFileError);
    expect(() => parsePolicy('{"floor.wishes":"hermetic"}', "c")).toThrow(/floor\.wishes is no policy key/);
    expect(() => parsePolicy('{"inline.network":"allow"}', "c")).toThrow(/no inline probe reaches the network/);
    expect(() => parsePolicy('{"modules.network":["a","a"]}', "c")).toThrow(/each once/);
  });

  test("an edit keeps the other keys, sorts them, and removes a key set to undefined", () => {
    const set = editedPolicy('{"modules.network":["m"]}', "floor.requires", "hermetic");
    expect(JSON.parse(set)).toEqual({ "floor.requires": "hermetic", "modules.network": ["m"] });
    expect(Object.keys(JSON.parse(set))).toEqual(["floor.requires", "modules.network"]);
    expect(JSON.parse(editedPolicy(set, "floor.requires", undefined))).toEqual({ "modules.network": ["m"] });
    expect(() => policyValue("floor.requires", "declared")).toThrow(RangeError);
  });
});

describe("a receipt's grade", () => {
  test("is hermetic where its run was held in a container or a sandbox, and declared otherwise", () => {
    expect(receiptGrade("container")).toBe("hermetic");
    expect(receiptGrade("sandbox")).toBe("hermetic");
    expect(receiptGrade("hygiene")).toBe("declared");
    expect(receiptGrade("none")).toBe("declared");
    expect(receiptGrade(null)).toBe("declared");
  });
});

describe("allow, the one decision before a mint or an effect", () => {
  test("the floor refuses a receipt weaker than it requires, and counts one as strong or stronger", () => {
    const floor = policy({ "floor.requires": "traced" });
    const refused = allow(floor, { kind: "floor", ref: null, receipt: RECEIPT, grade: "tool", defended: false });
    expect(refused).toMatchObject({ ok: false, key: "floor.requires" });
    expect(allow(floor, { kind: "floor", ref: null, receipt: RECEIPT, grade: "traced", defended: false }).ok).toBe(
      true,
    );
    expect(allow(floor, { kind: "floor", ref: null, receipt: RECEIPT, grade: "hermetic", defended: false }).ok).toBe(
      true,
    );
    expect(
      allow(DEFAULT_POLICY, { kind: "floor", ref: null, receipt: RECEIPT, grade: "declared", defended: false }).ok,
    ).toBe(true);
  });

  test("a defended receipt is refused on the floor only where the policy says", () => {
    const defended = { kind: "floor", ref: null, receipt: RECEIPT, grade: "hermetic", defended: true } as const;
    expect(allow(DEFAULT_POLICY, defended).ok).toBe(true);
    expect(allow(policy({ "floor.defended": "refuse" }), defended)).toMatchObject({ key: "floor.defended" });
  });

  test("no inline probe reaches the network, and a module only the trust branch grants and to its hosts", () => {
    expect(allow(DEFAULT_POLICY, { kind: "network", module: null, host: "registry.test" })).toMatchObject({
      key: "inline.network",
    });
    expect(allow(DEFAULT_POLICY, { kind: "network", module: "m", host: "registry.test" })).toMatchObject({
      key: "modules.network",
    });
    const granted = policy({ "modules.network": ["m"] });
    expect(allow(granted, { kind: "network", module: "m", host: "registry.test" }).ok).toBe(true);
    const pinned = policy({ "modules.network": ["m"], "hosts.allow": { m: ["registry.test"] } });
    expect(allow(pinned, { kind: "network", module: "m", host: "registry.test" }).ok).toBe(true);
    expect(allow(pinned, { kind: "network", module: "m", host: "elsewhere.test" })).toMatchObject({
      key: "hosts.allow",
    });
  });
});

describe("the floor varies by ref, and an entry only ever adds to it", () => {
  const strict = policy({
    "floor.requires": "tool",
    "floor.refs": {
      "refs/heads/main": { requires: "hermetic", defended: "refuse" },
      "refs/heads/release/*": { requires: "traced" },
    },
  });

  test("main is held to its own floor, a branch a pattern matches to the pattern's, any other to the default", () => {
    expect(floorFor(strict, "refs/heads/main")).toEqual({ requires: "hermetic", defended: "refuse" });
    expect(floorFor(strict, "refs/heads/release/1.0")).toEqual({ requires: "traced", defended: "allow" });
    expect(floorFor(strict, "refs/heads/feature")).toEqual({ requires: "tool", defended: "allow" });
    expect(floorFor(strict, null)).toEqual({ requires: "tool", defended: "allow" });
  });

  test("an entry weaker than the default leaves the default standing", () => {
    const weaker = policy({ "floor.requires": "traced", "floor.refs": { "refs/heads/*": { requires: "tool" } } });
    expect(floorFor(weaker, "refs/heads/feature").requires).toBe("traced");
  });

  test("a receipt refused at main but counted on a branch names floor.refs where an entry decided", () => {
    const at = (ref: string | null) =>
      allow(strict, { kind: "floor", ref, receipt: RECEIPT, grade: "traced", defended: false });
    expect(at("refs/heads/main")).toMatchObject({ ok: false, key: "floor.refs" });
    expect((at("refs/heads/main") as { reason: string }).reason).toContain(
      'the floor at refs/heads/main, as floor.refs["refs/heads/main"] sets it, counts only hermetic',
    );
    expect(at("refs/heads/feature").ok).toBe(true);
    expect(
      allow(strict, { kind: "floor", ref: "refs/heads/feature", receipt: RECEIPT, grade: "declared", defended: false }),
    ).toMatchObject({ ok: false, key: "floor.requires" });
  });

  test("refuses an entry outside refs/, an empty entry and an unknown field", () => {
    expect(() => parsePolicy('{"floor.refs":{"main":{"requires":"hermetic"}}}', "c")).toThrow(/under refs\//);
    expect(() => parsePolicy('{"floor.refs":{"refs/heads/main":{}}}', "c")).toThrow(TrustFileError);
    expect(() => parsePolicy('{"floor.refs":{"refs/heads/main":{"wants":"x"}}}', "c")).toThrow(TrustFileError);
  });
});
