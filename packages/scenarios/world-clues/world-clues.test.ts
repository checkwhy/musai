import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_TIMEOUT = 300_000;

describe("an affair three people keep and twenty others hold one fragment of, declared from canon", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;
  const text = (id: string): string => parsed<{ readonly text: string }>(id).text;

  beforeAll(async () => {
    run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  }, SCENARIO_TIMEOUT);

  test("closes the secret for the one holder whose clues reach its count, and for no one below it", () => {
    expect(text("built")).toContain(
      "corrow.canon:36: [closes] hedda holds 3 clue(s) of secret affair at wednesday, as many as close it",
    );
    expect(text("built").match(/\[closes\]/g)).toHaveLength(1);
    expect(text("built")).not.toContain("[leak]");
    expect(text("built")).toContain("[clues] secret affair: 23 clue(s) held across 20 holder(s) at the story's end");
  });

  test("lists the clue holders apart from the keepers, from the declared records", () => {
    expect(text("overview")).toContain("secret affair: keepers ilse, marek, petra; clue holders");
    expect(text("knows-hedda")).toContain("hedda (a photo of two coats on one hook");
    expect(text("wall-otto")).toContain("otto (a ticket stub for the late ferry)");
    expect(text("at-wednesday")).toContain("otto: a ticket stub for the late ferry");
  });

  test("leaves a holder's mind as it was when they come to keep the secret, and stops counting their clues", () => {
    expect(text("mind-nora-turned")).toBe(text("mind-nora"));
    expect(text("built-turned")).not.toContain("[closes] nora");
    expect(text("built-turned")).not.toContain("[clues] nora");
    expect(text("overview-turned")).toContain("keepers ilse, marek, nora, petra");
  });

  test("refuses a clue on a secret no file declares, by its name", () => {
    expect(text("built-stray")).toContain("no secret is named feud");
  });
});
