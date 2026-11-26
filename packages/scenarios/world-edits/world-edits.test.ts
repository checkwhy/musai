import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 240_000;

interface Finding {
  readonly kind: string;
  readonly key: string;
  readonly scene: string | null;
  readonly subject: string | null;
  readonly span: number | null;
  readonly text: string;
}

interface Cut {
  readonly data: {
    readonly lost: readonly { readonly cue: { readonly text: string }; readonly leanedBy: readonly string[] }[];
    readonly deferred: readonly { readonly key: string; readonly next: { readonly scene: string } }[];
    readonly added: readonly Finding[];
    readonly story: readonly string[];
  };
}

interface Moved {
  readonly data: { readonly added: readonly Finding[]; readonly cleared: readonly Finding[] };
}

interface Lint {
  readonly data: { readonly gap: number; readonly findings: readonly Finding[] };
}

describe("a manuscript as a build: what each scene tells, what leans on it, and what an edit costs", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
  const keys = (findings: readonly Finding[]) => findings.map((item) => item.key);

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("lint counts plants left idle, a point of view taking over, and scenes telling nothing new", () => {
    expect(keys(parsed<Lint>("lint").data.findings)).toEqual([
      "idle pistol/drawer",
      "pov run nell",
      "pov share nell",
      "empty the-weather",
      "empty the-search",
      "empty the-wake",
    ]);
  });

  test("a plant counts as one finding, not again as a subject gone quiet", () => {
    const findings = parsed<Lint>("lint").data.findings;
    expect(findings.filter((item) => item.subject === "pistol").map((item) => item.kind)).toEqual(["idle"]);
  });

  test("the gap sets what counts as long, and kind narrows the findings", () => {
    const lint = parsed<Lint>("lint-gap").data;
    expect(lint.gap).toBe(2);
    expect(keys(lint.findings)).toEqual(["idle pistol/drawer", "dropped ivo"]);
  });

  test("cutting a scene names what only it tells and every later scene leaning on that", () => {
    const cut = parsed<Cut>("cut-quarrel").data;
    expect(cut.lost.map((item) => item.cue.text)).toEqual([
      "harrow owes = forty crowns",
      "nell learns harrow owes = forty crowns",
    ]);
    expect(cut.lost.map((item) => item.leanedBy)).toEqual([["the-crossing (1/5)"], ["the-letter (1/4)"]]);
    expect(keys(cut.added)).toEqual(["unprepared the-letter nell:harrow/owes", "unprepared the-crossing harrow/owes"]);
  });

  test("a character acting on what they learned in the cut scene is one finding, naming the knowing", () => {
    const [letter] = parsed<Cut>("cut-quarrel").data.added;
    expect(letter?.text).toBe(
      "the-letter (1/4) leans on nell knowing harrow owes (relies), which the reader is never told",
    );
  });

  test("the story holes a cut leaves, if its events go with it, come from the knowledge and cause layers", () => {
    expect(parsed<Cut>("cut-quarrel").data.story).toEqual([
      "[unknown] the-letter (noon, told at 1/4): nell acts on harrow owes without knowing it there; never learns it",
      "[unfounded] ferry state = sunk at afternoon: caused by harrow owes, which canon never holds by then",
    ]);
  });

  test("cutting the scene that plants a setup leaves its payoff leaning on nothing", () => {
    const cut = parsed<Cut>("cut-ledger").data;
    expect(keys(cut.added)).toEqual(["unprepared the-shot pistol/drawer"]);
    expect(cut.deferred.map((item) => item.key + " " + item.next.scene)).toEqual(["ledger/owner the-weather"]);
  });

  test("a scene whose every telling comes earlier costs nothing to cut", () => {
    const cut = parsed<Cut>("cut-weather").data;
    expect([cut.lost, cut.added, cut.story]).toEqual([[], [], []]);
    expect(run.raw.get("cut-weather")).toContain("costs nothing on record");
  });

  test("a cut that leaves the reader holding an earlier value names the value that holds and the one last told", () => {
    const cut = parsed<Cut>("cut-letter").data;
    expect(cut.added.map((item) => item.text)).toContain(
      "the-search (1/6) leans on ledger owner (reads), which holds Ivo there, but the reader last heard Harrow in the-weather (1/3)",
    );
  });

  test("scenes cut together are costed together", () => {
    const cut = parsed<Cut>("cut-two").data;
    expect(cut.lost.map((item) => item.cue.text)).toEqual([
      "harrow owes = forty crowns",
      "letter sender = Ivo",
      "ledger owner = Ivo",
      "ivo location = the far bank",
      "nell learns harrow owes = forty crowns",
    ]);
  });

  test("moving a scene ahead of what it leans on, or behind a later retelling, names each lean it leaves wrong", () => {
    expect(keys(parsed<Moved>("move-letter-early").data.added)).toEqual([
      "unprepared the-letter nell:harrow/owes",
      "unprepared the-search ledger/owner",
    ]);
  });

  test("moving a payoff ahead of its plant leaves the plant unfired and the payoff unprepared", () => {
    const moved = parsed<Moved>("move-shot-early").data;
    expect(keys(moved.added)).toEqual(["unprepared the-shot pistol/drawer", "unfired pistol/drawer"]);
    expect(keys(moved.cleared)).toEqual(["idle pistol/drawer"]);
  });

  test("refuses a scene the world lacks, naming its scenes, and a cut naming none", () => {
    expect(run.raw.get("cut-nowhere")).toContain("the-ending is no scene of world ferry; its scenes: the-ledger");
    expect(run.raw.get("cut-nothing")).toContain("name the scene to cut with --scene");
  });

  test("a telling found again later is deferred, not lost, and leaves what leans on it before then", () => {
    const cut = parsed<Cut>("cut-quarrel-retold").data;
    expect(cut.lost.map((item) => item.cue.text)).toEqual(["nell learns harrow owes = forty crowns"]);
    expect(cut.deferred.map((item) => item.key + " " + item.next.scene)).toContain("harrow/owes the-crossing");
  });
});
