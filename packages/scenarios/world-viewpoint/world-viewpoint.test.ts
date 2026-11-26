import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 240_000;

interface Viewpoint {
  readonly data: {
    readonly beats: readonly {
      readonly moment: string;
      readonly learns: readonly {
        readonly subject: string;
        readonly means: string;
        readonly from: string | null;
        readonly standing: string;
        readonly sooner: readonly string[];
      }[];
      readonly unseen: readonly { readonly subject: string; readonly believes: readonly string[] }[];
      readonly scenes: readonly string[];
    }[];
    readonly never: readonly { readonly subject: string; readonly knowers: readonly string[] }[];
    readonly ending: readonly { readonly subject: string; readonly standing: string }[];
  };
}

interface Check {
  readonly data: { readonly verdicts: readonly { readonly sentence: string; readonly state: string }[] };
}

describe("a character's version of a world, and prose told through their eyes", () => {
  let run: ScenarioRun;
  const viewpoint = (id: string): Viewpoint["data"] => (JSON.parse(run.raw.get(id)!) as Viewpoint).data;
  const states = (id: string): string[] =>
    (JSON.parse(run.raw.get(id)!) as Check).data.verdicts.map((item) => item.sentence + " " + item.state);
  const beat = (id: string, moment: string) => viewpoint(id).beats.find((item) => item.moment === moment);

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("each moment lists how the character comes by what they learn there, and the scenes told at it", () => {
    expect(beat("viewpoint-maid", "dawn")).toMatchObject({
      learns: [{ subject: "ring", means: "sees", standing: "knows" }],
      scenes: ["the-vault"],
    });
    expect(beat("viewpoint-steward", "noon")?.learns).toMatchObject([
      { subject: "ring", means: "told", from: "maid", standing: "knows" },
    ]);
  });

  test("a value taken against what holds reads wrong where it is learned", () => {
    expect(beat("viewpoint-maid", "noon")?.learns).toMatchObject([
      { subject: "stranger", means: "takes", standing: "wrong" },
    ]);
  });

  test("a fact moving where the character does not see it leaves their belief behind", () => {
    expect(beat("viewpoint-maid", "dusk")?.unseen).toEqual([
      { subject: "ring", predicate: "location", believes: ["the vault"], holds: ["the river"] },
    ]);
  });

  test("learning late names who knew it truly before; someone who had it wrong does not count", () => {
    expect(beat("viewpoint-steward", "noon")?.learns[0]?.sooner).toEqual(["maid"]);
    expect(beat("viewpoint-steward", "night")?.learns.find((item) => item.subject === "stranger")?.sooner).toEqual([]);
  });

  test("what others learn and the character never does is listed with who does learn it", () => {
    expect(viewpoint("viewpoint-maid").never).toEqual([
      { subject: "seal", predicate: "forged", holds: ["yes"], knowers: ["steward"] },
    ]);
  });

  test("the version ends on every belief that is not so at the last moment", () => {
    expect(viewpoint("viewpoint-maid").ending.map((item) => item.subject + " " + item.standing)).toEqual([
      "ring outdated",
      "stranger wrong",
    ]);
  });

  test("answers the same over MCP", () => {
    const thief = JSON.parse(run.raw.get("viewpoint-mcp")!) as Viewpoint;
    expect(thief.data.beats.find((item) => item.moment === "dusk")?.learns).toMatchObject([
      { subject: "ring", means: "sees", standing: "knows" },
    ]);
  });

  test("prose told through a character holds what they believe, their mistakes included, and leaks what they don't", () => {
    expect(states("check-maid")).toEqual([
      "The ring lay in the vault. believed",
      "The stranger was a pedlar. believed",
      "The stranger was the duke. leak",
      "The ring was in the river. leak",
      "The seal was forged. leak",
      "She was the chambermaid. holds",
      "The steward swore the ring was in the river. holds",
    ]);
  });

  test("of themselves a teller knows what holds, though another learns it", () => {
    expect(states("check-maid")).toContain("She was the chambermaid. holds");
    expect(viewpoint("viewpoint-maid").never.map((item) => item.subject)).toEqual(["seal"]);
  });

  test("what the teller learns by the moment they tell from is hindsight, and a leak without it", () => {
    expect(states("check-steward-hindsight")).toEqual([
      "The stranger was the duke. hindsight",
      "The seal was forged. hindsight",
    ]);
    expect(states("check-steward-then")).toEqual(["The stranger was the duke. leak", "The seal was forged. leak"]);
    expect(run.raw.get("check-hindsight-alone")).toContain("read through a teller: name them with --knower");
  });

  test("a fact nobody learns keeps canon's verdict, and strict holds the teller to their learnings there too", () => {
    expect(states("check-maid-loose")).toEqual(["The vault door was oak. holds", "She was the chambermaid. holds"]);
    expect(states("check-maid-strict")).toEqual(["The vault door was oak. leak", "She was the chambermaid. holds"]);
  });

  test("looking back, a teller may correct a mistake they held at the moment, and may still tell the mistake", () => {
    expect(states("check-steward-looking-back")).toEqual([
      "The ring was in the river by then. hindsight",
      "He thought it still in the vault. believed",
    ]);
  });

  test("refuses the reader and a character who learns nothing", () => {
    expect(run.raw.get("viewpoint-reader")).toContain("the reader has no eyes in the story");
    expect(run.raw.get("viewpoint-stranger")).toContain("has learned anything as the-cook");
  });

  test("an import refuses the whole batch for one learning a character could not have", () => {
    expect(run.raw.get("import-self-taught")).toContain("learns[0] is refused, so nothing of the batch lands");
  });
});
