import {
  dateOf,
  dateText,
  instantText,
  lengthText,
  Network,
  type Step,
  spanOf,
  unitMinutes,
  yearlessOf,
  yearsAfter,
} from "./clock.ts";
import { refusal } from "./errors.ts";
import type { LawForm, LawInput, LawsInput, MomentInput, PredicateKind, Route, Stated } from "./inputs.ts";
import { claimPlan, statedEach } from "./plans.ts";
import {
  appendTo,
  byText,
  COLUMNS,
  DECIMAL,
  type Holding,
  ids,
  isFact,
  latestByName,
  type ReaderCall,
  type Row,
  type ViewRow,
} from "./rows.ts";
import { kindsOf } from "./vocabulary.ts";
import { clipped, isNarration, sameValue } from "./words.ts";
import { knownMoment, landedScene, SlotReading, statesOf, Timeline, type Worlds } from "./worlds.ts";

export function lawPlan(name: string, input: LawInput): unknown {
  const sorted = (list: readonly string[] | undefined): string[] | undefined =>
    list === undefined || list.length === 0 ? undefined : [...new Set(list)].sort();
  const routes =
    input.routes === undefined || input.routes.length === 0
      ? undefined
      : [...input.routes]
          .map((route) => ({ from: route.from, to: route.to, takes: route.takes, oneway: route.oneway === true }))
          .sort((a, b) => byText(a.from + "\u0000" + a.to, b.from + "\u0000" + b.to));
  const terms = Object.fromEntries(
    Object.entries({
      routes,
      apart: input.apart,
      since: input.since,
      unit: input.unit,
      least: input.least,
      most: input.most,
      value: input.value,
      needs: sorted(input.needs),
      excludes: sorted(input.excludes),
      where: sorted(input.where),
    }).filter(([, value]) => value !== undefined),
  );
  return claimPlan(
    ids(name).law,
    { world: input.world, name: input.name },
    {
      world: input.world,
      name: input.name,
      form: input.form,
      predicate: input.predicate,
      means: input.means ?? null,
      terms,
      ...(input.retract === true ? { retract: true } : {}),
      ...(input.declared === undefined ? {} : { declared: input.declared }),
    },
    "law " +
      input.name +
      (input.retract === true ? " withdrawn" : ": " + input.form + " over " + input.predicate) +
      (input.means === undefined ? "" : ", " + input.means),
  );
}

/** The terms a law's form reads, each written as the law verb takes it. */
export function lawRefusal(input: LawInput): string | null {
  const spans: [string, string | undefined][] = [
    ["--apart", input.apart],
    ...(input.routes ?? []).map((route): [string, string] => ["a route's time", route.takes]),
  ];
  for (const [flag, text] of spans) {
    if (text !== undefined && (spanOf(text)?.least ?? null) === null) {
      return flag + " is a length of story time such as 3d, 7h30min or 2 weeks, not " + JSON.stringify(text);
    }
  }
  for (const [flag, text] of [
    ["--least", input.least],
    ["--most", input.most],
  ] as const) {
    if (text !== undefined && !DECIMAL.test(text)) {
      return flag + " takes an exact decimal such as 0 or 12.5, not " + JSON.stringify(text);
    }
  }
  if (input.unit !== undefined && unitMinutes(input.unit) === null) {
    return "--unit takes y, mo, w, d, h or min, not " + JSON.stringify(input.unit);
  }
  if (input.retract === true) {
    return null;
  }
  const needed: Record<LawForm, readonly [boolean, string]> = {
    travel: [(input.routes ?? []).length > 0 || input.apart !== undefined, "a travel law names --routes or --apart"],
    elapsed: [input.since !== undefined, "an elapsed law names the predicate that starts its count, --since"],
    bound: [input.least !== undefined || input.most !== undefined, "a bound names --least, --most or both"],
    requires: [
      (input.needs ?? []).length + (input.excludes ?? []).length > 0,
      "a requires law names what holding the predicate --needs or --excludes",
    ],
  };
  const [given, refused] = needed[input.form];
  return given ? null : refused;
}

export function momentRefusal(input: MomentInput): string | null {
  if (input.on !== undefined && dateOf(input.on) === null && yearlessOf(input.on) === null) {
    return (
      "--on takes a date such as 1872-10-02, 1872-10, 1872-10-02T20:45, --07-07 where no year is stated, or a range a..b, not " +
      JSON.stringify(input.on)
    );
  }
  for (const [flag, text] of [
    ["--gap", input.gap],
    ["--lasts", input.lasts],
  ] as const) {
    if (text !== undefined && spanOf(text) === null) {
      return flag + " takes a length of story time such as 3d, 2h or a range 1d..3d, not " + JSON.stringify(text);
    }
  }
  if (input.gap !== undefined && (input.after ?? []).length === 0) {
    return "--gap measures from the moments this one comes after: name them with --after";
  }
  for (const [before, gap] of Object.entries(input.gaps ?? {})) {
    if (!(input.after ?? []).includes(before)) {
      return "--gaps measures from " + before + ", which --after does not name";
    }
    if (spanOf(gap) === null) {
      return (
        "--gaps takes a length of story time after " + before + ", such as 7d or 1d..3d, not " + JSON.stringify(gap)
      );
    }
  }
  return null;
}

export interface Law {
  readonly name: string;
  readonly form: LawForm;
  readonly predicate: string;
  readonly means: string | null;
  readonly routes: readonly Route[];
  readonly apart: string | null;
  readonly since: string | null;
  readonly unit: string;
  readonly least: string | null;
  readonly most: string | null;
  readonly value: string | null;
  readonly needs: readonly string[];
  readonly excludes: readonly string[];
  readonly where: readonly string[];
}

export function lawsOf(rows: readonly ViewRow[]): Law[] {
  return [...latestByName(rows, "law").values()]
    .filter((row) => row.retract === 0)
    .map((row) => {
      const terms = JSON.parse(row.terms ?? "{}") as Partial<Record<string, unknown>>;
      return {
        name: row.name as string,
        form: row.value as LawForm,
        predicate: row.predicate as string,
        means: row.note,
        routes: (terms["routes"] as Route[] | undefined) ?? [],
        apart: (terms["apart"] as string | undefined) ?? null,
        since: (terms["since"] as string | undefined) ?? null,
        unit: (terms["unit"] as string | undefined) ?? "y",
        least: (terms["least"] as string | undefined) ?? null,
        most: (terms["most"] as string | undefined) ?? null,
        value: (terms["value"] as string | undefined) ?? null,
        needs: (terms["needs"] as string[] | undefined) ?? [],
        excludes: (terms["excludes"] as string[] | undefined) ?? [],
        where: (terms["where"] as string[] | undefined) ?? [],
      };
    })
    .sort((a, b) => byText(a.name, b.name));
}

/** One step of a break: a record of the world, or a claim of the prose being checked. */
export interface Cited {
  readonly says: string;
  readonly at: string | null;
  readonly source: string | null;
  readonly sentence: string | null;
}

/** A set of records the world's laws cannot all keep, each one quoted. */
interface Break {
  readonly law: string | null;
  readonly form: LawForm | "clock";
  readonly subject: string | null;
  readonly at: string;
  readonly reason: string;
  readonly because: readonly Cited[];
}

type Blame = Omit<Break, "reason" | "because"> & { readonly reason?: string | (() => string) };

/** Facts as a law reads them: canon's, and the prose's claims joined to it with their sentences. */
export class Lawbook {
  readonly timeline: Timeline;
  private readonly sentences = new Map<number, string>();
  private readonly cache = new Map<string, Holding | null>();
  private readonly groups = new Map<string, Row[]>();
  private readonly kinds: Map<string, PredicateKind>;

  constructor(
    readonly rows: readonly ViewRow[],
    claims: readonly Stated[],
    at: string | null,
    place: number,
    many: ReadonlySet<string> = new Set(),
  ) {
    const plural = new Set([
      ...many,
      ...rows.filter((row) => row.kind === "facts").map((row) => row.subject + "\u0000" + row.predicate),
    ]);
    const prose = claims.flatMap((stated, index): ViewRow[] => {
      if (stated.denies || !isNarration(stated.voice) || stated.value === null) {
        return [];
      }
      const amount = stated.change && DECIMAL.test(stated.value);
      const written = place + index;
      this.sentences.set(written, stated.sentence);
      const blank = Object.fromEntries(COLUMNS.map((column) => [column, null])) as Record<string, null>;
      return [
        {
          ...blank,
          kind: amount ? "amount" : plural.has(stated.subject + "\u0000" + stated.predicate) ? "facts" : "fact",
          world: "",
          subject: stated.subject,
          predicate: stated.predicate,
          at: stated.at ?? at,
          value: amount ? null : stated.value,
          amount: amount ? stated.value : null,
          note: amount ? stated.sentence : null,
          correct: 0,
          retract: 0,
          written,
          retired: null,
          landed: null,
          adopted: null,
        } as ViewRow,
      ];
    });
    this.rows = [...rows, ...prose];
    this.timeline = new Timeline(this.rows);
    this.kinds = kindsOf(this.rows);
    for (const row of this.rows.filter(isFact)) {
      const key = row.subject + "\u0000" + row.predicate;
      appendTo(this.groups, key, row);
    }
  }

  get proseGiven(): boolean {
    return this.sentences.size > 0;
  }

  /** A subject's holding of a predicate at a moment, or `null` where nothing holds there. */
  holding(subject: string, predicate: string, at: string): Holding | null {
    const key = subject + "\u0000" + predicate + "\u0000" + at;
    if (!this.cache.has(key)) {
      const held = this.readings(subject, predicate)
        .map((reading) => reading.at(at))
        .find((found) => found !== null);
      this.cache.set(key, held ?? null);
    }
    return this.cache.get(key) as Holding | null;
  }

  private readonly read = new Map<string, SlotReading[]>();

  private readings(subject: string, predicate: string): SlotReading[] {
    const key = subject + "\u0000" + predicate;
    let found = this.read.get(key);
    if (found === undefined) {
      const group = this.groups.get(key) ?? [];
      const kind = this.kinds.get(predicate) ?? "changes";
      found = ["fact", "facts", "amount"]
        .map((each) => group.filter((row) => row.kind === each))
        .filter((rows) => rows.length > 0)
        .map((rows) => new SlotReading(this.timeline, rows, kind));
      this.read.set(key, found);
    }
    return found;
  }

  /** Every subject's standing facts of a predicate, by subject. */
  facts(predicate: string): Map<string, Row[]> {
    const found = new Map<string, Row[]>();
    for (const [key, rows] of this.groups) {
      const [subject, held] = key.split("\u0000") as [string, string];
      if (held === predicate) {
        found.set(
          subject,
          rows.filter((row) => row.retract === 0 && this.timeline.has(row.at as string)),
        );
      }
    }
    return new Map([...found].sort(([a], [b]) => byText(a, b)));
  }

  /** The one narrated value a holding states, or `null` where it is contested, voiced or many. */
  plain(holding: Holding | null): string | null {
    if (holding === null || holding.contested || holding.values.length !== 1) {
      return null;
    }
    return holding.stated.every((statement) => isNarration(statement.voice)) ? (holding.values[0] ?? null) : null;
  }

  /** Whether the subject holds every `predicate=value` (or any value of a bare predicate) there. */
  holdsAll(subject: string, tests: readonly string[], at: string): boolean {
    return tests.every((test) => this.holdsOne(subject, test, at));
  }

  /** Whether the subject meets a test there: a holding, or a payment, as `purse -2`, that its
   * amounts changed by at least that much at that very moment. */
  meets(subject: string, test: string, at: string): boolean {
    const paid = PAYMENT.exec(test);
    if (paid === null) {
      return this.holdsOne(subject, test, at);
    }
    const moved = (this.groups.get(subject + "\u0000" + paid[1]) ?? [])
      .filter((row) => row.kind === "amount" && row.retract === 0 && row.at === at)
      .reduce((total, row) => total + Number(row.amount ?? 0), 0);
    return paid[2] === "-" ? moved <= -Number(paid[3]) : moved >= Number(paid[3]);
  }

  holdsOne(subject: string, test: string, at: string): boolean {
    const equals = test.indexOf("=");
    const predicate = equals < 0 ? test : test.slice(0, equals);
    const held = this.holding(subject, predicate, at);
    if (held === null || held.contested) {
      return false;
    }
    return equals < 0 || held.values.some((value) => value !== null && sameValue(value, test.slice(equals + 1)));
  }

  cite(subject: string, holding: Holding): Cited[] {
    return holding.stated.map((statement) => ({
      says:
        subject +
        " " +
        holding.predicate +
        (statement.value === null ? "" : " " + JSON.stringify(statement.value)) +
        " at " +
        statement.at,
      at: statement.at,
      source: statement.source,
      sentence: null,
    }));
  }

  citeRow(row: Row): Cited {
    const value = row.kind === "amount" ? row.amount : row.value;
    return {
      says: row.subject + " " + row.predicate + (value === null ? "" : " " + JSON.stringify(value)) + " at " + row.at,
      at: row.at,
      source: row.source,
      sentence: this.sentences.get(row.written) ?? null,
    };
  }

  /** The sentence a holding's statements rest on, where one is prose under check. */
  citeHolding(subject: string, holding: Holding): Cited[] {
    const rows = (this.groups.get(subject + "\u0000" + holding.predicate) ?? []).filter((row) =>
      holding.stated.some(
        (statement) => statement.at === row.at && statement.value === (row.kind === "amount" ? row.amount : row.value),
      ),
    );
    return rows.length > 0 ? rows.map((row) => this.citeRow(row)) : this.cite(subject, holding);
  }
}

export const ZERO = "0";

export function begins(moment: string): string {
  return "b\u0000" + moment;
}

export function ends(moment: string): string {
  return "e\u0000" + moment;
}

// One unknown year per line of story time, the start of the year its yearless dates fall in.
function yearOf(line: string): string {
  return "y\u0000" + line;
}

/** Story time as a temporal network, taking each step a law asks and recording what breaks it. */
export class StoryClock {
  readonly network: Network<Cited>;
  readonly breaks: Break[] = [];
  private readonly unsaid = new Set<Cited>();

  constructor(
    private readonly book: Lawbook,
    private readonly doubted: ReadonlySet<string> = new Set(),
  ) {
    const moments = [...book.timeline.moments.keys()].sort();
    const years = [...new Set(moments.map((moment) => yearOf(book.timeline.lineOf(moment))))];
    this.network = new Network([ZERO, ...years, ...moments.flatMap((moment) => [begins(moment), ends(moment)])]);
    // In story order a step lands on a moment nothing later hangs from yet, so it settles cheaply.
    const order = book.timeline.storyOrder().filter((moment) => book.timeline.moments.has(moment));
    const placed = new Set(order);
    for (const moment of [...order, ...moments.filter((each) => !placed.has(each))]) {
      this.place(moment, book.timeline.moments.get(moment) as Row);
    }
  }

  /** `later - earlier >= least`, said by `because`; a step that cannot hold is a break. */
  atLeast(earlier: string, later: string, least: number, because: Cited, blame: Blame): boolean {
    return this.take({ from: later, to: earlier, most: -least, because }, blame);
  }

  atMost(earlier: string, later: string, most: number, because: Cited, blame: Blame): boolean {
    return this.take({ from: earlier, to: later, most, because }, blame);
  }

  /** The calendar dates a moment can start between, in words. */
  dates(moment: string): string {
    const earliest = -this.network.most(begins(moment), ZERO);
    const latest = this.network.most(ZERO, begins(moment));
    if (earliest === Number.NEGATIVE_INFINITY && latest === Number.POSITIVE_INFINITY) {
      return "on no date story time fixes";
    }
    if (dateText(earliest) === dateText(latest - 1)) {
      return "on " + dateText(earliest);
    }
    return (
      (earliest === Number.NEGATIVE_INFINITY ? "" : "no earlier than " + dateText(earliest)) +
      (earliest !== Number.NEGATIVE_INFINITY && latest !== Number.POSITIVE_INFINITY ? " and " : "") +
      (latest === Number.POSITIVE_INFINITY ? "" : "no later than " + dateText(latest - 1))
    );
  }

  /** What story time allows `later - earlier` to be, in words. */
  allows(earlier: string, later: string): string {
    const least = -this.network.most(later, earlier);
    const most = this.network.most(earlier, later);
    return (
      (least === Number.NEGATIVE_INFINITY ? "any length" : "at least " + lengthText(least)) +
      (most === Number.POSITIVE_INFINITY ? "" : " and at most " + lengthText(most))
    );
  }

  /** Whether `later - earlier` can reach `least` under every step taken. */
  canReach(earlier: string, later: string, least: number): boolean {
    return this.network.most(earlier, later) >= least;
  }

  private take(step: Step<Cited>, blame: Blame): boolean {
    if (blame.law === null && this.doubted.has(step.because.says)) {
      return true;
    }
    const cycle = this.network.add(step);
    if (cycle === null) {
      return true;
    }
    const slack = cycle.reduce((total, taken) => total + taken.most, 0);
    const because = [...new Map(cycle.map((taken) => [taken.because.says, taken.because])).values()].filter(
      (cited) => !this.unsaid.has(cited),
    );
    const { reason, ...placed } = blame;
    this.breaks.push({
      ...placed,
      reason:
        ((typeof reason === "function" ? reason() : reason) ?? "these cannot all hold") +
        ", " +
        lengthText(-slack) +
        " short",
      because,
    });
    return false;
  }

  private place(moment: string, row: Row): void {
    const terms = JSON.parse(row.terms ?? "{}") as {
      on?: string;
      gap?: string;
      gaps?: Record<string, string>;
      lasts?: string;
    };
    const blame = { law: null, form: "clock", subject: null, at: moment } as const;
    const said = (text: string): Cited => ({
      says: "moment " + moment + text,
      at: moment,
      source: null,
      sentence: null,
    });
    const ordered = said(" starts before it ends");
    this.unsaid.add(ordered);
    this.atLeast(begins(moment), ends(moment), 0, ordered, blame);
    // A moment nothing lies within is an instant unless it says how long it lasts.
    const lasts = spanOf(terms.lasts ?? (this.book.timeline.isCoarse(moment) ? "0.." : "0"));
    const lasting = said(terms.lasts === undefined ? " is an instant" : " lasts " + terms.lasts);
    if (lasts?.least !== null && lasts?.least !== undefined) {
      this.atLeast(begins(moment), ends(moment), lasts.least, lasting, blame);
    }
    if (lasts?.most !== null && lasts?.most !== undefined) {
      this.atMost(begins(moment), ends(moment), lasts.most, lasting, blame);
    }
    if (row.within !== null && this.network.has(begins(row.within))) {
      const inside = said(" is within " + row.within);
      this.atLeast(begins(row.within), begins(moment), 0, inside, blame);
      this.atLeast(ends(moment), ends(row.within), 0, inside, blame);
    }
    for (const before of JSON.parse(row.after ?? "[]") as string[]) {
      if (!this.network.has(ends(before))) {
        continue;
      }
      const given = terms.gaps?.[before] ?? terms.gap;
      const gap = given === undefined ? null : spanOf(given);
      const after = said(" comes " + (given === undefined ? "after " : given + " after ") + before);
      this.atLeast(ends(before), begins(moment), gap?.least ?? 0, after, blame);
      if (gap?.most !== null && gap?.most !== undefined) {
        this.atMost(ends(before), begins(moment), gap.most, after, blame);
      }
    }
    const on = terms.on === undefined ? null : dateOf(terms.on);
    if (on !== null) {
      // A date says when the moment starts: at its minute, or within its day, month or year.
      const dated = said(" falls on " + terms.on);
      this.atLeast(ZERO, begins(moment), on[0], dated, blame);
      this.atMost(ZERO, begins(moment), on[1] - on[0] === 1 ? on[0] : on[1], dated, blame);
    }
    const yearless = terms.on === undefined || on !== null ? null : yearlessOf(terms.on);
    if (yearless !== null) {
      const year = yearOf(this.book.timeline.lineOf(moment));
      const dated = said(" falls on " + terms.on + " of the one year its line of story time names none for");
      this.atLeast(year, begins(moment), yearless[0], dated, blame);
      this.atMost(year, begins(moment), yearless[1], dated, blame);
    }
  }
}

/** The fastest way between any two places over a travel law's routes, which chain. */
function fewestMinutes(routes: readonly Route[], apart: string | null, places: readonly string[]) {
  const all = [...new Set([...places, ...routes.flatMap((route) => [route.from, route.to])])].sort();
  const at = new Map(all.map((place, index) => [place, index]));
  const n = all.length;
  const least = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : Infinity)));
  const via = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => [i, j]));
  for (const route of routes) {
    const minutes = spanOf(route.takes)?.least ?? 0;
    const i = at.get(route.from) as number;
    const j = at.get(route.to) as number;
    const ways: [number, number][] =
      route.oneway === true
        ? [[i, j]]
        : [
            [i, j],
            [j, i],
          ];
    for (const [a, b] of ways) {
      const row = least[a] as number[];
      row[b] = Math.min(row[b] as number, minutes);
    }
  }
  for (let k = 0; k < n; k++) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const through = (least[i]?.[k] as number) + (least[k]?.[j] as number);
        if (through < (least[i]?.[j] as number)) {
          (least[i] as number[])[j] = through;
          (via[i] as number[][])[j] = [
            ...((via[i] as number[][])[k] as number[]),
            ...((via[k] as number[][])[j] as number[]).slice(1),
          ];
        }
      }
    }
  }
  const gap = apart === null ? 1 : (spanOf(apart)?.least ?? 1);
  return (from: string, to: string): [number, string] => {
    const i = at.get(from) as number;
    const j = at.get(to) as number;
    const minutes = least[i]?.[j] as number;
    if (minutes === Infinity) {
      return [gap, from + " and " + to + " lie apart, at least " + lengthText(gap) + " between them"];
    }
    const path = ((via[i] as number[][])[j] as number[]).map((place) => all[place] as string);
    return [minutes, path.join(" to ") + " takes at least " + lengthText(minutes)];
  };
}

interface Placed {
  readonly at: string;
  readonly value: string;
  readonly cited: Cited[];
}

/** Each moment a subject's predicate is stated at, with the one narrated value standing there. */
function placements(book: Lawbook, subject: string, rows: readonly Row[]): Placed[] {
  const moments = [...new Set(rows.map((row) => row.at as string))].sort();
  return moments.flatMap((at) => {
    const holding = book.holding(subject, rows[0]?.predicate as string, at);
    const value = book.plain(holding);
    if (holding === null || value === null || holding.from !== at) {
      return [];
    }
    const here = rows.filter((row) => row.at === at && row.value !== null && sameValue(row.value, value));
    return [{ at, value, cited: here.map((row) => book.citeRow(row)) }];
  });
}

function travelBreaks(book: Lawbook, clock: StoryClock, law: Law): void {
  const said: Cited = { says: "law " + law.name + lawGloss(law), at: null, source: null, sentence: null };
  const order = new Map(book.timeline.storyOrder().map((at, index) => [at, index]));
  for (const [subject, rows] of book.facts(law.predicate)) {
    const placed = placements(book, subject, rows);
    const journey = fewestMinutes(
      law.routes,
      law.apart,
      placed.map((entry) => entry.value),
    );
    const waiting: [Placed, Placed][] = [];
    const blame = (at: string) => ({ law: law.name, form: law.form, subject, at }) as const;
    const step = (from: Placed, to: Placed): void => {
      const [minutes, route] = journey(from.value, to.value);
      const how: Cited = { ...said, says: said.says + ": " + route };
      const reason = () =>
        subject +
        ": the journey from " +
        from.value +
        " at " +
        from.at +
        " to " +
        to.value +
        " at " +
        to.at +
        " takes at least " +
        lengthText(minutes) +
        ", and story time allows " +
        clock.allows(begins(from.at), ends(to.at));
      if (!clock.atLeast(begins(from.at), ends(to.at), minutes, how, { ...blame(to.at), reason })) {
        ((clock.breaks.at(-1) as Break).because as Cited[]).push(...from.cited, ...to.cited);
      }
    };
    const before = (a: Placed, b: Placed): boolean => book.timeline.standsAfter(b.at, a.at);
    const sorted = [...placed].sort((a, b) => (order.get(a.at) ?? 0) - (order.get(b.at) ?? 0));
    // Scanned back in story order, a stay between two others is met before the earlier one.
    const latest = new Map<Placed, Placed[]>();
    for (const [index, to] of sorted.entries()) {
      const found: Placed[] = [];
      for (const from of sorted.slice(0, index).reverse()) {
        if (before(from, to) && !found.some((nearer) => before(from, nearer))) {
          found.push(from);
        }
      }
      latest.set(to, found);
    }
    for (const [index, one] of placed.entries()) {
      for (const other of placed.slice(index + 1)) {
        const [from, to] = before(other, one) ? [other, one] : [one, other];
        if (from.value === to.value || !book.holdsAll(subject, law.where, from.at)) {
          continue;
        }
        if (!before(from, to)) {
          waiting.push([from, to]);
        } else if (latest.get(to)?.includes(from)) {
          // Routes chain by shortest path, so the legs between stays imply every longer journey.
          step(from, to);
        }
      }
    }
    unorderedTravel(clock, waiting, journey, step, (a, b) => {
      clock.breaks.push({
        ...blame(b.at),
        reason:
          subject +
          ": in " +
          a.value +
          " at " +
          a.at +
          " and in " +
          b.value +
          " at " +
          b.at +
          ", and story time leaves too little between them for either journey",
        because: [{ ...said, says: said.says + ": " + journey(a.value, b.value)[1] }, ...a.cited, ...b.cited],
      });
    });
  }
}

/** Two stays neither story order nor the calendar sets apart: the journey that fits is taken. */
function unorderedTravel(
  clock: StoryClock,
  waiting: [Placed, Placed][],
  journey: (from: string, to: string) => [number, string],
  step: (from: Placed, to: Placed) => void,
  neither: (a: Placed, b: Placed) => void,
): void {
  let left = waiting;
  let moved = true;
  while (moved) {
    moved = false;
    const still: [Placed, Placed][] = [];
    for (const [a, b] of left) {
      const forward = clock.canReach(begins(a.at), ends(b.at), journey(a.value, b.value)[0]);
      const backward = clock.canReach(begins(b.at), ends(a.at), journey(b.value, a.value)[0]);
      if (forward && backward) {
        still.push([a, b]);
      } else if (forward) {
        step(a, b);
        moved = true;
      } else if (backward) {
        step(b, a);
        moved = true;
      } else {
        neither(a, b);
        moved = true;
      }
    }
    left = still;
  }
}

const UNIT_NAMES: Readonly<Record<string, string>> = {
  y: "years",
  mo: "months",
  w: "weeks",
  d: "days",
  h: "hours",
  min: "minutes",
};

function elapsedBreaks(book: Lawbook, clock: StoryClock, law: Law): void {
  const unit = unitMinutes(law.unit) as number;
  const counted = UNIT_NAMES[law.unit] ?? law.unit;
  const said: Cited = { says: "law " + law.name + lawGloss(law), at: null, source: null, sentence: null };
  for (const [subject, rows] of book.facts(law.predicate)) {
    for (const entry of placements(book, subject, rows)) {
      if (!DECIMAL.test(entry.value) || !book.holdsAll(subject, law.where, entry.at)) {
        continue;
      }
      const origin = book.holding(subject, law.since as string, entry.at);
      const start = book.plain(origin);
      if (origin === null || start === null) {
        continue;
      }
      const count = Number(entry.value);
      const least = count * unit;
      const most = (Math.floor(count) + 1) * unit - 1;
      const because = {
        ...said,
        says: said.says + ": " + law.predicate + " counts " + counted + " since " + law.since,
      };
      const date = dateOf(start);
      const moment = book.timeline.has(start) ? start : (origin.stated[0]?.at as string);
      const allowed =
        date === null
          ? "story time between them allows " + clock.allows(ends(moment), begins(entry.at))
          : entry.at + " falls " + clock.dates(entry.at);
      const blame = {
        law: law.name,
        form: law.form,
        subject,
        at: entry.at,
        reason:
          subject +
          ": " +
          law.predicate +
          " " +
          entry.value +
          " " +
          counted +
          " at " +
          entry.at +
          ", counted from " +
          law.since +
          " " +
          start +
          ", and " +
          allowed,
      } as const;
      const before = clock.breaks.length;
      const yearly = unit === unitMinutes("y") && Number.isInteger(count);
      if (date !== null) {
        clock.atLeast(ZERO, ends(entry.at), yearly ? yearsAfter(date[0], count) : date[0] + least, because, blame) &&
          clock.atMost(
            ZERO,
            begins(entry.at),
            yearly ? yearsAfter(date[1], count + 1) - 1 : date[1] + most,
            because,
            blame,
          );
      } else {
        clock.atLeast(begins(moment), ends(entry.at), least, because, blame) &&
          clock.atMost(ends(moment), begins(entry.at), most, because, blame);
      }
      for (const fresh of clock.breaks.slice(before)) {
        (fresh.because as Cited[]).push(...entry.cited, ...book.citeHolding(subject, origin));
      }
    }
  }
}

function boundBreaks(book: Lawbook, law: Law, breaks: Break[]): void {
  const order = book.timeline.storyOrder().filter((moment) => !book.timeline.isCoarse(moment));
  for (const [subject] of book.facts(law.predicate)) {
    let out = false;
    for (const at of order) {
      const holding = book.holding(subject, law.predicate, at);
      const value = holding === null || holding.contested ? null : (holding.values[0] ?? null);
      if (holding === null || value === null || !DECIMAL.test(value) || !book.holdsAll(subject, law.where, at)) {
        continue;
      }
      const under = law.least !== null && Number(value) < Number(law.least);
      const over = law.most !== null && Number(value) > Number(law.most);
      const entering = (under || over) && !out;
      out = under || over;
      if (!entering) {
        continue;
      }
      breaks.push({
        law: law.name,
        form: law.form,
        subject,
        at,
        reason:
          subject +
          ": " +
          law.predicate +
          " " +
          value +
          " at " +
          at +
          ", " +
          (under ? "below the least, " + law.least : "above the most, " + law.most),
        because: [
          { says: "law " + law.name + lawGloss(law), at: null, source: null, sentence: null },
          ...book.citeHolding(subject, holding),
        ],
      });
    }
  }
}

/** A test met by paying at the moment itself, not by a holding: `purse -2`, `fame +1`. */
const PAYMENT = /^(.+?)\s*([+-])\s*(\d+(?:\.\d+)?)$/;

function testedPredicate(test: string): string {
  return PAYMENT.exec(test)?.[1] ?? (test.split("=")[0] as string);
}

function testText(test: string): string {
  return PAYMENT.test(test) ? "a payment of " + test + " there" : test;
}

function requiresBreaks(book: Lawbook, law: Law, breaks: Break[]): void {
  for (const [subject, rows] of book.facts(law.predicate)) {
    const moments = [...new Set(rows.map((row) => row.at as string))].sort();
    for (const at of moments) {
      const holding = book.holding(subject, law.predicate, at);
      const triggered =
        holding !== null &&
        !holding.contested &&
        (law.value === null || holding.values.some((value) => value !== null && sameValue(value, law.value as string)));
      if (!triggered || holding.from !== at || !book.holdsAll(subject, law.where, at)) {
        continue;
      }
      const missing = law.needs.filter((test) => !book.meets(subject, test, at));
      const present = law.excludes.filter((test) => book.meets(subject, test, at));
      if (missing.length === 0 && present.length === 0) {
        continue;
      }
      const held = [...missing, ...present].flatMap((test) => {
        const found = book.holding(subject, testedPredicate(test), at);
        return found === null ? [] : book.citeHolding(subject, found);
      });
      breaks.push({
        law: law.name,
        form: law.form,
        subject,
        at,
        reason:
          subject +
          ": " +
          law.predicate +
          (law.value === null ? "" : "=" + law.value) +
          " at " +
          at +
          (missing.length > 0 ? " without " + missing.map(testText).join(", ") : "") +
          (missing.length > 0 && present.length > 0 ? " and" : "") +
          (present.length > 0 ? " with " + present.map(testText).join(", ") : ""),
        because: [
          { says: "law " + law.name + lawGloss(law), at: null, source: null, sentence: null },
          ...book.citeHolding(subject, holding),
          ...held,
        ],
      });
    }
  }
}

function lawGloss(law: Law): string {
  return law.means === null ? "" : " (" + law.means + ")";
}

/** A break as the reader lists it: one reading moments whose story time itself breaks follows
 * from that break, and may vanish once it is mended. */
export type Listed = Omit<Break, "subject"> & { readonly subjects: readonly string[]; readonly follows: string | null };

export function namesText(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " and " + names.at(-1);
}

function momentsOf(found: Break): Set<string> {
  return new Set([
    found.at,
    ...found.because.filter((cited) => cited.says.startsWith("moment ")).map((cited) => cited.at as string),
  ]);
}

function lawBreaks(book: Lawbook, laws: readonly Law[], doubted: ReadonlySet<string>): [Break[], Break[]] {
  const clock = new StoryClock(book, doubted);
  const breaks: Break[] = [];
  for (const law of laws) {
    if (law.form === "travel") {
      travelBreaks(book, clock, law);
    } else if (law.form === "elapsed") {
      elapsedBreaks(book, clock, law);
    } else if (law.form === "bound") {
      boundBreaks(book, law, breaks);
    } else {
      requiresBreaks(book, law, breaks);
    }
  }
  return [
    clock.breaks.filter((found) => found.law === null),
    [...clock.breaks.filter((found) => found.law !== null), ...breaks],
  ];
}

function breakKey(found: Break): string {
  return [found.law, found.subject, found.at].join("\u0001");
}

/** Every break of a world's laws; a law's break follows from a break of story time when it
 * vanishes once every step of those calendar breaks is set aside. */
export function breaksOf(book: Lawbook, laws: readonly Law[]): Listed[] {
  const [calendar, kept] = lawBreaks(book, laws, new Set());
  const doubted = new Set(
    calendar.flatMap((found) => found.because.filter((cited) => cited.says.startsWith("moment ")).map((c) => c.says)),
  );
  const standing = new Set(doubted.size === 0 ? kept.map(breakKey) : lawBreaks(book, laws, doubted)[1].map(breakKey));
  const roots: (readonly [string, Set<string>])[] = [];
  const merged = new Map<string, Listed>();
  for (const found of [...calendar, ...kept]) {
    const moments = momentsOf(found);
    const near = roots.find(([, held]) => [...moments].some((moment) => held.has(moment)));
    const root = found.law === null ? near : standing.has(breakKey(found)) ? undefined : (near ?? roots[0]);
    if (found.law === null && near === undefined) {
      roots.push([found.at, moments]);
    }
    const { subject, ...rest } = found;
    const alike = subject === null ? rest.reason : rest.reason.split(subject).join("\u0000");
    const key = [found.law, found.at, alike, ...[...moments].sort()].join("\u0001");
    const held = merged.get(key);
    const subjects = [...(held?.subjects ?? []), ...(subject === null ? [] : [subject])];
    merged.set(key, {
      ...(held ?? { ...rest, follows: root?.[0] ?? null }),
      subjects,
      reason: subject === null ? rest.reason : alike.split("\u0000").join(namesText(subjects)),
    });
  }
  return [...merged.values()];
}

export function breakLine(found: Listed): string {
  return [
    "- " +
      (found.law === null ? "story time" : "law " + found.law) +
      " breaks at " +
      found.at +
      (found.follows === null ? "" : ", following the break of story time at " + found.follows) +
      ": " +
      found.reason,
    ...found.because.map(
      (cited) =>
        "    " +
        cited.says +
        (cited.source === null ? "" : ", stated at " + cited.source) +
        (cited.sentence === null ? "" : ', in "' + clipped(cited.sentence) + '"'),
    ),
  ].join("\n");
}

export function answerLaws(call: ReaderCall<LawsInput>, worlds: Worlds): unknown {
  const { world, law: named, scene: sceneName, at: asked, states: given } = call.arguments;
  const now = worlds.view(world, null);
  const timeline = new Timeline(now);
  const scene = sceneName === undefined ? undefined : landedScene(now, world, sceneName);
  const at = asked ?? (scene?.at as string | undefined) ?? null;
  if (at !== null) {
    knownMoment(timeline, world, at);
  }
  const claims =
    given !== undefined && given.length > 0 ? given.flatMap(statedEach) : scene === undefined ? [] : statesOf(scene);
  if (claims.length > 0 && at === null) {
    return refusal("prose claims are read at a moment: name the scene with --scene, or its moment with --at", {});
  }
  const laws = lawsOf(now).filter((law) => named === undefined || law.name === named);
  if (named !== undefined && laws.length === 0) {
    return refusal("world " + world + " has no law " + named, { law: named });
  }
  const book = new Lawbook(now, claims, at, worlds.next());
  const found = breaksOf(book, laws).filter(
    (each) => !book.proseGiven || each.because.some((cited) => cited.sentence !== null),
  );
  const following = found.filter((each) => each.follows !== null).length;
  const head =
    found.length +
    " break(s) of " +
    laws.length +
    " law(s) in " +
    world +
    (book.proseGiven ? ", where the prose's claims take part" : "") +
    (following > 0 ? ", " + following + " of them following from a break of story time itself" : "");
  return {
    kind: "answer",
    text: [head, ...found.map(breakLine)].join("\n"),
    data: { world, laws, breaks: found },
  };
}

/** When a moment can start, to the minute, in UTC; a date pins it within its minute or its day. */
export function fallsOn(clock: StoryClock, moment: string): string {
  const earliest = -clock.network.most(begins(moment), ZERO);
  const latest = clock.network.most(ZERO, begins(moment));
  if (latest === earliest) {
    return "at " + instantText(earliest);
  }
  if (earliest % 1440 === 0 && latest - earliest === 1440) {
    return "on " + dateText(earliest);
  }
  if (earliest === Number.NEGATIVE_INFINITY && latest === Number.POSITIVE_INFINITY) {
    return "on no date the timeline fixes";
  }
  const from = earliest === Number.NEGATIVE_INFINITY ? null : instantText(earliest);
  const to = latest === Number.POSITIVE_INFINITY ? null : instantText(latest);
  return from === null ? "no later than " + to : to === null ? "no earlier than " + from : from + " to " + to;
}

/** How long after the first moment declared a moment can start, where nothing is dated. */
export function fallsAfter(clock: StoryClock, anchor: string, moment: string): string {
  if (moment === anchor) {
    return "first";
  }
  const least = -clock.network.most(begins(moment), begins(anchor));
  const most = clock.network.most(begins(anchor), begins(moment));
  const length = least === most ? lengthText(least) : clock.allows(begins(anchor), begins(moment));
  return length + " after " + anchor;
}
