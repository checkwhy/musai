import { describe, expect, test } from "vitest";
import { readWorld } from "./world-in-process.js";

const CANON = `world tower
predicate in moves
moment morning
moment noon after morning gap 3h
@morning
  wen.in = Stairs
@morning/2
  wen.in = Landing
@morning/3
  wen.in = Attic
  oda.in = Attic
`;

const read = (reader: string, args: Record<string, unknown>) =>
  readWorld("tower", reader, { sources: ["canon"], ...args }, { "canon/tower.canon": CANON });

describe("steps inside a moment", () => {
  test("lets a place change within a moment, each step after the one before", async () => {
    expect((await read("at", { at: "morning", subject: "wen" })).text).toContain("Stairs");
    expect((await read("at", { at: "morning/3", subject: "wen" })).text).toContain("Attic");
  });

  test("carries the last step's state to the moment after the stepped one", async () => {
    expect((await read("at", { at: "noon", subject: "wen" })).text).toContain("Attic");
  });

  test("builds with no line unread and no moment left unordered", async () => {
    const { text } = await read("build", {});
    expect(text).toContain("0 line(s) unread, 0 finding(s)");
  });
});
