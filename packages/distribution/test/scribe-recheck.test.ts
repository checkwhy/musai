import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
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
import { blocksOf, firstBreaks, marksOfMoments, onlyAt, sumStatements, suspectsOf } from "../src/scribe/recheck.js";
import { verb } from "./installed-verb.js";

const FIXTURES = fileURLToPath(new URL("fixtures/scribe-recheck/", import.meta.url));
const PAYER = ["node", join(FIXTURES, "payer.mjs"), "misreads"];
const MARKS = "^Scene (\\d+)\\.";

describe("the scenes a broken bound points at", () => {
  const passages = [
    { index: 0, from: 1, to: 3, text: "Scene 0. Ann has 5.\nScene 1. Ann paid Bob 4.\nScene 2. Bob rests.\n" },
    { index: 1, from: 4, to: 5, text: "Scene 3. Bob paid Cy 3.\nScene 4. Cy sings.\n" },
  ];
  const blocks = blocksOf(passages, new RegExp(MARKS));
  const markOf = marksOfMoments(["s0", "s1", "s2", "s3", "s4"], new Set(blocks.map((block) => block.mark)));
  const shortfall = { subject: "Bob", predicate: "purse", moment: "s3", by: 2, under: true };
  const statements = sumStatements(
    "world w\n@s1\n  Bob.purse - 4 ; note s1 pay 1\n  Ann.purse + 4 ; note s1 pay 1\n@s3\n  Bob.purse - 3\n  Cy.purse + 3\n",
    new Set(["purse"]),
  );

  test("are each marked line and the lines after it, in text order across passages", () => {
    expect(blocks.map((block) => [block.mark, block.passage, block.from, block.to])).toEqual([
      ["0", 0, 1, 1],
      ["1", 0, 2, 2],
      ["2", 0, 3, 3],
      ["3", 1, 4, 4],
      ["4", 1, 5, 5],
    ]);
  });

  test("are nearest the break first: a line that read otherwise covers the shortfall, or a scene naming the subject with no line", () => {
    const found = suspectsOf(shortfall, blocks, statements, markOf, ["Bob"], new Set(), 8);
    expect(found.map((block) => block.mark)).toEqual(["3", "2", "1"]);
  });

  test("point from each sum's earliest break alone, its later ones following from it", () => {
    const later = { ...shortfall, moment: "s4" };
    const other = { ...shortfall, subject: "Cy", moment: "s4" };
    expect(firstBreaks([later, shortfall, other], blocks, markOf)).toEqual([shortfall, other]);
  });

  test("leave out a scene read again already, and stop at the count asked", () => {
    const found = suspectsOf(shortfall, blocks, statements, markOf, ["Bob"], new Set(["3"]), 1);
    expect(found.map((block) => block.mark)).toEqual(["2"]);
  });

  test("leave out a line too small to cover the shortfall however it was misread", () => {
    const small = { ...shortfall, by: 10 };
    const found = suspectsOf(small, blocks, statements, markOf, ["Nobody"], new Set(), 8);
    expect(found).toEqual([]);
  });

  test("are read from a file cut to their moments, its world line kept", () => {
    expect(onlyAt("world w\n@s1\n  a.p + 1\n@s3\n  b.p + 2\n@s4 c.p + 3\n", new Set(["s3", "s4"]))).toBe(
      "world w\n@s3\n  b.p + 2\n@s4 c.p + 3\n",
    );
  });
});

describe("a scribe that rechecks where a bound breaks", () => {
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

  async function coins(misread: Record<string, string>): Promise<OperationContext> {
    const workspace = await mkdtemp(join(tmpdir(), "musai-scribe-recheck-"));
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
    await copyFile(join(FIXTURES, "coins.md"), join(workspace, "coins.md"));
    for (const [file, scenes] of Object.entries(misread)) {
      await writeFile(join(workspace, file), scenes);
    }
    return context;
  }

  const args = {
    source: "coins.md",
    size: 300,
    trace: true,
    model: "misreads",
    second: "reader",
    third: "judge",
    recheck: true,
    whole: true,
    marks: MARKS,
    command: PAYER,
  };

  const calls = async (context: OperationContext): Promise<string[]> =>
    (await readFile(join(context.workspace, "calls.log"), "utf8"))
      .trim()
      .split("\n")
      .filter((line) => !line.startsWith("misreads "));

  const purse = async (context: OperationContext, who: string): Promise<string> => {
    const { text } = (await verb(context, "musai.world/at", { world: "coins", at: "s6" })) as { text: string };
    return new RegExp("^" + who + " purse (-?\\d+)", "m").exec(text)?.[1] ?? text;
  };

  test("reads again only the scenes before the break that could hold a swapped payment, a third model only where two differ", async () => {
    const context = await coins({ swap: "1" });
    const done = await runHandler(scribeRun, args, context);
    expect(done.step).toBe("done");
    expect((await calls(context)).sort()).toEqual(["judge 1", "reader 1", "reader 2,3"]);
    expect(done.landedNow.flatMap((each) => each.rechecked ?? []).sort()).toEqual(["1", "2", "3"]);
    expect(await purse(context, "Bob")).toBe("8");
    expect(await purse(context, "Ann")).toBe("0");
  }, 240_000);

  test("finds a payment the first reading left out in a scene that names the subject", async () => {
    const context = await coins({ drop: "5" });
    const done = await runHandler(scribeRun, args, context);
    expect(done.step).toBe("done");
    expect(done.landedNow.flatMap((each) => each.rechecked ?? []).sort()).toEqual(["1", "4", "5", "6"]);
    expect(await purse(context, "Ann")).toBe("0");
  }, 240_000);

  test("reads nothing again that a call cut off before keeping its tally landed already", async () => {
    const context = await coins({ swap: "1" });
    await runHandler(scribeRun, args, context);
    const tallies = join(context.workspace, ".musai/local/scribe");
    for (const name of (await readdir(tallies)).filter((each) => each.endsWith(".json"))) {
      const tally = JSON.parse(await readFile(join(tallies, name), "utf8")) as Record<string, unknown>;
      await writeFile(join(tallies, name), JSON.stringify({ ...tally, rechecked: [] }));
    }
    await rm(join(context.workspace, "calls.log"));
    const done = await runHandler(scribeRun, args, context);
    expect(done.step).toBe("done");
    expect(await purse(context, "Bob")).toBe("8");
  }, 240_000);

  test("rechecks a reading landed in an earlier session, counting each payment and its writers once", async () => {
    const context = await coins({ swap: "1", words: "yes" });
    const { second: _second, third: _third, recheck: _recheck, ...first } = args;
    const earlier = { ...context, session: { harness: "claude-code", id: "earlier" } };
    await runHandler(scribeRun, first, earlier);
    const later = { ...context, session: { harness: "claude-code", id: "later" } };
    const done = await runHandler(scribeRun, args, later);
    expect(done.step).toBe("done");
    expect(await purse(later, "Bob")).toBe("8");
    expect(await purse(later, "Ann")).toBe("0");
    expect(await purse(later, "Cy")).toBe("7");
    const { text } = (await verb(later, "musai.world/at", { world: "coins", at: "s6" })) as { text: string };
    // A reading answering a later one names no second writing of its own lines.
    for (const [, twice, models] of text.matchAll(/(\d+) written twice alike \((\d+) by two models\)/g)) {
      expect(twice).toBe(models);
    }
  }, 240_000);

  test("reads nothing again where no bound breaks", async () => {
    const context = await coins({});
    const done = await runHandler(scribeRun, args, context);
    expect(done.step).toBe("done");
    expect(await calls(context)).toEqual([]);
  }, 240_000);

  test("counts a payment two readings write alike under majority though each numbers it its own way", async () => {
    const context = await coins({ amounts: "yes" });
    const { recheck: _recheck, ...whole } = args;
    const done = await runHandler(scribeRun, whole, context);
    expect(done.step).toBe("done");
    expect(await purse(context, "Bob")).toBe("8");
    expect(await purse(context, "Ann")).toBe("0");
  }, 240_000);

  test("counts once a payment a recheck writes alike under a note of its own", async () => {
    const context = await coins({ swap: "1", words: "yes" });
    const done = await runHandler(scribeRun, args, context);
    expect(done.step).toBe("done");
    expect(await purse(context, "Bob")).toBe("8");
    expect(await purse(context, "Ann")).toBe("0");
    expect(await purse(context, "Cy")).toBe("7");
  }, 240_000);

  test("counts once a payment a recheck writes alike under a note of its own beside one it corrects", async () => {
    const context = await coins({ swap: "5", words: "yes" });
    const done = await runHandler(scribeRun, args, context);
    expect(done.step).toBe("done");
    expect(await purse(context, "Ann")).toBe("0");
    expect(await purse(context, "Bob")).toBe("8");
    expect(await purse(context, "Cy")).toBe("7");
  }, 240_000);

  test("keeps a predicate's readings where a later passage declares it again silent on them", async () => {
    const context = await coins({ swap: "5", words: "yes", redeclare: "yes" });
    const done = await runHandler(scribeRun, args, context);
    expect(done.step).toBe("done");
    expect(await purse(context, "Ann")).toBe("0");
    expect(await purse(context, "Cy")).toBe("7");
  }, 240_000);

  test("keeps a payment a reread writes alike under a note of its own, the two one statement", async () => {
    const context = await coins({ drop: "5", words: "yes" });
    const done = await runHandler(scribeRun, args, context);
    expect(done.step).toBe("done");
    expect(await purse(context, "Ann")).toBe("0");
    expect(await purse(context, "Bob")).toBe("8");
    const { text } = (await verb(context, "musai.world/at", { world: "coins", at: "s6" })) as { text: string };
    expect(text).toMatch(
      /^Bob purse 8 \(sum of 4 statement\(s\): 2 written twice alike \(2 by two models\), 0 disputed/m,
    );
  }, 240_000);

  test("takes a further reader's empty reply as no reading, disputing nothing", async () => {
    const context = await coins({ drop: "5", silent: "yes" });
    const done = await runHandler(scribeRun, args, context);
    expect(done.step).toBe("done");
    const { text } = (await verb(context, "musai.world/at", { world: "coins", at: "s6" })) as { text: string };
    expect(text).not.toMatch(/\b[1-9]\d* disputed/);
    expect(await purse(context, "Bob")).toBe("8");
  }, 240_000);

  test("lands nothing more where an earlier reader answers a later one's lines", async () => {
    const context = await coins({ drop: "5", skip: "5 6", words: "yes" });
    const done = await runHandler(scribeRun, args, context);
    expect(done.step).toBe("done");
    const { text } = (await verb(context, "musai.world/at", { world: "coins", at: "s6" })) as { text: string };
    expect(text).toMatch(/^Ann purse -?\d+ .*\(sum of 4 statement\(s\)/m);
    expect(text).toMatch(/^Cy purse -?\d+ .*\(sum of 3 statement\(s\)/m);
  }, 240_000);

  test("asks a reader that left out a scene two others read two ways for that scene alone", async () => {
    const context = await coins({ swap: "5", skim: "5" });
    const done = await runHandler(scribeRun, args, context);
    expect(done.step).toBe("done");
    expect(await purse(context, "Ann")).toBe("0");
    expect(await purse(context, "Cy")).toBe("7");
    expect((await calls(context)).filter((call) => call === "reader 5")).toEqual(["reader 5"]);
  }, 240_000);

  test("refuses a recheck with no second model to read the scenes again", async () => {
    const context = await coins({});
    const { second: _second, third: _third, ...alone } = args;
    await expect(runHandler(scribeRun, alone, context)).rejects.toThrow("--recheck");
  }, 240_000);
});
