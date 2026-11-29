import { describe, expect, test } from "vitest";
import { readWorld } from "./world-in-process.js";

const CANON = `world quay
predicate in moves
predicate trade changes
moment dawn
moment noon after dawn
moment dusk after noon
@dawn
  pell.in = Quay
  pell.trade = ropemaker
  ora.in = Tavern
@noon
  ora.in = Quay
  ora learns pell.trade = sailmaker ; from pell
@dusk
  pell.in = "Old Mill"
`;

const HOLES = `world quay
predicate in moves
moment dawn
@dawn
  pell.in = Quay
  hole in(ora) ; by solver consistent ; candidates [Quay, Tavern]
`;

const files = { "canon/quay.canon": CANON };

const ask = (question: string, extra: Record<string, unknown> = {}, given = files) =>
  readWorld("quay", "ask", { question, sources: ["canon"], ...extra }, given);

interface Row {
  readonly values: readonly string[];
  readonly rests: readonly { readonly at: string; readonly text: string }[];
}

interface AskedData {
  readonly question: string;
  readonly answer: string;
  readonly columns: readonly string[];
  readonly rows: readonly Row[];
  readonly rests: readonly { readonly at: string; readonly text: string }[];
  readonly unsettled: readonly { readonly slot: string; readonly state: string; readonly fillers: readonly string[] }[];
  readonly reads: readonly string[];
  readonly assumedOpen: readonly string[];
  readonly known: readonly string[];
  readonly more: number;
  readonly rowCount: number;
  readonly openCount: number;
}

describe("a question asked of a world", () => {
  test("echoes the question it answered, so a misread of the person's words shows", async () => {
    const { text, data } = await ask("pell.in = ?p at story-time: noon");
    expect((data as AskedData).question).toBe("pell.in = ?p at story-time: noon");
    expect(text.split("\n")[0]).toBe("asked quay (sources): pell.in = ?p at story-time: noon");
  });

  test("answers each row with the canon line it rests on, a value persisting from an earlier moment included", async () => {
    const data = (await ask("pell.in = ?p at story-time: noon")).data as AskedData;
    expect(data.answer).toBe("holds");
    expect(data.rows).toEqual([{ values: ["Quay"], rests: [{ at: "canon/quay.canon:8", text: "pell.in = Quay" }] }]);
  });

  test("traces a belief back to the line where it was learned", async () => {
    const data = (await ask("ora believes pell.trade = ?t at story-time: dusk")).data as AskedData;
    expect(data.rows.map((r) => r.values)).toEqual([["sailmaker"]]);
    expect(data.rows[0]?.rests.map((r) => r.at)).toContain("canon/quay.canon:13");
  });

  test("names what a closed question read, whether it holds or fails", async () => {
    const data = (await ask("pell.in = Tavern at story-time: dawn")).data as AskedData;
    expect(data.answer).toBe("fails");
    expect(data.rests.map((r) => r.at)).toEqual(["canon/quay.canon:8"]);
  });

  test("counts the rows past its limit instead of listing them", async () => {
    const data = (await ask("pell.in = ?p at story-time: ?m", { limit: 1 })).data as AskedData;
    expect(data.rows).toHaveLength(1);
    expect(data.more).toBe(2);
    expect([data.rowCount, data.openCount]).toEqual([3, 0]);
  });

  test("lists a hole it read as unsettled, with what would fill it", async () => {
    const data = (await ask("ora.in = Quay at story-time: dawn", {}, { "canon/quay.canon": HOLES })).data as AskedData;
    expect(data.answer).toBe("open");
    expect(data.unsettled).toEqual([
      expect.objectContaining({ slot: "in(ora)", state: "hole", fillers: ["solver consistent"] }),
    ]);
  });

  test("names the stated predicates a question reads", async () => {
    const data = (await ask("pell.in = ?p and pell.trade = ?t at story-time: dawn")).data as AskedData;
    expect(data.reads).toEqual(["in", "trade"]);
    expect(data.assumedOpen).toEqual([]);
  });

  test("names what a question reads without answering it, where only the reads are asked for", async () => {
    const { data } = await ask("?p.in = Quay at story-time: ?m and ?p.trade = ?t at story-time: ?m", { reads: true });
    expect(data).toEqual({
      world: "quay",
      question: "?p.in = Quay at story-time: ?m and ?p.trade = ?t at story-time: ?m",
      reads: ["in", "trade"],
      assumedOpen: [],
      known: [],
    });
  });

  test("names the predicates a question asks who knows or believes", async () => {
    const data = (await ask("ora believes pell.trade = ?t at story-time: dusk and pell.in = ?p")).data as AskedData;
    expect(data.reads).toEqual(["in", "trade"]);
    expect(data.known).toEqual(["trade"]);
  });

  test("answers a question of absence open while the record of what it reads is not whole", async () => {
    const partial = `world quay
predicate paid many
predicate loves many ; assume open
moment dawn
@dawn
  pell.paid = 40 to ora
  ora.paid = 5 to pell
  ora.loves = pell
`;
    const never = "stated ?p.paid = ?x at story-time: ?m and not (some w: ?p.loves = w at story-time: ?m)";
    const open = (await ask(never, {}, { "canon/quay.canon": partial })).data as AskedData;
    expect(open.answer).toBe("open");
    expect(open.assumedOpen).toEqual(["loves"]);
    const whole = partial.replace(" ; assume open", "");
    const closed = (await ask(never, {}, { "canon/quay.canon": whole })).data as AskedData;
    expect(closed.answer).toBe("holds");
    expect(closed.rows.map((r) => r.values)).toEqual([["pell", "40 to ora", "dawn"]]);
  });

  test("refuses a question naming a predicate the world never declares, naming it", async () => {
    await expect(ask("pell.whereabouts = ?p")).rejects.toThrow(/whereabouts/);
  });

  test("refuses a question whose column no positive test binds", async () => {
    await expect(ask("not pell.in = ?p")).rejects.toThrow(/\?p/);
  });
});

describe("a solver question asked of a world", () => {
  test("lists each hole the solver may fill with the values a clean world leaves it", async () => {
    const { data } = await readWorld(
      "quay",
      "solve",
      { question: "forced", sources: ["canon"] },
      { "canon/quay.canon": HOLES },
    );
    expect(data).toMatchObject({ answer: "holds", lines: ["free in(ora): Quay, Tavern"] });
  });

  test("answers when two characters could meet, from the canon files", async () => {
    const { data } = await readWorld(
      "quay",
      "solve",
      { question: "when pell with ora in story-time budget 100", sources: ["canon"] },
      files,
    );
    expect(data).toMatchObject({ answer: "holds", lines: ["at noon"] });
  });
});
