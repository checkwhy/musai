import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_TIMEOUT = 240_000;

interface Statement {
  readonly value: string | null;
  readonly at: string;
  readonly source: string | null;
}

interface Contradictions {
  readonly data: {
    readonly contradictions: readonly {
      readonly subject: string;
      readonly predicate: string;
      readonly declared: string;
      readonly values: readonly string[];
      readonly stated: readonly Statement[];
    }[];
  };
}

interface Disputes {
  readonly data: {
    readonly contradictions: readonly unknown[];
    readonly disputes: readonly { readonly subject: string; readonly predicate: string }[];
  };
}

interface Laws {
  readonly data: { readonly breaks: readonly { readonly form: string; readonly reason: string }[] };
}

interface Read {
  readonly data: {
    readonly holdings: readonly {
      readonly subject: string;
      readonly predicate: string;
      readonly values: readonly string[];
      readonly contested: boolean;
    }[];
  };
}

interface Minted {
  readonly minted: readonly {
    readonly kind: string;
    readonly record: { readonly type?: string; readonly evidence?: readonly unknown[] };
  }[];
}

describe("one world told in several tales: identities join their subjects, fixed facts meet across tales", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
  const slots = (id: string): string[] =>
    parsed<Contradictions>(id).data.contradictions.map((item) => item.subject + "/" + item.predicate);

  beforeAll(async () => {
    run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  }, SCENARIO_TIMEOUT);

  test("finds nothing between two names that no identity joins", () => {
    expect(slots("apart")).toEqual([]);
  });

  test("keeps the words an identity was read from as its evidence", () => {
    const identity = parsed<Minted>("identified").minted.find(
      (item) => item.kind === "claim" && item.record.type === "musai.world/same@1" && item.record.evidence?.length,
    );
    expect(identity).toBeDefined();
  });

  test("lets two tales with no order between them hold a changing value each", () => {
    expect(slots("unordered")).toEqual([]);
  });

  test("reads a fixed fact stated in either tale as contradicted, under the names the identities give", () => {
    const [found] = parsed<Contradictions>("contradicted-data").data.contradictions;
    expect(found).toMatchObject({ subject: "ada-fenn", predicate: "scar", declared: "fixed" });
    expect(found?.values).toEqual(["left hand", "right knee"]);
    expect(found?.stated.map((statement) => statement.source)).toEqual(["first/3", "second/2"]);
  });

  test("holds a fixed fact at every moment of every tale, not only the tale that states it", () => {
    const scar = parsed<Read>("at-first").data.holdings.find((holding) => holding.predicate === "scar");
    expect(scar).toMatchObject({ values: ["left hand", "right knee"], contested: true });
  });

  test("refuses an identity naming both a subject and a predicate", () => {
    expect(run.raw.get("both")).toContain("--subject or --predicate, not both");
  });

  test("unsays an identity by filing the alias under itself", () => {
    expect(slots("apart-again")).toEqual([]);
  });

  test("reads a value told finer in another tale as the same value, not a contradiction", () => {
    expect(run.raw.get("eyes-second")).toContain('"minted"');
    expect(slots("told-apart")).not.toContain("ada-fenn/eye-colour");
  });

  test("holds every value of a predicate declared many at once, refusing none", () => {
    expect(run.raw.get("habit-sings")).toContain('"minted"');
    expect(slots("told-apart")).not.toContain("ada-fenn/habit");
  });

  test("lists two voices disagreeing as a dispute, apart from what one voice states two ways", () => {
    const answer = parsed<Disputes>("told-apart").data;
    expect(answer.contradictions).toEqual([]);
    expect(answer.disputes.map((item) => item.subject + "/" + item.predicate)).toEqual(["ada-fenn/age"]);
  });

  test("breaks story time where two dates with no year cannot fall in one year", () => {
    const [found] = parsed<Laws>("yearless").data.breaks;
    expect(found).toMatchObject({ form: "clock" });
    expect(found?.reason).toContain("53d short");
  });
});
