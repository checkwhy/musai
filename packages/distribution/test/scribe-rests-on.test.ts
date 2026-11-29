import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { type OperationContext, runHandler } from "@musai/api-core";
import { timestamp } from "@musai/records";
import { fixedClock, generateTestKey, type TestKey } from "@musai/test-support";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { scribeRun } from "../src/ops/scribe.js";
import { workspaceInit } from "../src/ops/workspace.js";
import { verb } from "./installed-verb.js";

const SCENARIO = fileURLToPath(new URL("../../scenarios/world-scribe/", import.meta.url));
const HONEST = ["node", join(SCENARIO, "scribes", "honest.mjs")];
const FIRST = { harness: "test-harness", id: "session-1", model: "scribe-model-1" };
const SECOND = { harness: "test-harness", id: "session-2", model: "scribe-model-2" };
const THIRD = "scribe-model-3";
const PURSE = "Tobin purse -4";

async function canonFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name.endsWith(".canon")) {
      found.push(join(entry.parentPath, entry.name));
    }
  }
  return found.sort();
}

async function purseLine(context: OperationContext): Promise<{ readonly head: string; readonly line: string }> {
  const { text } = (await verb(context, "musai.world/at", { world: "tale", at: "s3" })) as { text: string };
  const [head = "", ...lines] = text.split("\n");
  return { head, line: lines.find((each) => each.startsWith(PURSE)) ?? "" };
}

describe("a world's total shows what it rests on", () => {
  let key: TestKey;
  let workspace: string;
  let context: OperationContext;

  beforeAll(async () => {
    key = await generateTestKey("author");
    workspace = await mkdtemp(join(tmpdir(), "musai-scribe-rests-"));
    context = {
      core: MUSAI_CORE,
      workspace,
      scope: "default",
      now: fixedClock(timestamp("2026-11-26T00:00:00.000Z")),
      via: "tty",
      principalName: "author",
      session: FIRST,
    };
    await runHandler(workspaceInit, { workspace, key: key.keyPath }, context);
    await copyFile(join(SCENARIO, "book", "tale.md"), join(workspace, "tale.md"));
    await runHandler(
      scribeRun,
      { whole: true, source: "tale.md", size: 320, trace: true, model: FIRST.model, command: HONEST },
      context,
    );
  }, 240_000);

  afterAll(async () => {
    await rm(key.dir, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  });

  test("counts one machine writing, and counts the holdings only unreviewed machine readings back", async () => {
    const { head, line } = await purseLine(context);
    expect(line).toContain("(sum of 1 statement(s): 0 written twice alike, 0 disputed, 0 accepted by a person)");
    expect(head).toContain(", 4 rest only on unreviewed machine readings");
  }, 120_000);

  test("counts a second model declaring the passage alike once, refusing its repeat as nothing to land", async () => {
    const second = relative(workspace, (await canonFiles(workspace))[1] as string);
    const relayed: OperationContext = { ...context, via: "model", session: SECOND, trace: true };
    await verb(relayed, "musai.world/declare", { world: "tale", sources: [second] });
    await expect(verb(relayed, "musai.world/declare", { world: "tale", sources: [second] })).rejects.toThrow(
      "adds no writer to any: nothing to land",
    );
    const { line } = await purseLine(context);
    expect(line).toContain("1 written twice alike (1 by two models), 0 disputed, 0 accepted by a person");
  }, 120_000);

  test("takes a person's review from accepting the passage, never from declaring it again", async () => {
    const second = relative(workspace, (await canonFiles(workspace))[1] as string);
    await expect(verb(context, "musai.world/declare", { world: "tale", sources: [second] })).rejects.toThrow(
      "nothing to land",
    );
    expect((await purseLine(context)).line).toContain("0 accepted by a person");
    await runHandler(scribeRun, { whole: true, source: "tale.md", size: 320, trace: true, accept: 1 }, context);
    const { head, line } = await purseLine(context);
    expect(line).toContain("1 accepted by a person");
    expect(head).toContain(", 2 rest only on unreviewed machine readings");
  }, 120_000);
});

describe("a second model's blind reading of the lines feeding a sum", () => {
  let key: TestKey;
  let workspace: string;
  const made: string[] = [];

  beforeAll(async () => {
    key = await generateTestKey("author");
  }, 60_000);

  afterAll(async () => {
    await rm(key.dir, { recursive: true, force: true });
    for (const dir of made) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  /** A world whose second passage a second model rereads, writing `lines` for it, one per call;
   * `third` is a third model's reading, and `majority` declares the purse ; readings majority. */
  async function scribedTwice(
    lines: string | readonly string[],
    third?: string,
    majority = false,
  ): Promise<[OperationContext, Awaited<ReturnType<typeof run>>]> {
    workspace = await mkdtemp(join(tmpdir(), "musai-scribe-second-"));
    made.push(workspace);
    const context: OperationContext = {
      core: MUSAI_CORE,
      workspace,
      scope: "default",
      now: fixedClock(timestamp("2026-11-26T00:00:00.000Z")),
      via: "tty",
      principalName: "author",
      session: FIRST,
    };
    await runHandler(workspaceInit, { workspace, key: key.keyPath }, context);
    await copyFile(join(SCENARIO, "book", "tale.md"), join(workspace, "tale.md"));
    const writer = join(workspace, "writer.mjs");
    await writeFile(
      writer,
      [
        'import { execFileSync } from "node:child_process";',
        'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
        `if (process.argv[2] === "${SECOND.model}") {`,
        "  readFileSync(0);",
        `  const calls = ${JSON.stringify(join(workspace, "second-calls"))};`,
        '  const n = existsSync(calls) ? Number(readFileSync(calls, "utf8")) : 0;',
        "  writeFileSync(calls, String(n + 1));",
        `  const replies = ${JSON.stringify(typeof lines === "string" ? [lines] : lines)};`,
        "  process.stdout.write(replies[Math.min(n, replies.length - 1)]);",
        `} else if (process.argv[2] === "${THIRD}") {`,
        "  readFileSync(0);",
        `  process.stdout.write(${JSON.stringify(third ?? "")});`,
        "} else {",
        `  const honest = execFileSync("node", [${JSON.stringify(join(SCENARIO, "scribes", "honest.mjs"))}], { input: readFileSync(0) });`,
        `  process.stdout.write(${majority} ? String(honest).replace("predicate purse amount", "predicate purse amount ; readings majority") : honest);`,
        "}",
      ].join("\n"),
    );
    return [context, await run(context, writer, third === undefined ? {} : { third: THIRD })];
  }

  const run = (context: OperationContext, writer: string, more: { readonly third?: string } = {}) =>
    runHandler(
      scribeRun,
      {
        ...more,
        whole: true,
        source: "tale.md",
        size: 320,
        trace: true,
        model: FIRST.model,
        second: SECOND.model,
        command: ["node", writer, FIRST.model],
      },
      context,
    );

  const readingsOf = (driven: Awaited<ReturnType<typeof run>>) =>
    driven.noticed.filter((each) => each.check === "readings").map((each) => each.says);

  test("lands a line only the second model wrote as its own, in its own file, the first file untouched", async () => {
    const [context, driven] = await scribedTwice("world tale\n@s2\n  Tobin.purse - 1\n@s3\n  Tobin.purse - 4\n");
    expect(driven.landedNow[0]?.second).toBeUndefined();
    expect(driven.landedNow[1]?.second).toEqual({
      model: SECOND.model,
      alike: 1,
      firstOnly: 0,
      secondOnly: 1,
      unsettled: 0,
    });
    expect(driven.text).toContain(
      SECOND.model +
        " wrote 1 line(s) feeding a sum alike; 0 of the first reading's it read otherwise, 1 of its own landed as its testimony",
    );
    expect(readingsOf(driven)).toEqual([
      expect.stringMatching(/1 reading\(s\) wrote it, 1 read the passage otherwise; under ; readings any it counts$/),
    ]);
    const files = await canonFiles(workspace);
    expect(await readFile(files[1] as string, "utf8")).not.toContain("Tobin.purse - 1");
    expect(await readFile(files[2] as string, "utf8")).toContain("Tobin.purse - 1");
    const { text } = (await verb(context, "musai.world/at", { world: "tale", at: "s3" })) as { text: string };
    expect(text).toContain(
      "Tobin purse -5 (sum of 2 statement(s): 1 written twice alike (1 by two models), 1 disputed",
    );
  }, 240_000);

  test("keeps the first reading where two read one payment two ways, the other listed as not counted", async () => {
    const [context, driven] = await scribedTwice("world tale\n@s3\n  Tobin.purse - 5\n");
    expect(driven.landedNow[1]?.second).toEqual({
      model: SECOND.model,
      alike: 0,
      firstOnly: 1,
      secondOnly: 1,
      unsettled: 1,
    });
    expect(readingsOf(driven)).toEqual([
      "Tobin purse adds -4, from s3: 1 reading(s) wrote it, 1 read the passage otherwise; under ; readings any it counts",
      "Tobin purse adds -5, from s3: 1 reading(s) wrote it, 1 read the passage otherwise; under ; readings any it does not count",
    ]);
    const { line } = await purseLine(context);
    expect(line).toContain(
      "Tobin purse -4 (between -5 and -4: 1 statement(s) its readings leave unsettled) (sum of 1 statement(s): 0 written twice alike, 1 disputed",
    );
  }, 240_000);

  test("uses no second reading with a line that is not canon, leaving the first standing alone", async () => {
    const [context, driven] = await scribedTwice('world tale\n@s3\n  Tobin.purse - 5\n<invoke name="Read">\n');
    expect(driven.landedNow[1]?.second).toEqual({
      model: SECOND.model,
      alike: 0,
      firstOnly: 0,
      secondOnly: 0,
      unsettled: 0,
    });
    const unused = driven.noticed.filter((each) => each.check === "second writing");
    expect(unused.map((each) => [each.reason, each.words])).toEqual([["unread", '<invoke name="Read">']]);
    expect((await canonFiles(workspace)).length).toBe(2);
    expect((await purseLine(context)).line).toContain("0 written twice alike, 0 disputed");
  }, 240_000);

  test("reads the passage once more where the second reading wrote a line that is not canon", async () => {
    const [context, driven] = await scribedTwice([
      'world tale\n@s3\n  Tobin.purse - 4\n<invoke name="Read">\n',
      "world tale\n@s3\n  Tobin.purse - 4\n",
    ]);
    expect(driven.noticed.filter((each) => each.reason === "unread")).toEqual([]);
    expect(await readFile(join(workspace, "second-calls"), "utf8")).toBe("2");
    expect((await purseLine(context)).line).toContain("1 written twice alike");
  }, 240_000);

  test("counts the payment two of three readings write alike under ; readings majority, taking nothing out", async () => {
    const [context, driven] = await scribedTwice(
      "world tale\n@s3\n  Tobin.purse - 5\n",
      "world tale\n@s3\n  Tobin.purse -5\n",
      true,
    );
    expect(driven.landedNow[1]?.second?.third).toEqual({ model: THIRD, only: 0 });
    expect(await readFile((await canonFiles(workspace))[1] as string, "utf8")).toContain("Tobin.purse - 4");
    const { text } = (await verb(context, "musai.world/at", { world: "tale", at: "s3" })) as { text: string };
    expect(text).toContain(
      "Tobin purse -5 (sum of 1 statement(s): 1 written twice alike (1 by two models), 1 disputed",
    );
  }, 240_000);

  test("counts no payment that only one of three readings writes under ; readings majority, reading it as a range", async () => {
    const [context, driven] = await scribedTwice("world tale\n", "world tale\n", true);
    expect(driven.landedNow[1]?.second?.unsettled).toBe(1);
    expect(await readFile((await canonFiles(workspace))[1] as string, "utf8")).toContain("Tobin.purse - 4");
    expect((await purseLine(context)).line).toBe("");
    const { text } = (await verb(context, "musai.world/at", { world: "tale", at: "s3" })) as { text: string };
    expect(text).toContain("Tobin purse 0 (between -4 and 0: 1 statement(s) its readings leave unsettled)");
  }, 240_000);

  test("keeps the first writing where the third reads it as the first did", async () => {
    const [context, driven] = await scribedTwice(
      "world tale\n@s3\n  Tobin.purse - 5\n",
      "world tale\n@s3\n  Tobin.purse - 4\n",
      true,
    );
    expect(driven.landedNow[1]?.second?.third).toEqual({ model: THIRD, only: 0 });
    expect((await purseLine(context)).line).toContain("Tobin purse -4 (sum of 1 statement(s): 1 written twice alike");
  }, 240_000);

  test("refuses a second writing that names no model or the first one, and a third that repeats a reader", async () => {
    const context: OperationContext = {
      core: MUSAI_CORE,
      workspace,
      scope: "default",
      now: fixedClock(timestamp("2026-11-26T00:00:00.000Z")),
      via: "tty",
      principalName: "author",
    };
    const run = (args: Record<string, unknown>) =>
      runHandler(
        scribeRun,
        { whole: true, source: "tale.md", size: 320, command: ["node", "w.mjs", "m1"], ...args },
        context,
      );
    await expect(run({ second: "m2" })).rejects.toThrow("trace the call, with --model");
    await expect(run({ second: "m1", trace: true, model: "m1" })).rejects.toThrow("share its misreadings");
    await expect(run({ second: "m2", trace: true, model: "m3" })).rejects.toThrow("no command argument is m3");
    await expect(run({ third: "m3", trace: true, model: "m1" })).rejects.toThrow("name the second with --second");
    await expect(run({ second: "m2", third: "m2", trace: true, model: "m1" })).rejects.toThrow("already a reader");
  }, 120_000);
});
