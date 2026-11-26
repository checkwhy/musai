import { describe, expect, test } from "vitest";
import { readWorld } from "./world-in-process.js";

const CANON = `world quay
predicate in moves
predicate trade changes
moment dawn
moment dusk after dawn gap 10h
@dawn
  pell.in = Quay
  pell.trade = ropemaker
@dusk
  ora learns pell.trade = sailmaker
`;

const PROPOSAL = `@dusk
  pell.in = Tavern
  ora learns pell.trade
`;

const read = (reader: string, args: Record<string, unknown>, files: Record<string, string>) =>
  readWorld("quay", reader, args, files);

describe("a reader over canon files read as if declared", () => {
  test("answers what holds at a moment from canon and a proposal before either lands", async () => {
    const { text } = await read(
      "at",
      { at: "dusk", sources: ["canon", "proposed/01.md"] },
      { "canon/quay.canon": CANON, "proposed/01.md": "```canon\n" + PROPOSAL + "```\n" },
    );
    expect(text).toContain("Tavern");
    expect(text).toContain("ropemaker");
  });

  test("judges a belief against the world the files declare", async () => {
    const { text } = await read(
      "knows",
      { knower: "ora", at: "dusk", sources: ["canon"] },
      { "canon/quay.canon": CANON },
    );
    expect(text).toMatch(/WRONG/);
  });

  test("refuses to read files holding a line it cannot parse, naming the line", async () => {
    await expect(
      read("at", { at: "dusk", sources: ["canon"] }, { "canon/quay.canon": CANON + "  this says nothing\n" }),
    ).rejects.toThrow(/quay\.canon:11/);
  });
});

describe("the world at a glance", () => {
  test("gives each predicate's meaning beside its kind", async () => {
    const canon = CANON.replace("predicate in moves", "predicate in moves ; means where someone is");
    const { text } = await read("overview", { sources: ["canon"] }, { "canon/quay.canon": canon });
    expect(text).toContain("in (moves: where someone is)");
  });
});
