import { packs, worldDomain } from "@musai/packs";
import { type EvalFinding, type Finding, type Place, plain, type Ref, Session, type Value } from "@musai/stave";
import { fileLines, type Lines, recordLines } from "./asking.ts";
import type { Compilation } from "./declare.ts";
import { type Printed, printWorld } from "./printed.ts";
import { appendTo, byText, type Holding, type Row, type ViewRow } from "./rows.ts";
import { kindsOf } from "./vocabulary.ts";
import { sum } from "./words.ts";
import { factGroups, holdingOf, holdingsAt, slotOf, Timeline } from "./worlds.ts";

/** A vocabulary a module brings to the build, and the views listed from it under a title. */
export interface Brought {
  readonly file: string;
  readonly text: string;
  readonly views: readonly { readonly view: string; readonly title: string }[];
}

/** A finding as data: the line it is at (`file:line`, or null), its code, its words and the
 * other lines it rests on, so a reader never parses the line printed for a person. */
export interface FoundRow {
  readonly at: string | null;
  readonly code: string;
  readonly says: string;
  readonly restsOn: readonly string[];
  /** Its parameters, then its columns, in the order its declaration names them. */
  readonly values?: readonly string[];
}

/** A check's findings, each printed for a person and given as data. */
export interface Found {
  readonly lines: readonly string[];
  readonly rows: readonly FoundRow[];
}

export interface StaveChecks {
  /** Each group's findings, by the group its findings name. */
  readonly checks: ReadonlyMap<string, Found>;
  readonly disputes: Found;
  /** Each brought view's rows, under its title. */
  readonly views: ReadonlyMap<string, Found>;
  readonly types: readonly string[];
  readonly data: {
    readonly findings: readonly EvalFinding[];
    readonly types: readonly Finding[];
  };
}

/** The world's own files read in Stave against the world pack and the vocabularies brought, beside
 * the records the other files declared, so a break across files shows when one file is named. */
export function sourceSession(
  compilation: Compilation,
  files: readonly { path: string; text: string }[],
  brought: readonly Brought[],
  view: readonly ViewRow[],
  places: ReadonlyMap<string, string>,
): { session: Session; lines: Lines } {
  const mine = new Set(compilation.files);
  const inline = new Set(
    compilation.declared.filter((d) => /^@\S+\s+\S/.test(d.words)).map((d) => d.path + ":" + d.line),
  );
  const under = new Map(
    compilation.declared.flatMap((d) => (d.under === undefined ? [] : [[d.path + ":" + d.line, d.under] as const])),
  );
  const read = files.filter((f) => mine.has(f.path)).map((f) => ({ f, ...staveText(f, inline, under) }));
  const documents = read.map(({ f, text }) => ({ file: f.path, text }));
  const origins = new Map(read.map(({ f, origin }) => [f.path, origin]));
  const rest = view.filter((row) => row.declared === null || !mine.has(row.declared));
  const sourced = fileLines(files);
  const own: Lines = {
    over: "sources",
    at: (p) => sourced.at({ ...p, line: origins.get(p.file)?.[p.line - 1] ?? p.line }),
  };
  let lines = own;
  if (rest.length > 0) {
    const printed = printWorld(compilation.world, rest);
    // What the world already holds was written before the files named, as written order reads it.
    documents.unshift({ file: ELSEWHERE, text: printed.text });
    const records = recordLines(printed, places);
    lines = { over: "sources", at: (p) => (p.file === ELSEWHERE ? records.at(p) : own.at(p)) };
  }
  const canon = { t: "ctx", kind: "canon", args: [compilation.world] } as const;
  const session = new Session([packs.kernel, packs.world, ...brought], documents, {
    ...worldDomain,
    home: () => canon,
  });
  return { session, lines };
}

/** A file as Stave reads it, with each source line it came from: a one-line `@moment fact`, and a
 * fact written unindented below `@moment`, each read inside the block of that moment. */
function staveText(
  f: { path: string; text: string },
  inline: ReadonlySet<string>,
  under: ReadonlyMap<string, string>,
): { text: string; origin: number[] } {
  const out: string[] = [];
  const origin: number[] = [];
  // The moment whose block the last line Stave reads stands in, if any.
  let open: string | undefined;
  const emit = (line: string, from: number): void => {
    out.push(line);
    origin.push(from);
  };
  f.text.split("\n").forEach((line, i) => {
    const here = f.path + ":" + (i + 1);
    const split = inline.has(here) ? /^(\s*)(@\S+)\s+(\S.*)$/.exec(line) : null;
    const moment = under.get(here);
    if (split !== null) {
      emit(split[1] + split[2], i + 1);
      emit(split[1] + "  " + split[3], i + 1);
      open = undefined;
    } else if (moment !== undefined) {
      if (open !== moment) {
        emit("@" + moment, i + 1);
        open = moment;
      }
      emit("  " + line, i + 1);
    } else {
      emit(line, i + 1);
      const words = line.replace(/(^|\s)#.*$/, "");
      if (/^\S/.test(words)) {
        open = /^@(\S+)\s*$/.exec(words)?.[1];
      }
    }
  });
  return { text: out.join("\n"), origin };
}

/** The document holding what the files a build does not name declared. */
const ELSEWHERE = "declared.canon";

/** The world's files read in Stave against the world pack and the vocabularies brought to it: its
 * findings by group, the views listed, and its type findings. */
export function staveChecks(
  compilation: Compilation,
  files: readonly { path: string; text: string }[],
  brought: readonly Brought[],
  view: readonly ViewRow[],
  places: ReadonlyMap<string, string>,
  groups?: ReadonlySet<string>,
): StaveChecks {
  const { session, lines } = sourceSession(compilation, files, brought, view, places);
  // The files and the records they did not name state the view whole, so its readers read them.
  if (!sessions.has(view)) {
    sessions.set(view, session);
  }
  const at = (r: Place): string => lines.at(r).at;
  const placed = (f: { file: string; line: number; text: string }): string =>
    (f.line === 0 ? "" : at(f) + ": ") + f.text;
  type Cited = { file: string; line: number; text: string; rests: readonly Place[]; values: readonly Value[] };
  const rowOf = (f: Cited, code: string): FoundRow => ({
    at: f.line === 0 ? null : at(f),
    code,
    says: f.text,
    restsOn: [...new Set(f.rests.map(at))].filter((r) => r !== at(f)),
    values: f.values.map(plain),
  });
  const cited = (f: Cited, row: FoundRow): string =>
    placed(f) + (row.restsOn.length === 0 ? "" : "\n    rests on " + row.restsOn.join(", "));
  const foundOf = (items: readonly { f: Cited; code: string }[]): Found => {
    const rows = items.map(({ f, code }) => rowOf(f, code));
    return { lines: items.map(({ f }, i) => cited(f, rows[i] as FoundRow)), rows };
  };
  // A finding is placed at a line of the files named where one takes part, for the writer of them.
  const found = session.findings(groups === undefined ? {} : { groups }).map((f) => {
    const named = f.file === ELSEWHERE ? f.rests.find((r) => r.file !== ELSEWHERE) : undefined;
    return named === undefined ? f : { ...f, file: named.file, line: named.line };
  });
  const grouped = new Map<string, { f: Cited; code: string }[]>();
  for (const f of found) {
    if (f.group !== undefined) {
      appendTo(grouped, f.group, { f, code: f.name });
    }
  }
  const checks = new Map([...grouped].map(([group, items]) => [group, foundOf(items)]));
  const viewLines = (name: string): Found =>
    foundOf(session.view(name, []).map((f) => ({ f: { ...f, values: f.row }, code: name })));
  // The records were checked as their own files were built, and print with no vocabulary version.
  const types = session.types.filter((t) => t.file !== ELSEWHERE);
  // A build asked for some checks alone lists no view, which none of them reads.
  const listing = groups === undefined;
  return {
    checks,
    disputes: listing ? viewLines("dispute") : { lines: [], rows: [] },
    views: new Map(listing ? brought.flatMap((b) => b.views).map((v) => [v.title, viewLines(v.view)]) : []),
    types: types.map((t) => placed({ file: t.file, line: t.line, text: "[" + t.code + "] " + t.text })),
    data: { findings: found, types },
  };
}

/** A world's records read in Stave: its view written as canon, and where each line came from. */
export function readRecords(view: readonly ViewRow[], world: string): { session: Session; printed: Printed } {
  const printed = printWorld(world, view);
  const canon = { t: "ctx", kind: "canon", args: [world] } as const;
  const session = new Session([packs.kernel, packs.world], [{ file: RECORDS, text: printed.text }], {
    ...worldDomain,
    home: () => canon,
  });
  return { session, printed };
}

const RECORDS = "records.canon";

export interface Hole {
  readonly kind: "unknown" | "otherwise" | "teller" | "unsourced" | "foreknown" | "nothing";
  readonly knower: string;
  readonly subject: string;
  readonly predicate: string;
  readonly at: string;
  readonly scene: string | null;
  readonly order: string | null;
  readonly teller: string | null;
  readonly acts: string | null;
  readonly believes: readonly (string | null)[];
  readonly learns: readonly string[];
}

const sessions = new WeakMap<readonly ViewRow[], Session>();

/** A view's records read once in Stave, under the world name its printed text gives it. */
function recordsSession(view: readonly ViewRow[], world: string): Session {
  const known = sessions.get(view);
  if (known !== undefined) {
    return known;
  }
  const { session } = readRecords(view, world);
  sessions.set(view, session);
  return session;
}

/** What holds of a slot at a moment, and what a party believes holds there, as the world pack
 * reads a view's records. */
export function heldOf(view: readonly ViewRow[]): {
  holds: (s: string, p: string, at: string) => string[];
  believed: (k: string, s: string, p: string, at: string) => string[];
} {
  const session = recordsSession(view, RECORDS_WORLD);
  const once = new Set(view.filter((row) => row.kind === "predicate" && row.value === "once").map((row) => row.name));
  // A flag that holds reads as true in the pack, and its records spell it `yes`.
  const shown = (p: string, value: Value): string => (once.has(p) && value === "true" ? "yes" : plain(value));
  const values = (query: string, p: string, args: string[]): string[] =>
    [...new Set(session.view(query, args).map((row) => shown(p, row.row[0] as Value)))].sort();
  return {
    holds: (s, p, at) => values("holding", p, [s, p, at]),
    believed: (k, s, p, at) => values("believed", p, [k, s, p, at]),
  };
}

const RECORDS_WORLD = "records";

const HOLE_KINDS: Readonly<Record<string, Hole["kind"]>> = {
  "relies-unknowing": "unknown",
  "relies-empty": "otherwise",
  "relies-otherwise": "otherwise",
  "teller-unknowing": "teller",
  "teller-unknowing-then": "teller",
  unsourced: "unsourced",
  "unsourced-then": "unsourced",
  "learns-nothing": "nothing",
  foreknown: "foreknown",
};

const HOLE_RANK: readonly Hole["kind"][] = ["unknown", "otherwise", "teller", "unsourced", "nothing", "foreknown"];

/** The knowledge holes the world pack finds in a world's records, one per slot a knower holds. */
export function holesOf(view: readonly ViewRow[], world: string): Hole[] {
  const session = recordsSession(view, world);
  const learnt = (k: string, s: string, p: string): string[] =>
    session.view("learnt", [k, s, p]).map((row) => plain(row.row[0] as Value));
  const holes = new Map<string, Hole>();
  for (const f of session.findings()) {
    const kind = HOLE_KINDS[f.name];
    if (kind === undefined) {
      continue;
    }
    const v = f.values;
    let hole: Hole;
    if (kind === "unknown" || kind === "otherwise") {
      const sc = plain(v[0] as Value);
      const ref = v[1] as Ref;
      const knower = plain(ref.k as Value);
      const [subject, predicate] = [plain(ref.s), ref.p];
      const scene = view.find((row) => row.kind === "scene" && row.name === sc);
      hole = {
        kind,
        knower,
        subject,
        predicate,
        at: scene?.at ?? "",
        scene: sc,
        order: scene?.told ?? null,
        teller: null,
        acts: ref.v === undefined ? null : plain(ref.v),
        believes: f.name === "relies-otherwise" ? [plain(v[2] as Value)] : [],
        learns: learnt(knower, subject, predicate),
      };
    } else {
      const [k, s, p] = v.map((x) => plain(x as Value)) as [string, string, string];
      const tail = v.slice(3).map((x) => plain(x as Value));
      hole = {
        kind,
        knower: k,
        subject: s,
        predicate: p,
        at: kind === "foreknown" ? (tail[1] as string) : (tail[0] as string),
        scene: null,
        order: null,
        teller: kind === "teller" || kind === "unsourced" ? (tail[1] as string) : null,
        acts: kind === "foreknown" ? (tail[0] as string) : null,
        believes: [],
        learns: kind === "foreknown" ? [tail[2] as string] : tail.length > 2 ? [tail[2] as string] : [],
      };
    }
    const key = [hole.kind, hole.knower, hole.subject, hole.predicate, hole.at, hole.scene].join("\u0000");
    const before = holes.get(key);
    holes.set(key, before === undefined ? hole : { ...before, believes: [...before.believes, ...hole.believes] });
  }
  const order = (h: Hole): string => (h.order ?? "") + "\u0000" + (h.scene ?? "");
  return [...holes.values()].sort(
    (a, b) =>
      HOLE_RANK.indexOf(a.kind) - HOLE_RANK.indexOf(b.kind) || (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0),
  );
}

/** A slot's holding: the values the pack reads, over the statements the fold keeps. */
export function readHolding(
  found: Holding | null,
  subject: string,
  predicate: string,
  kind: Holding["kind"],
  values: readonly string[],
  at: string,
): Holding | null {
  // A contested slot, an exact sum or a flag keeps the fold's spelling where the pack agrees.
  if (found !== null && (found.contested || sameReading(found.values, values))) {
    return found;
  }
  if (values.length === 0) {
    return null;
  }
  return found === null
    ? { subject, predicate, kind, values, from: at, contested: false, stated: [] }
    : { ...found, values };
}

function sameReading(folded: readonly (string | null)[], read: readonly string[]): boolean {
  const spelt = (value: string | null): string =>
    value === null ? "true" : NUMERAL.test(value) ? String(Number(value)) : value;
  const mine = new Set(folded.map(spelt));
  return mine.size === read.length && read.every((value) => mine.has(spelt(value)));
}

const NUMERAL = /^-?[0-9]+(\.[0-9]+)?$/;

/** Each sum as the range it could come to while readings leave statements of it unsettled, slot by
 * slot over the value counted, the values read otherwise, and nothing where the count may fall. */
export function bounded(
  holdings: readonly Holding[],
  view: readonly ViewRow[],
  unsettled: readonly ViewRow[],
  asked: string,
  reads: readonly string[],
  timeline: Timeline,
): Holding[] {
  const key = (subject: string, predicate: string): string => subject + "\u0000" + predicate;
  const open = new Map(
    factGroups(
      unsettled.filter((row) => row.kind === "amount"),
      reads,
    ).map((group) => [key(group[0]?.subject as string, group[0]?.predicate as string), group]),
  );
  const applies = (row: Row): boolean => holdingOf(timeline, asked, [row], "amount") !== null;
  const range = (holding: Holding): Holding => {
    const left = (open.get(key(holding.subject, holding.predicate)) ?? []).filter(applies);
    if (holding.kind !== "sum" || left.length === 0) {
      return holding;
    }
    const counted = view.filter(
      (row) =>
        row.kind === "amount" && row.subject === holding.subject && row.predicate === holding.predicate && applies(row),
    );
    const slots = new Map<string, { counted: Row[]; left: Row[] }>();
    for (const [side, rows] of [
      ["counted", counted],
      ["left", left],
    ] as const) {
      for (const row of rows) {
        const slot = slots.get(slotOf(row)) ?? { counted: [], left: [] };
        slot[side].push(row);
        slots.set(slotOf(row), slot);
      }
    }
    const [low, high] = [[] as string[], [] as string[]];
    // A value fewer readings wrote than the one counted is outvoted, and settles nothing open.
    for (const [at, slot] of slots) {
      const most = Math.max(0, ...slot.counted.map((row) => row.writings ?? 0));
      slot.left = slot.left.filter((row) => (row.writings ?? 0) >= most);
      if (slot.left.length === 0) {
        slots.delete(at);
      }
    }
    for (const slot of slots.values()) {
      const values = [...slot.counted, ...slot.left].map((row) => row.amount as string);
      // Nothing, where no counted statement holds the slot or a disputing reader wrote none there.
      if (slot.counted.length === 0 || slot.counted.some((row) => (row.disputes ?? 0) > slot.left.length)) {
        values.push("0");
      }
      const sorted = values.sort((a, b) => Number(a) - Number(b));
      low.push(sorted[0] as string);
      high.push(sorted.at(-1) as string);
    }
    if (slots.size === 0) {
      return holding;
    }
    const settledSlots = sum(counted.filter((row) => !slots.has(slotOf(row))).map((row) => row.amount as string));
    return {
      ...holding,
      bounds: {
        low: sum([settledSlots, ...low]),
        high: sum([settledSlots, ...high]),
        unsettled: [...slots.values()].reduce((n, slot) => n + slot.left.length, 0),
      },
    };
  };
  const held = new Set(holdings.map((holding) => key(holding.subject, holding.predicate)));
  // A sum no counted statement feeds still has a range, from what its readings left unsettled.
  const onlyOpen = [...open.values()]
    .filter((group) => !held.has(key(group[0]?.subject as string, group[0]?.predicate as string)))
    .map(
      (group): Holding => ({
        subject: group[0]?.subject as string,
        predicate: group[0]?.predicate as string,
        kind: "sum",
        values: ["0"],
        from: asked,
        contested: false,
        stated: [],
      }),
    );
  return [...holdings.map(range), ...onlyOpen.map(range).filter((holding) => holding.bounds !== undefined)].sort(
    (a, b) => byText(key(a.subject, a.predicate), key(b.subject, b.predicate)),
  );
}

/** What holds at a moment of the slots `reads` names, as the world pack reads the records. */
export function holdingsOf(
  view: readonly ViewRow[],
  asked: string,
  reads: readonly string[],
  timeline: Timeline = new Timeline(view),
): Holding[] {
  const { holds } = heldOf(view);
  const key = (subject: string, predicate: string): string => subject + "\u0000" + predicate;
  const folded = new Map(holdingsAt(view, asked, reads, timeline).map((h) => [key(h.subject, h.predicate), h]));
  const kinds = kindsOf(view);
  const slots = new Map(
    factGroups(view, reads).map((group) => [key(group[0]?.subject as string, group[0]?.predicate as string), group[0]]),
  );
  const held: Holding[] = [];
  for (const [slot, row] of slots) {
    const [subject, predicate] = [row?.subject as string, row?.predicate as string];
    const kind = kinds.get(predicate);
    const shape: Holding["kind"] =
      row?.kind === "amount" ? "sum" : row?.kind === "facts" || kind === "many" ? "many" : "one";
    const holding = readHolding(
      folded.get(slot) ?? null,
      subject,
      predicate,
      shape,
      holds(subject, predicate, timeline.end(asked)),
      asked,
    );
    if (holding !== null) {
      held.push(holding);
    }
  }
  return held.sort((a, b) => byText(key(a.subject, a.predicate), key(b.subject, b.predicate)));
}
