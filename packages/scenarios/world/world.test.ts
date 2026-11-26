import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 600_000;

interface Holding {
  readonly subject: string;
  readonly predicate: string;
  readonly kind: string;
  readonly values: readonly (string | null)[];
  readonly from: string;
  readonly contested: boolean;
  readonly stated: readonly { readonly value: string | null; readonly voice: string | null }[];
}

interface Change {
  readonly subject: string;
  readonly predicate: string;
  readonly was: Holding | null;
  readonly now: Holding | null;
}

interface Verdict {
  readonly sentence: string;
  readonly subject: string;
  readonly predicate: string;
  readonly value: string | null;
  readonly voice: string | null;
  readonly state: string;
  readonly reason: string;
  readonly canon: readonly { readonly value: string | null; readonly at: string }[];
}

interface SceneState {
  readonly name: string;
  readonly changes: readonly Change[];
  readonly conflicts: readonly Verdict[];
}

interface Checked {
  readonly data: {
    readonly verdicts: readonly Verdict[];
    readonly unexamined: readonly string[];
    readonly next: readonly { readonly operation: string; readonly input: Record<string, unknown> }[];
  };
}

interface Read {
  readonly data: { readonly holdings: readonly Holding[] };
}

interface Stale {
  readonly data: { readonly scenes: readonly SceneState[] };
}

interface Brief {
  readonly data: { readonly scene: SceneState; readonly asOf: number; readonly holdings: readonly Holding[] };
}

interface Overview {
  readonly data: { readonly moments: readonly string[]; readonly scenes: readonly { readonly name: string }[] };
}

interface Listed {
  readonly claims: readonly { readonly canonical: { readonly value: string }; readonly contested: boolean }[];
}

describe("a world: facts on a graph of story moments, scenes that know when what they read has moved", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
  const holding = (id: string, predicate: string): Holding | undefined =>
    parsed<Read>(id).data.holdings.find((item) => item.predicate === predicate);
  const moved = (state: SceneState | undefined): string[] =>
    (state?.changes ?? []).map((change) => change.subject + "/" + change.predicate);

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("a coarse moment applies from its first member and is read at its last", () => {
    expect(holding("at-day-one", "crew")?.values).toEqual(["cook", "pilot"]);
    expect(holding("at-day-one", "berth")?.from).toBe("day-1");
  });

  test("a fact applies to every moment its own reaches, across a span boundary", () => {
    expect(holding("at-noon", "berth")?.values).toEqual(["north"]);
  });

  test("amounts sum exactly as decimals rather than replacing one another", () => {
    expect(holding("at-noon", "purse")).toMatchObject({ kind: "sum", values: ["9.50"] });
    expect(holding("at-after", "purse")?.values).toEqual(["8.25"]);
  });

  test("two voices stating different values in one slot read as contested, each voice named", () => {
    const hair = holding("at-noon", "hair");
    expect(hair?.contested).toBe(true);
    expect(hair?.stated.map((statement) => statement.voice).sort()).toEqual(["narrator", "tomas"]);
  });

  test("a correction replaces what its own voice said, and another voice's claim stands beside it", () => {
    const hair = holding("at-after", "hair");
    expect(hair?.contested).toBe(true);
    expect(hair?.stated.map((statement) => [statement.voice, statement.value])).toEqual([
      [null, "red"],
      ["tomas", "auburn"],
    ]);
  });

  test("a fact stops holding from its until on, only on the branch that until lies on", () => {
    expect(parsed<Read>("at-storm").data.holdings).toEqual([]);
    expect(parsed<Read>("at-calm").data.holdings.map((item) => item.predicate)).toEqual(["alive"]);
  });

  test("no landed scene is stale before any fact it read moves", () => {
    expect(parsed<Stale>("stale-none").data.scenes).toEqual([]);
  });

  test("a changed fact marks every scene that read it stale, with what it was and what it is now", () => {
    const scenes = parsed<Stale>("stale-after").data.scenes;
    expect(scenes.map((scene) => scene.name)).toEqual(["the-quay", "the-calm"]);
    const quay = scenes.find((scene) => scene.name === "the-quay");
    expect(moved(quay)).toEqual(["ferry/berth", "mara/purse"]);
    expect(quay?.changes[0]?.was?.values).toEqual(["north"]);
    expect(quay?.changes[0]?.now?.values).toEqual(["south"]);
  });

  test("a scene naming no reads was written from everything at its moment", () => {
    const calm = parsed<Stale>("stale-after").data.scenes.find((scene) => scene.name === "the-calm");
    expect(moved(calm)).toEqual(["ferry/berth", "mara/purse", "tomas/alive"]);
  });

  test("a change that leaves a scene's read holding the same does not mark it stale", () => {
    const names = parsed<Stale>("stale-after").data.scenes.map((scene) => scene.name);
    expect(names).not.toContain("the-squall");
  });

  test("the stale listing narrows to one subject, the same over MCP as on the command line", () => {
    const scenes = parsed<Stale>("stale-mcp").data.scenes;
    expect(scenes.map((scene) => [scene.name, moved(scene)])).toEqual([
      ["the-quay", ["ferry/berth"]],
      ["the-calm", ["ferry/berth"]],
    ]);
  });

  test("a landed scene's brief sets what it read beside what holds now", () => {
    const brief = parsed<Brief>("brief-landed").data;
    expect(moved(brief.scene)).toEqual(["ferry/berth", "mara/purse"]);
    expect(brief.holdings.find((item) => item.predicate === "berth")?.values).toEqual(["south"]);
  });

  test("a brief names the as-of a scene written from it lands with, a place later briefs pass", () => {
    expect(parsed<Brief>("brief-landed").data.asOf).toBeGreaterThan(parsed<Brief>("brief-quay").data.asOf);
  });

  test("relanding a scene from a later brief clears it", () => {
    const names = parsed<Stale>("stale-relanded").data.scenes.map((scene) => scene.name);
    expect(names).toEqual(["the-calm"]);
  });

  test("the overview lists moments in story order and scenes in telling order", () => {
    const overview = parsed<Overview>("overview").data;
    expect(overview.moments).toEqual([
      "day-1",
      "d1-0600",
      "d1-1800",
      "day-2",
      "d2-0600",
      "d2-1200",
      "calm",
      "storm",
      "years-after",
    ]);
    expect(overview.scenes.map((scene) => scene.name)).toEqual(["the-squall", "the-quay", "the-calm"]);
  });

  test("the kernel's own listing finds a world's facts by their identity", () => {
    const values = parsed<Listed>("claims-hair").claims.map((claim) => claim.canonical.value);
    expect(values.sort()).toEqual(["auburn", "red", "red"]);
  });

  test("each claim of prose reads against canon at its moment, decided by lookup", () => {
    const states = parsed<Checked>("check-quay").data.verdicts.map((verdict) => [verdict.predicate, verdict.state]);
    expect(states).toEqual([
      ["berth", "holds"],
      ["crew", "holds"],
      ["purse", "holds"],
      ["hair", "contested"],
      ["alive", "voiced"],
      ["name", "new"],
      ["paint", "unplaced"],
    ]);
  });

  test("a claim the prose does not read is never judged, and a sentence no claim covers is listed", () => {
    const checked = parsed<Checked>("check-quay").data;
    expect(checked.verdicts.find((verdict) => verdict.predicate === "paint")?.canon).toEqual([]);
    expect(checked.unexamined).toEqual(["Rain came on."]);
  });

  test("a new claim comes back as the fact call that admits it, and the scene as the call that lands it", () => {
    const next = parsed<Checked>("check-quay").data.next;
    expect(next.map((call) => call.operation)).toEqual(["musai.world/fact", "musai.world/scene"]);
    expect(next[0]?.input).toMatchObject({ subject: "ferry", predicate: "name", value: "Gull", at: "d2-1200" });
    expect(next[1]?.input).toMatchObject({
      name: "the-quay",
      asOf: parsed<Brief>("brief-quay").data.asOf,
      relies: ["mara:mara/purse=9.5"],
    });
  });

  test("prose stating what canon has ended contradicts it; a character saying otherwise is a voiced conflict", () => {
    const checked = parsed<Checked & { text: string }>("check-squall");
    expect(checked.data.verdicts.map((verdict) => verdict.state)).toEqual(["ended", "voiced"]);
    expect(checked.text).toContain("tomas alive [implied]");
  });

  test("an amount prose adds at a moment holds where canon adds it there, and any other is new, never a conflict", () => {
    const checked = parsed<Checked>("check-fare").data;
    expect(checked.verdicts.map((verdict) => verdict.state)).toEqual(["holds", "new"]);
    expect(checked.next[0]?.input).toMatchObject({ predicate: "purse", add: "-7", at: "d1-1800" });
  });

  test("prose stating at a moment what canon makes true only later reads early", () => {
    const [early] = parsed<Checked>("check-early").data.verdicts;
    expect(early?.state).toBe("early");
    expect(early?.canon.map((statement) => statement.at)).toEqual(["calm"]);
  });

  test("prose holds a description in canon's words unless a negation there governs them, contradicts a near copy with a word swapped, and is otherwise for a reader", () => {
    const verdicts = parsed<Checked>("check-described").data.verdicts;
    expect(verdicts.map((verdict) => verdict.state)).toEqual([
      "holds",
      "contradicts",
      "described",
      "contradicts",
      "described",
      "described",
      "contradicts",
      "voiced",
      "holds",
      "voiced",
    ]);
    expect(verdicts[1]?.reason).toContain('"blue" where canon says "red"');
  });

  test("a character gainsaying what canon records that character saying contradicts canon; another character saying it reads voiced", () => {
    const verdicts = parsed<Checked>("check-described").data.verdicts.filter(
      (verdict) => verdict.predicate === "owner",
    );
    expect(verdicts.map((verdict) => [verdict.voice, verdict.state])).toEqual([
      ["tomas", "contradicts"],
      ["mara", "voiced"],
    ]);
  });

  test("a claim copying a slot's joined values is read as one claim per value", () => {
    const verdicts = parsed<Checked>("check-joined").data.verdicts;
    expect(verdicts.map((verdict) => [verdict.value, verdict.state])).toEqual([
      ["pilot", "holds"],
      ["cook", "holds"],
      ["pilot", "contradicts"],
      ["cook", "contradicts"],
    ]);
  });

  test("a value matches canon's however it spells a number, a name, an inflection or an added detail", () => {
    const verdicts = parsed<Checked>("check-wording").data.verdicts;
    expect(verdicts.map((verdict) => [verdict.value, verdict.state])).toEqual([
      ["40", "holds"],
      ["harbour-board", "holds"],
      ["the harbour where she grew up", "holds"],
      ["cooks", "holds"],
      ["41", "contradicts"],
    ]);
  });

  test("a voiced claim comes back as the fact call that admits it in the character's voice", () => {
    const checked = parsed<Checked & { text: string }>("check-described");
    expect(checked.data.next).toContainEqual({
      operation: "musai.world/fact",
      input: expect.objectContaining({ subject: "ferry", predicate: "owner", value: "the Guild", voice: "mara" }),
    });
    expect(checked.text).toMatch(/\d+ to fix in the prose or rule in canon/);
  });

  test("the narration may cite what canon places at the moment it is told from; a character saying it early reads voiced", () => {
    const verdicts = parsed<Checked>("check-described").data.verdicts.filter(
      (verdict) => verdict.predicate === "crossings",
    );
    expect(verdicts.map((verdict) => verdict.state)).toEqual(["holds", "voiced"]);
    expect(verdicts[0]?.reason).toContain("told from years-after");
  });

  test("prose spanning story time holds a claim canon holds anywhere in the span, unless the claim names its moment", () => {
    const verdicts = parsed<Checked>("check-span").data.verdicts;
    expect(verdicts.map((verdict) => verdict.state)).toEqual(["holds", "contradicts"]);
  });

  test("a changed fact names each recorded sentence of a scene's prose it now contradicts, both sides quoted", () => {
    const quay = parsed<Stale>("stale-after").data.scenes.find((scene) => scene.name === "the-quay");
    expect(
      quay?.conflicts.map((verdict) => [verdict.sentence, verdict.canon.map((statement) => statement.value)]),
    ).toEqual([
      ["The ferry lay at the north berth, its pilot asleep at the wheel.", ["south"]],
      ["Mara counted nine fifty into her palm.", ["12.50", "-3", "-1.25"]],
    ]);
  });

  test("a sentence stating a running sum is set against the sum, each amount in it quoted", () => {
    const quay = parsed<Stale>("stale-after").data.scenes.find((scene) => scene.name === "the-quay");
    expect(quay?.conflicts.find((verdict) => verdict.predicate === "purse")?.reason).toContain("canon sums to 8.25");
  });

  test("the contradicted listing keeps only scenes whose prose canon has come to contradict", () => {
    const names = parsed<Stale>("stale-contradicted").data.scenes.map((scene) => scene.name);
    expect(names).toEqual(["the-quay"]);
  });

  test("refuses a read at a moment the world has not placed", () => {
    expect(run.raw.get("at-nowhere")).toContain("day-9 is no moment of world harbour");
  });

  test("refuses an amount that also states a value, or one that is not an exact decimal", () => {
    expect(run.raw.get("amount-with-value")).toContain("--add stands without --value");
    expect(run.raw.get("amount-inexact")).toContain("--add takes an exact decimal");
  });

  test("refuses a check handed no claims for prose with none recorded", () => {
    expect(run.raw.get("check-nothing")).toContain("nothing to check");
  });

  test("refuses a brief naming neither a scene nor a moment, and one for a scene never landed", () => {
    expect(run.raw.get("brief-nothing")).toContain("a brief needs --scene");
    expect(run.raw.get("brief-unlanded")).toContain("has landed no scene the-wreck");
  });
});
