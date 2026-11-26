import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_TIMEOUT = 240_000;

interface Problem {
  readonly path: string;
  readonly line: number;
  readonly problem: string;
}

interface Built {
  readonly text: string;
  readonly data: {
    readonly files: readonly string[];
    readonly statements: number;
    readonly problems: readonly Problem[];
    readonly landing: {
      readonly new: number;
      readonly changes: number;
      readonly unsays: number;
      readonly unchanged: number;
    };
    readonly changes: readonly { readonly change: string; readonly at: string; readonly words: string }[];
    readonly findings: Readonly<Record<string, { readonly found: readonly string[] }>>;
  };
}

interface Minted {
  readonly minted: readonly {
    readonly kind: string;
    readonly record: {
      readonly canonical?: Readonly<Record<string, unknown>>;
      readonly evidence?: readonly { readonly selector: { readonly parser: string; readonly key: string } }[];
    };
  }[];
}

interface Holdings {
  readonly data: {
    readonly holdings: readonly {
      readonly subject: string;
      readonly predicate: string;
      readonly values: readonly string[];
    }[];
  };
}

interface Overview {
  readonly data: { readonly predicates: readonly { readonly name: string; readonly kind: string }[] };
}

interface Refusal {
  readonly detail: string;
}

describe("a world declared in canon files, compiled and landed line by line", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
  const found = (id: string, check: string): readonly string[] => parsed<Built>(id).data.findings[check]?.found ?? [];
  const holding = (id: string, subject: string, predicate: string): readonly string[] | undefined =>
    parsed<Holdings>(id).data.holdings.find((each) => each.subject === subject && each.predicate === predicate)?.values;

  beforeAll(async () => {
    run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  }, SCENARIO_TIMEOUT);

  test("reads a folder's canon files and the canon blocks of its notes, and nothing else", () => {
    expect(parsed<Built>("compiled").data.files).toEqual(["canon/fen.canon", "canon/notes/wyn.md"]);
  });

  test("names each line it cannot read by file and line, with what to write instead", () => {
    expect(parsed<Built>("compiled").data.problems).toEqual([
      expect.objectContaining({
        path: "canon/notes/wyn.md",
        line: 8,
        problem: "a value follows =: write wyn.born = 1683-07-12",
      }),
    ]);
  });

  test("leads a journey story time cannot hold with the line that makes it, citing every line it rests on", () => {
    const [journey, ...rest] = found("compiled", "laws");
    expect(rest).toEqual([]);
    expect(journey).toMatch(/^canon\/fen\.canon:25: law dykes breaks at muster/);
    expect(journey).toContain("odo goes Saltby to Cray, 6h, in 4h");
    expect(journey).toMatch(/rests on .*canon\/fen\.canon:8\b.*canon\/fen\.canon:19\b/);
  });

  test("tells a character's word against the narration apart from canon contradicting itself", () => {
    expect(found("compiled", "contradictions")).toEqual([]);
    expect(found("compiled", "disputes")).toEqual([
      expect.stringMatching(/^canon\/fen\.canon:36: \[dispute\] voices differ on odo\.in at reckoning/),
    ]);
  });

  test("finds a teller who cannot know what they tell, and a planted fact nothing uses", () => {
    expect(found("compiled", "holes")).toEqual([expect.stringContaining("wyn learns bryn acts from odo at flood")]);
    expect(found("compiled", "plot")).toEqual([
      expect.stringMatching(/^canon\/fen\.canon:22: \[unfired\] the setup bryn\.acts at thaw is never paid off/),
    ]);
  });

  test("names a moment nothing comes before, with the line that would join it to the story", () => {
    expect(found("compiled", "story order")).toEqual([
      "canon/fen.canon:39: moment dusk opens a line of story time of its own, so nothing stated before it " +
        'holds there; if it follows moment reckoning, write "moment dusk after reckoning"\n' +
        "    rests on canon/fen.canon:15, canon/fen.canon:14, canon/fen.canon:16",
    ]);
    expect(found("unchanged", "story order")).toEqual([]);
  });

  test("names a predicate no line declares at its first use, with the declared one it is spelt like", () => {
    expect(found("compiled", "types")).toContain(
      "canon/notes/wyn.md:9: [type/undeclared-predicate] predicate Acts is declared by no vocabulary in scope; did you mean acts?",
    );
    expect(found("unchanged", "types").filter((line) => line.includes("undeclared"))).toEqual([]);
  });

  test("previews the records a declare of canon files lands, and the declare still lands them", () => {
    const canonical = (id: string) => parsed<Minted>(id).minted.map((item) => JSON.stringify(item.record.canonical));
    expect(canonical("previewed")).toEqual(canonical("declared"));
  });

  test("lands nothing while a line is unread", () => {
    expect(parsed<Refusal>("refused").detail).toContain("1 line(s) of the canon cannot be read, so nothing lands");
  });

  test("refuses a call naming no sources, and a path outside the folder", () => {
    expect(parsed<Refusal>("no-sources").detail).toContain("--sources");
    expect(parsed<Refusal>("outside").detail).toContain("refusing to read ../elsewhere");
  });

  test("backs every landed record with the words of the line that declares it", () => {
    const claims = parsed<Minted>("declared").minted.filter((item) => item.kind === "claim");
    const fact = claims.find(
      (item) => item.record.canonical?.["subject"] === "odo" && item.record.canonical?.["at"] === "muster",
    );
    expect(fact?.record.canonical).toMatchObject({ declared: "canon/fen.canon", value: "Cray" });
    expect(fact?.record.evidence).toEqual([
      expect.objectContaining({
        selector: expect.objectContaining({ parser: "quote", key: "canon/fen.canon#:~:text=odo.in%20%3D%20Cray" }),
      }),
    ]);
  });

  test("keeps the kind and meaning of every declared predicate, a sum and a many-valued one included", () => {
    const declared = parsed<Minted>("declared")
      .minted.map((item) => item.record.canonical)
      .filter((canonical) => canonical?.["kind"] !== undefined && canonical?.["subject"] === undefined);
    expect(declared).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "purse", kind: "amount", means: "coins in hand" }),
        expect.objectContaining({ name: "acts", kind: "many", means: "what someone does that the story turns on" }),
      ]),
    );
    expect(parsed<Overview>("overview").data.predicates).toEqual([
      { name: "acts", kind: "many", means: "what someone does that the story turns on" },
      { name: "born", kind: "fixed" },
      { name: "in", kind: "changes", means: "where someone is" },
      { name: "purse", kind: "amount", means: "coins in hand" },
    ]);
  });

  test("lands an unchanged file as nothing", () => {
    expect(parsed<Built>("unchanged").data.landing).toMatchObject({ new: 0, changes: 0, unsays: 0 });
    expect(parsed<Refusal>("nothing-to-land").detail).toContain("nothing to land");
  });

  test("reads an edited line as a change and a deleted one as unsaid, and checks the world they make", () => {
    const { landing, changes } = parsed<Built>("recompiled").data;
    expect(landing).toMatchObject({ new: 0, changes: 2, unsays: 1 });
    expect(changes.map((each) => each.change + " " + each.words)).toEqual([
      "changes moment muster    after thaw  gap 2h",
      "unsays odo purse adds -1 for bread, from flood",
      "changes odo.purse - 7 ; note the ferryman",
    ]);
    expect(found("recompiled", "laws")).toEqual([
      expect.stringMatching(/^canon\/fen\.canon:25: law dykes breaks at muster/),
      expect.stringMatching(/^canon\/fen\.canon:26: law no-debt breaks at muster/),
    ]);
  });

  test("holds what the edited file says once it lands, and nothing it no longer says", () => {
    expect(holding("at-flood", "odo", "purse")).toEqual(["2"]);
    expect(holding("at-flood-after", "odo", "purse")).toEqual(["-2"]);
    expect(parsed<Built>("settled").data.landing).toMatchObject({ new: 0, changes: 0, unsays: 0 });
  });

  test("checks one file named alone against what the other files declared", () => {
    expect(found("across", "contradictions")).toEqual([
      "canon/later.canon:3: [contradiction] odo.in holds two values at flood\n    rests on canon/fen.canon:30",
    ]);
    expect(found("across", "types").filter((each) => each.includes("undeclared"))).toEqual([]);
  });
});
