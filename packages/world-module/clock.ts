export interface Span {
  readonly least: number | null;
  readonly most: number | null;
}

/** One constraint between two points of story time, said by `because`. */
export interface Step<R> {
  readonly from: string;
  readonly to: string;
  readonly most: number;
  readonly because: R;
}

const MINUTES: Readonly<Record<string, number>> = {
  min: 1,
  h: 60,
  d: 1440,
  w: 10080,
  // A year as a length is the Gregorian mean; an age in whole years counts by the calendar instead.
  y: 525949.2,
  mo: 525949.2 / 12,
};

const UNIT_WORDS: Readonly<Record<string, string>> = {
  m: "min",
  min: "min",
  mins: "min",
  minute: "min",
  minutes: "min",
  h: "h",
  hr: "h",
  hrs: "h",
  hour: "h",
  hours: "h",
  d: "d",
  day: "d",
  days: "d",
  w: "w",
  wk: "w",
  week: "w",
  weeks: "w",
  mo: "mo",
  month: "mo",
  months: "mo",
  y: "y",
  yr: "y",
  yrs: "y",
  year: "y",
  years: "y",
};

/** Minutes in one unit, by any of its spellings, or `null` for a word that names none. */
export function unitMinutes(unit: string): number | null {
  const named = UNIT_WORDS[unit.trim().toLowerCase()];
  return named === undefined ? null : (MINUTES[named] as number);
}

const PART = /(\d+(?:\.\d+)?)\s*([a-zA-Z]+)/g;

/** A length such as `3d`, `2 days`, `1d12h`, or `0`, in minutes; `null` where it reads as none. */
function lengthOf(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "0") {
    return 0;
  }
  let total = 0;
  let consumed = "";
  for (const match of trimmed.matchAll(PART)) {
    const minutes = unitMinutes(match[2] as string);
    if (minutes === null) {
      return null;
    }
    total += Number(match[1]) * minutes;
    consumed += match[0];
  }
  return consumed.replace(/\s+/g, "") === trimmed.replace(/\s+/g, "") && consumed !== "" ? total : null;
}

/** A duration, `3d`, or a range of one, `2d..3d`, `..3d`, `1d..`; `null` where it reads as none. */
export function spanOf(text: string): Span | null {
  const dots = text.indexOf("..");
  if (dots < 0) {
    const exact = lengthOf(text);
    return exact === null ? null : { least: exact, most: exact };
  }
  const low = text.slice(0, dots).trim();
  const high = text.slice(dots + 2).trim();
  const least = low === "" ? null : lengthOf(low);
  const most = high === "" ? null : lengthOf(high);
  if ((low !== "" && least === null) || (high !== "" && most === null) || (least === null && most === null)) {
    return null;
  }
  return least !== null && most !== null && least > most ? null : { least, most };
}

/** Days from 1970-01-01 to a proleptic Gregorian date, after Howard Hinnant's days_from_civil. */
function daysFromCivil(year: number, month: number, day: number): number {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

/** The calendar date `minutes` after 1970-01-01 falls on, after Hinnant's civil_from_days. */
export function dateText(minutes: number): string {
  const z = Math.floor(minutes / 1440) + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return String(year) + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
}

const DATE = /^(-?\d{1,6})(?:-(\d{2})(?:-(\d{2})(?:[T ](\d{2}):(\d{2}))?)?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/;

/** Minutes a UTC offset such as `+09:00`, `-0530`, `+09` or `Z` is ahead of UTC, or `null`. */
function offsetMinutes(text: string): number | null {
  if (text === "Z") {
    return 0;
  }
  const hours = Number(text.slice(1, 3));
  const minutes = text.length > 3 ? Number(text.slice(-2)) : 0;
  return hours > 14 || minutes > 59 ? null : (text[0] === "-" ? -1 : 1) * (hours * 60 + minutes);
}

/** The minutes a calendar date covers, `[start, end)`, as UTC: a year, a month, a day, or a minute,
 * read in its own offset where it names one. */
function dateSpan(text: string): [number, number] | null {
  const match = DATE.exec(text.trim());
  if (match === null) {
    return null;
  }
  const offset = match[6] === undefined ? 0 : offsetMinutes(match[6]);
  if (offset === null) {
    return null;
  }
  const local = localSpan(match);
  return local === null ? null : [local[0] - offset, local[1] - offset];
}

function localSpan(match: RegExpExecArray): [number, number] | null {
  const year = Number(match[1]);
  const month = match[2] === undefined ? null : Number(match[2]);
  const day = match[3] === undefined ? null : Number(match[3]);
  if ((month !== null && (month < 1 || month > 12)) || (day !== null && (day < 1 || day > 31))) {
    return null;
  }
  if (month === null) {
    return [daysFromCivil(year, 1, 1) * 1440, daysFromCivil(year + 1, 1, 1) * 1440];
  }
  if (day === null) {
    const next = month === 12 ? [year + 1, 1] : [year, month + 1];
    return [daysFromCivil(year, month, 1) * 1440, daysFromCivil(next[0] as number, next[1] as number, 1) * 1440];
  }
  const start = daysFromCivil(year, month, day) * 1440;
  if (match[4] === undefined) {
    return [start, start + 1440];
  }
  const minute = start + Number(match[4]) * 60 + Number(match[5]);
  return [minute, minute + 1];
}

const YEARLESS = /^--(\d{2})(?:-(\d{2}))?$/;

/** The minutes from a year's start a month or day of no stated year covers, `[start, end)`. */
function yearlessSpan(text: string): [number, number] | null {
  const match = YEARLESS.exec(text.trim());
  if (match === null) {
    return null;
  }
  const month = Number(match[1]);
  const day = match[2] === undefined ? null : Number(match[2]);
  if (month < 1 || month > 12 || (day !== null && (day < 1 || day > 31))) {
    return null;
  }
  const yearStart = daysFromCivil(1970, 1, 1);
  const start = daysFromCivil(1970, month, day ?? 1) - yearStart;
  const end =
    day === null ? daysFromCivil(month === 12 ? 1971 : 1970, month === 12 ? 1 : month + 1, 1) - yearStart : start + 1;
  // A leap year moves every day after February one later, so the span ends a day late there.
  return [start * 1440, (end + (month > 2 ? 1 : 0)) * 1440];
}

/** A month or day with no year, `--07-07` or `--09`, or a range of them within one year. */
export function yearlessOf(text: string): [number, number] | null {
  const dots = text.indexOf("..");
  if (dots < 0) {
    return yearlessSpan(text);
  }
  const from = yearlessSpan(text.slice(0, dots));
  const to = yearlessSpan(text.slice(dots + 2));
  return from === null || to === null || to[1] <= from[0] ? null : [from[0], to[1]];
}

/** Whether a date, or either end of a range of them, names its UTC offset. */
export function zoned(text: string): boolean {
  return text.split("..").some((end) => DATE.exec(end.trim())?.[6] !== undefined);
}

/** A date, `1872-10-02`, `1872-10`, `1872-10-02T20:45`, `1872-11-14T09:00+09:00`, or a range of
 * them, `a..b`. */
export function dateOf(text: string): [number, number] | null {
  const dots = text.indexOf("..");
  if (dots < 0) {
    return dateSpan(text);
  }
  const from = dateSpan(text.slice(0, dots));
  const to = dateSpan(text.slice(dots + 2));
  return from === null || to === null || to[1] <= from[0] ? null : [from[0], to[1]];
}

/** A UTC instant as a reader says it: the date, and its minute where it is not midnight. */
export function instantText(minutes: number): string {
  const into = ((minutes % 1440) + 1440) % 1440;
  const time =
    into === 0 ? "" : "T" + String(Math.floor(into / 60)).padStart(2, "0") + ":" + String(into % 60).padStart(2, "0");
  return dateText(minutes) + time;
}

/** The minute the same calendar day and time falls `years` later, as a birthday does. */
export function yearsAfter(minutes: number, years: number): number {
  const [year, month, day] = dateText(minutes).split("-").map(Number) as [number, number, number];
  const start = daysFromCivil(year, month, day) * 1440;
  return daysFromCivil(year + years, month, day) * 1440 + (minutes - start);
}

/** A length of story time as a reader says it, in its largest whole units. */
export function lengthText(minutes: number): string {
  const sign = minutes < 0 ? "-" : "";
  let left = Math.round(Math.abs(minutes));
  if (left === 0) {
    return "0";
  }
  const parts: string[] = [];
  // Past a day the minutes, and past a month the hours, are noise a reader skips.
  const units: readonly (readonly [string, number])[] =
    left >= 43200
      ? [["d", 1440]]
      : left >= 1440
        ? [
            ["d", 1440],
            ["h", 60],
          ]
        : [
            ["d", 1440],
            ["h", 60],
            ["min", 1],
          ];
  for (const [unit, size] of units) {
    if (left >= size) {
      parts.push(Math.floor(left / size) + unit);
      left %= size;
    }
  }
  return sign + parts.join("");
}

/** A simple temporal network (Dechter, Meiri and Pearl 1991): steps say `to - from <= most`, and
 * hold together exactly when no cycle of them sums below zero. */
export class Network<R> {
  private readonly index = new Map<string, number>();
  private readonly out: Edges<R>[] = [];
  private readonly into: Edges<R>[] = [];
  private readonly slot = new Map<number, number>();
  // A feasible schedule: every step taken holds between these values, so reduced lengths are >= 0.
  private readonly potential: Float64Array;
  private readonly from = new Map<number, Float64Array>();
  private readonly to = new Map<number, Float64Array>();
  private readonly asked = new Map<number, number>();
  private readonly gamma: Float64Array;
  private readonly seen: Int32Array;
  private readonly by: Int32Array;
  // Points no chain of steps joins, either way, have no bound between them.
  private readonly joined: Int32Array;
  private readonly members: number[][];
  private epoch = 0;

  constructor(points: readonly string[]) {
    for (const point of points) {
      if (!this.index.has(point)) {
        this.index.set(point, this.out.length);
        this.out.push({ points: [], lengths: [], steps: [] });
        this.into.push({ points: [], lengths: [], steps: [] });
      }
    }
    const n = this.out.length;
    this.potential = new Float64Array(n);
    this.gamma = new Float64Array(n);
    this.seen = new Int32Array(n);
    this.by = new Int32Array(n);
    this.joined = Int32Array.from({ length: n }, (_, i) => i);
    this.members = Array.from({ length: n }, (_, i) => [i]);
  }

  private root(point: number): number {
    let at = point;
    while (this.joined[at] !== at) {
      const up = this.joined[this.joined[at] as number] as number;
      this.joined[at] = up;
      at = up;
    }
    return at;
  }

  has(point: string): boolean {
    return this.index.has(point);
  }

  /** The most `to - from` can be under every step taken so far. */
  most(from: string, to: string): number {
    const u = this.index.get(from) as number;
    const v = this.index.get(to) as number;
    if (this.root(u) !== this.root(v)) {
      return Number.POSITIVE_INFINITY;
    }
    const p = this.potential;
    const forward = this.from.get(u);
    if (forward !== undefined) {
      return (forward[v] as number) - (p[u] as number) + (p[v] as number);
    }
    const backward = this.to.get(v);
    if (backward !== undefined) {
      return (backward[u] as number) - (p[u] as number) + (p[v] as number);
    }
    // A point asked about again, as a source or a target, is cheaper as one whole tree.
    const sources = (this.asked.get(-1 - v) ?? 0) + 1;
    const targets = (this.asked.get(u) ?? 0) + 1;
    this.asked.set(-1 - v, sources);
    this.asked.set(u, targets);
    if (sources > 1 && sources > targets) {
      const tree = this.shortest(v, this.into, -1, -1);
      this.to.set(v, tree);
      return (tree[u] as number) - (p[u] as number) + (p[v] as number);
    }
    if (targets > 1) {
      const tree = this.shortest(u, this.out, 1, -1);
      this.from.set(u, tree);
      return (tree[v] as number) - (p[u] as number) + (p[v] as number);
    }
    return (this.shortest(u, this.out, 1, v)[v] as number) - (p[u] as number) + (p[v] as number);
  }

  /** Takes the step, or returns the steps it closes a negative cycle with, itself first. */
  add(step: Step<R>): Step<R>[] | null {
    const u = this.index.get(step.from) as number;
    const v = this.index.get(step.to) as number;
    const key = u * this.out.length + v;
    const held = this.slot.get(key);
    const edges = this.out[u] as Edges<R>;
    if ((held !== undefined && (edges.lengths[held] as number) <= step.most) || (u === v && step.most >= 0)) {
      return null;
    }
    if (this.root(u) === this.root(v)) {
      const cycle = this.settle(u, v, step.most);
      if (cycle !== null) {
        return [step, ...cycle];
      }
    } else {
      this.shift(u, v, step.most);
    }
    const back = this.into[v] as Edges<R>;
    if (held === undefined) {
      this.slot.set(key, edges.points.length);
      edges.points.push(v);
      edges.lengths.push(step.most);
      edges.steps.push(step);
      back.points.push(u);
      back.lengths.push(step.most);
      back.steps.push(step);
    } else {
      edges.lengths[held] = step.most;
      edges.steps[held] = step;
      const at = back.points.indexOf(u);
      back.lengths[at] = step.most;
      back.steps[at] = step;
    }
    this.join(u, v);
    this.from.clear();
    this.to.clear();
    return null;
  }

  /** Moves the smaller of two parts no step joins so `v <= u + most` holds, which keeps every step
   * within it: a story told in order then costs a step at a time, not a lowering of all before. */
  private shift(u: number, v: number, most: number): void {
    const p = this.potential;
    const first = (p[u] as number) + most - (p[v] as number);
    if (first < 0) {
      const [a, b] = [this.members[this.root(u)] as number[], this.members[this.root(v)] as number[]];
      for (const at of a.length <= b.length ? a : b) {
        p[at] = (p[at] as number) + (a.length <= b.length ? -first : first);
      }
    }
  }

  private join(u: number, v: number): void {
    const [a, b] = [this.root(u), this.root(v)];
    if (a === b) {
      return;
    }
    const [small, large] =
      (this.members[a] as number[]).length <= (this.members[b] as number[]).length ? [a, b] : [b, a];
    this.joined[small] = large;
    const into = this.members[large] as number[];
    for (const at of this.members[small] as number[]) {
      into.push(at);
    }
    this.members[small] = [];
  }

  /** Lowers the schedule so `v <= u + most` holds too (Cotton and Maler 2006), or returns the
   * path from `v` back to `u` that makes it impossible, leaving the schedule as it was. */
  private settle(u: number, v: number, most: number): Step<R>[] | null {
    const p = this.potential;
    const first = (p[u] as number) + most - (p[v] as number);
    if (first >= 0) {
      return null;
    }
    const mark = ++this.epoch;
    const gamma = this.gamma;
    const seen = this.seen;
    const by = this.by;
    // seen: mark means queued with gamma[i] current; -mark means lowered and settled.
    const lowered: number[] = [];
    const was: number[] = [];
    gamma[v] = first;
    seen[v] = mark;
    by[v] = -1;
    const heap = new Heap();
    heap.push(v, first);
    while (heap.size > 0) {
      const [s, g] = heap.pop();
      if (seen[s] !== mark || g !== gamma[s]) {
        continue;
      }
      if (s === u) {
        for (let i = lowered.length - 1; i >= 0; i--) {
          p[lowered[i] as number] = was[i] as number;
        }
        const steps: Step<R>[] = [];
        for (let at = u; at !== v; at = by[at] as number) {
          const edges = this.out[by[at] as number] as Edges<R>;
          steps.push(edges.steps[this.slot.get((by[at] as number) * this.out.length + at) as number] as Step<R>);
        }
        return steps.reverse();
      }
      seen[s] = -mark;
      lowered.push(s);
      was.push(p[s] as number);
      p[s] = (p[s] as number) + g;
      const edges = this.out[s] as Edges<R>;
      const ps = p[s] as number;
      for (let i = 0; i < edges.points.length; i++) {
        const t = edges.points[i] as number;
        if (seen[t] === -mark) {
          continue;
        }
        const next = ps + (edges.lengths[i] as number) - (p[t] as number);
        if (next < 0 && (seen[t] !== mark || next < (gamma[t] as number))) {
          gamma[t] = next;
          seen[t] = mark;
          by[t] = s;
          heap.push(t, next);
        }
      }
    }
    return null;
  }

  /** Reduced shortest lengths out of `root` (`sign` 1) or into it (-1), by Dijkstra over the
   * schedule; with a `stop`, exact only up to that point. */
  private shortest(root: number, edges: readonly Edges<R>[], sign: 1 | -1, stop: number): Float64Array {
    const p = this.potential;
    const reach = new Float64Array(edges.length).fill(Number.POSITIVE_INFINITY);
    reach[root] = 0;
    const heap = new Heap();
    heap.push(root, 0);
    while (heap.size > 0) {
      const [s, d] = heap.pop();
      if (d !== reach[s]) {
        continue;
      }
      if (s === stop) {
        break;
      }
      const here = edges[s] as Edges<R>;
      const ps = p[s] as number;
      for (let i = 0; i < here.points.length; i++) {
        const t = here.points[i] as number;
        const next = d + (here.lengths[i] as number) + sign * (ps - (p[t] as number));
        if (next < (reach[t] as number)) {
          reach[t] = next;
          heap.push(t, next);
        }
      }
    }
    return reach;
  }
}

interface Edges<R> {
  readonly points: number[];
  readonly lengths: number[];
  readonly steps: Step<R>[];
}

/** A binary min-heap of points by key; a point pushed again keeps its stale entries. */
class Heap {
  private readonly points: number[] = [];
  private readonly keys: number[] = [];

  get size(): number {
    return this.points.length;
  }

  push(point: number, key: number): void {
    const points = this.points;
    const keys = this.keys;
    let at = points.length;
    points.push(point);
    keys.push(key);
    while (at > 0) {
      const up = (at - 1) >> 1;
      if ((keys[up] as number) <= key) {
        break;
      }
      points[at] = points[up] as number;
      keys[at] = keys[up] as number;
      at = up;
    }
    points[at] = point;
    keys[at] = key;
  }

  pop(): [number, number] {
    const points = this.points;
    const keys = this.keys;
    const top: [number, number] = [points[0] as number, keys[0] as number];
    const lastPoint = points.pop() as number;
    const lastKey = keys.pop() as number;
    const n = points.length;
    if (n > 0) {
      let at = 0;
      for (;;) {
        let child = 2 * at + 1;
        if (child >= n) {
          break;
        }
        if (child + 1 < n && (keys[child + 1] as number) < (keys[child] as number)) {
          child++;
        }
        if ((keys[child] as number) >= lastKey) {
          break;
        }
        points[at] = points[child] as number;
        keys[at] = keys[child] as number;
        at = child;
      }
      points[at] = lastPoint;
      keys[at] = lastKey;
    }
    return top;
  }
}
