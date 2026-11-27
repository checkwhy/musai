import type { PredicateKind } from "./inputs.ts";
import { isFact, latestByName, type Row, type Term, type ViewRow } from "./rows.ts";

/** A slot an entry names, with its value where it names one, and who acts on it if anyone does. */
export interface Entry {
  readonly knower: string | null;
  readonly subject: string;
  readonly predicate: string;
  readonly value: string | null;
}

/** What a scene says a character acts on, with the value they act on where the scene names one. */
type Reliance = Entry & { readonly knower: string };

const ENTRY = /^(?:([^:/=]+):)?([^/=]+)\/([^=]+)(?:=([\s\S]*))?$/;

export function entryOf(entry: string): Entry | null {
  const match = ENTRY.exec(entry);
  if (match === null) {
    return null;
  }
  return {
    knower: match[1] ?? null,
    subject: match[2] as string,
    predicate: match[3] as string,
    value: match[4] ?? null,
  };
}

export function relianceOf(entry: string): Reliance | null {
  const parsed = entryOf(entry);
  return parsed === null || parsed.knower === null ? null : (parsed as Reliance);
}

export function reliancesOf(scene: ViewRow): Reliance[] {
  return (JSON.parse(scene.relies ?? "[]") as string[]).flatMap((entry) => relianceOf(entry) ?? []);
}

export function slotKey(subject: string, predicate: string): string {
  return subject + "/" + predicate;
}

export function splitSlot(slot: string): [string, string] {
  const slash = slot.indexOf("/");
  return [slot.slice(0, slash), slot.slice(slash + 1)];
}

export function contractTerms(scene: Row): Record<Term, string[]>;

export function contractTerms(scene: Row, stated: true): Partial<Record<Term, string[]>>;

export function contractTerms(scene: Row, stated = false): Partial<Record<Term, string[]>> {
  const terms = JSON.parse(scene.terms ?? "{}") as Partial<Record<Term, string[]>>;
  return stated ? terms : { before: terms.before ?? [], after: terms.after ?? [], keeps: terms.keeps ?? [] };
}

export function hasContract(scene: Row): boolean {
  return scene.terms !== null;
}

/** Spelling alone: case, spaces, hyphens and underscores never tell two names apart. */
export function spelling(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** How many letters one name needs changed, added or dropped to read as the other. */
export function typos(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(
        Math.min(
          (row[j] as number) + 1,
          (next[j - 1] as number) + 1,
          (row[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    }
    row = next;
  }
  return row[b.length] as number;
}

export function kindsOf(rows: readonly Row[]): Map<string, PredicateKind> {
  return new Map(
    [...latestByName(rows, "predicate")].map(([predicate, row]) => [predicate, row.value as PredicateKind]),
  );
}

export function vocabularyOf(rows: readonly Row[]): {
  readonly subjects: readonly string[];
  readonly predicates: readonly { readonly name: string; readonly kind: PredicateKind; readonly means?: string }[];
} {
  const facts = rows.filter(isFact);
  const kinds = kindsOf(rows);
  const means = new Map(
    [...latestByName(rows, "predicate")].flatMap(([predicate, row]) =>
      row.note === null ? [] : [[predicate, row.note] as const],
    ),
  );
  const predicates = [...new Set([...facts.map((row) => row.predicate as string), ...kinds.keys()])].sort();
  return {
    subjects: [...new Set(facts.map((row) => row.subject as string))].sort(),
    predicates: predicates.map((predicate) => ({
      name: predicate,
      kind: kinds.get(predicate) ?? "changes",
      ...(means.has(predicate) ? { means: means.get(predicate) as string } : {}),
    })),
  };
}

/** A name spelled like one the world already uses, but not as it does, is a second name for it. */
export function heldSpelling(name: string, used: readonly string[]): string | undefined {
  return used.find((other) => other !== name && spelling(other) === spelling(name));
}
