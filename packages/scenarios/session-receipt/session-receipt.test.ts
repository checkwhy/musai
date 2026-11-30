import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, runScenarioInto } from "@musai/test-support";
import { execa } from "execa";
import { expect, test } from "vitest";

const SCENARIO = dirname(fileURLToPath(import.meta.url));

interface Stored {
  readonly kind: string;
  readonly runKind?: string;
  readonly subject?: string;
  readonly value?: unknown;
  readonly performer?: unknown;
  readonly observation?: { readonly reads: readonly { readonly key: string }[] };
}

/** Every record the workspace's default scope holds, by id, read from git as a stranger would. */
async function storedRecords(workspace: string): Promise<Map<string, Stored>> {
  const git = (args: readonly string[]) => execa("git", ["--git-dir", join(workspace, ".musai"), ...args]);
  const paths = (await git(["ls-tree", "-r", "--name-only", "scope/default"])).stdout.split("\n");
  const records = new Map<string, Stored>();
  for (const path of paths.filter((each) => each.startsWith("records/") && each.endsWith(".json"))) {
    const hex = path.slice(path.lastIndexOf("/") + 1, -".json".length);
    records.set(`sha256:${hex}`, JSON.parse((await git(["show", `scope/default:${path}`])).stdout) as Stored);
  }
  return records;
}

test("session-receipt: a stop proposes the check the session ran with the tools it reaches for, warns of one it never ran, checks one it ran with node and sh handed to the run, and names the parser refusing another harness's transcript", async () => {
  const run = await runScenario(SCENARIO);
  const ran = JSON.parse(run.outputs.get("stop-ran")!) as { decision?: string; systemMessage: string };
  expect(ran.decision).toBeUndefined();
  expect(ran.systemMessage).toContain("musai check 'all tests pass' --tool node --tool sh -- pnpm test");
  const unran = JSON.parse(run.outputs.get("stop-unran")!) as { decision?: string; systemMessage: string };
  expect(unran.decision).toBeUndefined();
  expect(unran.systemMessage).toContain("musai check 'all tests pass' --tool node --tool sh -- pnpm test");
  const npm = JSON.parse(run.outputs.get("stop-npm")!) as { systemMessage: string };
  expect(npm.systemMessage).toMatch(/^musai checked "the npm tests pass" by npm test: it holds · /);
  const another = JSON.parse(run.outputs.get("stop-another")!) as { systemMessage: string };
  expect(another.systemMessage).toContain("musai.harness-claude/transcript: the transcript is not Claude Code's");
});

test("session-receipt: each judged stop mints the session as a foreign testimony whose reads are readings of what it ran", async () => {
  const root = await mkdtemp(join(tmpdir(), "musai-session-receipt-"));
  try {
    const workspace = join(root, "session-receipt");
    await runScenarioInto(SCENARIO, workspace);
    const records = await storedRecords(workspace);
    const sessions = [...records.values()].filter((record) => record.runKind === "testimony");
    expect(sessions).toHaveLength(3);
    const tree = await readFile(join(SCENARIO, "trees", "1", "package.json"));
    const readsOf = (session: Stored) =>
      session.observation!.reads.map(({ key }) => {
        const { subject, value } = records.get(key)!;
        return { subject, value };
      });
    expect(sessions.map(readsOf)).toEqual(
      expect.arrayContaining([
        [
          {
            subject: 'musai.harness-claude/file({"path":"package.json"})#transcript',
            value: `sha256:${createHash("sha256").update(tree).digest("hex")}`,
          },
          { subject: 'musai.harness-claude/command({"command":"pnpm test","directory":"."})#transcript', value: 0 },
        ],
        [],
        [{ subject: 'musai.harness-claude/command({"command":"npm test","directory":"."})#transcript', value: 0 }],
      ]),
    );
    expect(sessions[0]!.performer).toMatchObject({ kind: "foreign", tool: "claude-code", version: "2.1.0" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
