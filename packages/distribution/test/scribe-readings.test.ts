import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type OperationContext, runHandler } from "@musai/api-core";
import { timestamp } from "@musai/records";
import { fixedClock, generateTestKey, type TestKey } from "@musai/test-support";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { MUSAI_CORE } from "../src/core.js";
import { scribeRun } from "../src/ops/scribe.js";
import { workspaceInit } from "../src/ops/workspace.js";
import { verb } from "./installed-verb.js";

const FIXTURES = fileURLToPath(new URL("fixtures/scribe-readings/", import.meta.url));
const WALKER = ["node", join(FIXTURES, "walker.mjs")];
const SESSION = { harness: "test-harness", id: "session-1", model: "first" };

describe("a scribe that reads ahead of its landing", () => {
  let key: TestKey;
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

  async function walks(): Promise<OperationContext> {
    const workspace = await mkdtemp(join(tmpdir(), "musai-scribe-ahead-"));
    made.push(workspace);
    const context: OperationContext = {
      core: MUSAI_CORE,
      workspace,
      scope: "default",
      now: fixedClock(timestamp("2026-11-28T00:00:00.000Z")),
      via: "tty",
      principalName: "author",
    };
    await runHandler(workspaceInit, { workspace, key: key.keyPath }, context);
    await copyFile(join(FIXTURES, "walks.md"), join(workspace, "walks.md"));
    return context;
  }

  const calls = async (context: OperationContext): Promise<string[]> =>
    (await readFile(join(context.workspace, "calls.log"), "utf8")).trim().split("\n").sort();

  test("reads the first passage alone, then a wave at a time, each brief carrying what was declared before its wave", async () => {
    const context = await walks();
    const done = await runHandler(
      scribeRun,
      { whole: true, source: "walks.md", size: 200, parallel: 2, command: WALKER },
      context,
    );
    expect([done.step, done.landed]).toEqual(["done", 6]);
    expect(await calls(context)).toEqual([
      "0 -",
      "1 canon/scribed/walks-000.canon",
      "2 canon/scribed/walks-000.canon",
      "3 canon/scribed/walks-002.canon",
      "4 canon/scribed/walks-002.canon",
      "5 canon/scribed/walks-004.canon",
    ]);
  }, 240_000);

  test("pays again after a failed call only for the readings it lacks", async () => {
    const context = await walks();
    await writeFile(join(context.workspace, "fail-once-1"), "");
    const args = { whole: true, source: "walks.md", size: 200, parallel: 3, command: WALKER };
    await expect(runHandler(scribeRun, args, context)).rejects.toThrow("the reader broke on scene 1");
    const done = await runHandler(scribeRun, args, context);
    expect([done.step, done.landed]).toEqual(["done", 6]);
    expect((await calls(context)).map((line) => line.split(" ")[0])).toEqual(["0", "1", "1", "2", "3", "4", "5"]);
  }, 240_000);

  test("reads a landed passage again once its words change, and the one after it for its link, unsaying what it was read as", async () => {
    const context = await walks();
    const args = { whole: true, source: "walks.md", size: 200, parallel: 2, command: WALKER };
    await runHandler(scribeRun, args, context);
    const source = join(context.workspace, "walks.md");
    await writeFile(
      source,
      (await readFile(source, "utf8")).replace("Scene 3. Ann is in Fen", "Scene 3. Ann is in Tor"),
    );
    await rm(join(context.workspace, "calls.log"));
    const done = await runHandler(scribeRun, args, context);
    expect([done.step, done.landed]).toEqual(["done", 6]);
    expect(await calls(context)).toEqual(["3 canon/scribed/walks-002.canon", "4 canon/scribed/walks-002.canon"]);
    const { text } = (await verb(context, "musai.world/at", { world: "walks", at: "s3" })) as { text: string };
    expect(text).toContain("Tor");
    expect(text).not.toContain("Fen");
  }, 240_000);

  test("has the second model read each passage an edit reads again, the one landing with the next too", async () => {
    const context = await walks();
    await writeFile(join(context.workspace, "purse"), "");
    const args = {
      whole: true,
      source: "walks.md",
      size: 200,
      parallel: 2,
      trace: true,
      model: "first",
      second: "second",
      command: [...WALKER, "first"],
    };
    await runHandler(scribeRun, args, { ...context, session: SESSION });
    const source = join(context.workspace, "walks.md");
    await writeFile(
      source,
      (await readFile(source, "utf8")).replace("Scene 3. Ann is in Fen", "Scene 3. Ann is in Tor"),
    );
    await rm(join(context.workspace, "calls.log"));
    const done = await runHandler(scribeRun, args, { ...context, session: SESSION });
    expect(done.landedNow.map((each) => [each.index, each.second?.model])).toEqual([
      [3, "second"],
      [4, "second"],
    ]);
  }, 240_000);

  test("reads again only the passage an insertion lands in and the one after it, however far the rest moves", async () => {
    const context = await walks();
    const args = { whole: true, source: "walks.md", size: 200, parallel: 2, command: WALKER };
    await runHandler(scribeRun, args, context);
    const source = join(context.workspace, "walks.md");
    await writeFile(source, "A note before the first scene.\n" + (await readFile(source, "utf8")));
    await rm(join(context.workspace, "calls.log"));
    const done = await runHandler(scribeRun, args, context);
    expect([done.step, done.landed]).toEqual(["done", 6]);
    expect((await calls(context)).map((line) => line.split(" ")[0])).toEqual(["0", "1"]);
    const marks = await readFile(join(context.workspace, "canon/scribed/walks-005.canon"), "utf8");
    expect(marks).toContain("# read from: walks.md#L");
  }, 240_000);

  test("has a passage read ahead ordered again where its reader ordered it after the last file it was shown", async () => {
    const context = await walks();
    await writeFile(join(context.workspace, "fork"), "");
    const done = await runHandler(
      scribeRun,
      { whole: true, source: "walks.md", size: 200, parallel: 2, command: WALKER },
      context,
    );
    expect([done.step, done.landed]).toEqual(["done", 6]);
    expect(await calls(context)).toEqual([
      "0 -",
      "1 canon/scribed/walks-000.canon",
      "2 -",
      "2 canon/scribed/walks-000.canon",
      "3 canon/scribed/walks-002.canon",
      "4 -",
      "4 canon/scribed/walks-002.canon",
      "5 canon/scribed/walks-004.canon",
    ]);
  }, 240_000);

  test("quotes the line just before a passage read ahead, so a reader orders after it at once", async () => {
    const context = await walks();
    await writeFile(join(context.workspace, "fork"), "");
    await writeFile(join(context.workspace, "heed"), "");
    const done = await runHandler(
      scribeRun,
      { whole: true, source: "walks.md", size: 200, parallel: 2, command: WALKER },
      context,
    );
    expect([done.step, done.landed]).toEqual(["done", 6]);
    expect((await calls(context)).map((line) => line.split(" ")[0])).toEqual(["0", "1", "2", "3", "4", "5"]);
  }, 240_000);

  test("has a stronger reader write a passage the first declines with an empty reply, read ahead, and lands it as that reader's", async () => {
    const context = await walks();
    const args = {
      whole: true,
      source: "walks.md",
      size: 200,
      parallel: 2,
      trace: true,
      model: "script",
      escalate: ["model"],
      command: [...WALKER, "script"],
    };
    const done = await runHandler(scribeRun, args, context);
    expect([done.step, done.landed]).toEqual(["done", 6]);
    expect(done.landedNow.filter((each) => each.by !== undefined)).toEqual([
      expect.objectContaining({ index: 2, by: "model" }),
    ]);
    expect((await calls(context)).filter((line) => line.startsWith("2 ")).sort()).toEqual([
      "2 canon/scribed/walks-000.canon model",
      "2 canon/scribed/walks-000.canon script",
    ]);
  }, 240_000);
});
