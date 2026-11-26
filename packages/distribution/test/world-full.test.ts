import { describe, expect, test } from "vitest";
import { readWorld } from "./world-in-process.js";

const LONG =
  "a coat of undyed wool to the knee, its hem let down twice and stitched back with red thread, " +
  "brass buttons from her father's army greatcoat, one missing at the throat, a pocket torn at the seam " +
  "where she keeps the ferry tokens, and a smell of tar and woodsmoke that never quite washes out of it in the rain";

const CANON = `world quay
predicate wears changes
predicate habits many
predicate in moves
moment dawn
moment dusk after dawn gap 10h
@dawn
  pell.in = Quay
  pell.wears = ${LONG}
  pell.habits = mends nets at the slipway every morning before the tide turns, whatever the weather
  pell.habits = ${LONG}
  ora learns pell.wears
`;

const read = (reader: string, args: Record<string, unknown>) =>
  readWorld("quay", reader, { sources: ["canon"], ...args }, { "canon/quay.canon": CANON });

describe("readers a scene is written from print values whole when asked", () => {
  test("a value of 300 characters reads whole with full and cut without it", async () => {
    expect(LONG.length).toBeGreaterThanOrEqual(300);
    const full = await read("at", { at: "dawn", subject: "pell", full: true });
    expect(full.text).toContain(LONG);
    const cut = await read("at", { at: "dawn", subject: "pell" });
    expect(cut.text).not.toContain(LONG);
    expect(cut.text).toContain(LONG.slice(0, 100));
    expect(cut.text).toContain("…");
  });

  test("a slot of several values reads one value per line, each whole", async () => {
    const { text } = await read("at", { at: "dawn", subject: "pell", full: true });
    expect(text).toContain("pell habits (2 values)");
    expect(text).toContain("\n    · " + LONG);
    expect(text).toContain(
      "\n    · mends nets at the slipway every morning before the tide turns, whatever the weather",
    );
  });

  test("every reader a scene is written from takes full and keeps the value whole", async () => {
    const asked: [string, Record<string, unknown>][] = [
      ["brief", { at: "dawn" }],
      ["knows", { knower: "ora", at: "dusk" }],
      ["mind", { knower: "ora", at: "dusk" }],
      ["stage", { knower: "ora", at: "dusk" }],
      ["timeline", { subject: "pell" }],
    ];
    for (const [reader, args] of asked) {
      const full = await read(reader, { ...args, full: true });
      expect(full.text, reader).toContain(LONG);
      const cut = await read(reader, args);
      expect(cut.text, reader).not.toContain(LONG);
    }
  });
});
