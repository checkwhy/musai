import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 240_000;

type Values = readonly (string | null)[];

interface Mind {
  readonly text: string;
  readonly data: {
    readonly beliefs: readonly {
      readonly subject: string;
      readonly predicate: string;
      readonly values: Values;
      readonly ways: readonly string[];
    }[];
  };
}

interface Wall {
  readonly data: {
    readonly probes: readonly {
      readonly subject: string;
      readonly believes: Values | null;
      readonly holds: Values | null;
      readonly later: readonly { readonly values: Values }[];
      readonly others: readonly { readonly knower: string; readonly values: Values }[];
    }[];
  };
}

interface Said {
  readonly data: {
    readonly sealed: boolean;
    readonly verdicts: readonly {
      readonly sentence: string;
      readonly hearing: string;
      readonly origin: { readonly at: string; readonly when: string; readonly knower: string | null } | null;
      readonly learns: readonly string[];
    }[];
  };
}

interface Timeline {
  readonly data: {
    readonly moments: readonly {
      readonly at: string;
      readonly stated: readonly { readonly subject: string; readonly value: string | null }[];
      readonly learned: readonly {
        readonly knower: string;
        readonly subject: string;
        readonly values: Values;
        readonly from: string | null;
      }[];
    }[];
  };
}

describe("a character asked at a moment answers from their own mind, sealed from the rest of the world", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
  const hearings = (id: string): string[] =>
    parsed<Said>(id).data.verdicts.map((verdict) => verdict.hearing + ": " + verdict.sentence);

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("a character holds nothing before the moment they first learn something", () => {
    expect(parsed<Mind>("mind-inspector-eve").data.beliefs).toEqual([]);
  });

  test("a mind gives each belief as its holder holds it, with how they came by it and never whether it is true", () => {
    expect(parsed<Mind>("mind-inspector-noon").data.beliefs).toEqual([
      { subject: "letter", predicate: "location", values: ["under the floorboard"], ways: ["told by clerk at night"] },
      { subject: "widow", predicate: "headed", values: ["north"], ways: ["came to believe it at noon"] },
    ]);
    expect(parsed<Mind>("mind-widow-dawn").data.beliefs.map((belief) => belief.ways)).toEqual([
      ["saw it at night"],
      ["saw it at dawn"],
      ["of themselves"],
    ]);
  });

  test("a character holds what is true of themselves unless a learning says otherwise", () => {
    expect(parsed<Mind>("mind-widow-dawn").data.beliefs.at(-1)).toMatchObject({ subject: "widow", values: ["south"] });
  });

  test("no value the wall seals from a character appears anywhere in their mind", () => {
    const mind = run.raw.get("mind-inspector-noon")!;
    const believed = parsed<Mind>("mind-inspector-noon").data.beliefs.flatMap((belief) => belief.values);
    const sealed = parsed<Wall>("wall-inspector-noon")
      .data.probes.flatMap((probe) => [
        ...(probe.holds ?? []),
        ...probe.later.flatMap((item) => item.values),
        ...probe.others.flatMap((item) => item.values),
      ])
      .filter((value): value is string => value !== null && !believed.includes(value));
    expect(sealed.length).toBeGreaterThan(0);
    for (const value of sealed) {
      expect(mind).not.toContain(value);
    }
  });

  test("a character who saw a fact where the world holds nothing for it holds nothing, and is not told it exists", () => {
    expect(parsed<Mind>("mind-clerk-eve").data.beliefs.map((belief) => belief.subject)).toEqual(["clerk"]);
    expect(run.raw.get("mind-clerk-eve")).not.toContain("headed");
  });

  test("the wall names what the world and other minds hold that the character does not", () => {
    expect(parsed<Wall>("wall-inspector-noon").data.probes).toMatchObject([
      {
        subject: "clerk",
        believes: null,
        holds: ["the inspector"],
        others: [{ knower: "clerk" }, { knower: "widow" }],
      },
      { subject: "letter", believes: ["under the floorboard"], holds: ["gone with the widow"] },
      { subject: "widow", believes: ["north"], holds: ["south"], others: [{ knower: "widow", values: ["south"] }] },
    ]);
  });

  test("a character's words are believed where they hold them, true or not, and a lie where they gainsay them", () => {
    expect(hearings("said-inspector-noon")).toEqual([
      "believed: The letter is under the floorboard.",
      "believed: The widow went north.",
      "leak: Or she took the letter with her.",
      "invented: The clerk works for the mayor.",
      "lie: She never went north, I tell you.",
      "leak: She headed south.",
      "unplaced: The clerk keeps the ledger.",
    ]);
    expect(parsed<Said>("said-inspector-noon").data.sealed).toBe(false);
  });

  test("a leak names where its value is held: the world here, the world later, or another character's mind", () => {
    const origins = (id: string) =>
      parsed<Said>(id)
        .data.verdicts.filter((verdict) => verdict.hearing === "leak")
        .map((verdict) => verdict.origin);
    expect(origins("said-clerk-eve")).toEqual([
      { at: "dawn", when: "later", knower: null, values: ["gone with the widow"] },
      { at: "eve", when: "here", knower: null, values: ["under the floorboard"] },
    ]);
    expect(origins("said-innkeeper-noon")).toEqual([
      { at: "noon", when: "here", knower: "clerk", values: ["under the floorboard"] },
    ]);
  });

  test("a leak says when the character does come to learn what they said", () => {
    expect(parsed<Said>("said-clerk-eve").data.verdicts.map((verdict) => verdict.learns)).toEqual([
      ["night"],
      ["night"],
    ]);
  });

  test("a belief taken from a teller is the character's own to repeat", () => {
    expect(hearings("said-innkeeper-noon")[0]).toBe("believed: The widow went north, the inspector says.");
  });

  test("refuses to judge words with no claims, a stranger who learns nothing, and the reader as a character", () => {
    expect(run.raw.get("said-nothing")).toContain("nothing to judge");
    expect(run.raw.get("mind-stranger")).toContain("no character of world inn");
    expect(run.raw.get("mind-reader")).toContain("the reader is no character to ask");
  });

  test("a belief worded short of canon's value reads as knowing it", () => {
    const beliefs = parsed<{ readonly data: { readonly beliefs: readonly { readonly standing: string }[] } }>(
      "knows-innkeeper-night",
    ).data.beliefs;
    expect(beliefs.map((belief) => belief.standing)).toEqual(["knows"]);
  });

  test("the timeline walks story order, each learning at its moment with who told it", () => {
    const text = parsed<{ readonly text: string }>("timeline").text;
    expect(text.indexOf("\neve\n")).toBeLessThan(text.indexOf("\nnight\n"));
    expect(text.indexOf("\nnight\n")).toBeLessThan(text.indexOf("\ndawn\n"));
    expect(text).toContain("inspector learns from clerk letter location: under the floorboard");
    expect(text).toContain("letter location = gone with the widow");
  });

  test("a knower's timeline holds only what they learn and the facts about them", () => {
    const moments = parsed<Timeline>("timeline-inspector").data.moments;
    expect(moments.flatMap((moment) => moment.learned.map((item) => item.knower))).toEqual(["inspector", "inspector"]);
    expect(moments.flatMap((moment) => moment.stated)).toEqual([]);
    expect(moments.map((moment) => moment.at)).toEqual(["night", "noon"]);
  });

  test("a subject's timeline holds what is stated and learned about it alone", () => {
    const moments = parsed<Timeline>("timeline-letter").data.moments;
    expect(moments.flatMap((moment) => [...moment.stated, ...moment.learned].map((item) => item.subject))).toEqual(
      Array(moments.flatMap((moment) => [...moment.stated, ...moment.learned]).length).fill("letter"),
    );
  });
});
