import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const SCENARIO_TIMEOUT = 240_000;

interface Obligation {
  readonly term: string;
  readonly entry: string;
  readonly bound: "met" | "open" | "broken";
  readonly reason: string;
}

interface Contract {
  readonly scene: string;
  readonly obligations: readonly Obligation[];
  readonly breaks: readonly { readonly law: string | null }[];
}

interface Finding {
  readonly kind: string;
  readonly scene: string | null;
  readonly reason: string;
}

describe("a scene's contract, set against canon before any prose is written", () => {
  let run: ScenarioRun;
  const data = (id: string): Record<string, unknown> =>
    (JSON.parse(run.raw.get(id)!) as { data: Record<string, unknown> }).data;
  const bound = (id: string, term: string, entry: string): Obligation | undefined =>
    (data(id)["contract"] as Contract).obligations.find((each) => each.term === term && each.entry === entry);
  const outlined = (id: string, scene: string): Contract =>
    (data(id)["contracts"] as Contract[]).find((each) => each.scene === scene) as Contract;
  const findings = (id: string): readonly Finding[] => data(id)["findings"] as Finding[];

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("a term canon holds is met, and one canon is silent on is left open for the plan", () => {
    expect(bound("contract-wake", "before", "wren/in=Saltmarsh")?.bound).toBe("met");
    expect(bound("contract-wake", "after", "wren/in=Greyhithe")?.bound).toBe("open");
    expect(bound("contract-wake", "keeps", "teodor/owes")?.bound).toBe("met");
  });

  test("a character told a fact by someone who holds nothing of it cannot end the scene believing it", () => {
    expect(bound("contract-wake", "after", "oswin:ledger/state=burned")).toMatchObject({
      bound: "broken",
      reason: expect.stringContaining("from wren, who holds nothing of it"),
    });
  });

  test("a character cannot act on what they learn only later, nor be kept from what they already know", () => {
    expect(bound("contract-inquest", "relies", "coroner:ledger/state=burned")?.reason).toContain(
      "learns it only at confession",
    );
    expect(bound("contract-inquest", "keeps", "wren:teodor/owes")).toMatchObject({
      bound: "broken",
      reason: expect.stringContaining("already believes"),
    });
  });

  test("a whereabouts the roads cannot reach in time breaks the travel law, the plan's term quoted", () => {
    const ride = outlined("outline", "ride-north");
    expect(ride.obligations[0]?.bound).toBe("broken");
    expect(ride.breaks.map((each) => each.law)).toEqual(["roads"]);
  });

  test("a term met alone that another plan makes unreachable by the roads are found only across the outline", () => {
    expect(bound("contract-inquest", "before", "wren/in=Saltmarsh")?.bound).toBe("met");
    expect(outlined("outline", "inquest").obligations.find((each) => each.term === "before")?.bound).toBe("broken");
    expect(findings("outline")).toContainEqual(
      expect.objectContaining({ kind: "joint", reason: expect.stringContaining("the plans of inquest and the-wake") }),
    );
  });

  test("a payoff told before any scene tells its setup is unprepared, and telling the setup first clears it", () => {
    expect(findings("outline")).toContainEqual(expect.objectContaining({ kind: "unprepared", scene: "confession" }));
    expect(findings("outline-planted").map((each) => each.kind)).not.toContain("unprepared");
  });

  test("a brief hands the writer the contract; a check reports each term the prose shows or spills", () => {
    expect(run.raw.get("brief-wake")).toContain("Keeps from the reader: teodor owes");
    const kept = data("check-wake")["contract"] as { term: string; prose: string }[];
    expect(kept.map((each) => [each.term, each.prose])).toEqual([
      ["before", "kept"],
      ["after", "shown"],
      ["keeps", "spilled"],
    ]);
  });

  test("a term that names no slot is refused at the verb, and a scene with no contract at the reader", () => {
    expect(run.raw.get("bad-term")).toContain("--before reads subject/predicate");
    expect(run.raw.get("no-contract")).toContain("has landed no scene");
  });

  test("the outline reads the same over MCP as on the command line", () => {
    expect(findings("outline-mcp")).toEqual(findings("outline-planted"));
  });
});
