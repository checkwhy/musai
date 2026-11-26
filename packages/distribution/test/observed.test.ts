import { describe, expect, test } from "vitest";
import { proposedReads } from "../src/observed.js";

const FILES = ["check.py", "data/canon.json", "entries/a.txt", "entries/b.txt", "notes/1.txt", "notes/2.txt"];

describe("what a watched run read proposes what a claim stands on", () => {
  test("each file of the tree it found is read, and a path the tree does not hold is not", () => {
    expect(proposedReads(["check.py", "data/canon.json", "out.log"], [], FILES, [])).toStrictEqual({
      reads: ["check.py", "data/canon.json"],
      walked: [],
      passedOver: [],
    });
  });

  test("a directory listed and then visited entry by entry is read whole", () => {
    expect(proposedReads(["check.py", "entries/", "entries/a.txt", "entries/b.txt"], [], FILES, [])).toStrictEqual({
      reads: ["check.py", "entries"],
      walked: ["entries"],
      passedOver: [],
    });
  });

  test("a directory listed as a lookup, its entries left unvisited, adds nothing but is named", () => {
    expect(proposedReads(["./", "check.py", "notes/1.txt"], [], FILES, [])).toStrictEqual({
      reads: ["check.py", "notes/1.txt"],
      walked: [],
      passedOver: ["."],
    });
  });

  test("opening a file deep inside a directory never visits the directory itself", () => {
    expect(
      proposedReads(["./", "check.py", "data/canon.json", "entries/a.txt", "notes/1.txt"], [], FILES, []).walked,
    ).toEqual([]);
  });

  test("a walk of the whole tree stands on the whole tree", () => {
    const found = ["./", "check.py", "data/", "data/canon.json", "entries/", "entries/a.txt", "entries/b.txt", "notes"];
    expect(proposedReads(found, [], FILES, []).reads).toEqual(["."]);
  });

  test("a directory listed and then opened in by the same process is read whole, so a matching file added there stales it", () => {
    expect(proposedReads(["entries/", "entries/a.txt"], ["entries/"], FILES, [])).toStrictEqual({
      reads: ["entries"],
      walked: ["entries"],
      passedOver: [],
    });
  });

  test("the root listed and then opened in is never read whole on that alone, as an importer lists it", () => {
    expect(proposedReads(["./", "check.py"], ["./"], FILES, [])).toStrictEqual({
      reads: ["check.py"],
      walked: [],
      passedOver: ["."],
    });
  });

  test("a symlink a path crossed is read", () => {
    expect(proposedReads(["data/canon.json"], [], FILES, ["latest"]).reads).toEqual(["data/canon.json", "latest"]);
  });
});
