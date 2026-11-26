import { describe, expect, test } from "vitest";
import { readWorld } from "./world-in-process.js";

const canon = (rank: string) => `world loft
${rank}
predicate hair changes
predicate eyes fixed
moment met
@met
  ivy.hair = black ; from turn 3
  ivy.hair = auburn ; from turn 9
  ivy.hair = red ; from picture ivy-1.jpg
  ivy.eyes = grey ; from turn 3
`;

const read = (reader: string, rank: string, args: Record<string, unknown> = {}) =>
  readWorld("loft", reader, { sources: ["canon"], ...args }, { "canon/loft.canon": canon(rank) });

describe("where the author's material says a fact, and which source outranks which", () => {
  test("lands the one value the highest source states and names each line it overrules", async () => {
    const { text } = await read("build", "rank author, picture, turn");
    expect(text).toContain("0 line(s) unread");
    expect(text).toContain("loft.canon:7: yields to canon/loft.canon:9 (from picture ivy-1.jpg)");
    expect(text).toContain("loft.canon:8: yields to canon/loft.canon:9 (from picture ivy-1.jpg)");
  });

  test("puts a later turn above an earlier one of the same kind", async () => {
    const { text } = await read("build", "rank author, turn, picture");
    expect(text).toContain("loft.canon:7: yields to canon/loft.canon:8 (from turn 9)");
    expect(text).toContain("loft.canon:9: yields to canon/loft.canon:8 (from turn 9)");
  });

  test("leaves a slot stated two ways to the author where no rank line orders its sources", async () => {
    const { text } = await read("build", "");
    expect(text).toContain("2 line(s) unread");
    expect(text).toContain("this slot is already stated");
  });

  test("says where each holding comes from where a reader quotes it", async () => {
    const { text } = await read("contradictions", "rank author, picture, turn");
    expect(text).not.toContain("auburn");
    const at = await read("timeline", "rank author, picture, turn");
    expect(at.text).toContain("from picture ivy-1.jpg");
  });
});
