import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, runScenarioInto, type ScenarioRun, stepEnvironment } from "@musai/test-support";
import { execa } from "execa";
import { beforeAll, describe, expect, onTestFinished, test } from "vitest";

const SCENARIO_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const CLI = join(REPO_ROOT, "packages", "distribution", "dist", "bin", "cli.js");

interface Tested {
  readonly ok: boolean;
  readonly results: readonly { readonly fixture: string; readonly host: string; readonly status: string }[];
}

interface Labelled {
  readonly label: string;
}

const SCENARIO_TIMEOUT = 240_000;

describe("freshness: what a claim's receipts read decides when it stops holding", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;

  beforeAll(async () => {
    run = await runScenario(SCENARIO_DIR);
  }, SCENARIO_TIMEOUT);

  test("the docs-only rule passes its fixtures, and the whole-tree reading stales every claim on a docs edit", () => {
    const tested = parsed<Tested>("test");
    expect(tested.ok).toBe(true);
    const ran = tested.results.filter((result) => result.host === "in-process");
    expect(ran.map((result) => result.status)).toEqual(ran.map(() => "pass"));
    expect(ran).toHaveLength(4);

    expect(parsed<Labelled>("status-unchanged").label).toBe("holds");
    const rendered = parsed<{ readonly markdown: string }>("render-moved").markdown;
    expect(rendered).toContain("◌ the answer is 42 (stale)");
    expect(rendered).toContain("◌ the docs name the answer (stale)");
    expect(parsed<Labelled>("status-src").label).toBe("holds");
  });
});

interface DefenceStatus {
  readonly label: string;
  readonly reason: string | null;
  readonly detail?: string;
}

interface DefenceWhy {
  readonly runs: readonly { readonly id: string }[];
}

test(
  "a defence holds over the one tree move it names, and the next move of the tree reads stale again",
  async () => {
    const workspace = join(await mkdtemp(join(tmpdir(), "musai-freshness-defence-")), "freshness");
    onTestFinished(() => rm(dirname(workspace), { recursive: true, force: true }));
    const parsed = await runScenarioInto(SCENARIO_DIR, workspace);
    const musai = async <T>(...args: string[]): Promise<T> => {
      const answered = await execa(process.execPath, [CLI, ...args, "--workspace", workspace, "--json"], {
        cwd: workspace,
        env: stepEnvironment({ id: "defence" }, REPO_ROOT),
        extendEnv: false,
        reject: false,
      });
      return JSON.parse(answered.stdout) as T;
    };
    const docs = (parsed.get("check-docs") as { readonly short: string }).short;

    const stale = await musai<DefenceStatus>("status", docs, "--plan");
    const [, from, to] = /recorded ([0-9a-f]+), and it measures ([0-9a-f]+)$/.exec(stale.detail ?? "") ?? [];
    expect(stale).toMatchObject({ label: "open", reason: "stale" });
    const receipt = (await musai<DefenceWhy>("why", docs, "--full", "--plan")).runs[0]!.id;

    const drafted = await musai<{ readonly minted: readonly { readonly record: { readonly slot?: string } }[] }>(
      "fixture-freshness",
      "defend",
      "--receipt",
      receipt,
      "--from",
      from!,
      "--to",
      to!,
    );
    const defence = drafted.minted.find((item) => item.record.slot !== undefined)!.record.slot!;
    expect((await musai<DefenceStatus>("status", defence)).label).toBe("holds");

    const defended = await musai<DefenceStatus>("status", docs, "--plan");
    expect(defended.label).toBe("holds");
    expect(defended.detail).toMatch(/^holds, defended: what moved under its receipts is covered by /);

    await appendFile(join(workspace, "docs", "README.md"), "\nAnd a second line.\n");
    expect(await musai<DefenceStatus>("status", docs, "--plan")).toMatchObject({ label: "open", reason: "stale" });
  },
  SCENARIO_TIMEOUT,
);
