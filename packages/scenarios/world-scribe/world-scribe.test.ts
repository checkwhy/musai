import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_TIMEOUT = 240_000;

interface Finding {
  readonly file: string | null;
  readonly line: number;
  readonly reason: string;
  readonly blocks: boolean;
  readonly says: string;
  readonly nearest: string | null;
  readonly restsOn: readonly string[];
}

interface Scribed {
  readonly step: string;
  readonly passages: number;
  readonly landed: number;
  readonly passage: { readonly index: number; readonly file: string; readonly cites: string } | null;
  readonly tries: number;
  readonly brief: string | null;
  readonly findings: readonly Finding[];
  readonly noticed: readonly Finding[];
  readonly landedNow: readonly { readonly index: number; readonly minted: number }[];
  readonly unreviewed: number;
}

interface Refusal {
  readonly detail: string;
}

describe("a model scribes a text into canon, passage by passage, until it builds", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;

  beforeAll(async () => {
    run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  }, SCENARIO_TIMEOUT);

  test("refuses a scribe through a process that names no model", () => {
    expect(parsed<Refusal>("unnamed").detail).toContain("name the model that writes the canon");
  });

  test("answers the first passage's brief, citing its lines, where no canon file is written yet", () => {
    const brief = parsed<Scribed>("first-brief");
    expect(brief).toMatchObject({ step: "write", passages: 2, landed: 0 });
    expect(brief.passage).toMatchObject({ index: 0, file: "canon/scribed/tale-000.canon", cites: "tale.md#L1-L7" });
    expect(brief.brief).toContain("At ten in the morning on 28 July 1747");
  });

  test("lands every passage once its unread lines are fixed, and lists what the text breaks without blocking it", () => {
    const driven = parsed<Scribed>("driven");
    expect(driven).toMatchObject({ step: "done", passages: 2, landed: 2 });
    expect(driven.landedNow.map((each) => each.index)).toEqual([0, 1]);
    expect(driven.noticed.some((each) => each.reason === "law" && !each.blocks)).toBe(true);
    const across = driven.noticed.find((each) => each.file === "canon/scribed/tale-001.canon");
    expect(across?.restsOn).toContain("canon/scribed/tale-000.canon:6");
  });

  test("counts every landed statement as scribed and unreviewed until a person accepts it", () => {
    expect(parsed<Scribed>("again")).toMatchObject({ step: "done", landed: 2 });
    expect(parsed<Scribed>("again").unreviewed).toBeGreaterThan(0);
  });

  test("refuses an acceptance relayed through a process, since a review is a person's", () => {
    expect(parsed<Refusal>("accept-relayed").detail).toContain("is a person's review");
  });

  test("answers the same step over MCP", () => {
    expect(parsed<Scribed>("over-mcp")).toMatchObject({ step: "done", landed: 2 });
  });

  test("stops at a passage that never compiles within its tries, naming each unread line, and lands nothing after it", () => {
    const stuck = parsed<Scribed>("stuck");
    expect(stuck).toMatchObject({ step: "stuck", tries: 2, landed: 0 });
    expect(stuck.findings[0]).toMatchObject({ reason: "unread", blocks: true, line: 5 });
  });
});
