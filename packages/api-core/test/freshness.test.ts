import {
  CLOCK_SUBJECT,
  CURRENT_SCHEMA_VERSIONS,
  namedSubject,
  type PerformedRunRecord,
  type ReadingRecord,
  type RecordId,
  readEntryFor,
  recordId,
  TREE_SUBJECT,
  timestamp,
} from "@musai/records";
import { describe, expect, test } from "vitest";
import {
  citedReadings,
  type Defence,
  defendMoves,
  expiryOf,
  type HeldReading,
  readingMoves,
  readsClock,
  withClockRead,
} from "../src/claims/freshness.js";

const NOW = timestamp("2026-11-06T12:00:00.000Z");
const SRC = namedSubject("fixture", "subtree", { path: "src" }, "git-tree");
const DOCS = namedSubject("fixture", "subtree", { path: "docs" }, "git-tree");

function reading(subject: string, value: unknown, validUntil?: string): HeldReading {
  const record = { subject, value };
  return {
    id: recordId(record),
    ...record,
    ...(validUntil === undefined ? {} : { validUntil: timestamp(validUntil) }),
  };
}

describe("readingMoves", () => {
  test("a reading moves only where the latest of its subject holds another value", () => {
    const src = reading(SRC, "tree-a");
    const docs = reading(DOCS, "tree-b");
    const docsNow = reading(DOCS, "tree-c");
    const latest = new Map<string, HeldReading>([
      [SRC, src],
      [DOCS, docsNow],
    ]);
    const moves = readingMoves([src, docs], (subject) => latest.get(subject)!, NOW);
    expect(moves).toEqual([{ cause: "moved", cited: docs, latest: docsNow }]);
  });

  test("equal values under different key orders agree, since comparison is over canonical bytes", () => {
    const cited = reading(SRC, { a: 1, b: "x" });
    const again = { ...cited, value: { b: "x", a: 1 } };
    expect(readingMoves([cited], () => again, NOW)).toEqual([]);
  });

  test("a reading whose window closed before now is expired, whatever reads now", () => {
    const cited = reading(SRC, "v1", "2026-11-06T11:59:59.000Z");
    expect(readingMoves([cited], () => cited, NOW)).toEqual([{ cause: "expired", cited, latest: null }]);
    const open = reading(SRC, "v1", "2026-11-06T12:00:00.000Z");
    expect(readingMoves([open], () => open, NOW)).toEqual([]);
  });

  test("the clock is never compared, since every evaluation reads a later instant", () => {
    const clock: HeldReading = { subject: CLOCK_SUBJECT, value: "2026-01-01T00:00:00.000Z" };
    expect(readingMoves([clock], () => clock, NOW)).toEqual([]);
  });

  test("the same readings and the same now give the same moves on any machine", () => {
    const cited = [reading(SRC, "a"), reading(DOCS, "b", "2026-11-07T00:00:00.000Z")];
    const latest = (subject: string) => (subject === SRC ? reading(SRC, "z") : reading(DOCS, "b"));
    expect(readingMoves(cited, latest, NOW)).toEqual(readingMoves([...cited], latest, NOW));
  });
});

describe("the clock reading", () => {
  test("is read only by an evaluation whose readings carry a window", () => {
    expect(readsClock([reading(SRC, "a")])).toBe(false);
    expect(readsClock([reading(SRC, "a"), reading(DOCS, "b", "2026-12-01T00:00:00.000Z")])).toBe(true);
  });

  test("holds the injected instant under the kernel's clock subject, and joins the read-set in key order", () => {
    const handed = [readEntryFor(recordId({ a: 1 })), readEntryFor(recordId({ b: 2 }))].sort((x, y) =>
      x.key < y.key ? -1 : 1,
    );
    const { reading, reads } = withClockRead(handed, NOW);
    expect(reading).toMatchObject({ kind: "reading", subject: CLOCK_SUBJECT, value: NOW });
    expect(reads.map((read) => read.key)).toEqual([...handed.map((read) => read.key), recordId(reading)].sort());
  });
});

describe("defendMoves", () => {
  const docs = reading(DOCS, "tree-b");
  const docsNow = reading(DOCS, "tree-c");
  const docsLater = reading(DOCS, "tree-d");
  const moved = { cause: "moved" as const, cited: docs, latest: docsNow };
  const defender = recordId({ claim: "docs-only" }) as RecordId;
  const exact = { moves: [{ from: docs.id!, to: docsNow.id! }] };

  test("a holding defence of the exact move, cited reading to the one named later, leaves nothing standing", () => {
    const defence: Defence = { claim: defender, covers: exact, holds: true };
    expect(defendMoves([moved], [defence])).toEqual({
      standing: [],
      defendedBy: [defender],
      covered: [{ move: moved, by: [defender] }],
    });
  });

  test("a second move of the same subject stands, though the first was defended", () => {
    const defence: Defence = { claim: defender, covers: exact, holds: true };
    const again = { cause: "moved" as const, cited: docs, latest: docsLater };
    expect(defendMoves([again], [defence])).toEqual({ standing: [again], defendedBy: [], covered: [] });
  });

  test("a move of the whole tree is named by its two tree values", () => {
    const tree = (value: string): HeldReading => ({ subject: TREE_SUBJECT, value });
    const move = { cause: "moved" as const, cited: tree("a".repeat(40)), latest: tree("b".repeat(40)) };
    const defence: Defence = {
      claim: defender,
      covers: { moves: [{ from: "a".repeat(40), to: "b".repeat(40) }] },
      holds: true,
    };
    expect(defendMoves([move], [defence]).standing).toEqual([]);
    expect(
      defendMoves([move], [{ ...defence, covers: { moves: [{ from: "b".repeat(40), to: "a".repeat(40) }] } }]).standing,
    ).toEqual([move]);
  });

  test("a defence that does not hold defends nothing", () => {
    const defence: Defence = { claim: defender, covers: exact, holds: false };
    expect(defendMoves([moved], [defence])).toEqual({ standing: [moved], defendedBy: [], covered: [] });
  });

  test("an expired reading is never defended", () => {
    const expired = { cause: "expired" as const, cited: docs, latest: null };
    const defence: Defence = { claim: defender, covers: exact, holds: true };
    expect(defendMoves([expired], [defence]).standing).toEqual([expired]);
  });
});

describe("a reading's expiry is its citing run's", () => {
  const PYPI = namedSubject("musai.core", "pypi", { index: "https://pypi.org", name: "requests" }, "release");
  const LOCAL_PYPI = namedSubject("musai.core", "pypi", { index: "file://pypi", name: "requests" }, "release");

  test("runs a day from the citing run's start for a template that reaches the network, and never for the tree", () => {
    expect(expiryOf(PYPI, timestamp("2026-11-06T12:00:00.000Z"))).toBe("2026-11-07T12:00:00.000Z");
    expect(expiryOf(SRC, timestamp("2026-11-06T12:00:00.000Z"))).toBeUndefined();
    expect(expiryOf(LOCAL_PYPI, timestamp("2026-11-06T12:00:00.000Z"))).toBeUndefined();
    expect(expiryOf(PYPI, undefined)).toBeUndefined();
  });

  test("gives one reading cited by two runs the expiry each run's start sets", () => {
    const record: ReadingRecord = {
      kind: "reading",
      schemaVersion: CURRENT_SCHEMA_VERSIONS.reading,
      subject: PYPI,
      value: "2.32.3",
    };
    const id = recordId(record);
    const index = { readingById: (wanted: RecordId) => (wanted === id ? { id, record } : undefined) };
    const runAt = (startedAt: string) =>
      ({
        observation: { startedAt: timestamp(startedAt), reads: [readEntryFor(id)] },
      }) as unknown as PerformedRunRecord;
    expect(citedReadings(index, runAt("2026-11-06T12:00:00.000Z"))[0]?.validUntil).toBe("2026-11-07T12:00:00.000Z");
    expect(citedReadings(index, runAt("2026-11-08T00:00:00.000Z"))[0]?.validUntil).toBe("2026-11-09T00:00:00.000Z");
  });
});
