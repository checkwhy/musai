import { describe, expect, test } from "vitest";
import {
  minimalReads,
  readCovers,
  readsProblem,
  readsText,
  revertedOf,
  revertedProblem,
  revertedText,
} from "../src/record/reads.js";

describe("the paths a tree is narrowed to", () => {
  test("have one form: sorted by code unit, each once, none under another", () => {
    expect(minimalReads(["src/a.js", "data.json", "src", "data.json"])).toEqual(["data.json", "src"]);
    expect(readsText(["b", "a"])).toBe('["a","b"]');
    expect(readsProblem('["a","b"]')).toBeNull();
    expect(readsProblem('["b","a"]')).toMatch(/one form/);
    expect(readsProblem('["src","src/a.js"]')).toMatch(/one form/);
    expect(readsProblem('[ "a"]')).toMatch(/one form/);
  });

  test("refuse a path that is empty, absolute, backslashed or steps through . or ..", () => {
    for (const path of ["", "/etc/passwd", "C:/x", "a\\b", "../up", "a/./b", "a//b", "a/"]) {
      expect(readsProblem(JSON.stringify([path]))).not.toBeNull();
    }
    expect(readsProblem("{}")).toMatch(/no array of paths/);
  });

  test("cover a path that is one of them or lies under one, and no sibling sharing a prefix", () => {
    expect(readCovers(["src"], "src/a.js")).toBe(true);
    expect(readCovers(["src"], "src")).toBe(true);
    expect(readCovers(["src"], "srcs/a.js")).toBe(false);
  });
});

describe("the paths a tree holds as at a commit", () => {
  const at = "a".repeat(40);

  test("have one form: a full commit id and the paths' own one form", () => {
    const text = revertedText({ at, paths: ["src/b.js", "src"] });
    expect(text).toBe(`{"at":"${at}","paths":["src"]}`);
    expect(revertedProblem(text)).toBeNull();
    expect(revertedOf({ annotations: { reverted: text } })).toEqual({ at, paths: ["src"] });
    expect(revertedProblem(`{"paths":["src"],"at":"${at}"}`)).toMatch(/one form/);
  });

  test("refuse an abbreviated commit, no paths, or a path stepping out of the tree", () => {
    expect(revertedProblem(revertedText({ at: "abc123", paths: ["a"] }))).toMatch(/no full commit id/);
    expect(revertedProblem(`{"at":"${at}","paths":[]}`)).toMatch(/names no paths/);
    expect(revertedProblem(`{"at":"${at}","paths":["../up"]}`)).toMatch(/names "..\/up"/);
    expect(revertedOf({ annotations: { reverted: `{"at":"${at}","paths":[]}` } })).toBeUndefined();
  });
});
