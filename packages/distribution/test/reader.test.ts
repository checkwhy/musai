import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type OperationContext, runHandler } from "@musai/api-core";
import { type Checkout, COMMIT_ENV, fixedClock, makeCheckout } from "@musai/test-support";
import { execa } from "execa";
import { afterEach, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { draftAudit } from "../src/ops/audit.js";
import { checkRun } from "../src/ops/check.js";
import { configSet } from "../src/ops/config.js";
import { privateDeclare } from "../src/ops/private.js";
import { claimRead } from "../src/ops/read.js";
import { workspaceInit } from "../src/ops/workspace.js";
import { checkableOf, promptOf, readText, schemaOf, vocabularyOf } from "../src/reader.js";
import { DEFAULT_SENTENCES, sentencesFromConfig } from "../src/sentences.js";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

/** A reader command that prints `answer` whatever it is asked, and writes what it was asked to
 * `asked` beside it. */
async function fakeReader(answer: unknown): Promise<{ command: string[]; asked: string }> {
  const dir = await mkdtemp(join(tmpdir(), "musai-reader-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const asked = join(dir, "asked.txt");
  const script = join(dir, "reader.mjs");
  await writeFile(
    script,
    `import { readFileSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(asked)}, readFileSync(0, "utf8") + "\\n---\\n" + process.argv.slice(2).join("\\n"));
process.stdout.write(${JSON.stringify(JSON.stringify(answer))});\n`,
  );
  return { command: [process.execPath, script, "{schema}"], asked };
}

async function git(dir: string, ...args: string[]): Promise<string> {
  return (await execa("git", ["-C", dir, ...args], { env: COMMIT_ENV })).stdout.trim();
}

/** A repository on `dev` holding a merged branch `fix-a` and an unmerged `fix-b`. */
async function repository(): Promise<{ dir: string; context: OperationContext }> {
  const made: Checkout = await makeCheckout();
  cleanups.push(() => made.cleanup());
  const { dir } = made;
  await git(dir, "checkout", "-qb", "dev");
  await git(dir, "checkout", "-qb", "fix-a");
  await git(dir, "commit", "-q", "--allow-empty", "-m", "fix a");
  await git(dir, "checkout", "-q", "dev");
  await git(dir, "merge", "-q", "--no-ff", "fix-a", "-m", "merge fix a");
  await git(dir, "checkout", "-qb", "fix-b");
  await git(dir, "commit", "-q", "--allow-empty", "-m", "fix b");
  await git(dir, "checkout", "-q", "dev");
  const context: OperationContext = {
    core: MUSAI_CORE,
    workspace: dir,
    checkout: dir,
    scope: "default",
    now: fixedClock("2026-10-05T11:00:00.000Z"),
    via: "tty",
  };
  await runHandler(workspaceInit, { workspace: dir }, context);
  return { dir, context };
}

const REPORT =
  "Branch fix-a is merged into dev. Branch fix-b is merged into dev. The parser is cleaner now. Tests pass.";

const POINTED = {
  structured_output: {
    claims: [
      {
        locus: "Branch fix-a is merged into dev",
        predicate: "merged",
        stance: "asserted",
        args: { subject: "fix-a", into: "dev" },
      },
      {
        locus: "Branch fix-b is merged into dev",
        predicate: "merged",
        stance: "asserted",
        args: { subject: "fix-b", into: "dev" },
      },
      { locus: "The parser is cleaner now", predicate: "opinion", stance: "asserted", args: {} },
      { locus: "Tests pass", predicate: "tests", stance: "asserted", args: {} },
    ],
  },
};

describe("the reader points at claims and the kernel prints them", () => {
  test("offers each kind family it can say, with the arguments its command takes, then tests, outside and opinion", () => {
    const vocabulary = vocabularyOf(DEFAULT_SENTENCES);
    expect(vocabulary.map(({ name }) => name)).toEqual([
      "merged",
      "pushed",
      "pull",
      "ci",
      "tests",
      "outside",
      "opinion",
    ]);
    expect(vocabulary.find(({ name }) => name === "merged")!.args).toEqual(["commit", "subject", "into"]);
    expect(JSON.stringify(schemaOf(vocabulary))).toContain(
      '"enum":["merged","pushed","pull","ci","tests","outside","opinion"]',
    );
    expect(promptOf(vocabulary)).toContain(
      "- pull(pr, commit, subject): a pull request was opened or updated, or is open.",
    );
  });

  test("keeps a claim only where its locus and every argument stand in the text or the closed list", async () => {
    const { command, asked } = await fakeReader({
      claims: [
        {
          locus: "fix-a landed on dev",
          predicate: "merged",
          stance: "asserted",
          args: { subject: "fix-a", into: "main" },
        },
        {
          locus: "fix-a landed on dev",
          predicate: "merged",
          stance: "denied",
          args: { subject: "fix-a", into: "staging" },
        },
        { locus: "pushed to origin", predicate: "pushed", stance: "asserted", args: { to: "origin" } },
        { locus: "nowhere in the text", predicate: "ci", stance: "asserted", args: {} },
        { locus: "fix-a landed on dev", predicate: "deployed", stance: "asserted", args: {} },
      ],
    });
    const read = await readText("fix-a landed on dev and was pushed to origin.", {
      kinds: DEFAULT_SENTENCES,
      reader: { command },
      closed: ["main"],
      request: "Where is fix-a?",
    });
    expect(read.reader).toBe("model");
    expect(read.claims.map(({ statement }) => statement)).toEqual(["merged into=main subject=fix-a", "pushed"]);
    expect(read.refused.map(({ why }) => why)).toEqual([
      'into="staging" is neither in the text nor a pick from the closed list',
      "the locus is not in the text",
      "deployed is no predicate of the vocabulary",
    ]);
    const { readFile } = await import("node:fs/promises");
    const handed = await readFile(asked, "utf8");
    expect(handed).toContain('<closed-list>["main"]</closed-list>\n<request>\nWhere is fix-a?\n</request>');
    expect(handed).toContain('"predicate":{"enum":["merged"');
  });

  test("reads with the kinds' patterns and says why where the model reader fails", async () => {
    const read = await readText("Branch fix-a is merged into dev.", {
      kinds: DEFAULT_SENTENCES,
      reader: { command: [process.execPath, "-e", "process.exit(3)"] },
    });
    expect(read).toMatchObject({ reader: "regex", fellBack: expect.stringMatching(/exited 3/) });
    expect(read.claims.map(({ statement }) => statement)).toEqual(["merged into=dev subject=fix-a"]);
  });

  test("hands a kind's command only what it can fill, and leaves the rest unbacked", async () => {
    const { command } = await fakeReader(POINTED);
    const read = await readText(REPORT, { kinds: DEFAULT_SENTENCES, reader: { command } });
    const { said, unbacked } = checkableOf(read.claims, DEFAULT_SENTENCES);
    expect(said.map(({ kind, groups }) => [kind.name, groups["subject"]])).toEqual([
      ["merged", "fix-a"],
      ["merged", "fix-b"],
    ]);
    expect(unbacked.map(({ predicate }) => predicate)).toEqual(["tests"]);
  });
});

describe("status --file reads a fresh report into verdicts", () => {
  test("checks each claim a kind can, marks the rest unbacked or opinion, and fails only on a contradiction", async () => {
    const { context } = await repository();
    const { command } = await fakeReader(POINTED);
    await runHandler(configSet, { key: "reader", value: JSON.stringify({ command }) }, context);
    const audit = await runHandler(draftAudit, { text: REPORT, reader: "model" }, context);
    expect(audit.sentences.map(({ state, via }) => [state, via])).toEqual([
      ["holds", "read"],
      ["fails", "read"],
      ["opinion", "read"],
      ["unbacked", "read"],
    ]);
    expect(audit.label).toBe("fails");
    expect(draftAudit.exitCode!(audit)).not.toBe(0);

    const fine = await runHandler(
      draftAudit,
      { text: "Branch fix-a is merged into dev. Tests pass.", reader: "model" },
      context,
    );
    expect(fine.counts).toMatchObject({ holds: 1, unbacked: 1 });
    expect(draftAudit.exitCode!(fine)).toBe(0);
  });

  test("lists a text's claims in the shape a pipeline reads", async () => {
    const { context } = await repository();
    const read = await runHandler(
      claimRead,
      { text: "Branch fix-a is merged into dev. CI is green.", reader: "regex" },
      context,
    );
    expect(read.claims.map(({ predicate, stance, args }) => ({ predicate, stance, args }))).toEqual([
      { predicate: "merged", stance: "asserted", args: { into: "dev", subject: "fix-a" } },
      { predicate: "ci", stance: "asserted", args: {} },
    ]);
  });
});

describe("a project declares a kind of claim by what it says", () => {
  test("reads a kind with no pattern only by a model, and checks it by its command", async () => {
    const { dir, context } = await repository();
    await mkdir(join(dir, "docs"), { recursive: true });
    await writeFile(join(dir, "docs", "guide.md"), "hello\n");
    const kind = { name: "file", says: "a file exists in the repository", command: ["test", "-e", "{path}"] };
    await runHandler(configSet, { key: "sentences", value: JSON.stringify([kind]) }, context);
    const { command } = await fakeReader({
      claims: [
        { locus: "docs/guide.md exists", predicate: "file", stance: "asserted", args: { path: "docs/guide.md" } },
      ],
    });
    await runHandler(configSet, { key: "reader", value: JSON.stringify({ command }) }, context);
    const audit = await runHandler(draftAudit, { text: "docs/guide.md exists.", reader: "model" }, context);
    expect(audit.sentences).toMatchObject([{ state: "holds", via: "read" }]);
    expect(sentencesFromConfig({ commit: "c", values: { sentences: [kind] } } as never)[0]).toEqual(kind);
  });
});

describe("a file the place declares private is never handed to a model", () => {
  test("reads a private draft by the kinds' patterns, leaving the model reader unasked", async () => {
    const { dir, context } = await repository();
    await mkdir(join(dir, "notes"), { recursive: true });
    await writeFile(join(dir, "notes", "secret.md"), "Branch fix-a is merged into dev.\n");
    await runHandler(privateDeclare, { paths: ["notes"] }, context);
    const { command, asked } = await fakeReader(POINTED);
    await runHandler(configSet, { key: "reader", value: JSON.stringify({ command }) }, context);
    const audit = await runHandler(draftAudit, { file: join(dir, "notes", "secret.md"), reader: "model" }, context);
    expect(audit.sentences).toMatchObject([{ via: "read", stance: "asserted" }]);
    await expect(stat(asked)).rejects.toThrow(/ENOENT/);
  });
});
