import type { MusaiRecord } from "@musai/records";

export interface Ordered {
  readonly id: string;
  readonly supersedes: readonly string[];
  /** In `toISOString`'s one form, so byte order is clock order. */
  readonly instant: string | null;
}

/** The instant a record carries of itself, never one another record asserts about it: a timed
 * run's start or an attestation's making. */
export function ownInstantOf(record: MusaiRecord): string | null {
  switch (record.kind) {
    case "run":
      return "observation" in record && "startedAt" in record.observation
        ? (record.observation.startedAt ?? null)
        : null;
    case "attestation":
      return record.at;
    default:
      return null;
  }
}

export function orderedOf<T extends { readonly id: string; readonly record: MusaiRecord }>(held: T): T & Ordered {
  const { supersedes } = held.record as { readonly supersedes?: readonly string[] };
  return { ...held, supersedes: supersedes ?? [], instant: ownInstantOf(held.record) };
}

/** Whether `a` goes before `b` where neither supersedes the other: a timed record before an untimed
 * one, the later instant first, then the lower id, compared as bytes the way a verifier does. */
function before(a: Ordered, b: Ordered): boolean {
  if (a.instant !== b.instant) {
    if (a.instant === null || b.instant === null) {
      return b.instant === null;
    }
    return a.instant > b.instant;
  }
  return a.id < b.id;
}

function best<T extends Ordered>(records: Iterable<T>): T | undefined {
  let found: T | undefined;
  for (const record of records) {
    if (found === undefined || before(record, found)) {
      found = record;
    }
  }
  return found;
}

/** The first `latestFirst` names, in one pass: the best record nothing among them supersedes. */
export function latestOf<T extends Ordered>(records: readonly T[]): T | undefined {
  const superseded = new Set(records.flatMap((record) => record.supersedes));
  // A cycle comes only from forged ids, since an id digests what its record supersedes.
  return best(records.filter((record) => !superseded.has(record.id))) ?? best(records);
}

/** Records of one recipe or subject, the latest first, by what they carry and never by landing:
 * a record superseding another among them goes before it, and the rest as `before` has it. */
export function latestFirst<T extends Ordered>(records: readonly T[]): T[] {
  const byId = new Map(records.map((record) => [record.id, record]));
  const superseders = new Map<string, number>();
  const edges = new Map<T, T[]>();
  for (const record of records) {
    const earlier = [...new Set(record.supersedes)].flatMap((id) => {
      const found = byId.get(id);
      return found === undefined || found === record ? [] : [found];
    });
    edges.set(record, earlier);
    for (const { id } of earlier) {
      superseders.set(id, (superseders.get(id) ?? 0) + 1);
    }
  }
  const ready = new Heap<T>(before);
  for (const record of records) {
    if (!superseders.has(record.id)) {
      ready.push(record);
    }
  }
  const ordered: T[] = [];
  const placed = new Set<T>();
  while (ordered.length < records.length) {
    const next = ready.pop() ?? best(records.filter((record) => !placed.has(record)))!;
    if (placed.has(next)) {
      continue;
    }
    placed.add(next);
    ordered.push(next);
    for (const earlier of edges.get(next)!) {
      const left = superseders.get(earlier.id)! - 1;
      superseders.set(earlier.id, left);
      if (left === 0 && !placed.has(earlier)) {
        ready.push(earlier);
      }
    }
  }
  return ordered;
}

class Heap<T> {
  readonly #items: T[] = [];
  readonly #first: (a: T, b: T) => boolean;

  constructor(first: (a: T, b: T) => boolean) {
    this.#first = first;
  }

  push(item: T): void {
    const items = this.#items;
    items.push(item);
    for (let at = items.length - 1; at > 0; ) {
      const parent = (at - 1) >> 1;
      if (!this.#first(items[at]!, items[parent]!)) {
        break;
      }
      [items[at], items[parent]] = [items[parent]!, items[at]!];
      at = parent;
    }
  }

  pop(): T | undefined {
    const items = this.#items;
    const top = items[0];
    const last = items.pop();
    if (items.length > 0 && last !== undefined) {
      items[0] = last;
      for (let at = 0; ; ) {
        const left = at * 2 + 1;
        const right = left + 1;
        let chosen = at;
        if (left < items.length && this.#first(items[left]!, items[chosen]!)) {
          chosen = left;
        }
        if (right < items.length && this.#first(items[right]!, items[chosen]!)) {
          chosen = right;
        }
        if (chosen === at) {
          break;
        }
        [items[at], items[chosen]] = [items[chosen]!, items[at]!];
        at = chosen;
      }
    }
    return top;
  }
}
