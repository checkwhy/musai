import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 240_000;

interface Brief {
  readonly data: {
    readonly holdings: readonly { readonly predicate: string; readonly values: readonly (string | null)[] }[];
  };
}

describe("a move of play lands whole, or not at all where it would break a law of the world", () => {
  let run: ScenarioRun;
  const out = (id: string): string => run.raw.get(id) ?? "";
  const held = (id: string): Record<string, readonly (string | null)[]> =>
    Object.fromEntries(
      (JSON.parse(out(id)) as Brief).data.holdings.map((holding) => [holding.predicate, holding.values]),
    );

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("a journey quicker than its road is refused, the road and the time allowed quoted", () => {
    expect(out("move-outruns")).toContain("law roads breaks at noon");
    expect(out("move-outruns")).toContain("quay to tower takes at least 30min");
  });

  test("spending more than the purse holds is refused", () => {
    expect(out("move-overspends")).toContain("law purse breaks at noon");
  });

  test("an act that needs what the actor lacks is refused, naming what is missing", () => {
    expect(out("move-unlocked")).toContain("without carries=brass key, in=tower");
  });

  test("the dead go nowhere", () => {
    expect(out("move-dead")).toContain("law the dead lie still breaks at noon");
  });

  test("one broken law refuses the whole move, so none of its facts land", () => {
    expect(out("move-half")).toContain("so none of it lands");
    expect(held("after-refusals")).toMatchObject({ coins: ["5"], in: ["quay"] });
  });

  test("a move with no facts and a move undoing a once-fact are refused", () => {
    expect(out("move-empty")).toContain("a move of play lands at least one fact");
    expect(out("move-reverts")).toContain("dead is declared once");
  });

  test("a move the laws allow lands every fact and learning at its moment", () => {
    expect(held("after-walk")).toMatchObject({ coins: ["3"], in: ["tower"] });
    expect(out("courier-mind")).toContain("mender dead");
  });

  test("a find lands beside the search it needs when one move searches several places", () => {
    expect(out("move-searches")).not.toContain("refused");
    expect(held("after-search")).toMatchObject({ searched: ["cellar", "stair"], found: ["lamp"] });
  });

  test("a character's stage holds their mind, what their place and the town know, and who is with them", () => {
    expect(out("courier-stage")).toContain("courier at night is at tower, with mender.");
    expect(out("courier-stage")).toContain("harbour toll: 2 coins (known to all of town)");
    expect(out("courier-stage")).toContain("mender dead: yes (saw it at dusk)");
    expect(out("courier-stage")).toContain("vault opened: never (known to all of tower)");
    expect(out("stage-unknown-commons")).toContain("has learned anything as harbourmaster");
  });

  test("the play verb refuses alike over the MCP surface", () => {
    expect(out("move-mcp")).toContain("without carries=brass key");
  });
});
