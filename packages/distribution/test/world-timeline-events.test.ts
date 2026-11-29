import { describe, expect, test } from "vitest";
import { readWorld } from "./world-in-process.js";

const CANON = `world mill
predicate purse amount
moment s0
moment s1 after s0 gap 1h
@s0
  Ada.purse + 10
  Bo.purse + 5
  Cy.purse + 7
@s1
  Ada.purse - 3 ; note s1 pay 3
  Bo.purse + 3 ; note s1 pay 3
  Cy.purse - 2 ; note s1 pay 2
  Ada.purse + 2 ; note s1 pay 2
`;

const read = (args: Record<string, unknown>) =>
  readWorld("mill", "timeline", { sources: ["canon"], ...args }, { "canon/mill.canon": CANON });

describe("a timeline names the amounts one note joins as one event", () => {
  test("a subject's amount line names the other side of its note at that moment", async () => {
    const { text } = await read({ subject: "Ada" });
    expect(text).toContain("Ada purse adds -3 for s1 pay 3, with Bo purse adds 3");
    expect(text).toContain("Ada purse adds 2 for s1 pay 2, with Cy purse adds -2");
  });

  test("an amount with no note names nothing beside it", async () => {
    const { text } = await read({ subject: "Ada" });
    expect(text).toContain("Ada purse adds 10 (canon/mill.canon:6)");
  });
});
