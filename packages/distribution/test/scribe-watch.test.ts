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
import {
  coveredSpans,
  marked,
  momentsOf,
  readMarks,
  statesNothing,
  watchCanon,
  watchOf,
  withoutDeclarations,
} from "../src/scribe/watch.js";

const FIXTURES = fileURLToPath(new URL("fixtures/scribe-watch/", import.meta.url));
const READER = ["node", join(FIXTURES, "reader.mjs")];

describe("a watch file", () => {
  test("reads predicate lines with their meanings and named questions, refusing any other line", () => {
    const read = watchOf("# for the exam\npredicate paid many ; means money handed over\nask who: ?p.paid = ?x\n");
    expect(read).toEqual({
      predicates: [{ name: "paid", line: "predicate paid many ; means money handed over", means: "money handed over" }],
      questions: [{ name: "who", question: "?p.paid = ?x" }],
    });
    expect(watchOf("predicate paid many\nmara.paid = 3")).toEqual(expect.objectContaining({ line: 2 }));
    expect(watchOf("predicate paid many ; assume open")).toEqual(expect.objectContaining({ line: 1 }));
  });

  test("declares a predicate open until every passage is read for it, closed over the time those read cover", () => {
    const predicates = [{ name: "paid", line: "predicate paid many", means: null }];
    const covered = new Map([["paid", "s1..s4"]]);
    expect(watchCanon("w", predicates, new Map([["paid", 1]]), 2, new Map())).toContain(
      "predicate paid many ; assume open\n",
    );
    expect(watchCanon("w", predicates, new Map([["paid", 1]]), 2, covered)).toContain(
      "predicate paid many ; assume open ; covered s1..s4",
    );
    expect(watchCanon("w", predicates, new Map([["paid", 2]]), 2, covered)).not.toContain("assume");
  });

  test("covers each run of consecutive passages read from its first moment to its last", () => {
    const moments = [momentsOf("world w\nmoment s1\nmoment s2 after s1\n"), [], ["s3"], ["s4", "s5"], ["s6"]];
    expect(moments[0]).toEqual(["s1", "s2"]);
    expect(coveredSpans([0, 1, 2, 4], moments)).toBe("s1..s3, s6");
    expect(coveredSpans([], moments)).toBe("");
  });

  test("marks what a file was read for after its world line, and reads the mark back", () => {
    const text = marked("world w\n@s1\n  a.paid = 1 to b\n", new Map([["paid", "0abc"]]));
    expect(text).toBe("world w\n# read for: paid@0abc\n@s1\n  a.paid = 1 to b\n");
    expect(readMarks(text)).toEqual(new Map([["paid", "0abc"]]));
    expect(readMarks(marked(text, new Map([["loves", "1def"]])))).toEqual(new Map([["loves", "1def"]]));
  });

  test("keeps the declaring of a watched predicate to scribe alone", () => {
    expect(withoutDeclarations("world w\npredicate paid many\npredicate in moves\n", new Set(["paid"]))).toBe(
      "world w\npredicate in moves\n",
    );
  });

  test("tells a reading that found nothing from one that states something", () => {
    expect(statesNothing("world w\n# read for: loves@1\n@s1\n")).toBe(true);
    expect(statesNothing("world w\n@s1\n  wren.loves = ansel\n")).toBe(false);
  });
});

describe("a scribe steered by what its questions read", () => {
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
    const workspace = await mkdtemp(join(tmpdir(), "musai-scribe-watch-"));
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
    for (const file of ["ledger.md", "first.watch", "second.watch", "third.watch", "bounded.watch"]) {
      await copyFile(join(FIXTURES, file), join(workspace, file));
    }
    return context;
  }

  test("reads nothing without a question unless asked to read the whole text", async () => {
    const context = await folder();
    await expect(runHandler(scribeRun, { source: "ledger.md", size: 200, command: READER }, context)).rejects.toThrow(
      /reads a text for the questions it is asked/,
    );
    const whole = await runHandler(
      scribeRun,
      { source: "ledger.md", size: 200, command: READER, whole: true },
      context,
    );
    expect(whole).toMatchObject({ step: "done", landed: 2 });
  }, 120_000);

  test("has the model write the watch file for a question in words, again where it does not read as one", async () => {
    const context = await folder();
    await expect(
      runHandler(scribeRun, { source: "ledger.md", size: 200, question: "who paid first" }, context),
    ).rejects.toThrow(/becomes one the world can answer through a model/);
    const out = await runHandler(
      scribeRun,
      { source: "ledger.md", size: 200, command: READER, question: "who paid first" },
      context,
    );
    expect(out).toMatchObject({ step: "settled", landed: 1 });
    const kept = await readFile(join(context.workspace, "canon/scribed/ledger.asked.watch"), "utf8");
    expect(kept).toBe(
      "# asked: who paid first\npredicate paid many ; means money handed over\nask first-payers: stated ?p.paid = ?x at story-time: s1\n",
    );
  }, 120_000);

  test("stops reading once every question is decided through the moment it reaches no further than", async () => {
    const context = await folder();
    const out = await runHandler(
      scribeRun,
      { source: "ledger.md", size: 200, command: READER, watch: "bounded.watch" },
      context,
    );
    expect(out).toMatchObject({ step: "settled", passages: 2, landed: 1 });
    expect(out.answers).toEqual([
      expect.objectContaining({ name: "first-payers", answer: "holds", rows: 1, horizon: "s1", settled: true }),
    ]);
    expect(out.text).toContain("settled through s1");
  }, 120_000);

  test("reads a landed passage again only for a predicate a new question reads, or for who learns it, answering as it goes", async () => {
    const context = await folder();
    const input = { source: "ledger.md", size: 200, command: READER };
    const told: string[] = [];
    const watching = { ...context, reportProgress: (line: string) => void told.push(line) };
    const first = await runHandler(scribeRun, { ...input, watch: "first.watch" }, watching);
    expect(first).toMatchObject({ step: "done", passages: 2, landed: 2 });
    expect(told).toEqual([
      "after canon/scribed/ledger-000.canon: ask payers: holds: p = ansel, x = 2 coppers to the ferryman, " +
        "m = s1 (so far: 1 passage(s) not yet read for it)",
      "after canon/scribed/ledger-001.canon: ask payers: holds: p = ansel, x = 2 coppers to the ferryman, " +
        "m = s1; p = wren, x = 5 silver to the miller, m = s2",
    ]);
    expect(first.watched).toEqual([expect.objectContaining({ predicate: "paid", read: 2, declared: true })]);
    expect(first.answers).toEqual([expect.objectContaining({ name: "payers", answer: "holds", rows: 2 })]);

    const pending = await runHandler(scribeRun, { source: "ledger.md", size: 200, watch: "second.watch" }, context);
    expect(pending).toMatchObject({ step: "write", passage: { index: 0, file: "canon/scribed/ledger-000.r1.canon" } });
    expect(pending.brief).toMatch(/^Read ledger\.md lines 1-4 again, for these predicates only/);
    expect(pending.brief).toContain("- loves: someone this person falls in love with");
    expect(pending.brief).not.toContain("- paid:");
    expect(pending.answers).toEqual([expect.objectContaining({ name: "unloved-payers", unread: 2 })]);
    const declared = await readFile(join(context.workspace, "canon/scribed/ledger.watch.canon"), "utf8");
    expect(declared).toContain("predicate loves many ; means someone this person falls in love with ; assume open");

    const second = await runHandler(scribeRun, { ...input, watch: "second.watch" }, context);
    expect(second.step).toBe("done");
    expect(second.landedNow.map((each) => [each.file, each.reread])).toEqual([
      ["canon/scribed/ledger-000.r1.canon", ["loves"]],
      ["canon/scribed/ledger-001.r1.canon", ["loves"]],
    ]);
    expect(second.watched.map((w) => [w.predicate, w.read])).toEqual([
      ["loves", 2],
      ["paid", 2],
    ]);
    expect(second.answers).toEqual([
      expect.objectContaining({ name: "unloved-payers", answer: "holds", rows: 1, assumedOpen: [] }),
    ]);
    expect(second.answers[0]?.text).toContain("p = ansel");

    const later = { ...context, now: fixedClock(timestamp("2026-11-28T01:00:00.000Z")) };
    const third = await runHandler(scribeRun, { ...input, watch: "third.watch" }, later);
    expect(third.landedNow.map((each) => [each.file, each.reread])).toEqual([
      ["canon/scribed/ledger-000.r2.canon", ["loves"]],
      ["canon/scribed/ledger-001.r2.canon", ["loves"]],
    ]);
    expect(third.watched).toContainEqual(expect.objectContaining({ predicate: "loves", read: 2, learned: true }));
    const whole = await readFile(join(later.workspace, "canon/scribed/ledger.watch.canon"), "utf8");
    expect(whole).not.toContain("assume open");
  }, 240_000);
});
