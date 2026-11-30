import type { Readings } from "./canon.ts";
import { refusal } from "./errors.ts";
import type { PredicateKind, Stated } from "./inputs.ts";
import {
  type Answered,
  appendTo,
  byText,
  type Change,
  COLUMNS,
  DECIMAL,
  effective,
  type Holding,
  isFact,
  lastSaid,
  latestByName,
  latestOf,
  type Row,
  type RowKind,
  type Statement,
  standing,
  standingNow,
  type ViewRow,
} from "./rows.ts";
import { kindsOf } from "./vocabulary.ts";
import { isNarration, spelled, sum, within, wordsOf } from "./words.ts";

export const CONTENT: ReadonlySet<RowKind> = new Set([
  "moment",
  "fact",
  "facts",
  "amount",
  "scene",
  "learn",
  "predicate",
  "cause",
  "setup",
  "law",
  "same",
]);

/** The slot a row fills in a view: a world's own row in it hides every row it inherits there. */
export function overrideKey(row: Row): string {
  if (
    row.kind === "moment" ||
    row.kind === "scene" ||
    row.kind === "predicate" ||
    row.kind === "law" ||
    row.kind === "same"
  ) {
    return row.kind + "\u0000" + row.name;
  }
  if (row.kind === "cause" || row.kind === "setup") {
    return row.kind + "\u0000" + row.subject + "\u0000" + row.predicate + "\u0000" + row.at;
  }
  if (row.kind === "learn") {
    const learned = [row.knower, row.subject, row.predicate, row.at, row.value ?? ""];
    return row.kind + "\u0000" + learned.join("\u0000");
  }
  return row.kind + "\u0000" + row.subject + "\u0000" + row.predicate + "\u0000" + slotOf(row);
}

/** A branch's own rows as a merge takes them in: each slot as it speaks in the branch, over
 * whatever the slot held in the adopting world before; naming facts takes those facts alone. */
function adoption(rows: readonly ViewRow[], only: readonly string[], at: number): ViewRow[] {
  const taken = [...rows]
    .sort((a, b) => effective(a) - effective(b))
    .filter(
      (row) =>
        only.length === 0 ||
        (isFact(row) && only.some((key) => keyMatches(key, row.subject as string, row.predicate as string))),
    );
  const slots = new Map<string, ViewRow[]>();
  for (const row of taken) {
    appendTo(slots, overrideKey(row), row);
  }
  return [...slots.values()].flatMap((slot) =>
    (isFact(slot[0] as Row) ? speaking(slot) : slot.slice(-1)).map((row, index) => ({
      ...row,
      correct: index === 0 && isFact(row) ? 1 : row.correct,
      adopted: at,
    })),
  );
}

interface Fork {
  readonly world: string;
  readonly bases: readonly string[];
  readonly question: string | null;
  readonly dropped: boolean;
  readonly mergedInto: readonly string[];
  readonly by: string | null;
}

/** Whether the trust grants a row's author `set-aside`, the act of changing what others rely on. */
export function keeps(row: Row): boolean {
  return (JSON.parse(row.grants ?? "[]") as string[]).includes("set-aside");
}

/** The records a world counts: each needs an author the kernel verified, and a world that does
 * not open with a fork is canon, where only a keeper speaks, so a writer proposes instead. */
function counted(rows: readonly Row[]): Row[] {
  const authored = rows.filter((row) => row.author !== null);
  const first = authored.reduce<Row | null>(
    (earliest, row) => (earliest === null || row.written < earliest.written ? row : earliest),
    null,
  );
  return first?.kind === "fork" ? authored : authored.filter(keeps);
}

/** The worlds the listing of forks, merges and drops names, by name. */
export function worldsListed(rows: readonly Row[]): string[] {
  return [...new Set(rows.map((row) => row.world))].sort();
}

/** Every world a reader fetched, and each one's view: its own records, what it adopted by merge,
 * and what it inherits from its bases wherever it says nothing itself. */
export class Worlds {
  private readonly views = new Map<string, ViewRow[]>();
  private readonly unsettledRows = new Map<string, ViewRow[]>();

  private constructor(
    private readonly byWorld: ReadonlyMap<string, readonly Row[]>,
    private readonly passed: ReadonlyMap<string, readonly Row[]>,
  ) {}

  static of(answers: readonly Answered[]): Worlds {
    const byWorld = new Map<string, Row[]>();
    const passed = new Map<string, Row[]>();
    for (const answer of answers) {
      if (answer.input.world !== undefined) {
        const speaking = counted(answer.rows);
        byWorld.set(answer.input.world, speaking);
        passed.set(
          answer.input.world,
          answer.rows.filter((row) => !speaking.includes(row)),
        );
      }
    }
    return new Worlds(byWorld, passed);
  }

  /** The reservations that stand in a world, by slot. */
  reserved(world: string): Row[] {
    return [...latestByName(this.own(world, null), "reserve").values()]
      .filter((row) => row.retract === 0)
      .sort((a, b) => byText(a.name, b.name));
  }

  /** A world's records no view counts: unsigned or forged, or canon by someone not its keeper. */
  passedOver(world: string): readonly Row[] {
    return this.passed.get(world) ?? [];
  }

  /** Every world that is a what-if, with its bases, its question and where it stands. */
  lifecycle(): Fork[] {
    const merged = new Map<string, Set<string>>();
    for (const [world, rows] of this.byWorld) {
      for (const merge of latestByName(standingNow(rows), "merge").values()) {
        merged.set(merge.name as string, (merged.get(merge.name as string) ?? new Set()).add(world));
      }
    }
    return [...this.byWorld.keys()].sort().flatMap((world) => {
      const fork = this.fork(world, null);
      return fork === null
        ? []
        : [
            {
              world,
              bases: this.bases(world, null),
              question: fork.question,
              dropped: this.dropped(world),
              mergedInto: [...(merged.get(world) ?? [])].sort(),
              by: fork.by,
            },
          ];
    });
  }

  /** The worlds a fetched fork or merge names that no query has fetched yet. */
  missing(named: readonly string[]): string[] {
    const wanted = new Set(named);
    for (const rows of this.byWorld.values()) {
      for (const row of rows) {
        if (row.kind === "fork") {
          for (const base of JSON.parse(row.bases ?? "[]") as string[]) {
            wanted.add(base);
          }
        }
        if (row.kind === "merge" && row.name !== null) {
          wanted.add(row.name);
        }
      }
    }
    return [...wanted].filter((world) => !this.byWorld.has(world)).sort();
  }

  own(world: string, place: number | null): Row[] {
    return standing(this.byWorld.get(world) ?? [], place);
  }

  fork(world: string, place: number | null): Row | null {
    return latestOf(this.own(world, place), "fork");
  }

  bases(world: string, place: number | null): string[] {
    const fork = this.fork(world, place);
    return fork === null ? [] : (JSON.parse(fork.bases ?? "[]") as string[]);
  }

  dropped(world: string): boolean {
    const fork = this.fork(world, null);
    const drop = latestOf(this.own(world, null), "drop");
    return drop !== null && (fork === null || lastSaid(drop) > lastSaid(fork));
  }

  /** The place just past every record fetched, which a brief hands on as its as-of. */
  next(): number {
    let last = 0;
    for (const rows of this.byWorld.values()) {
      for (const row of rows) {
        last = Math.max(last, lastSaid(row));
      }
    }
    return last + 1;
  }

  /** A world's own content rows and those its merges adopted, without what it inherits; each
   * merge reads its branch at an earlier place than its own, so the recursion ends. */
  mine(world: string, place: number | null): ViewRow[] {
    const own: ViewRow[] = this.own(world, place)
      .filter((row) => CONTENT.has(row.kind))
      .map((row) => ({ ...row, adopted: null }));
    const merges = [...latestByName(this.own(world, place), "merge").values()];
    const adopted = merges.flatMap((merge) => {
      const at = place === null || lastSaid(merge) < place ? lastSaid(merge) : merge.written;
      const yielded = JSON.parse(merge.yielded ?? "[]") as string[];
      const taken = this.mine(merge.name as string, at).filter((row) => !yielded.some((key) => names(key, row)));
      return adoption(taken, readsOf(merge), at);
    });
    return [...own, ...adopted];
  }

  /** These worlds with `rows` landed after every record of `world`, each row told where `locate`
   * places it, as a declaration not yet landed reads once it lands. */
  declaring(world: string, rows: readonly Row[], locate: (row: Row) => string | null): Worlds {
    const byWorld = new Map(this.byWorld);
    byWorld.set(
      world,
      [...(this.byWorld.get(world) ?? []), ...rows].map((row) => {
        const source = locate(row);
        return source === null ? row : { ...row, source };
      }),
    );
    return new Worlds(byWorld, this.passed);
  }

  /** These worlds as they would read once `world` merged `branch` now, as the merge verb would. */
  merging(world: string, branch: string, only: readonly string[], yielded: readonly string[]): Worlds {
    const place = this.next();
    const merge: Row = {
      ...Object.fromEntries(COLUMNS.map((column) => [column, null])),
      kind: "merge",
      world,
      name: branch,
      reads: JSON.stringify(only),
      yielded: JSON.stringify(yielded),
      correct: 0,
      retract: 0,
      written: place,
      retired: null,
      landed: null,
      record: "",
      author: null,
      by: null,
      grants: null,
      reviewed: null,
      writings: null,
      models: null,
      disputes: null,
    } as Row;
    const byWorld = new Map(this.byWorld);
    byWorld.set(world, [...(byWorld.get(world) ?? []), merge]);
    return new Worlds(byWorld, this.passed);
  }

  /** What a world holds at a place in the store, or now: a fork reads its bases live. */
  view(world: string, place: number | null, path: readonly string[] = []): ViewRow[] {
    const key = world + "\u0000" + String(place);
    const known = path.length === 0 ? this.views.get(key) : undefined;
    if (known !== undefined) {
      return known;
    }
    if (path.includes(world)) {
      return refusal("world " + world + " is its own base through " + [...path, world].join(" > "), { world, path });
    }
    const mine = this.mine(world, place);
    const said = new Set(mine.map(overrideKey));
    const reached = new Set<string>();
    const inherited = this.bases(world, place)
      .flatMap((base) => this.view(base, place, [...path, world]))
      .filter((row) => {
        // Two bases forked from one world inherit its records twice; a record counts once.
        const record = row.world + "\u0000" + row.written + "\u0000" + String(row.adopted);
        const first = !reached.has(record);
        reached.add(record);
        return first && !said.has(overrideKey(row));
      });
    const all = identified([...unsaying(mine), ...inherited].sort((a, b) => effective(a) - effective(b)));
    const rows = settledBy(all);
    if (path.length === 0) {
      this.views.set(key, rows);
      const kept = new Set(rows);
      this.unsettledRows.set(
        key,
        all.filter((row) => isFact(row) && row.retract === 0 && !kept.has(row)),
      );
    }
    return rows;
  }

  /** The statements a reading wrote that the view leaves out, their readings not settling them. */
  unsettled(world: string, place: number | null): ViewRow[] {
    this.view(world, place);
    return this.unsettledRows.get(world + "\u0000" + String(place)) ?? [];
  }
}

/** Whether a statement's readings meet what its predicate asks: each reader of its passage
 * wrote it or disputes it, and a person's acceptance settles it. */
export function settles(row: Row, readings: Readings): boolean {
  const writers = row.writings ?? 0;
  const disputers = row.disputes ?? 0;
  if (row.reviewed === 1 || disputers === 0) {
    return true;
  }
  return readings === "any" ? writers > 0 : readings === "majority" ? writers > disputers : false;
}

/** Each predicate's ; readings as its last declaration stating one says: a reading that declares
 * the predicate again and is silent on it leaves it as it was. */
export function readingsAsked(rows: readonly Row[]): Map<string, Readings> {
  const asked = new Map<string, Readings>();
  for (const row of rows) {
    if (row.kind === "predicate" && row.name !== null && row.readings !== null) {
      asked.set(row.name, row.readings as Readings);
    }
  }
  return asked;
}

/** The rows their readings settle: where readings state one slot two ways, the one more wrote,
 * if its predicate's ; readings lets it count, so every reader of the view counts only that. */
function settledBy(rows: readonly ViewRow[]): ViewRow[] {
  if (!rows.some((row) => (row.disputes ?? 0) > 0)) {
    return rows as ViewRow[];
  }
  const asked = readingsAsked(rows);
  const readingsOf = (row: Row): Readings => asked.get(row.predicate as string) ?? "any";
  const slots = new Map<string, ViewRow[]>();
  for (const row of rows.filter(isFact)) {
    appendTo(slots, row.subject + "\u0000" + row.predicate + "\u0000" + slotOf(row), row);
  }
  const out = new Set<ViewRow>();
  for (const slot of slots.values()) {
    const byFile = new Map<string | null, ViewRow[]>();
    for (const row of slot) {
      appendTo(byFile, row.declared, row);
    }
    if (byFile.size < 2 || !slot.some((row) => (row.disputes ?? 0) > 0)) {
      for (const row of slot) {
        if (row.retract === 1 || settles(row, readingsOf(row))) {
          out.add(row);
        }
      }
      continue;
    }
    const standing = [...byFile.values()]
      .map((rowsOfFile) => bySaid(rowsOfFile).at(-1) as ViewRow)
      .filter((row) => row.retract === 0 && settles(row, readingsOf(row)))
      .sort((a, b) => (b.writings ?? 0) - (a.writings ?? 0) || effective(a) - effective(b));
    const chosen = standing[0];
    for (const row of chosen === undefined ? [] : (byFile.get(chosen.declared) as ViewRow[])) {
      out.add(row);
    }
  }
  return rows.filter((row) => !isFact(row) || out.has(row));
}

/** Kinds whose retraction unsays their slot: it and every row before it there say nothing, or of
 * a cause or setup naming a value, the rows of that value alone. */
const UNSAID_WHOLE: ReadonlySet<string> = new Set(["moment", "predicate", "cause", "setup", "scene"]);

function unsaying(rows: readonly ViewRow[]): ViewRow[] {
  const unsaidAt = new Map<string, number>();
  const keyOf = (row: ViewRow, value: string | null): string => overrideKey(row) + "\u0000" + (value ?? "");
  for (const row of rows) {
    if (UNSAID_WHOLE.has(row.kind) && row.retract === 1) {
      const key = keyOf(row, row.kind === "cause" || row.kind === "setup" ? row.value : null);
      unsaidAt.set(key, Math.max(effective(row), unsaidAt.get(key) ?? 0));
    }
  }
  const unsaidBy = (row: ViewRow): number =>
    Math.max(
      unsaidAt.get(keyOf(row, null)) ?? Number.NEGATIVE_INFINITY,
      row.kind === "cause" || row.kind === "setup"
        ? (unsaidAt.get(keyOf(row, row.value)) ?? Number.NEGATIVE_INFINITY)
        : Number.NEGATIVE_INFINITY,
    );
  return rows.filter((row) => !UNSAID_WHOLE.has(row.kind) || (row.retract === 0 && effective(row) > unsaidBy(row)));
}

/** Where each alias leads, following one identity to the next; one that loops back stays put. */
function resolver(rows: readonly Row[], column: "subject" | "predicate"): (name: string) => string {
  const named = new Map<string, string>();
  for (const row of latestByName(rows, "same").values()) {
    if (row[column] !== null && row.value !== null) {
      named.set(row[column] as string, row.value);
    }
  }
  return (name) => {
    let found = name;
    const seen = new Set<string>([name]);
    for (let next = named.get(found); next !== undefined && !seen.has(next); next = named.get(found)) {
      seen.add(next);
      found = next;
    }
    return found;
  };
}

/** A view's facts and learnings filed under the names its identities give their aliases. */
function identified(rows: readonly ViewRow[]): ViewRow[] {
  if (!rows.some((row) => row.kind === "same")) {
    return [...rows];
  }
  const subject = resolver(rows, "subject");
  const predicate = resolver(rows, "predicate");
  return rows.map((row) =>
    isFact(row) || row.kind === "learn"
      ? {
          ...row,
          subject: row.subject === null ? null : subject(row.subject),
          predicate: row.predicate === null ? null : predicate(row.predicate),
          knower: row.knower === null ? null : subject(row.knower),
        }
      : row,
  );
}

const NO_MOMENTS: ReadonlySet<string> = new Set();

/** Story time as built from a world's moments: each coarse moment spans its members. */
export class Timeline {
  private readonly members = new Map<string, string[]>();
  private readonly stated = new Map<string, Set<string>>();
  private readonly next = new Map<string, Set<string>>();
  private readonly previous = new Map<string, Set<string>>();
  private reach: Map<string, Map<number, number>> | undefined;
  private lines: Map<string, string> | undefined;
  private order: Map<string, number> | undefined;
  private readonly opening = new Map<string, string>();
  private readonly closing = new Map<string, string>();
  private readonly place = new Map<string, readonly [number, number]>();
  readonly moments: ReadonlyMap<string, Row>;

  constructor(rows: readonly ViewRow[]) {
    this.moments = latestByName(rows, "moment");
    for (const [name, row] of this.moments) {
      if (row.within !== null && this.moments.has(row.within)) {
        appendTo(this.members, row.within, name);
      }
      for (const before of JSON.parse(row.after ?? "[]") as string[]) {
        if (this.moments.has(before)) {
          this.stated.set(before, (this.stated.get(before) ?? new Set()).add(name));
        }
      }
    }
    for (const [before, afters] of this.stated) {
      for (const name of afters) {
        this.link(this.end(before), this.start(name));
      }
    }
  }

  private link(from: string, to: string): void {
    if (from === to) {
      return;
    }
    this.next.set(from, (this.next.get(from) ?? new Set()).add(to));
    this.previous.set(to, (this.previous.get(to) ?? new Set()).add(from));
  }

  has(moment: string): boolean {
    return this.moments.has(moment);
  }

  isCoarse(moment: string): boolean {
    return (this.members.get(moment)?.length ?? 0) > 0;
  }

  /** A member no other member is stated before, by name where a span opens on a fork. */
  start(moment: string, seen: ReadonlySet<string> = NO_MOMENTS): string {
    const members = this.members.get(moment);
    if (members === undefined || seen.has(moment)) {
      return moment;
    }
    const known = seen.size === 0 ? this.opening.get(moment) : undefined;
    if (known !== undefined) {
      return known;
    }
    const firsts = members.filter((member) => !members.some((other) => this.statedBefore(other, member)));
    const found = this.start(
      [...(firsts.length > 0 ? firsts : members)].sort()[0] as string,
      new Set([...seen, moment]),
    );
    if (seen.size === 0) {
      this.opening.set(moment, found);
    }
    return found;
  }

  /** A member no other member is stated after, by name where a span closes on a fork. */
  end(moment: string, seen: ReadonlySet<string> = NO_MOMENTS): string {
    const members = this.members.get(moment);
    if (members === undefined || seen.has(moment)) {
      return moment;
    }
    const known = seen.size === 0 ? this.closing.get(moment) : undefined;
    if (known !== undefined) {
      return known;
    }
    const lasts = members.filter((member) => !members.some((other) => this.statedBefore(member, other)));
    const found = this.end([...(lasts.length > 0 ? lasts : members)].sort()[0] as string, new Set([...seen, moment]));
    if (seen.size === 0) {
      this.closing.set(moment, found);
    }
    return found;
  }

  /** Whether story time is one line, every moment before or after every other and none a span. */
  linear(): boolean {
    if (this.isLinear === undefined) {
      this.reachability();
      this.isLinear = this.members.size === 0 && [...this.place.values()].every(([chain]) => chain === 0);
    }
    return this.isLinear;
  }

  private isLinear: boolean | undefined;

  /** A moment's place in story order, where every moment standing after another comes later. */
  position(moment: string): number | undefined {
    if (this.order === undefined) {
      this.order = new Map(this.storyOrder().map((name, index) => [name, index]));
    }
    return this.order.get(moment);
  }

  /** Order by the `after` edges alone, which is all there is while spans are being resolved. */
  private statedBefore(a: string, b: string): boolean {
    const stack = [a];
    const seen = new Set<string>([a]);
    while (stack.length > 0) {
      for (const reached of this.stated.get(stack.pop() as string) ?? []) {
        if (reached === b) {
          return true;
        }
        if (!seen.has(reached)) {
          seen.add(reached);
          stack.push(reached);
        }
      }
    }
    return false;
  }

  /** Whether `earlier` stands at or before `later` in story time, `later` itself included. */
  atOrBefore(earlier: string, later: string): boolean {
    const reach = this.reachability();
    const [chain, position] = this.place.get(earlier) ?? [-1, 0];
    return (reach.get(later)?.get(chain) ?? -1) >= position;
  }

  // Chains labelled after Jagadish, so a book of a thousand passages keeps no ancestor sets.
  private reachability(): Map<string, Map<number, number>> {
    if (this.reach !== undefined) {
      return this.reach;
    }
    const reach = new Map<string, Map<number, number>>();
    const tails: string[] = [];
    const waiting = new Map([...this.moments.keys()].map((name) => [name, this.previous.get(name)?.size ?? 0]));
    const ready = [...waiting].filter(([, count]) => count === 0).map(([name]) => name);
    while (ready.length > 0) {
      const name = ready.pop() as string;
      const before = [...(this.previous.get(name) ?? [])];
      const extended = before.find((previous) => tails[this.place.get(previous)?.[0] ?? -1] === previous);
      const chain = extended === undefined ? tails.length : (this.place.get(extended)?.[0] as number);
      const position = extended === undefined ? 0 : (this.place.get(extended)?.[1] as number) + 1;
      tails[chain] = name;
      this.place.set(name, [chain, position]);
      const mine = new Map<number, number>([[chain, position]]);
      for (const previous of before) {
        for (const [other, at] of reach.get(previous) ?? []) {
          mine.set(other, Math.max(at, mine.get(other) ?? -1));
        }
      }
      reach.set(name, mine);
      for (const after of this.next.get(name) ?? []) {
        const left = (waiting.get(after) ?? 1) - 1;
        waiting.set(after, left);
        if (left === 0) {
          ready.push(after);
        }
      }
    }
    this.reach = reach;
    return reach;
  }

  /** Whether a fact placed at `placed` applies when the story is asked at `asked`. */
  applies(placed: string, asked: string): boolean {
    return this.atOrBefore(this.start(placed), this.end(asked));
  }

  /** Whether the narration is told from this moment, or from a coarser one it is part of. */
  tells(name: string): boolean {
    return [...this.moments.values()].some(
      (row) =>
        row.telling !== null && (row.name === name || (this.members.get(row.name as string) ?? []).includes(name)),
    );
  }

  /** Every moment from `from` through `to` in story time, both ends included. */
  span(from: string, to: string): string[] {
    return [...this.moments.keys()].filter((name) => this.applies(from, name) && this.applies(name, to)).sort();
  }

  /** True where `a` stands after `b`; at one start, a fine moment stands after its span. */
  standsAfter(a: string, b: string): boolean {
    const from = this.start(a);
    const to = this.start(b);
    if (from === to) {
      return !this.isCoarse(a) && this.isCoarse(b);
    }
    return this.atOrBefore(to, from);
  }

  /** The first-named moment joined to this one by order or span, naming its line of story time. */
  lineOf(moment: string): string {
    if (this.lines === undefined) {
      const parent = new Map([...this.moments.keys()].map((name) => [name, name]));
      const root = (name: string): string => {
        let at = name;
        while (parent.get(at) !== at) {
          at = parent.get(at) as string;
        }
        return at;
      };
      const join = (a: string, b: string): void => {
        const [low, high] = [root(a), root(b)].sort() as [string, string];
        parent.set(high, low);
      };
      for (const [name, row] of this.moments) {
        for (const before of JSON.parse(row.after ?? "[]") as string[]) {
          if (this.moments.has(before)) {
            join(before, name);
          }
        }
        if (row.within !== null && this.moments.has(row.within)) {
          join(row.within, name);
        }
      }
      this.lines = new Map([...this.moments.keys()].map((name) => [name, root(name)]));
    }
    return this.lines.get(moment) ?? moment;
  }

  /** The fine moments nothing comes after: where each branch of the story ends. */
  ends(): string[] {
    return [...this.moments.keys()]
      .filter((name) => !this.isCoarse(name) && (this.next.get(name)?.size ?? 0) === 0)
      .sort();
  }

  /** The fine moments no moment stands before: where each line of story time begins. */
  starts(): string[] {
    return [...this.moments.keys()]
      .filter((name) => !this.isCoarse(name) && (this.previous.get(name)?.size ?? 0) === 0)
      .sort();
  }

  /** Every moment in story order, by name among those free to go next, a span before it opens. */
  storyOrder(): string[] {
    const fine = [...this.moments.keys()].filter((name) => !this.isCoarse(name));
    const waiting = new Map(fine.map((name) => [name, this.previous.get(name)?.size ?? 0]));
    const ready = fine.filter((name) => waiting.get(name) === 0).sort();
    const spans = new Map<string, string[]>();
    for (const name of [...this.moments.keys()].filter((moment) => this.isCoarse(moment)).sort()) {
      const opens = this.start(name);
      appendTo(spans, opens, name);
    }
    const placed: string[] = [];
    while (ready.length > 0) {
      const name = ready.shift() as string;
      placed.push(...(spans.get(name) ?? []), name);
      for (const after of this.next.get(name) ?? []) {
        const left = (waiting.get(after) ?? 1) - 1;
        waiting.set(after, left);
        if (left === 0) {
          ready.push(after);
          ready.sort();
        }
      }
    }
    return placed;
  }
}

/** A position such as `2/14`: segment by segment, two numbers as numbers, anything else as text. */
export function comparePosition(a: string | null, b: string | null): number {
  if (a === b) {
    return 0;
  }
  if (a === null) {
    return 1;
  }
  if (b === null) {
    return -1;
  }
  const left = a.split("/");
  const right = b.split("/");
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const x = left[index] as string;
    const y = right[index] as string;
    if (x === y) {
      continue;
    }
    if (DECIMAL.test(x) && DECIMAL.test(y)) {
      return Number(x) - Number(y);
    }
    return x < y ? -1 : 1;
  }
  return left.length - right.length;
}

export function statementOf(row: Row): Statement {
  return {
    world: row.world,
    value: row.kind === "amount" ? row.amount : row.value,
    at: row.at as string,
    until: row.until,
    voice: row.voice,
    source: row.source,
    cites: row.cites,
    reviewed: row.reviewed === 1,
    writings: row.writings ?? 0,
    models: row.models ?? 0,
    disputes: row.disputes ?? 0,
  };
}

/** The rows of one slot that still speak: those from its last correction or retraction on. */
export function speaking<R extends Row>(slot: readonly R[]): R[] {
  const said = bySaid(slot);
  let from = 0;
  said.forEach((row, index) => {
    if (row.correct === 1 || row.retract === 1) {
      from = index;
    }
  });
  return said.slice(from);
}

/** A slot's rows where they stand: a restatement mints none but lands again, a merge adopts. */
export function bySaid<R extends Row>(slot: readonly R[]): R[] {
  const place = (row: R): number => (row as Partial<ViewRow>).adopted ?? lastSaid(row);
  return [...slot].sort((one, other) => place(one) - place(other));
}

/** Fact rows still speaking: a correction or retraction silences the rows of its slot before it. */
export function speakingRows(rows: readonly ViewRow[]): ViewRow[] {
  const slots = new Map<string, ViewRow[]>();
  for (const row of [...rows].sort((a, b) => effective(a) - effective(b))) {
    appendTo(slots, overrideKey(row), row);
  }
  return [...slots.values()].flatMap(speaking);
}

/** The slot a row stands in, within its subject and predicate: one value's slot is its voice's
 * own, so a correction replaces what that voice said and no other. */
export function slotOf(row: Row): string {
  const within =
    row.kind === "facts"
      ? row.value
      : row.kind === "amount"
        ? row.note
        : isNarration(row.voice)
          ? ""
          : spelled(row.voice as string);
  return row.at + "\u0000" + within;
}

/** The fact rows that still say something: an amount's last word in its slot, any other slot's rows
 * from its last correction on, and never a retraction. */
export function stillSaid<R extends Row>(rows: readonly R[]): R[] {
  const slots = new Map<string, R[]>();
  for (const row of rows) {
    const key = row.subject + "\u0000" + row.predicate + "\u0000" + slotOf(row);
    appendTo(slots, key, row);
  }
  return [...slots.values()]
    .flatMap((slot) => ((slot[0] as R).kind === "amount" ? bySaid(slot).slice(-1) : speaking(slot)))
    .filter((row) => row.retract === 0);
}

/** What one subject and predicate of one kind holds at `asked`, from the rows of every moment. */
export function holdingOf(
  timeline: Timeline,
  asked: string,
  group: readonly Row[],
  kind: PredicateKind,
): Holding | null {
  const first = group[0] as Row;
  const subject = first.subject as string;
  const predicate = first.predicate as string;
  const applying = stillSaid(group).filter(
    (row) =>
      timeline.has(row.at as string) &&
      (kind === "fixed" ||
        (timeline.applies(row.at as string, asked) &&
          (row.until === null || !timeline.has(row.until) || !timeline.applies(row.until, asked)))),
  );
  if (applying.length === 0) {
    return null;
  }
  let latest = applying[0]?.at as string;
  for (const row of applying) {
    if (timeline.standsAfter(row.at as string, latest)) {
      latest = row.at as string;
    }
  }
  if (first.kind === "amount") {
    return {
      subject,
      predicate,
      kind: "sum",
      values: [sum(applying.map((row) => row.amount as string))],
      from: latest,
      contested: false,
      stated: applying.map(statementOf),
    };
  }
  if (first.kind === "facts" || kind === "many") {
    const stated = applying.map(statementOf);
    return {
      subject,
      predicate,
      kind: "many",
      values: [...new Set(stated.map((statement) => statement.value))].sort(byText),
      from: latest,
      contested: false,
      stated,
    };
  }
  const standing = kind === "fixed" ? applying : unreplaced(timeline, applying);
  const maximal = [...new Set(standing.map((row) => row.at as string))].filter(
    (at) => !standing.some((row) => row.at !== at && timeline.standsAfter(row.at as string, at)),
  );
  const stated = standing.map(statementOf);
  const values = [...new Set(stated.map((statement) => statement.value))].sort(byText);
  return {
    subject,
    predicate,
    kind: "one",
    values,
    from: maximal.length === 1 ? (maximal[0] as string) : [...maximal].sort().join(" | "),
    contested: values.length > 1 && !refinements(values),
    stated,
  };
}

/** One slot's rows read at moment after moment, each read taking only the rows that can count:
 * none placed after the moment asked, and on one line of story time none before narration. */
export class SlotReading {
  private readonly said: Row[];
  private readonly order = new Map<Row, number>();
  private readonly rows: Row[];
  private readonly places: number[];
  private readonly narrated: number[];

  constructor(
    private readonly timeline: Timeline,
    group: readonly Row[],
    private readonly kind: PredicateKind,
  ) {
    this.said = stillSaid(group.filter((row) => timeline.has(row.at as string)));
    for (const [index, row] of this.said.entries()) {
      this.order.set(row, index);
    }
    const placed = this.said
      .map((row) => [timeline.position(timeline.start(row.at as string)) ?? -1, row] as const)
      .sort((a, b) => a[0] - b[0]);
    this.rows = placed.map(([, row]) => row);
    this.places = placed.map(([at]) => at);
    this.narrated = this.rows.flatMap((row, index) => (isNarration(row.voice) ? [index] : []));
  }

  at(asked: string): Holding | null {
    const bound = this.timeline.position(this.timeline.end(asked));
    if (this.kind === "fixed" || bound === undefined) {
      return this.said.length === 0 ? null : holdingOf(this.timeline, asked, this.said, this.kind);
    }
    const end = upperBound(this.places, bound);
    let from = 0;
    const first = this.rows[0];
    if (first?.kind === "fact" && this.kind !== "many" && this.timeline.linear()) {
      for (let at = upperBound(this.narrated, end - 1) - 1; at >= 0; at--) {
        const row = this.rows[this.narrated[at] as number] as Row;
        if (row.until === null || !this.timeline.has(row.until) || !this.timeline.applies(row.until, asked)) {
          from = lowerBound(this.places, this.places[this.narrated[at] as number] as number);
          break;
        }
      }
    }
    // Kept in the order the rows were said, as a reading of every row would list them.
    const kept = this.rows
      .slice(from, end)
      .sort((a, b) => (this.order.get(a) as number) - (this.order.get(b) as number));
    return kept.length === 0 ? null : holdingOf(this.timeline, asked, kept, this.kind);
  }
}

/** How many of the sorted `values` are at most `bound`. */
function upperBound(values: readonly number[], bound: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((values[middle] as number) <= bound) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

/** How many of the sorted `values` are below `bound`. */
function lowerBound(values: readonly number[], bound: number): number {
  return upperBound(values, bound - 1);
}

/** The rows no later row replaces. A narrated row replaces every earlier one, so only the latest
 * narrated moments, met scanning back in story order, are compared with each row. */
function unreplaced(timeline: Timeline, rows: readonly Row[]): Row[] {
  const placed = rows.map((row) => timeline.position(row.at as string));
  if (placed.some((position) => position === undefined)) {
    return rows.filter(
      (row) =>
        !rows.some((later) => timeline.standsAfter(later.at as string, row.at as string) && replaces(later, row)),
    );
  }
  const narrated = [...new Set(rows.filter((row) => isNarration(row.voice)).map((row) => row.at as string))].sort(
    (a, b) => (timeline.position(b) as number) - (timeline.position(a) as number),
  );
  const latest: string[] = [];
  for (const at of narrated) {
    if (!latest.some((later) => timeline.standsAfter(later, at))) {
      latest.push(at);
    }
  }
  const voiced = rows.filter((row) => !isNarration(row.voice));
  return rows.filter(
    (row) =>
      !latest.some((later) => timeline.standsAfter(later, row.at as string)) &&
      !voiced.some((later) => timeline.standsAfter(later.at as string, row.at as string) && replaces(later, row)),
  );
}

/** Each value holds every word of the shorter, as "gray" and "light gray" do: one told finer. */
export function refinements(values: readonly (string | null)[]): boolean {
  if (values.some((value) => value === null)) {
    return new Set(values).size === 1;
  }
  const byLength = [...(values as string[])].sort((a, b) => wordsOf(a).words.length - wordsOf(b).words.length);
  return byLength.every((value, index) => index === 0 || within(value, byLength[index - 1] as string));
}

/** A later statement replaces an earlier one when the narration or the same voice says it. */
function replaces(later: Row, earlier: Row): boolean {
  return (
    isNarration(later.voice) || (earlier.voice !== null && spelled(later.voice as string) === spelled(earlier.voice))
  );
}

/** A read key: a subject alone, or subject/predicate. */
export function keyMatches(key: string, subject: string, predicate: string): boolean {
  const slash = key.indexOf("/");
  return slash < 0 ? key === subject : key.slice(0, slash) === subject && key.slice(slash + 1) === predicate;
}

/** The facts read, one group per subject, predicate and kind of fact. */
export function factGroups(rows: readonly ViewRow[], reads: readonly string[]): Row[][] {
  const groups = new Map<string, Row[]>();
  for (const row of rows.filter(isFact)) {
    const subject = row.subject as string;
    const predicate = row.predicate as string;
    if (reads.length > 0 && !reads.some((key) => keyMatches(key, subject, predicate))) {
      continue;
    }
    const key = subject + "\u0000" + predicate + "\u0000" + row.kind;
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [row]);
    } else {
      group.push(row);
    }
  }
  return [...groups.values()];
}

export function holdingsAt(
  rows: readonly ViewRow[],
  asked: string,
  reads: readonly string[],
  timeline: Timeline = new Timeline(rows),
): Holding[] {
  const kinds = kindsOf(rows);
  return factGroups(rows, reads)
    .map((group) => holdingOf(timeline, asked, group, kinds.get(group[0]?.predicate as string) ?? "changes"))
    .filter((holding): holding is Holding => holding !== null)
    .sort((a, b) => byText(a.subject + "\u0000" + a.predicate, b.subject + "\u0000" + b.predicate));
}

export function holdingKey(holding: Holding): string {
  return holding.subject + "/" + holding.predicate + "/" + holding.kind;
}

function sameHolding(a: Holding, b: Holding): boolean {
  return JSON.stringify([a.values, a.contested]) === JSON.stringify([b.values, b.contested]);
}

/** Each read holding that differs between the scene's brief and now, gone or new included. */
export function changesOf(was: readonly Holding[], now: readonly Holding[]): Change[] {
  const before = new Map(was.map((holding) => [holdingKey(holding), holding]));
  const after = new Map(now.map((holding) => [holdingKey(holding), holding]));
  const changes: Change[] = [];
  for (const key of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const old = before.get(key) ?? null;
    const current = after.get(key) ?? null;
    if (old !== null && current !== null && sameHolding(old, current)) {
      continue;
    }
    const either = (old ?? current) as Holding;
    changes.push({ subject: either.subject, predicate: either.predicate, was: old, now: current });
  }
  return changes;
}

export function readsOf(scene: Row): string[] {
  return JSON.parse(scene.reads ?? "[]") as string[];
}

export function statesOf(scene: Row): Stated[] {
  return JSON.parse(scene.states ?? "[]") as Stated[];
}

export function knownMoment(timeline: Timeline, world: string, at: string): void {
  if (!timeline.has(at)) {
    refusal(at + " is no moment of world " + world + ": place it first with the moment verb", { at });
  }
}

export function landedScene(view: readonly ViewRow[], world: string, name: string): ViewRow {
  const scene = latestByName(view, "scene").get(name);
  if (scene === undefined) {
    return refusal("world " + world + " has landed no scene " + name, { scene: name });
  }
  return scene;
}

/** How review and merge name a slot: a fact by subject/predicate, anything else by kind:name. */
export function slotName(row: Row): string {
  if (isFact(row)) {
    return row.subject + "/" + row.predicate;
  }
  if (row.kind === "learn") {
    return "learn:" + row.knower + "/" + row.subject + "/" + row.predicate;
  }
  if (row.kind === "cause" || row.kind === "setup") {
    return row.kind + ":" + row.subject + "/" + row.predicate + "@" + row.at;
  }
  return row.kind + ":" + row.name;
}

/** Whether a key a merge names covers a row: its slot's name, or for a fact its subject alone. */
export function names(key: string, row: Row): boolean {
  return key === slotName(row) || (isFact(row) && key === row.subject);
}
