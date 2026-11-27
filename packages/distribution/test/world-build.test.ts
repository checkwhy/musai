import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { readWorld } from "./world-in-process.js";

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

  test("reads a note on a fact that is not an amount as unread, since the fact's time is its moment", async () => {
    const canon = (await readFile(TOUR_CANON, "utf8")) + "\n@market\n  margit.in = Quarry ; note the day before\n";
    const { text } = await built(canon);
    expect(text).toContain("1 line(s) unread");
    expect(text).toContain("; note tells two amounts at one moment apart");
  });
});
