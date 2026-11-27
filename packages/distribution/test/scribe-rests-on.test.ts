import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type InstalledOperation,
  installedManifests,
  installedVerbDescriptor,
  type OperationContext,
  openWorkspace,
  runHandler,
} from "@musai/api-core";
import { timestamp } from "@musai/records";
import { fixedClock, generateTestKey, type TestKey } from "@musai/test-support";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { citeDrafts } from "../src/cited-drafts.js";
import { MUSAI_CORE } from "../src/core.js";
import { admitDrafts } from "../src/drafts.js";
import { scribeRun } from "../src/ops/scribe.js";
import { workspaceInit } from "../src/ops/workspace.js";

const SCENARIO = fileURLToPath(new URL("../../scenarios/world-scribe/", import.meta.url));
const HONEST = ["node", join(SCENARIO, "scribes", "honest.mjs")];
const FIRST = { harness: "test-harness", id: "session-1", model: "scribe-model-1" };
const SECOND = { harness: "test-harness", id: "session-2", model: "scribe-model-2" };
const PURSE = "Tobin purse -4";

async function verb(context: OperationContext, id: string, args: Record<string, unknown>): Promise<unknown> {
  const opened = await openWorkspace(context);
  let installed: InstalledOperation | undefined;
  try {
    for (const { moduleName, manifest } of await installedManifests(opened)) {
      const entry = manifest.contributions.find((each) => each.id === id);
      if (entry !== undefined) {
        installed = { moduleName, verb: id.slice(id.indexOf("/") + 1), entry };
      }
    }
  } finally {
    opened.index.close();
  }
  if (installed === undefined) {
    throw new Error("no installed module answers " + id);
  }
  return runHandler(installedVerbDescriptor(installed, admitDrafts, citeDrafts), args, context);
}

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
      { source: "tale.md", size: 200, trace: true, model: FIRST.model, command: HONEST },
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
    await runHandler(scribeRun, { source: "tale.md", size: 200, trace: true, accept: 1 }, context);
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

  /** A world whose second passage a second model rereads, writing `lines` for it. */
  async function scribedTwice(lines: string): Promise<[OperationContext, Awaited<ReturnType<typeof run>>]> {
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
        'import { readFileSync } from "node:fs";',
        `if (process.argv[2] === "${SECOND.model}") {`,
        "  readFileSync(0);",
        `  process.stdout.write(${JSON.stringify(lines)});`,
        "} else {",
        `  await import(${JSON.stringify(join(SCENARIO, "scribes", "honest.mjs"))});`,
        "}",
      ].join("\n"),
    );
    return [context, await run(context, writer)];
  }

  const run = (context: OperationContext, writer: string) =>
    runHandler(
      scribeRun,
      {
        source: "tale.md",
        size: 200,
        trace: true,
        model: FIRST.model,
        second: SECOND.model,
        command: ["node", writer, FIRST.model],
      },
      context,
    );

  test("counts the lines both models wrote alike on the total and lists the rest, leaving the first file", async () => {
    const [context, driven] = await scribedTwice("world tale\n@s2\n  Tobin.purse - 1\n@s3\n  Tobin.purse - 4\n");
    expect(driven.landedNow[0]?.second).toBeUndefined();
    expect(driven.landedNow[1]?.second).toEqual({ model: SECOND.model, alike: 1, firstOnly: 0, secondOnly: 1 });
    expect(driven.text).toContain(
      SECOND.model + " wrote 1 line(s) feeding a sum alike; 0 landed line(s) disputed, 1 of its own not landed",
    );
    expect(driven.noticed.filter((each) => each.reason === "disagreed").map((each) => each.words)).toEqual([
      "Tobin.purse - 1",
    ]);
    const file = (await canonFiles(workspace))[1] as string;
    expect(await readFile(file, "utf8")).toContain("Tobin.in = Couford");
    expect((await purseLine(context)).line).toContain("1 written twice alike (1 by two models), 0 disputed");
  }, 240_000);

  test("disputes a landed line the second model read otherwise, landing neither model's over the other", async () => {
    const [context, driven] = await scribedTwice("world tale\n@s3\n  Tobin.purse - 5\n");
    expect(driven.landedNow[1]?.second).toEqual({ model: SECOND.model, alike: 0, firstOnly: 1, secondOnly: 1 });
    expect(driven.noticed.filter((each) => each.reason === "disagreed").map((each) => each.words)).toEqual([
      "Tobin.purse -4 @s3",
      "Tobin.purse - 5",
    ]);
    const { line } = await purseLine(context);
    expect(line).toContain("Tobin purse -4 (sum of 1 statement(s): 0 written twice alike, 1 disputed");
  }, 240_000);

  test("uses no second reading with a line that is not canon, leaving the first standing alone", async () => {
    const [context, driven] = await scribedTwice('world tale\n@s3\n  Tobin.purse - 5\n<invoke name="Read">\n');
    expect(driven.landedNow[1]?.second).toEqual({ model: SECOND.model, alike: 0, firstOnly: 0, secondOnly: 1 });
    const unused = driven.noticed.filter((each) => each.check === "second writing");
    expect(unused.map((each) => [each.reason, each.words])).toEqual([["unread", '<invoke name="Read">']]);
    expect((await purseLine(context)).line).toContain("0 written twice alike, 0 disputed");
  }, 240_000);

  test("refuses a second writing that names no model or the first one", async () => {
    const context: OperationContext = {
      core: MUSAI_CORE,
      workspace,
      scope: "default",
      now: fixedClock(timestamp("2026-11-26T00:00:00.000Z")),
      via: "tty",
      principalName: "author",
    };
    const run = (args: Record<string, unknown>) =>
      runHandler(scribeRun, { source: "tale.md", size: 200, command: ["node", "w.mjs", "m1"], ...args }, context);
    await expect(run({ second: "m2" })).rejects.toThrow("trace the call, with --model");
    await expect(run({ second: "m1", trace: true, model: "m1" })).rejects.toThrow("share its misreadings");
    await expect(run({ second: "m2", trace: true, model: "m3" })).rejects.toThrow("no command argument is m3");
  }, 120_000);
});
