import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 480_000;

interface Plot {
  readonly data: {
    readonly holes: readonly {
      readonly kind: string;
      readonly subject: string;
      readonly predicate: string;
      readonly at: string;
      readonly entry: { readonly knower: string | null; readonly subject: string } | null;
      readonly when: readonly string[];
      readonly breaks: readonly string[];
    }[];
  };
}

interface Probes {
  readonly data: {
    readonly probes: readonly {
      readonly source: string;
      readonly kind: string;
      readonly flag: string;
      readonly question: string;
      readonly operation: string;
      readonly input: Readonly<Record<string, unknown>>;
      readonly fill: readonly string[];
    }[];
  };
}

interface Explained {
  readonly subject: string;
  readonly because: readonly { readonly standing: string; readonly cause: Explained | null }[];
}

interface Why {
  readonly data: { readonly cause: Explained | null; readonly leads: readonly string[] };
}

describe("a world's causes: why each fact comes to hold, and where the chain of causes breaks", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
  const holes = (id: string) => parsed<Plot>(id).data.holes;
  const kinds = (id: string): string[] =>
    holes(id).map((hole) => hole.kind + " " + hole.subject + "/" + hole.predicate);

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("lists every kind of plot hole in story order, each found by lookup over the records", () => {
    expect(kinds("plot")).toEqual([
      "unpaid miller/dog",
      "unfounded miller/money",
      "unstated miller/money",
      "backwards apprentice/location",
      "unknown apprentice/location",
      "chance bridge/state",
      "uncaused sister/location",
    ]);
  });

  test("a change of value with no recorded cause is uncaused; a first value is not a change", () => {
    const uncaused = holes("plot").filter((hole) => hole.kind === "uncaused");
    expect(uncaused.map((hole) => hole.subject + "@" + hole.at)).toEqual(["sister@evening"]);
  });

  test("a cause that never holds breaks everything it leads to, named through the chain", () => {
    const [unfounded] = holes("plot").filter((hole) => hole.kind === "unfounded");
    expect(unfounded?.breaks).toEqual([
      "apprentice location = the road south at dawn",
      "miller money = buried under the floor at dawn",
      "constable suspects = the apprentice at noon",
    ]);
  });

  test("a cause holding only after its effect reads backwards, naming where it comes to hold", () => {
    const [backwards] = holes("plot-knowledge").filter((hole) => hole.kind === "backwards");
    expect(backwards).toMatchObject({ entry: { subject: "bridge" }, when: ["noon"] });
  });

  test("a character acting on what they cannot know there is a hole the knowledge layer decides", () => {
    const [unknown] = holes("plot-knowledge").filter((hole) => hole.kind === "unknown");
    expect(unknown).toMatchObject({ entry: { knower: "apprentice", subject: "constable" }, when: [] });
  });

  test("why walks from a fact back through its causes, each entry marked as it stands", () => {
    const cause = parsed<Why>("why-suspicion").data.cause;
    const flight = cause?.because[0]?.cause;
    expect(cause?.because.map((item) => item.standing)).toEqual(["knows"]);
    expect(flight?.because.map((item) => item.standing)).toEqual(["unknown", "backwards", "holds"]);
    expect(flight?.because[2]?.cause?.subject).toBe("miller");
  });

  test("why names what a cause leads to, and says plainly where no cause is recorded", () => {
    expect(parsed<Why>("why-theft-at-dawn").data.leads).toHaveLength(3);
    expect(parsed<Why>("why-sister").data.cause).toBeNull();
    expect(run.raw.get("why-sister")).toContain("it changes at evening");
  });

  test("asked where a later value holds, why gives no cause recorded for an earlier one", () => {
    expect(parsed<Why>("why-returned").data.cause).toBeNull();
    expect(run.raw.get("why-returned")).toContain("it changes at dawn, evening");
  });

  test("recording the missing cause and a payoff closes those holes", () => {
    expect(holes("plot-mended")).toEqual([]);
  });

  test("a change of a predicate declared to move freely asks for no cause", () => {
    expect(kinds("plot-moving")).toEqual(["uncaused apprentice/location"]);
    expect(holes("plot-moved")).toEqual([]);
  });

  test("a what-if moving a fact a character acts on shows each effect its change breaks", () => {
    const [otherwise] = holes("plot-fork");
    expect(otherwise).toMatchObject({ kind: "otherwise", subject: "miller", predicate: "money" });
    expect(otherwise?.breaks).toContain("sister location = the village at evening");
  });

  test("a value passed on by a teller with nothing recorded of how they know it is unsourced, save their own", () => {
    const listed = JSON.parse(run.raw.get("holes")!) as {
      readonly data: { readonly holes: readonly { readonly kind: string; readonly teller: string | null }[] };
    };
    expect(listed.data.holes.map((hole) => hole.kind + " " + hole.teller)).toEqual([
      "unsourced apprentice",
      "foreknown null",
    ]);
  });

  test("a value learned from no one that the world holds only later is foreknown, naming where it comes to hold", () => {
    expect(run.raw.get("holes")).toContain(
      "sister learns bridge state = washed out at dawn with no one telling them, but the world holds it only from noon",
    );
  });

  test("every flag a missing record could explain gets one question and the operation its answer lands through", () => {
    const probes = parsed<Probes>("probes").data.probes;
    expect(probes.map((probe) => probe.source + ":" + probe.kind + " " + probe.operation)).toEqual([
      "plot:unpaid musai.world/cause",
      "plot:unfounded musai.world/fact",
      "plot:backwards musai.world/fact",
      "plot:unknown musai.world/learn",
      "plot:uncaused musai.world/cause",
      "holes:unsourced musai.world/learn",
    ]);
    expect(probes.every((probe) => probe.fill.includes("readFrom"))).toBe(true);
    expect(probes[3]?.input).toEqual({
      world: "mill",
      knower: "apprentice",
      subject: "constable",
      predicate: "suspects",
      at: "dawn",
      value: "the apprentice",
    });
  });

  test("a question never carries the flag it probes, so its reader cannot confirm it", () => {
    const probes = parsed<Probes>("probes").data.probes;
    expect(probes.filter((probe) => probe.question.includes(probe.flag))).toEqual([]);
    expect(probes.filter((probe) => /hole|flag|cannot know/.test(probe.question))).toEqual([]);
  });

  test("a recorded answer takes its probe away with the flag it answered", () => {
    expect(parsed<Probes>("probes-mended").data.probes.map((probe) => probe.kind)).toEqual([
      "unfounded",
      "backwards",
      "unknown",
    ]);
  });

  test("refuses a cause naming nothing, a malformed entry, the reader, and a moment the world lacks", () => {
    expect(run.raw.get("cause-bare")).toContain("with --because, or marks it --chance");
    expect(run.raw.get("cause-malformed")).toContain("--because reads subject/predicate");
    expect(run.raw.get("cause-reader")).toContain("the reader acts on nothing in the world");
    expect(run.raw.get("cause-nowhere")).toContain("midnight is no moment of world mill");
  });

  test("refuses a respelled name with the call that would go through", () => {
    expect(run.raw.get("cause-respelled")).toContain('"miller/money=gone"');
  });

  test("refuses to retract every value of a many-valued slot at once, naming each value", () => {
    const refusal = run.raw.get("cause-retract-whole");
    expect(refusal).toContain("rumours holds many values: name the one to retract with --value");
    expect(refusal).toContain('"value":"a thief in the mill"');
  });
});
