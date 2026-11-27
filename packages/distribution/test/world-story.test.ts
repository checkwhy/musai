import { describe, expect, test } from "vitest";
import { readWorld } from "./world-in-process.js";

const HARROW = `world harrow
predicate in moves
predicate trade changes
predicate looks moves
predicate bond changes
moment dawn
moment fair after dawn gap 4h
moment dusk after fair gap 6h
moment end after dusk gap 1d
rule disguise: whenever ?w with cass and not ?w knows cass.trade ; require cass.looks = a fisherman
@dawn
  nell.in = Quay
  cass.in = Quay
  bram.in = Quay
  dora.in = Quay
  ivo.in = Mill
  cass.trade = smuggler ; name smuggling
  cass.looks = a fisherman ; until fair
  nell+cass.bond = sisters ; face private
  cass+nell.bond = strangers ; face public
  nell learns cass.in
  secret cargo: cass.trade ; keepers cass, nell
  lie errand: cass.in = Mill ; by nell ; to bram
  want haul: cass wants cass.in = Mill ; by dusk
  want rescue: nell wants ivo.in = Quay
event landing at fair in Quay
  with cass, nell
  sees bram, dora
  misses dora
  cass.trade = ferryman
@dusk
  ivo.in = Quay
  ivo learns @smuggling ; from bram
  bram learns cass.in
@end
  ivo learns nell+cass.bond
`;

const read = (reader: string, args: Record<string, unknown> = {}, canon = HARROW) =>
  readWorld("harrow", reader, { sources: ["canon"], ...args }, { "canon/harrow.canon": canon });

describe("events, secrets, lies, rules, wants and relations as subjects of the world", () => {
  test("compiles every construct with no line unread", async () => {
    const { text } = await read("build");
    expect(text).toContain("0 line(s) unread");
  });

  test("lets those at an event learn what it brings about, and causes it by the event", async () => {
    const { text } = await read("knows", { knower: "bram", at: "fair" });
    expect(text).toContain("cass trade");
    expect(text).toContain("ferryman");
    const why = await read("why", { subject: "cass", predicate: "trade", at: "fair" });
    expect(why.text).toContain("landing happens");
  });

  test("teaches those at an event only the values it brings about on a predicate of many", async () => {
    const scars = HARROW.replace("predicate bond changes\n", "predicate bond changes\npredicate scar many\n")
      .replace(
        "  cass.trade = smuggler ; name smuggling\n",
        "  cass.trade = smuggler ; name smuggling\n  cass.scar = a burn\n",
      )
      .replace("  cass.trade = ferryman\n", "  cass.trade = ferryman\n  cass.scar = a cut\n");
    const { text } = await read("knows", { knower: "bram", at: "fair" }, scars);
    expect(text).toContain("a cut");
    expect(text).not.toContain("a burn");
  });

  test("names one who is where an event happens and neither takes part, sees nor misses it", async () => {
    const without = HARROW.replace("  misses dora\n", "").replace("  sees bram, dora\n", "  sees bram\n");
    const { text } = await read("build", {}, without);
    expect(text).toContain(
      "[present] dora is in Quay at fair, where landing happens, and is named neither with, sees nor misses there",
    );
    expect((await read("build")).text).not.toContain("[present]");
  });

  test("names the first moment a secret reaches someone who is not its keeper", async () => {
    const { text } = await read("build");
    expect(text).toContain("[leak] secret cargo reaches bram at fair: they know cass.trade");
  });

  test("keeps a relation's private face a secret of the pair, and its public face the pair's word", async () => {
    const { text } = await read("build");
    expect(text).toContain("[leak] secret cass+nell reaches ivo at end: they know cass+nell.bond");
    expect(text).not.toContain("[dispute]");
  });

  test("names a teller who does not know the truth they lie about, and who the lie stops fooling", async () => {
    const unknowing = await read("build", {}, HARROW.replace("  nell learns cass.in\n", ""));
    expect(unknowing.text).toContain("[unknowing] nell tells lie errand at dawn without knowing cass.in there");
    const { text } = await read("build");
    expect(text).not.toContain("[unknowing]");
    expect(text).toContain("[exposed] lie errand breaks for bram at dusk, believed since dawn");
  });

  test("names a lie that tells what holds", async () => {
    const { text } = await read("build", {}, HARROW.replace("cass.in = Mill ; by nell", "cass.in = Quay ; by nell"));
    expect(text).toContain("[true-lie] lie errand says cass.in = Quay, which holds at dawn");
  });

  test("breaks a rule at each moment and binding where its requirement fails", async () => {
    const { text } = await read("build");
    expect(text).toContain(
      "[rule] disguise breaks at fair where dora with cass and not dora knows cass.trade: it requires cass.looks = a fisherman",
    );
    expect(text).not.toContain("disguise breaks at dawn");
  });

  test("names a want neither met nor given up by its moment, and a want left open at the end", async () => {
    const { text } = await read("build");
    expect(text).toContain(
      "[unmet] cass wants cass.in = Mill (haul) by dusk, and it is neither met nor given up by then",
    );
    expect(text).not.toContain("(rescue)");
    const dropped = await read("build", {}, HARROW.replace("@dusk\n", "@dusk\n  haul.given-up\n"));
    expect(dropped.text).not.toContain("(haul)");
    const open = await read("build", {}, HARROW.replace("  ivo.in = Quay\n", ""));
    expect(open.text).toContain("[open] nell wants ivo.in = Quay (rescue), still open at the story's end");
  });

  test("names an unknown fact name a belief calls on", async () => {
    const { text } = await read("build", {}, HARROW.replace("@smuggling", "@smugling"));
    expect(text).toContain("no fact is named smugling");
  });
});

const QUAYSIDE = `world quayside
predicate in moves
predicate lover changes
moment monday
moment tuesday after monday
moment wednesday after tuesday
moment thursday after wednesday
@monday
  marek.in = Corrow
  ilse.in = Corrow
  marek.lover = ilse
  secret affair: marek.lover ; keepers marek, ilse ; closes-at 3
  clue affair: otto ; has a ticket stub for the late ferry
  clue affair: hedda ; has a photo of two coats on one hook
  nora learns ilse.in
@tuesday
  clue affair: hedda ; has the boathouse light at two
  clue affair: nora ; has the wrong scarf on ilse
@wednesday
  clue affair: hedda ; has marek's van outside the chandlery
  clue affair: nora ; has an hour no one accounts for
@thursday
  affair.keeper = nora
  clue affair: nora ; has two cups on the boathouse sill
`;

const quay = (reader: string, args: Record<string, unknown> = {}, canon = QUAYSIDE) =>
  readWorld("quayside", reader, { sources: ["canon"], ...args }, { "canon/quayside.canon": canon });

describe("clues: fragments of a secret its holders hold without knowing it", () => {
  test("names a holder whose clues reach the secret's count, at the clue that closes it, with each line", async () => {
    const { text, data } = await quay("build");
    expect(text).toContain("0 line(s) unread");
    expect(text).toContain(
      "canon/quayside.canon:20: [closes] hedda holds 3 clue(s) of secret affair at wednesday, as many as close it: " +
        "a photo of two coats on one hook, marek's van outside the chandlery, the boathouse light at two",
    );
    const story = (
      data as { findings: Record<string, { data: { rows: { code: string; restsOn: string[] }[] } }> }
    ).findings.story?.data.rows.find((row) => row.code === "closes");
    expect(story?.restsOn).toEqual(["canon/quayside.canon:12", "canon/quayside.canon:14", "canon/quayside.canon:17"]);
  });

  test("names no holder below the count", async () => {
    const { text } = await quay("build");
    expect(text).not.toContain("[closes] otto");
  });

  test("stops counting the clues of a holder once they keep the secret", async () => {
    const { text } = await quay("build");
    expect(text).not.toContain("[closes] nora");
    expect(text).toContain("[clues] hedda holds 3 clue(s) of secret affair at the story's end");
    expect(text).not.toContain("[clues] nora");
    expect(text).toContain("[clues] secret affair: 4 clue(s) held across 2 holder(s) at the story's end");
  });

  test("refuses a clue on a secret no file declares, by its name", async () => {
    const { text } = await quay("build", {}, QUAYSIDE + "  clue feud: otto ; has a torn letter\n");
    expect(text).toContain("no secret is named feud");
    expect(text).toContain("1 line(s) unread");
  });

  test("is no knowledge: it leaks nothing, knows nothing, and leaves the holder's mind as it was", async () => {
    const { text } = await quay("build");
    expect(text).not.toContain("[leak]");
    const asked = await quay("ask", { question: "hedda knows marek.lover at story-time: wednesday" });
    expect(asked.text).toContain("fails");
    const without = QUAYSIDE.split("\n")
      .filter((line) => !line.includes("clue affair: nora"))
      .join("\n");
    const mind = await quay("mind", { knower: "nora", at: "wednesday" });
    expect(mind.text).toBe((await quay("mind", { knower: "nora", at: "wednesday" }, without)).text);
  });

  test("reads as its secret's own fact, at a moment and through the timeline", async () => {
    const at = await quay("at", { at: "tuesday", subject: "affair" });
    expect(at.text).toContain("hedda: the boathouse light at two");
    const timeline = await quay("timeline", { subject: "affair" });
    expect(timeline.text).toContain("affair clue = nora: the wrong scarf on ilse (canon/quayside.canon:18)");
  });

  test("lists clue holders beside keepers, apart from them, wherever a reader lists who knows what", async () => {
    const line =
      "secret affair: keepers ilse, marek; clue holders, holding evidence and not knowledge: " +
      "hedda (a photo of two coats on one hook, marek's van outside the chandlery, the boathouse light at two); " +
      "nora (an hour no one accounts for, the wrong scarf on ilse); otto (a ticket stub for the late ferry); " +
      "3 clue(s) close it";
    expect((await quay("knows", { knower: "hedda", at: "wednesday" })).text).toContain(line);
    expect((await quay("wall", { knower: "otto", at: "wednesday" })).text).toContain(line);
    const overview = await quay("overview");
    expect(overview.text).toContain("secret affair: keepers ilse, marek, nora; clue holders");
    expect(overview.text).toContain("hedda (");
    expect(overview.text).not.toContain("nora (");
  });

  test("serves a fair-play mystery: the reader and the detective each count the clues they hold", async () => {
    const mystery = `world fairplay
predicate did changes
moment one
moment two after one
@one
  vane.did = the poisoning
  secret culprit: vane.did ; keepers vane ; closes-at 2
  clue culprit: reader ; has the cold teacup
  clue culprit: inspector ; has the cold teacup
@two
  clue culprit: inspector ; has the missing glove
`;
    const { text } = await readWorld("fairplay", "build", { sources: ["canon"] }, { "canon/fairplay.canon": mystery });
    expect(text).toContain("[closes] inspector holds 2 clue(s) of secret culprit at two");
    expect(text).toContain("[clues] reader holds 1 clue(s) of secret culprit at the story's end");
  });

  test("serves an incident drill: each team holds part of the cause, and none holds it whole", async () => {
    const drill = `world outage
predicate disk changes
moment page
moment triage after page
@page
  db.disk = full
  secret cause: db.disk ; keepers storage ; closes-at 3
  clue cause: api ; has 5xx at 02:10
  clue cause: web ; has slow checkout
@triage
  clue cause: api ; has write timeouts
`;
    const { text } = await readWorld("outage", "build", { sources: ["canon"] }, { "canon/outage.canon": drill });
    expect(text).not.toContain("[closes]");
    expect(text).toContain("[clues] secret cause: 3 clue(s) held across 2 holder(s) at the story's end");
  });
});

describe("a world line", () => {
  test("lands the facts of a file whose world line names the vocabularies it is read against", async () => {
    const canon =
      "world reed uses musai.world@1, musai.story@1\npredicate in moves\nmoment dawn\n@dawn\n  cass.in = Mill\n";
    const { text } = await readWorld("reed", "at", { sources: ["canon"], at: "dawn" }, { "canon/reed.canon": canon });
    expect(text).toContain("cass in Mill");
  });
});
