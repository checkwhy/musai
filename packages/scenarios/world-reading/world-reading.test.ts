import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 240_000;

interface Telling {
  readonly position: string;
  readonly subject: string;
  readonly predicate: string;
  readonly value: string | null;
  readonly voice: string | null;
}

interface Reading {
  readonly data: {
    readonly findings: readonly {
      readonly kind: string;
      readonly telling: Telling;
      readonly earlier: Telling | null;
    }[];
    readonly steps: readonly {
      readonly position: string;
      readonly learns: readonly { readonly telling: Telling; readonly turn: string; readonly standing: string }[];
      readonly answers: readonly { readonly ask: Telling; readonly by: Telling }[];
      readonly open: readonly Telling[];
      readonly opens: readonly { readonly gap: string; readonly knower: string; readonly subject: string }[];
      readonly closes: readonly { readonly gap: string; readonly knower: string; readonly subject: string }[];
    }[];
  };
}

interface Knows {
  readonly data: {
    readonly beliefs: readonly {
      readonly subject: string;
      readonly values: readonly string[];
      readonly standing: string;
    }[];
  };
}

describe("the reader as the telling has them: what each scene tells, asks and hints, in book order", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
  const findings = (id: string): string[] =>
    parsed<Reading>(id).data.findings.map(
      (item) => item.kind + " " + item.telling.subject + "/" + item.telling.predicate,
    );
  const step = (id: string, position: string) =>
    parsed<Reading>(id).data.steps.find((item) => item.position === position);

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("a reveal the reader was told before reads spoiled, naming where they were told", () => {
    const spoiled = parsed<Reading>("reading").data.findings.find((item) => item.kind === "spoiled");
    expect(spoiled?.telling).toMatchObject({ subject: "letter", position: "4" });
    expect(spoiled?.earlier).toMatchObject({ position: "1", value: "under the floorboard" });
  });

  test("a reveal of a fixed slot that nothing hinted at or asked before reads unforeshadowed; one set up does not", () => {
    expect(findings("reading")).toContain("unforeshadowed clerk/sister");
    expect(findings("reading")).not.toContain("unforeshadowed miller/killer");
  });

  test("a reveal of a fixed slot the reader held otherwise reverses what a character told them", () => {
    expect(step("reading", "3")?.learns).toEqual([
      expect.objectContaining({ turn: "reverses", telling: expect.objectContaining({ value: "the clerk" }) }),
    ]);
  });

  test("a question is answered by the narration or by a true claim; a false one leaves it open", () => {
    expect(step("reading", "2")?.open.map((ask) => ask.subject + "/" + ask.predicate)).toEqual(["miller/killer"]);
    expect(step("reading", "3")?.answers.map((item) => item.by.position)).toEqual(["3"]);
  });

  test("a question never told, a hint never paid and a lie never corrected each stand at the end", () => {
    expect(findings("reading")).toEqual(
      expect.arrayContaining(["unanswered miller/motive", "unpaid letter/writer", "misled clerk/alibi"]),
    );
    expect(findings("reading")).not.toContain("misled miller/killer");
  });

  test("irony opens where the reader is told what a character learns only later, and closes when they learn it", () => {
    expect(step("reading-inspector", "3")?.opens).toEqual([
      expect.objectContaining({ gap: "irony", knower: "inspector", subject: "miller" }),
    ]);
    expect(step("reading-inspector", "5")?.closes).toEqual([
      expect.objectContaining({ gap: "irony", knower: "inspector", subject: "miller" }),
    ]);
  });

  test("the reader holds what a scene's prose claims, a character's lie included", () => {
    const beliefs = parsed<Knows>("knows-reader-s3").data.beliefs;
    expect(beliefs.find((item) => item.subject === "miller")).toMatchObject({
      values: ["the cook"],
      standing: "wrong",
    });
  });

  test("a scene's asks name the reader's question, never a character's", () => {
    expect(run.raw.get("asks-malformed")).toContain("--asks reads subject/predicate");
  });
});
