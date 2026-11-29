import { describe, expect, test } from "vitest";
import { readWorld } from "./world-in-process.js";

const canon = (evening: string) => `world strand
moment beach on 2025-06-01
moment market on 2025-06-03
moment evening after beach +7d, market ${evening}
`;

const laws = (evening: string) =>
  readWorld("strand", "laws", { sources: ["canon"] }, { "canon/strand.canon": canon(evening) });

describe("a moment after several, each at a distance of its own", () => {
  test("holds where the moment keeps each distance it names", async () => {
    const { text } = await laws("on 2025-06-08");
    expect(text).not.toContain("breaks");
  });

  test("breaks where the moment comes sooner after one than the distance it names for that one", async () => {
    const { text } = await laws("on 2025-06-05");
    expect(text).toContain("moment evening comes 7d after beach");
  });

  test("reads a distance after one moment as that one's alone, the others only ordering it", async () => {
    const { text } = await laws("on 2025-06-04");
    expect(text).toContain("7d after beach");
    expect(text).not.toContain("7d after market");
  });
});

describe("a note on a moment", () => {
  test("reads a moment line with a note as the moment alone", async () => {
    const text = canon("on 2025-06-08").replace(
      "moment market on 2025-06-03",
      "moment market on 2025-06-03 ; note the fair",
    );
    const { text: built } = await readWorld("strand", "build", { sources: ["canon"] }, { "canon/strand.canon": text });
    expect(built).toContain("0 line(s) unread");
  });
});

describe("a long story told in order", () => {
  test("times a journey across thirty thousand scenes, each a gap after the last", async () => {
    const scenes = 30_000;
    const text = [
      "world long",
      "predicate in moves",
      "law roads: travel in",
      "Ford -- Vale 16h",
      "moment s0",
      ...Array.from({ length: scenes - 1 }, (unused, k) => `moment s${k + 1} after s${k} gap 1h`),
      "@s0",
      "  Ann.in = Ford",
      `@s${scenes - 10}`,
      "  Ann.in = Vale",
      `@s${scenes - 1}`,
      "  Ann.in = Ford",
      "",
    ].join("\n");
    const { text: found } = await readWorld("long", "laws", { sources: ["canon"] }, { "canon/long.canon": text });
    expect(found).toContain(`law roads breaks at s${scenes - 1}`);
    expect(found).not.toContain(`breaks at s${scenes - 10}`);
  }, 120_000);
});
