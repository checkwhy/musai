import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CLOCK_SUBJECT,
  type ComputedRunRecord,
  CURRENT_SCHEMA_VERSIONS,
  namedSubject,
  type PerformedRunRecord,
  type RecordId,
  RUNNER_VERSION,
  readEntryFor,
  recordId,
  timestamp,
} from "@musai/records";
import { initWorkspace, Store } from "@musai/store";
import { afterEach, expect, test } from "vitest";
import { IndexDb } from "../src/index-db.js";

const now = () => timestamp("2026-11-06T00:00:00.000Z");
const SRC = namedSubject("fixture", "subtree", { path: "src" }, "git-tree");
const DOCS = namedSubject("fixture", "subtree", { path: "docs" }, "git-tree");

let workspace: string | undefined;

afterEach(async () => {
  if (workspace !== undefined) {
    await rm(workspace, { recursive: true, force: true });
  }
  workspace = undefined;
});

function reading(subject: string, value: string) {
  return { kind: "reading", schemaVersion: CURRENT_SCHEMA_VERSIONS.reading, subject, value };
}

function reader(name: string, readings: readonly RecordId[]): ComputedRunRecord {
  return {
    kind: "run",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "evaluation",
    performer: { kind: "runner", version: RUNNER_VERSION },
    determinism: "deterministic",
    recipe: { command: ["evaluate", "fixture/rule", name], substrates: [] },
    observation: { output: "{}", reads: readings.map((id) => readEntryFor(id)), cost: {} },
  };
}

/** A performed run citing `readings`, started at `at`, which dates what it read. */
function timedReader(name: string, readings: readonly RecordId[], at: string): PerformedRunRecord {
  const started = timestamp(at);
  return {
    kind: "run",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "run",
    determinism: "nondeterministic",
    performer: { kind: "runner", version: RUNNER_VERSION },
    recipe: {
      command: ["read", name],
      workingDirectory: "/",
      environment: {},
      declared: [],
      substrates: [],
      isolation: "hygiene",
    },
    observation: {
      resolved: [],
      isolationHeld: "hygiene",
      binaries: [],
      bindings: [],
      output: "",
      outputLossy: false,
      exitCode: 0,
      scrubbed: [],
      startedAt: started,
      finishedAt: started,
      reads: readings.map((id) => readEntryFor(id)),
      cost: {},
    },
  };
}

async function opened() {
  workspace = await mkdtemp(join(tmpdir(), "musai-fold-readings-"));
  const { gitDir } = await initWorkspace(workspace, { now });
  const store = new Store({ ctx: { gitDir }, scope: "default", now });
  return { store, index: new IndexDb(join(workspace, "index.sqlite")) };
}

test("a reader of one subject goes behind when another value of that subject lands, and no other does", async () => {
  const { store, index } = await opened();
  using _index = index;
  const src = await store.put("reading", reading(SRC, "tree-a"));
  const docs = await store.put("reading", reading(DOCS, "tree-b"));
  const srcReader = await store.put("run", timedReader("src", [src], "2026-11-06T00:00:00.000Z"));
  const docsReader = await store.put("run", timedReader("docs", [docs], "2026-11-06T00:00:00.000Z"));
  await index.fold(store);
  expect(index.readMoved(srcReader, readEntryFor(src))).toBe(false);
  expect(index.reachOf(docs)).toEqual([]);

  const docsMoved = await store.put("reading", reading(DOCS, "tree-c"));
  const probe = await store.put("run", timedReader("probe", [docsMoved], "2026-11-06T00:00:01.000Z"));
  await index.fold(store);
  expect(index.latestReading(DOCS)?.id).toBe(docsMoved);
  expect(index.readMoved(docsReader, readEntryFor(docs))).toBe(true);
  expect(index.readMoved(srcReader, readEntryFor(src))).toBe(false);
  expect(index.reachOf(docs).map((read) => read.reader)).toEqual([docsReader]);
  expect(index.readMoved(probe, readEntryFor(docsMoved))).toBe(false);
  expect(index.reachOf(src)).toEqual([]);
});

test("a value read again after another is current though its record landed first", async () => {
  const { store, index } = await opened();
  using _index = index;
  const first = await store.put("reading", reading(DOCS, "tree-a"));
  await store.put("run", timedReader("first", [first], "2026-11-06T00:00:00.000Z"));
  const second = await store.put("reading", reading(DOCS, "tree-b"));
  await store.put("run", timedReader("second", [second], "2026-11-06T00:00:01.000Z"));
  const again = await store.put("run", timedReader("again", [first], "2026-11-06T00:00:02.000Z"));
  await index.fold(store);
  expect(index.latestReading(DOCS)?.id).toBe(first);
  expect(index.readMoved(again, readEntryFor(first))).toBe(false);
  expect(index.readersOf(first)).toHaveLength(2);
});

test("a later instant another evaluation read leaves an earlier evaluation's clock read current", async () => {
  const { store, index } = await opened();
  using _index = index;
  const clock = (instant: string) => reading(CLOCK_SUBJECT, instant);
  const t1 = await store.put("reading", clock("2026-11-06T00:00:00.000Z"));
  const first = await store.put("run", reader("first", [t1]));
  const t2 = await store.put("reading", clock("2026-11-07T00:00:00.000Z"));
  await store.put("run", reader("second", [t2]));
  await index.fold(store);
  expect(index.readMoved(first, readEntryFor(t1))).toBe(false);
  expect(index.reachOf(t1)).toEqual([]);
});

test("a receipt read earlier but landed later leaves the value read at the latest instant current", async () => {
  workspace = await mkdtemp(join(tmpdir(), "musai-fold-readings-"));
  const at = (instant: string) => () => timestamp(instant);
  const { gitDir } = await initWorkspace(workspace, { now: at("2026-11-01T00:00:00.000Z") });
  const storeAt = (instant: string) => new Store({ ctx: { gitDir }, scope: "default", now: at(instant) });
  const old = await storeAt("2026-11-02T00:00:00.000Z").put("reading", reading(DOCS, "tree-a"));
  const current = await storeAt("2026-11-05T00:00:00.000Z").put("reading", reading(DOCS, "tree-b"));
  await storeAt("2026-11-05T00:00:00.000Z").put("run", timedReader("current", [current], "2026-11-05T00:00:00.000Z"));
  await storeAt("2026-11-06T00:00:00.000Z").put("run", timedReader("imported", [old], "2026-11-03T00:00:00.000Z"));
  using index = new IndexDb(join(workspace, "index.sqlite"));
  await index.fold(storeAt("2026-11-06T00:00:00.000Z"));
  expect(index.latestReading(DOCS)?.id).toBe(current);
});

test("a run dated after the reader's now makes no reading it cites the latest", async () => {
  workspace = await mkdtemp(join(tmpdir(), "musai-fold-readings-"));
  const { gitDir } = await initWorkspace(workspace, { now });
  const store = new Store({ ctx: { gitDir }, scope: "default", now });
  const current = await store.put("reading", reading(DOCS, "tree-a"));
  await store.put("run", timedReader("current", [current], "2026-11-05T00:00:00.000Z"));
  const forged = await store.put("reading", reading(DOCS, "tree-b"));
  await store.put("run", timedReader("dated ahead", [forged], "2099-01-01T00:00:00.000Z"));
  using index = new IndexDb(join(workspace, "index.sqlite"), now);
  await index.fold(store);
  expect(index.latestReading(DOCS)?.id).toBe(current);
});

test("lists a reading no run cites as uncited, and a cited one not", async () => {
  const { store, index } = await opened();
  using _index = index;
  const cited = await store.put("reading", reading(SRC, "tree-a"));
  const uncited = await store.put("reading", reading(DOCS, "tree-b"));
  await store.put("run", reader("src", [cited]));
  await index.fold(store);
  expect(index.uncitedReadings()).toEqual([uncited]);
});

test("a producer's several commits and a receiver's one commit of the same readings read the same latest", async () => {
  const dated = reading(DOCS, "tree-dated");
  const undated = [reading(DOCS, "tree-a"), reading(DOCS, "tree-b")];
  const records = [
    ...undated.map((value) => ({ kind: "reading" as const, value })),
    { kind: "reading" as const, value: dated },
    {
      kind: "run" as const,
      value: timedReader("dated", [recordId(dated)], "2026-11-06T00:00:00.000Z"),
    },
  ];
  const latestOf = async (commits: readonly (typeof records)[]) => {
    const dir = await mkdtemp(join(tmpdir(), "musai-fold-readings-"));
    try {
      const { gitDir } = await initWorkspace(dir, { now });
      const store = new Store({ ctx: { gitDir }, scope: "default", now });
      for (const commit of commits) {
        await store.putMany(commit);
      }
      using index = new IndexDb(join(dir, "index.sqlite"));
      await index.fold(store);
      return index.latestReading(DOCS)?.id;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };
  const produced = await latestOf(records.map((record) => [record]));
  const received = await latestOf([[...records].reverse()]);

  expect(received).toBe(produced);
  expect(produced).toBe(recordId(dated));
});

test("readings no record dates go by id, whichever landed first", async () => {
  const readings = [reading(SRC, "tree-a"), reading(SRC, "tree-b"), reading(SRC, "tree-c")];
  const lowest = readings.map((value) => recordId(value)).sort()[0];
  for (const order of [readings, [...readings].reverse()]) {
    const dir = await mkdtemp(join(tmpdir(), "musai-fold-readings-"));
    try {
      const { gitDir } = await initWorkspace(dir, { now });
      const store = new Store({ ctx: { gitDir }, scope: "default", now });
      for (const value of order) {
        await store.put("reading", value);
      }
      using index = new IndexDb(join(dir, "index.sqlite"));
      await index.fold(store);
      expect(index.latestReading(SRC)?.id).toBe(lowest);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});
