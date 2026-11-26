import type { IndexDb } from "@musai/fold";
import {
  CLOCK_SUBJECT,
  type Coverage,
  CURRENT_SCHEMA_VERSIONS,
  canonicalBytes,
  type PerformedRunRecord,
  type ReadEntry,
  type ReadingRecord,
  type RecordId,
  readEntryFor,
  recordId,
  type Timestamp,
  timestamp,
} from "@musai/records";
import { readingLifetimeMs } from "@musai/run";

/** Why a cited reading no longer backs what read it; a move is stale unless a defence covers it. */
export type MoveCause = "moved" | "expired";

/** A reading as the kernel compares it: a record's, or one measured now and not yet minted. It
 * expires where the run citing it started a template's lifetime ago. */
export interface HeldReading {
  readonly id?: RecordId;
  readonly subject: string;
  readonly value: unknown;
  readonly validUntil?: Timestamp;
}

export type ReadingMove =
  | { readonly cause: "moved"; readonly cited: HeldReading; readonly latest: HeldReading }
  | { readonly cause: "expired"; readonly cited: HeldReading; readonly latest: null };

export function heldReading(id: RecordId, record: ReadingRecord): HeldReading {
  return { id, subject: record.subject, value: record.value };
}

/** When a reading stops backing a run that started at `startedAt`, if its template ends it. */
export function expiryOf(subject: string, startedAt: Timestamp | undefined): Timestamp | undefined {
  const lifetime = readingLifetimeMs(subject);
  return lifetime === undefined || startedAt === undefined
    ? undefined
    : timestamp(new Date(Date.parse(startedAt) + lifetime).toISOString());
}

/** Freshness is equality of the canonical value; a tolerance is a judge's. */
function readingsAgree(cited: HeldReading, latest: HeldReading): boolean {
  return Buffer.from(canonicalBytes(cited.value)).equals(canonicalBytes(latest.value));
}

/** Each cited reading that moved or expired as of `now`; the clock is compared by no reading, since
 * every evaluation reads a later instant. */
export function readingMoves(
  cited: readonly HeldReading[],
  latestOf: (subject: string) => HeldReading,
  now: Timestamp,
): ReadingMove[] {
  const moves: ReadingMove[] = [];
  for (const reading of cited) {
    if (reading.subject === CLOCK_SUBJECT) {
      continue;
    }
    if (reading.validUntil !== undefined && Date.parse(reading.validUntil) < Date.parse(now)) {
      moves.push({ cause: "expired", cited: reading, latest: null });
      continue;
    }
    const latest = latestOf(reading.subject);
    if (!readingsAgree(reading, latest)) {
      moves.push({ cause: "moved", cited: reading, latest });
    }
  }
  return moves;
}

/** Whether an evaluation's verdict rests on the clock, so it alone lists a clock reading. */
export function readsClock(cited: readonly HeldReading[]): boolean {
  return cited.some((reading) => reading.validUntil !== undefined);
}

/** The clock reading an evaluation takes from its injected clock, and its read-set with it in
 * key order; only a verdict for which `readsClock` holds reads one. */
export function withClockRead(
  handed: readonly ReadEntry[],
  now: Timestamp,
): { readonly reading: ReadingRecord; readonly reads: ReadEntry[] } {
  const reading: ReadingRecord = {
    kind: "reading",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.reading,
    subject: CLOCK_SUBJECT,
    value: now,
  };
  const reads = [...handed, readEntryFor(recordId(reading))];
  return { reading, reads: reads.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)) };
}

/** How a defence names a reading: a minted one by its id, the whole tree by its value. */
function namedAs(reading: HeldReading): unknown {
  return reading.id ?? reading.value;
}

/** A defence covers exactly the move it names, from the reading cited to the one named later. */
function covers(coverage: Coverage, move: ReadingMove): boolean {
  const latest = move.latest;
  return (
    latest !== null && coverage.moves.some(({ from, to }) => namedAs(move.cited) === from && namedAs(latest) === to)
  );
}

/** An invariance claim defending one receipt, with whether its own status holds now. */
export interface Defence {
  readonly claim: RecordId;
  readonly covers: Coverage;
  readonly holds: boolean;
}

interface DefendedMoves {
  /** Moves no holding defence covers: any one leaves the receipt stale. */
  readonly standing: readonly ReadingMove[];
  /** The holding defences that covered a move, each named once, in id order. */
  readonly defendedBy: readonly RecordId[];
  /** Each covered move with the holding defences covering it, in id order. */
  readonly covered: readonly { readonly move: ReadingMove; readonly by: readonly RecordId[] }[];
}

/** An expired reading is never defended: a defence argues sameness, and time is not the same. */
export function defendMoves(moves: readonly ReadingMove[], defences: readonly Defence[]): DefendedMoves {
  const holding = defences.filter((defence) => defence.holds);
  const standing: ReadingMove[] = [];
  const covered: { readonly move: ReadingMove; readonly by: readonly RecordId[] }[] = [];
  for (const move of moves) {
    const covering = move.cause === "moved" ? holding.filter((defence) => covers(defence.covers, move)) : [];
    if (covering.length === 0) {
      standing.push(move);
    } else {
      covered.push({ move, by: covering.map(({ claim }) => claim).sort() });
    }
  }
  const defendedBy = [...new Set(covered.flatMap(({ by }) => by))].sort();
  return { standing, defendedBy, covered };
}

/** The readings a run's read-set cites, as the fold holds them, each expiring from its start. */
export function citedReadings(index: Pick<IndexDb, "readingById">, run: PerformedRunRecord): HeldReading[] {
  return run.observation.reads.flatMap((read) => {
    const reading = index.readingById(read.key as RecordId);
    if (reading === undefined) {
      return [];
    }
    const validUntil = expiryOf(reading.record.subject, run.observation.startedAt);
    return [{ ...heldReading(reading.id, reading.record), ...(validUntil === undefined ? {} : { validUntil }) }];
  });
}

/** Each reading a run cites that moved from the fold's latest of its subject or expired. */
export function citedReadingMoves(
  index: Pick<IndexDb, "readingById" | "latestReading">,
  run: PerformedRunRecord,
  now: Timestamp,
): ReadingMove[] {
  // A cited reading is folded, so its subject always has a latest reading.
  const latestOf = (subject: string) => {
    const latest = index.latestReading(subject)!;
    return heldReading(latest.id, latest.record);
  };
  return readingMoves(citedReadings(index, run), latestOf, now);
}
