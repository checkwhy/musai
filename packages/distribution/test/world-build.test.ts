import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { firstAnswer, readWorld } from "./world-in-process.js";

const TOUR_CANON = fileURLToPath(new URL("../../world-module/tour/canon/ferrow.canon", import.meta.url));
const MARKET = "  margit.in = Ferrow";
const LEARNED = "  ada learns tobiah.acts = takes ten marks from the box ; from margit";

/** The build reader run in process over canon text against a world holding no records yet. */
const built = (text: string) => readWorld("ferrow", "build", { sources: ["canon"] }, { "canon/ferrow.canon": text });

describe("build over declared canon, in process, with no workspace", () => {
  test("names a cause its actor cannot know at the act as a plot hole, at its canon line", async () => {
    const { text } = await built(await readFile(TOUR_CANON, "utf8"));
    expect(text).toContain("0 line(s) unread");
    expect(text).toContain("[unknown] ada acts = writes to the quarry");
  });

  test("checks only the finding groups named, leaving out the plot hole the full build names", async () => {
    const { text } = await readWorld(
      "ferrow",
      "build",
      { sources: ["canon"], checks: ["story-order"] },
      { "canon/ferrow.canon": await readFile(TOUR_CANON, "utf8") },
    );
    expect(text).toContain("0 line(s) unread");
    expect(text).not.toContain("[unknown]");
  });

  test("names two runs of story time that nothing orders once, where they meet, however long they run", async () => {
    const moments = (from: number, to: number, after: string) =>
      Array.from(
        { length: to - from + 1 },
        (_, i) => `moment s${from + i} after ${i === 0 ? after : "s" + (from + i - 1)}`,
      );
    const canon = ["world ferrow", "moment s0", ...moments(1, 40, "s0"), ...moments(41, 80, "s0")].join("\n") + "\n";
    const { text } = await built(canon);
    expect(text.match(/has no order against/g)).toEqual(["has no order against"]);
    expect(text).toContain("canon/ferrow.canon:43: moment s41 has no order against s40");
  });

  test("names a moment no after links to a long run once, as loose, in a build that stays quick", async () => {
    const chain = Array.from({ length: 2000 }, (_, i) => `moment s${i + 1} after s${i} gap 2h`);
    const tail = Array.from({ length: 60 }, (_, i) => `moment s${i + 2002} after s${i + 2001} gap 2h`);
    const canon = ["world ferrow", "moment s0 on 1800-01-01T00:00", ...chain, "moment s2001", ...tail].join("\n");
    const { text } = await readWorld(
      "ferrow",
      "build",
      { sources: ["canon"], checks: ["story-order"] },
      { "canon/ferrow.canon": canon + "\n" },
    );
    expect(text).toContain('if it follows moment s2000, write "moment s2001 after s2000"');
    expect(text).not.toContain("has no order against");
  }, 30_000);

  test("reads a moment dated only by its year as somewhere in that year, after the moments it follows", async () => {
    const canon = [
      "world ferrow",
      "moment s0 on 1824-12-30T20:00",
      "moment s1 after s0 gap 2h",
      "moment s2 after s1 on 1824",
      "moment s3 after s2 on 1825-01-01T09:00",
    ].join("\n");
    const { text } = await built(canon + "\n");
    expect(text).not.toContain("has no order against");
    expect(text).toContain("0 finding(s)");
  });

  test("keeps the stated order of story time where one date contradicts it, and names both dates", async () => {
    const canon = [
      "world ferrow",
      "moment s0 on 1925-01-01T10:00",
      "moment s1 after s0 gap 1h",
      "moment s2 after s1 on 2025-01-09T14:00",
      "moment s3 after s2 gap 1h",
      "moment s4 after s3 on 1925-01-10T09:00",
      "moment s5 after s4 gap 1h",
    ].join("\n");
    const { text } = await built(canon + "\n");
    expect(text).not.toContain("has no order against");
    expect(text).toContain(
      "canon/ferrow.canon:4: moment s4 is dated 1925-01-10T09:00, before moment s2 on 2025-01-09T14:00, " +
        "though story order puts s2 first",
    );
    expect(text).toContain("rests on canon/ferrow.canon:6");
  });

  test("closes the plot hole once the actor learns the cause before acting on it", async () => {
    const canon = (await readFile(TOUR_CANON, "utf8")).replace(MARKET, MARKET + "\n" + LEARNED);
    const { text } = await built(canon);
    expect(text).toContain("0 line(s) unread");
    expect(text).not.toContain("[unknown]");
  });

  test("reads a line it cannot parse as unread, at its file and line", async () => {
    const canon = (await readFile(TOUR_CANON, "utf8")).replace(
      MARKET,
      MARKET + "\n  this line says nothing canon reads",
    );
    const { text } = await built(canon);
    expect(text).toContain("1 line(s) unread");
    expect(text).toContain("canon/ferrow.canon:70");
  });

  test("asked only whether its lines read, names an unread line and no check's finding", async () => {
    const canon = (await readFile(TOUR_CANON, "utf8")).replace(
      MARKET,
      MARKET + "\n  this line says nothing canon reads",
    );
    const { text } = await readWorld(
      "ferrow",
      "build",
      { sources: ["canon"], checks: ["unread"] },
      { "canon/ferrow.canon": canon },
    );
    expect(text).toContain("1 line(s) unread, 0 finding(s)");
    expect(text).toContain("canon/ferrow.canon:70");
    expect(text).not.toContain("[unknown]");
  });

  test("reads a learning glued to its knower by a dot as unread, naming the learning's form", async () => {
    const canon = (await readFile(TOUR_CANON, "utf8")).replace(MARKET, MARKET + "\n  ada.learns margit.in = Ferrow");
    const { text } = await built(canon);
    expect(text).toContain("1 line(s) unread");
    expect(text).toContain("a learning reads knower learns subject.predicate = value");
  });

  test("checks a fact written unindented below its moment at that moment, citing its own line", async () => {
    const canon = (await readFile(TOUR_CANON, "utf8")) + "\n@market\n  hale.in = Ferrow\nmargit.in = Quarry\n";
    const { text } = await built(canon);
    expect(text).toContain("[contradiction] margit.in holds two values at market\n    rests on canon/ferrow.canon:81");
    expect(text).not.toContain("[parse/unread]");
  });

  test("checks a one-line fact at a moment where it stands, citing its own line", async () => {
    const canon = (await readFile(TOUR_CANON, "utf8")) + "\n@market margit.in = Quarry\n";
    const { text } = await built(canon);
    expect(text).toContain("[contradiction] margit.in holds two values at market\n    rests on canon/ferrow.canon:79");
    expect(text).not.toContain("[parse/unread]");
  });

  test("asks whether two spellings a letter apart are one name, with the same line that joins them", async () => {
    const canon = (await readFile(TOUR_CANON, "utf8")) + "\n@market\n  margot.in = Quarry\n";
    const { text } = await built(canon);
    expect(text).toContain(
      'canon/ferrow.canon:80: [may-be-one] "margot" (1 line(s)) may be "margit" (3 line(s)) misspelt; ' +
        "if they are one, write: same margot = margit",
    );
  });

  test("asks nothing of two spellings once a same line joins them", async () => {
    const canon = (await readFile(TOUR_CANON, "utf8")) + "\nsame margot = margit\n@market\n  margot.in = Quarry\n";
    const { text } = await built(canon);
    expect(text).not.toContain("[may-be-one]");
  });

  test("asks nothing of two event names a letter apart, since an event is never one name misspelt", async () => {
    const canon =
      (await readFile(TOUR_CANON, "utf8")) +
      "\nevent market-talk at market\n  with margit\nevent market-walk at market\n  with margit\n";
    const { text } = await built(canon);
    expect(text).not.toContain("[may-be-one]");
  });

  test("quotes a name with a space in the same line it offers", async () => {
    const canon =
      (await readFile(TOUR_CANON, "utf8")) + '\n@market\n  "old margit".in = Quarry\n  "old margot".in = Quarry\n';
    const { text } = await built(canon);
    expect(text).toContain('write: same "old margit" = "old margot"');
  });

  test("reads an alias with a space in its name as the same line it offers, with no finding on it", async () => {
    const canon = (await readFile(TOUR_CANON, "utf8")) + '\nsame "the old one" = margit\n';
    const { text } = await built(canon);
    expect(text).toContain("0 line(s) unread");
    expect(text).not.toContain('same "the old one" = margit');
  });

  test("reads a note on a fact that is not an amount as unread, since the fact's time is its moment", async () => {
    const canon = (await readFile(TOUR_CANON, "utf8")) + "\n@market\n  margit.in = Quarry ; note the day before\n";
    const { text } = await built(canon);
    expect(text).toContain("1 line(s) unread");
    expect(text).toContain("; note tells two amounts at one moment apart");
  });

  test("reads a second amount under one note at one moment as unread, since it would replace the first", async () => {
    const canon =
      (await readFile(TOUR_CANON, "utf8")) +
      "\n@market\n  the box.coin - 4 ; note pay\n  the box.coin + 4 ; note pay\n";
    const { text } = await built(canon);
    expect(text).toContain("1 line(s) unread");
    expect(text).toContain("the box.coin adds again at market under the note of line 80");
  });

  test("reads two amounts at one moment under their own notes", async () => {
    const canon =
      (await readFile(TOUR_CANON, "utf8")) +
      "\n@market\n  the box.coin - 4 ; note pay 1\n  the box.coin + 4 ; note pay 2\n";
    const { text } = await built(canon);
    expect(text).toContain("0 line(s) unread");
  });

  test("asks for the files it reads and the vocabularies brought to it in one round", async () => {
    const asked = await firstAnswer("reader", "build", {
      arguments: { world: "ferrow", sources: ["canon"] },
      answers: [{ id: "musai.world/rows", input: { world: "ferrow" }, rows: [] }],
    });
    expect(asked["reads"]).toEqual([{ path: "canon", suffixes: [".canon", ".md"] }]);
    expect(asked["fills"]).toEqual([{ point: "musai.world/vocabulary", input: {} }]);
  });

  test("a declare asks for the records and only the files it names in one round", async () => {
    const asked = await firstAnswer("operation", "declare", {
      arguments: { world: "ferrow", sources: ["canon/ferrow.canon"] },
      answers: [],
    });
    expect(asked["queries"]).toEqual([{ id: "musai.world/rows", input: { world: "ferrow" } }]);
    expect(asked["reads"]).toEqual([{ path: "canon/ferrow.canon", suffixes: [".canon", ".md"] }]);
  });
});
