import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, type ScenarioRun, straceRuns } from "@musai/test-support";
import { beforeAll, describe, expect, test } from "vitest";

interface Checked {
  readonly label: string;
  readonly files?: number;
  readonly reads?: readonly string[];
  readonly tools: readonly { readonly name: string; readonly path: string }[];
  readonly observed?: {
    readonly by?: string;
    readonly walked?: readonly string[];
    readonly unavailable?: string;
    readonly untracked?: { readonly files: number; readonly under: readonly string[] };
    readonly unproved?: readonly string[];
  };
}

interface Labelled {
  readonly label: string;
  readonly reason: string | null;
}

const traceable = await straceRuns();

describe.skipIf(!traceable)("a check naming no reads", () => {
  let run: ScenarioRun;
  const parsed = <T>(id: string): T => JSON.parse(run.raw.get(id)!) as T;

  beforeAll(async () => {
    run = await runScenario(dirname(fileURLToPath(import.meta.url)));
  }, 600_000);

  test("stands on exactly the files a watched run read, with every program it ran declared, in one call", () => {
    for (const id of ["check", "check-repository"]) {
      expect(parsed<Checked>(id)).toMatchObject({
        label: "holds",
        files: 3,
        reads: ["check.mjs", "data/canon.json", "notes/n042.txt"],
        observed: { by: "strace" },
      });
      expect(parsed<Checked>(id).tools.map(({ name }) => name)).toEqual(["node", "grep", "sh"]);
    }
    expect(parsed<Checked>("check-over-mcp")).toMatchObject({ label: "holds", files: 3 });
    expect(parsed<Labelled>("status-unread-edit").label).toBe("holds");
  });

  test("holds as unwatched where the run read files the tree does not carry, a dependency or git's own", () => {
    expect(parsed<Checked>("check-npm")).toMatchObject({
      label: "holds",
      observed: { by: "strace", untracked: { under: ["node_modules"] } },
    });
    expect(parsed<Checked>("check-npm").reads).toBeUndefined();
    expect(parsed<Checked>("check-git")).toMatchObject({
      label: "holds",
      observed: { by: "strace", untracked: { under: [".git"] } },
    });
  });

  test("stands on the whole folder, holding, where the run in a copy of what it read fails", () => {
    expect(parsed<Checked>("check-counting")).toMatchObject({
      label: "holds",
      observed: { unproved: ["count.sh"], passedOver: ["."] },
    });
    expect(parsed<Checked>("check-counting").reads).toBeUndefined();
  });

  test("stands on no file where the watched run read none", () => {
    expect(parsed<Checked>("check-nothing")).toMatchObject({ label: "holds", files: 0, reads: [] });
  });

  test("reads a directory it lists and visits whole, so a file added there leaves the claim stale", () => {
    expect(parsed<Checked>("lister")).toMatchObject({
      label: "holds",
      reads: ["entries", "lister.sh"],
      observed: { walked: ["entries"] },
    });
    expect(parsed<Labelled>("status-entry-added")).toMatchObject({ label: "open", reason: "stale" });
  });

  test("says that nothing watched a run where observation is off, and stands on the whole folder", () => {
    expect(parsed<Checked>("unwatched")).toMatchObject({
      label: "holds",
      files: 201,
      observed: { unavailable: "MUSAI_OBSERVE is off" },
    });
    expect(parsed<Checked>("unwatched").reads).toBeUndefined();
  });

  test("refuses a run reading a private path and reads naming one, and lets no agent take one off", () => {
    expect(run.printed.get("peeker")!.stderr).toContain(
      "read manuscript/chapter-1.txt, and manuscript is private here",
    );
    expect(run.printed.get("peeker-named")!.stderr).toContain("reads names manuscript, and manuscript is private here");
    expect(run.printed.get("private-removed")!.stderr).toContain("only the person takes one off");
  });

  test("scripts only the files the watched run read", () => {
    expect(parsed<{ readonly files: readonly string[] }>("script").files).toEqual([
      "check.mjs",
      "data/canon.json",
      "notes/n042.txt",
    ]);
  });
});
