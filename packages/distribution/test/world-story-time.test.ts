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
