import { type Declared, type Statement, written } from "./canon.ts";
import { located } from "./declare.ts";
import type { ViewRow } from "./rows.ts";
import type { Found, FoundRow } from "./stave.ts";
import { spelling, typos } from "./vocabulary.ts";

/** Names shorter than this differ by a letter too often to read as one name misspelt. */
const SHORTEST = 4;

/** Letters two spellings of one name may differ by, by the shorter name's length. */
function allowed(length: number): number {
  return length >= 8 ? 2 : 1;
}

/** The names a statement says something about or credits with knowing; an event is never one. */
function namesOf(statement: Statement): readonly string[] {
  switch (statement.kind) {
    case "fact":
    case "cause":
    case "setup":
      return [statement.subject];
    case "learn":
      return [statement.knower, statement.subject];
    default:
      return [];
  }
}

/** How many rows name each name, as the world holds it with the files built landed. */
function heldNames(view: readonly ViewRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of view.filter((each) => each.kind !== "same")) {
    for (const name of [row.subject, row.knower]) {
      if (name !== null && name !== undefined) {
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
  }
  return counts;
}

/** Pairs of names a letter or two apart, one written in the files built, asked of the author:
 * the rarer may be the other misspelt, and a `same` line would join them. */
export function namesThatMayBeOne(view: readonly ViewRow[], declared: readonly Declared[]): Found {
  const counts = heldNames(view);
  const joined = new Set(
    view.filter((row) => row.kind === "same" && row.subject !== null).map((row) => spelling(row.subject as string)),
  );
  const firstAt = new Map<string, Declared>();
  for (const at of declared) {
    for (const name of namesOf(at.statement)) {
      if (!firstAt.has(name)) {
        firstAt.set(name, at);
      }
    }
  }
  const events = new Set(view.filter((row) => row.predicate === "happens").map((row) => row.subject));
  const names = [...counts.keys()].filter(
    (name) => spelling(name).length >= SHORTEST && !joined.has(spelling(name)) && !events.has(name),
  );
  const rows: FoundRow[] = [];
  for (const [index, a] of names.entries()) {
    for (const b of names.slice(index + 1)) {
      const [x, y] = [spelling(a), spelling(b)];
      if (x === y || Math.abs(x.length - y.length) > allowed(Math.min(x.length, y.length))) {
        continue;
      }
      if (!firstAt.has(a) && !firstAt.has(b)) {
        continue;
      }
      if (typos(x, y) > allowed(Math.min(x.length, y.length))) {
        continue;
      }
      const [rare, common] = (counts.get(a) ?? 0) <= (counts.get(b) ?? 0) ? [a, b] : [b, a];
      const rareAt = firstAt.get(rare);
      const commonAt = firstAt.get(common);
      rows.push({
        at: rareAt === undefined ? null : located(rareAt),
        code: "may-be-one",
        says:
          JSON.stringify(rare) +
          " (" +
          counts.get(rare) +
          " line(s)) may be " +
          JSON.stringify(common) +
          " (" +
          counts.get(common) +
          " line(s)) misspelt; if they are one, write: same " +
          written(rare) +
          " = " +
          written(common),
        restsOn: commonAt === undefined ? [] : [located(commonAt)],
      });
    }
  }
  return {
    lines: rows.map((row) => (row.at === null ? "" : row.at + ": ") + "[" + row.code + "] " + row.says),
    rows,
  };
}
