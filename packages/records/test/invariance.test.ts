import { describe, expect, it } from "vitest";
import { recordId } from "../src/canonical/canonicalize.js";
import { invarianceConditions, parseInvariance } from "../src/record/invariance.js";
import { namedSubject } from "../src/record/subject.js";

const RECEIPT = recordId({ marker: "receipt" });
const CITED = recordId({ marker: "the reading the receipt cites" });
const LATER = recordId({ marker: "the reading it moved to" });
const RULE = "musai.demo/docs-only";

describe("an invariance claim names its rule, the receipt it defends and the one move it covers", () => {
  it("spells the move as a range from the reading cited to the one named later, and reads it back", () => {
    const conditions = invarianceConditions({
      rule: RULE,
      defends: RECEIPT,
      covers: { moves: [{ from: CITED, to: LATER }] },
    });
    expect(conditions).toEqual({ rule: RULE, defends: RECEIPT, covers: { kind: "range", from: CITED, to: LATER } });
    expect(parseInvariance(conditions)).toEqual({
      ok: true,
      invariance: { rule: RULE, defends: RECEIPT, covers: { moves: [{ from: CITED, to: LATER }] } },
    });
  });

  it("names a move of the whole tree by its two tree values, which no reading id holds", () => {
    const covers = {
      moves: [{ from: "4b825dc642cb6eb9a060e54bf8d69288fbee4904", to: "aa7a8a2c3b9f4e2d1c0b9a8f7e6d5c4b3a291807" }],
    };
    expect(parseInvariance(invarianceConditions({ rule: RULE, defends: RECEIPT, covers }))).toMatchObject({
      ok: true,
      invariance: { covers },
    });
  });

  it("keeps the move's direction, so the reverse move is another claim", () => {
    const forward = invarianceConditions({
      rule: RULE,
      defends: RECEIPT,
      covers: { moves: [{ from: CITED, to: LATER }] },
    });
    const back = invarianceConditions({
      rule: RULE,
      defends: RECEIPT,
      covers: { moves: [{ from: LATER, to: CITED }] },
    });
    expect(forward["covers"]).not.toEqual(back["covers"]);
  });

  it("spells moves of several subjects as a set of pairs in code-unit order, and reads each back", () => {
    const tree = { from: "4b825dc642cb6eb9a060e54bf8d69288fbee4904", to: "aa7a8a2c3b9f4e2d1c0b9a8f7e6d5c4b3a291807" };
    const reading = { from: CITED, to: LATER };
    const conditions = invarianceConditions({ rule: RULE, defends: RECEIPT, covers: { moves: [reading, tree] } });
    const pairs = [`${tree.from} ${tree.to}`, `${CITED} ${LATER}`].sort();
    expect(conditions["covers"]).toEqual({ kind: "set", values: pairs });
    expect(parseInvariance(conditions)).toMatchObject({
      ok: true,
      invariance: { covers: { moves: expect.any(Array) } },
    });
    expect(
      parseInvariance({ rule: RULE, defends: RECEIPT, covers: { kind: "set", values: [...pairs].reverse() } }),
    ).toMatchObject({ ok: false });
  });

  it("reads a claim naming neither key as no invariance at all", () => {
    expect(parseInvariance({ subject: "the parser" })).toBeNull();
  });

  it("refuses a range of subjects, a lone reading, a set, and a move that goes nowhere or mixes its bounds", () => {
    const subject = namedSubject("musai.demo", "file", ["docs/a.md"], "digest");
    const refused = [
      { kind: "range", from: subject, to: namedSubject("musai.demo", "file", ["docs/z.md"], "digest") },
      CITED,
      { kind: "set", values: [CITED, LATER].sort() },
      { kind: "range", from: CITED, to: CITED },
      { kind: "range", from: CITED, to: "4b825dc642cb6eb9a060e54bf8d69288fbee4904" },
      { kind: "range", from: "", to: LATER },
      { kind: "any" },
    ] as const;
    for (const covers of refused) {
      expect(parseInvariance({ rule: RULE, defends: RECEIPT, covers }), JSON.stringify(covers)).toMatchObject({
        ok: false,
        error: expect.stringContaining("covers"),
      });
    }
  });

  it("refuses a defence naming no rule, or a receipt by anything but its id", () => {
    const covers = { kind: "range", from: CITED, to: LATER } as const;
    expect(parseInvariance({ defends: RECEIPT, covers })).toMatchObject({
      ok: false,
      error: expect.stringContaining("rule"),
    });
    expect(parseInvariance({ rule: RULE, defends: "the build", covers })).toMatchObject({
      ok: false,
      error: expect.stringContaining("defends"),
    });
    expect(() =>
      invarianceConditions({ rule: RULE, defends: RECEIPT, covers: { moves: [{ from: CITED, to: CITED }] } }),
    ).toThrow(RangeError);
  });
});
