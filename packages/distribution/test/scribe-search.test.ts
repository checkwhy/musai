import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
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
import { hitsOf, quotedAt, routed, searchCanon } from "../src/scribe/search.js";

const FIXTURES = fileURLToPath(new URL("fixtures/scribe-search/", import.meta.url));
const SESSION = { harness: "test-harness", id: "session-1", model: "model-1" };

describe("a search reply", () => {
  const passages = [
    { index: 0, from: 1, to: 4, text: "" },
    { index: 1, from: 5, to: 7, text: "" },
  ];
  const lines = ["## 1", "", "Ansel paid the ferryman", "", "## 2", "", "Wren handed the miller five silver."];

  test("reads each statement under its moment with the line and the words it rests on", () => {
    const { hits, dropped } = hitsOf('world w\n@s2\n  wren.paid = 5  # L7-L8 "handed the miller"\n  wren.paid = 6\n');
    expect(hits).toEqual([{ moment: "s2", statement: "wren.paid = 5", from: 7, to: 8, quote: "handed the miller" }]);
    expect(dropped.map((each) => each.why)).toEqual([expect.stringContaining("names no line")]);
  });

  test("finds the words at the cited line whatever their case, punctuation or the line they wrap onto", () => {
    expect(quotedAt(lines, { moment: "s2", statement: "", from: 7, to: 7, quote: "wren HANDED, the miller" })).toBe(
      true,
    );
    expect(quotedAt(lines, { moment: "s2", statement: "", from: 6, to: 6, quote: "the miller five" })).toBe(true);
    expect(quotedAt(lines, { moment: "s2", statement: "", from: 3, to: 3, quote: "the miller five" })).toBe(false);
  });

  test("keeps a hit only at a passage that places its moment, on a watched predicate", () => {
    const moments = [new Set(["s1"]), new Set(["s2"])];
    const { byPassage, dropped } = routed(
      [
        { moment: "s2", statement: "wren.paid = 5", from: 7, to: 7, quote: "five silver" },
        { moment: "s2", statement: "ansel.paid = 1", from: 3, to: 3, quote: "the ferryman" },
        { moment: "s2", statement: "wren.loves = ansel", from: 7, to: 7, quote: "Wren" },
        { moment: "s2", statement: "wren.paid = 9", from: 70, to: 70, quote: "Wren" },
      ],
      lines,
      passages,
      (index) => moments[index] as Set<string>,
      new Set(["paid"]),
    );
    expect([...byPassage].map(([index, hits]) => [index, hits.map((each) => each.statement)])).toEqual([
      [1, ["wren.paid = 5"]],
    ]);
    expect(dropped.map((each) => each.why)).toEqual([
      "line 3 is in lines 1-4, whose reading places no moment s2",
      "it states none of the watched predicates",
      "the text has no line 70",
    ]);
    expect(searchCanon("w", byPassage.get(1) ?? [])).toBe('world w\n@s2\n  wren.paid = 5  # L7 "five silver"\n');
  });
});

describe("a search reader beside the passage readers", () => {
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

  async function folder(): Promise<OperationContext> {
    const workspace = await mkdtemp(join(tmpdir(), "musai-scribe-search-"));
    made.push(workspace);
    const context: OperationContext = {
      core: MUSAI_CORE,
      workspace,
      scope: "default",
      now: fixedClock(timestamp("2026-11-28T00:00:00.000Z")),
      via: "tty",
      principalName: "author",
      session: SESSION,
    };
    await runHandler(workspaceInit, { workspace, key: key.keyPath }, context);
    for (const file of ["ledger.md", "paid.watch", "paid-majority.watch"]) {
      await copyFile(join(FIXTURES, file), join(workspace, file));
    }
    return context;
  }

  const scribed = (
    context: OperationContext,
    watch: string,
    more: { readonly third?: string; readonly search?: string } = {},
  ) =>
    runHandler(
      scribeRun,
      {
        search: "model-s",
        ...more,
        source: "ledger.md",
        size: 200,
        trace: true,
        model: "model-1",
        watch,
        command: ["node", join(FIXTURES, "reader.mjs"), "model-1", join(FIXTURES, "hits.canon")],
      },
      context,
    );

  const payers = (driven: Awaited<ReturnType<typeof scribed>>) => driven.answers[0]?.text ?? "";

  test("lands nothing the search wrote that a blind reread of its passage does not write too", async () => {
    const context = await folder();
    const driven = await scribed(context, "paid.watch");
    expect(driven.step).toBe("done");
    expect(driven.search).toEqual({
      model: "model-s",
      cited: 6,
      kept: 2,
      waiting: 0,
      dropped: 4,
      passages: 2,
      only: 1,
      confirmed: 0,
      reread: 1,
    });
    expect(driven.text).toContain(
      "searched by model-s: 6 statement(s) cited at lines of the text, 2 kept in 2 passage(s), 4 not kept; " +
        "1 no reading of their passage wrote, 1 passage(s) read again for them and 0 written by that reading",
    );
    expect(driven.noticed.filter((each) => each.check === "search").map((each) => each.says)).toEqual([
      expect.stringContaining("names no line of the text"),
      expect.stringContaining("whose reading places no moment s2"),
      expect.stringContaining("its words are not at line 7"),
      expect.stringContaining("states none of the watched predicates"),
    ]);
    const reread = await readFile(join(context.workspace, "canon/scribed/ledger-001.search-model-s.canon"), "utf8");
    expect(reread).not.toContain("wren");
    expect(payers(driven)).toContain("ansel");
    expect(payers(driven)).not.toContain("wren");

    const again = await scribed(context, "paid.watch");
    expect(again.landedNow).toEqual([]);
    expect(again.search?.reread).toBe(1);
    expect(payers(again)).toBe(payers(driven));
  }, 240_000);

  test("counts a payment only the search found once the search's model, reading the passage blind, writes it too", async () => {
    const context = await folder();
    const driven = await scribed(context, "paid.watch", { search: "model-w" });
    expect(driven.search).toEqual(expect.objectContaining({ only: 1, confirmed: 1, reread: 1 }));
    expect(payers(driven)).toContain("wren");
  }, 240_000);

  test("leaves a payment the reread and the passage's reader differ on uncounted under ; readings majority", async () => {
    const driven = await scribed(await folder(), "paid-majority.watch", { search: "model-w" });
    expect(driven.search?.confirmed).toBe(1);
    expect(payers(driven)).not.toContain("wren");
  }, 240_000);

  test("has a third model read the passage where the reread and its reading differ, two of three counting", async () => {
    const context = await folder();
    const driven = await scribed(context, "paid-majority.watch", { search: "model-w", third: "model-3" });
    expect(payers(driven)).toContain("wren");
    const third = await readFile(join(context.workspace, "canon/scribed/ledger-001.model-3.canon"), "utf8");
    expect(third).toContain("wren.paid = 5 silver to the miller");
  }, 240_000);

  test("asks no third reading where the reread agrees with the passage's reading", async () => {
    const context = await folder();
    await scribed(context, "paid-majority.watch", { third: "model-3" });
    await expect(readFile(join(context.workspace, "canon/scribed/ledger-001.model-3.canon"), "utf8")).rejects.toThrow();
  }, 240_000);

  test("refuses a search with nothing watched to search for", async () => {
    const context = await folder();
    await expect(
      runHandler(
        scribeRun,
        { source: "ledger.md", trace: true, model: "model-1", search: "model-s", command: ["node", "x", "model-1"] },
        context,
      ),
    ).rejects.toThrow("a search reads the text for what is watched");
  }, 60_000);
});
