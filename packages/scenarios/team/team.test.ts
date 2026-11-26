import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, runScenarioInto, type ScenarioRun, stepEnvironment } from "@musai/test-support";
import { execa } from "execa";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(SCENARIO_DIR, "../../..");
const CLI = join(REPO, "packages", "distribution", "dist", "bin", "cli.js");
const SCENARIO_TIMEOUT = 300_000;
const RACERS = 8;

interface Held {
  readonly data: {
    readonly next: string | null;
    readonly holds: readonly {
      readonly name: string;
      readonly holder: string;
      readonly contested: readonly unknown[];
    }[];
  };
}

interface Refused {
  readonly reason: string;
  readonly detail: string;
  readonly next?: readonly { readonly operation: string; readonly input: Record<string, unknown> }[];
}

describe("a team's holds: a name has one holder at a time", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("refuses a second hold on a held name, naming its holder and what it is held for", () => {
    const refused = parsed<Refused>("beta-refused");
    expect(refused.detail).toContain("ADR-1 is held by alpha");
    expect(refused.detail).toContain("the index folds per scope");
    expect(refused.next?.map((call) => call.input)).toEqual([
      { series: "ADR-", holder: "beta", for: "receipts expire weekly" },
    ]);
  });

  test("refuses a release by anyone but the holder", () => {
    expect(parsed<Refused>("beta-releases-alpha").detail).toContain("only its holder releases it");
  });

  test("a released name can be taken again, and a series never hands out a number twice", () => {
    expect(parsed<Held>("holds").data.holds.map((hold) => [hold.name, hold.holder])).toEqual([
      ["ADR-1", "gamma"],
      ["ADR-2", "beta"],
      ["ADR-3", "gamma"],
    ]);
    expect(parsed<Held>("holds").data.next).toBe("ADR-4");
  });

  test("refuses a hold naming both a name and a series", () => {
    expect(parsed<Refused>("both-named").detail).toContain("not both and not neither");
  });
});

describe("holders racing for the next number of one series", () => {
  let root: string;
  let workspace: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "musai-team-race-"));
    workspace = join(root, "team");
    await runScenarioInto(SCENARIO_DIR, workspace);
  }, SCENARIO_TIMEOUT);

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test(
    "every racer lands its own number, and no two share one",
    async () => {
      const env = stepEnvironment({ id: "race", args: [] }, REPO);
      const racers = await Promise.all(
        Array.from({ length: RACERS }, (_, index) =>
          execa(
            "node",
            [
              CLI,
              "musai.team",
              "hold",
              "--series",
              "ADR-",
              "--holder",
              `racer-${index}`,
              "--for",
              `race ${index}`,
              "--workspace",
              workspace,
            ],
            { cwd: workspace, env, extendEnv: false, reject: false },
          ),
        ),
      );
      expect(
        racers.map((racer) => racer.exitCode),
        racers.map((racer) => racer.stderr).join("\n"),
      ).toEqual(racers.map(() => 0));
      const listed = await execa(
        "node",
        [CLI, "musai.team", "holds", "--series", "ADR-", "--json", "--workspace", workspace],
        {
          cwd: workspace,
          env,
          extendEnv: false,
        },
      );
      const holds = (JSON.parse(listed.stdout) as Held).data.holds;
      const raced = holds.filter((hold) => hold.holder.startsWith("racer-"));
      expect(raced).toHaveLength(RACERS);
      expect(new Set(raced.map((hold) => hold.name)).size).toBe(RACERS);
      expect(holds.every((hold) => hold.contested.length === 0)).toBe(true);
    },
    SCENARIO_TIMEOUT,
  );
});
