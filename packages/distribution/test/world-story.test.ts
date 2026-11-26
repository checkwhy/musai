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
