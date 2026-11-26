import type {
  Column,
  Derive,
  Finding,
  Formula,
  Hole,
  Learn,
  Model,
  Point,
  Pred,
  Query,
  Scope,
  Sheet,
  Slot,
  Stmt,
  Term,
} from "./model.js";
import { mindOf, WORKSPACE } from "./model.js";

export interface Features {
  readonly sheets: boolean;
  readonly points: boolean;
  readonly holes: boolean;
  readonly open: boolean;
  readonly voices: boolean;
  readonly until: boolean;
  readonly aggregates: boolean;
  readonly findings: boolean;
  readonly sums: boolean;
  readonly scopes: boolean;
  readonly ranks: boolean;
  readonly minds: boolean;
}

export const ALL: Features = {
  sheets: true,
  points: true,
  holes: true,
  open: true,
  voices: true,
  until: true,
  aggregates: true,
  findings: true,
  sums: true,
  scopes: true,
  ranks: true,
  minds: true,
};

/** Every third seed leaves out the dimension, whose slots no hole takes, to feed the solver. */
export function featuresOf(seed: number): Features {
  return seed % 3 === 0 ? { ...ALL, points: false, minds: false } : ALL;
}

/** A small, seeded generator (mulberry32), so a seed names one case on every machine. */
export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(xs: readonly T[]): T {
    return xs[Math.floor(this.next() * xs.length)] as T;
  }
  subset<T>(xs: readonly T[], max: number): T[] {
    const out: T[] = [];
    for (const x of xs) {
      if (out.length < max && this.chance(0.4)) {
        out.push(x);
      }
    }
    return out;
  }
}

const ITEMS = ["a", "b", "c", "d"];
const TEXTS = ["red", "blue", "green"];
const AMOUNTS = ["1", "2", "0.5", "-1", "3"];
const HEAD = ["x", "y", "z"];
const PERSONS = ["ann", "bob"];

interface Bound {
  readonly points?: readonly string[];
  readonly items: readonly string[];
  readonly texts: readonly string[];
  readonly fresh: number;
  /** Whether a function may be called: never inside a derive, where it would bound no recursion. */
  readonly fns?: boolean;
}

/** Draws one case: a vocabulary, the statements of a document and the questions asked of them. */
export function generate(seed: number, features: Features = ALL): Model {
  const r = new Rng(seed);
  const items = ITEMS.slice(0, r.int(2, 4));
  const points: Point[] = [];
  if (features.points && r.chance(0.6)) {
    const n = r.int(2, 4);
    for (let i = 1; i <= n; i++) {
      const earlier = points.map((p) => p.name);
      const after = i === 1 ? [] : r.chance(0.7) ? [earlier[earlier.length - 1] as string] : r.subset(earlier, 2);
      points.push({ name: "p" + i, after });
    }
  }
  const sheets: Sheet[] = [];
  if (features.sheets && r.chance(0.6)) {
    const n = r.int(2, 4);
    for (let i = 0; i < n; i++) {
      const earlier = sheets.map((s) => s.name);
      sheets.push({ name: "s" + i, bases: i === 0 ? [] : r.subset(earlier, 2) });
    }
  }
  const preds: Pred[] = [];
  const npreds = r.int(1, 4);
  for (let i = 0; i < npreds; i++) {
    const over = points.length > 0 && r.chance(0.7);
    if (features.sums && r.chance(0.15)) {
      preds.push({
        name: "s" + i,
        arity: 1,
        valued: true,
        card: "sum",
        open: false,
        over,
        ...(over && r.chance(0.5) ? { persistence: r.pick(["inertial", "pointwise", "fixed"] as const) } : {}),
      });
      continue;
    }
    const valued = r.chance(0.45);
    const kinds = valued
      ? (["inertial", "pointwise", "fixed"] as const)
      : (["inertial", "pointwise", "fixed", "once"] as const);
    preds.push({
      name: (valued ? "v" : "e") + i,
      arity: r.int(1, 2),
      valued,
      card: r.chance(0.5) ? "one" : "many",
      open: features.open && r.chance(0.15),
      over,
      ...(over && r.chance(0.5) ? { persistence: r.pick(kinds) } : {}),
    });
  }
  const rank = features.ranks && r.chance(0.3) ? ["author", "turn"] : [];
  const holed = new Set(
    preds.filter((p) => features.holes && p.valued && p.card === "one" && !p.over).map((p) => p.name),
  );
  const derives: Derive[] = [];
  const nderives = r.int(1, 3);
  const heads = Array.from({ length: nderives }, (_, i) => ({ name: "d" + i, arity: r.int(1, 2) }));
  const contexts = [WORKSPACE, ...sheets.map((s) => "sheet(" + s.name + ")")];
  const g = new Gen(r, preds, heads, items, points, contexts, features.aggregates, holed);
  for (const h of heads) {
    const bodies: Formula[] = [];
    const n = r.int(1, 2);
    for (let i = 0; i < n; i++) {
      bodies.push(g.body(HEAD.slice(0, h.arity)));
    }
    derives.push({ ...h, bodies });
  }
  const stmtContexts = sheets.length > 0 ? contexts.slice(1) : [WORKSPACE];
  const stmts: Stmt[] = [];
  const nstmts = r.int(0, 12);
  const voiced = features.voices && rank.length === 0 && r.chance(0.3);
  for (let i = 0; i < nstmts; i++) {
    if (stmts.length > 0 && r.chance(0.08)) {
      stmts.push({ ...r.pick(stmts), ctx: r.pick(stmtContexts) });
      continue;
    }
    const p = r.pick(preds);
    const persistence = p.persistence ?? "inertial";
    const scoped = features.scopes && p.over && persistence === "pointwise" && r.chance(0.4);
    const at = p.over && !scoped ? r.pick(points) : undefined;
    const later = at === undefined ? [] : points.filter((q) => q.name !== at.name && reaches(points, at.name, q.name));
    const inertial = p.over && persistence === "inertial" && p.card !== "sum";
    const sum = p.card === "sum";
    stmts.push({
      ctx: r.pick(stmtContexts),
      p: p.name,
      args: Array.from({ length: p.arity }, () => r.pick(items)),
      ...(p.valued ? { value: sum ? r.pick(AMOUNTS) : r.pick(TEXTS) } : {}),
      ...(at === undefined ? {} : { at: at.name }),
      ...(scoped ? { scope: scopeOf(r, points) } : {}),
      ...(features.until && inertial && later.length > 0 && r.chance(0.25) ? { until: r.pick(later).name } : {}),
      ...(voiced && r.chance(0.5) ? { voice: r.pick(["ann", "bob"]) } : {}),
      ...(rank.length > 0 && p.card === "one" && p.valued && r.chance(0.7)
        ? { from: { kind: r.pick(rank), ...(r.chance(0.7) ? { n: r.int(1, 3) } : {}) } }
        : {}),
      ...(sum && r.chance(0.8) ? { note: "n" + i } : {}),
    });
  }
  const unsays: Slot[] = [];
  for (const s of sheets) {
    if (s.bases.length > 0 && stmts.length > 0 && r.chance(0.4)) {
      const t = r.pick(stmts);
      const p = preds.find((x) => x.name === t.p) as Pred;
      if (!(p.valued && p.card !== "one")) {
        unsays.push({
          ctx: "sheet(" + s.name + ")",
          p: t.p,
          args: t.args,
          ...(t.at === undefined ? {} : { at: t.at }),
        });
      }
    }
  }
  const holes: Hole[] = [];
  if (features.holes) {
    for (const p of preds) {
      if (holed.has(p.name) && r.chance(0.4)) {
        const args = Array.from({ length: p.arity }, () => r.pick(items));
        const stated = stmts.some((s) => s.p === p.name && s.args.join(",") === args.join(","));
        if (!stated) {
          const ctx = r.pick(stmtContexts);
          if (r.chance(0.4)) {
            holes.push({ ctx, p: p.name, args, fill: r.pick(TEXTS) });
          } else if (r.chance(0.8)) {
            holes.push({ ctx, p: p.name, args, candidates: TEXTS.filter((t, i) => i === 0 || r.chance(0.6)) });
          } else {
            holes.push({ ctx, p: p.name, args });
          }
        }
      }
    }
  }
  const minds = features.minds && points.length > 0 && r.chance(0.5);
  const learns: Learn[] = [];
  const queryContexts = sheets.length > 0 ? stmtContexts : [WORKSPACE];
  if (minds) {
    const learnable = preds.filter(
      (p) => p.valued && p.arity === 1 && p.card !== "sum" && !p.open && !holed.has(p.name),
    );
    for (let i = r.int(0, 4); i > 0 && learnable.length > 0; i--) {
      learns.push({
        ctx: r.pick(stmtContexts),
        k: r.pick(PERSONS),
        s: r.pick(items),
        p: r.pick(learnable).name,
        m: r.pick(points).name,
        ...(r.chance(0.4) ? { v: r.pick(TEXTS) } : {}),
      });
    }
    const believable = preds.filter((p) => p.card !== "sum" && !holed.has(p.name));
    for (let i = r.int(0, 3); i > 0 && believable.length > 0; i--) {
      const p = r.pick(believable);
      stmts.push({
        ctx: mindOf(r.pick(PERSONS), r.pick(queryContexts)),
        p: p.name,
        args: Array.from({ length: p.arity }, () => r.pick(items)),
        ...(p.valued ? { value: r.pick(TEXTS) } : {}),
        ...(p.over ? { at: r.pick(points).name } : {}),
        held: r.pick(points).name,
      });
    }
  }
  const believed = stmts.some((s) => s.held !== undefined);
  const findings: Finding[] = [];
  if (features.findings && !believed) {
    const n = r.int(0, 2);
    for (let i = 0; i < n; i++) {
      const guard = g.guard("x");
      const rest = g.formula({ items: ["x"], texts: [], fresh: 0 }, r.int(1, 2));
      findings.push({ name: "f" + i, at: points.length > 0, body: { t: "and", a: guard, b: rest } });
    }
    // A finding over a hole the solver fills gives its questions something to answer.
    for (const [i, h] of holes.filter((x) => x.candidates !== undefined).entries()) {
      if (r.chance(0.7)) {
        const value: Formula = { t: "val", p: h.p, args: h.args.map((c) => ({ c })), value: { c: r.pick(TEXTS) } };
        const body: Formula = r.chance(0.5) ? value : { t: "not", a: value };
        findings.push({ name: "h" + i, at: points.length > 0, body: { t: "and", a: g.guard("x"), b: body } });
      }
    }
  }
  const queries: Query[] = [];
  const at = (): { at?: string } => (points.length > 0 && !r.chance(0.15) ? { at: r.pick(points).name } : {});
  for (const h of heads) {
    for (let i = 0; i < 12; i++) {
      queries.push({
        ctx: r.pick(queryContexts),
        f: { t: "flag", p: h.name, args: Array.from({ length: h.arity }, () => ({ c: r.pick(items) })) },
        ...at(),
      });
    }
  }
  for (let i = 0; i < 12; i++) {
    queries.push({ ctx: r.pick(queryContexts), f: g.atom([], 0, false), ...at() });
  }
  for (let i = 0; i < 6; i++) {
    queries.push({
      ctx: r.pick(queryContexts),
      f: g.formula({ items: [], texts: [], fresh: 0, fns: true }, 2),
      ...at(),
    });
  }
  if (features.aggregates) {
    for (let i = 0; i < 3; i++) {
      const f = g.formula({ items: [], texts: [], fresh: 0, fns: true }, 2);
      queries.push({
        ctx: r.pick(queryContexts),
        f: { t: "is", a: f, value: r.pick(["holds", "fails", "open"] as const) },
        ...at(),
      });
      queries.push({ ctx: r.pick(queryContexts), f: g.count([], true), ...at() });
    }
  }
  for (let i = 0; i < 6; i++) {
    const cols: Column[] = [{ v: "?q", over: "item" }];
    if (r.chance(0.3)) {
      cols.push({ v: "?r", over: "item" });
    }
    const items = cols.map((c) => c.v);
    const guards = items.map((v) => g.guard(v)).reduce((a, b): Formula => ({ t: "and", a, b }));
    const rest = g.formula({ items, texts: [], fresh: 0, fns: true }, r.int(0, 2));
    const f: Formula = { t: "and", a: guards, b: rest };
    if (points.length > 0 && r.chance(0.4)) {
      queries.push({ ctx: r.pick(queryContexts), f: { t: "atv", a: f, v: "?m" }, cols: [...cols, POINT_COLUMN] });
    } else {
      queries.push({ ctx: r.pick(queryContexts), f, cols, ...at() });
    }
  }
  if (minds) {
    for (let i = 0; i < 10; i++) {
      const a = r.chance(0.5) ? g.atom([], 0) : g.formula({ items: [], texts: [], fresh: 0, fns: true }, 2);
      queries.push({
        ctx: r.pick(queryContexts),
        f: { t: r.chance(0.7) ? "believes" : "knows", k: r.pick(PERSONS), a },
        at: r.pick(points).name,
      });
    }
  }
  const seen = new Set<string>();
  const unique = queries.filter((q) => {
    const k = JSON.stringify(q);
    return seen.has(k) ? false : (seen.add(k), true);
  });
  return { rank, preds, derives, sheets, points, stmts, unsays, holes, findings, queries: unique, minds, learns };
}

const POINT_COLUMN: Column = { v: "?m", over: "point" };

class Gen {
  constructor(
    private readonly r: Rng,
    private readonly preds: readonly Pred[],
    private readonly heads: readonly { name: string; arity: number }[],
    private readonly items: readonly string[],
    private readonly points: readonly Point[],
    private readonly contexts: readonly string[],
    private readonly aggregates: boolean,
    private readonly holed: ReadonlySet<string>,
  ) {}

  /** A positive test binding `v`, as a finding's result column needs. */
  guard(v: string): Formula {
    return this.guardAtom(v, [v]);
  }

  /** A count over the items: over stated predicates only inside a derive, so it is stratified. */
  count(vars: readonly string[], derived: boolean): Formula {
    const v = "u9";
    const body = this.atom([...vars, v], 0, derived);
    return { t: "count", v, body, op: this.r.pick(["=", ">=", "<"] as const), n: this.r.int(0, 3) };
  }

  private itemTerm(vars: readonly string[]): Term {
    return vars.length > 0 && this.r.chance(0.75) ? { v: this.r.pick(vars) } : { c: this.r.pick(this.items) };
  }

  /** A derive body: a positive guard binding every head variable, then a random condition. */
  body(head: readonly string[]): Formula {
    let guard: Formula | undefined;
    const need = new Set(head);
    while (need.size > 0) {
      const v = [...need][0] as string;
      const a = this.guardAtom(v, head);
      for (const t of argsOf(a)) {
        if ("v" in t) {
          need.delete(t.v);
        }
      }
      guard = guard === undefined ? a : { t: "and", a: guard, b: a };
    }
    const scope: Bound = { items: head, texts: [], fresh: 0 };
    let rest = this.r.chance(0.85) ? this.formula(scope, this.r.int(1, 3)) : undefined;
    if (this.r.chance(0.2)) {
      const e = "?e1";
      const binding = this.guardAtom(e, [...head, e]);
      const more = this.formula({ ...scope, items: [...head, e] }, this.r.int(0, 2));
      const exists: Formula = { t: "exists", v: e, body: { t: "and", a: binding, b: more } };
      rest = rest === undefined ? exists : { t: "and", a: rest, b: exists };
    }
    const core: Formula =
      guard === undefined
        ? (rest ?? { t: "bool", value: true })
        : rest === undefined
          ? guard
          : { t: "and", a: guard, b: rest };
    return core;
  }

  private guardAtom(v: string, head: readonly string[]): Formula {
    const flags = [
      ...this.preds.filter((p) => !p.valued && !p.open).map((p) => ({ name: p.name, arity: p.arity })),
      ...this.heads,
    ];
    const valued = this.preds.filter((p) => p.valued && !p.open && p.card !== "sum");
    if (valued.length > 0 && this.r.chance(0.25)) {
      const p = this.r.pick(valued);
      const args = this.args(p.arity, head, v);
      return { t: "val", p: p.name, args, value: { c: this.r.pick(TEXTS) } };
    }
    if (flags.length === 0) {
      const p = this.preds.find((x) => x.card !== "sum");
      if (p === undefined) {
        return { t: "flag", p: "d0", args: this.args(1, head, v) };
      }
      return p.valued
        ? { t: "val", p: p.name, args: this.args(p.arity, head, v), value: { c: this.r.pick(TEXTS) } }
        : { t: "flag", p: p.name, args: this.args(p.arity, head, v) };
    }
    const p = this.r.pick(flags);
    return { t: "flag", p: p.name, args: this.args(p.arity, head, v) };
  }

  private args(arity: number, vars: readonly string[], must?: string): Term[] {
    const args = Array.from({ length: arity }, () => this.itemTerm(vars));
    if (must !== undefined) {
      args[this.r.int(0, arity - 1)] = { v: must };
    }
    return args;
  }

  /** A test of a stated or derived predicate over the variables in scope. */
  atom(vars: readonly string[], textVars: number, allowDerived = true): Formula {
    const texts = Array.from({ length: textVars }, (_, i) => "t" + (i + 1));
    const choices: (() => Formula)[] = [];
    for (const p of this.preds) {
      if (p.card === "sum") {
        choices.push(() => ({
          t: "num",
          p: p.name,
          args: this.args(p.arity, vars),
          op: this.r.pick(["=", ">=", "<"] as const),
          n: this.r.pick(["0", "1", "2", "2.5", "3", "-1"]),
        }));
        continue;
      }
      if (p.valued) {
        choices.push(() => ({
          t: "val",
          p: p.name,
          args: this.args(p.arity, vars),
          value: texts.length > 0 && this.r.chance(0.5) ? { v: this.r.pick(texts) } : { c: this.r.pick(TEXTS) },
        }));
        choices.push(() => ({ t: "filled", p: p.name, args: this.args(p.arity, vars) }));
      } else {
        choices.push(() => ({ t: "flag", p: p.name, args: this.args(p.arity, vars) }));
      }
    }
    if (allowDerived) {
      for (const h of this.heads) {
        choices.push(() => ({ t: "flag", p: h.name, args: this.args(h.arity, vars) }));
        choices.push(() => ({ t: "flag", p: h.name, args: this.args(h.arity, vars) }));
      }
    }
    return this.r.pick(choices)();
  }

  /** A small formula over stated predicates only, for a test a derive may read unstratified. */
  baseFormula(s: Bound, depth: number): Formula {
    const r = this.r;
    if (depth <= 0 || r.chance(0.4)) {
      return this.atom(s.items, s.texts.length, false);
    }
    const roll = r.next();
    if (roll < 0.35) {
      return { t: "and", a: this.baseFormula(s, depth - 1), b: this.baseFormula(s, depth - 1) };
    }
    if (roll < 0.6) {
      return { t: "or", a: this.baseFormula(s, depth - 1), b: this.baseFormula(s, depth - 1) };
    }
    if (roll < 0.8) {
      return { t: "not", a: this.baseFormula(s, depth - 1) };
    }
    const v = "u" + (s.fresh + 1);
    return {
      t: "some",
      v,
      typed: true,
      body: this.baseFormula({ ...s, items: [...s.items, v], fresh: s.fresh + 1 }, depth - 1),
    };
  }

  formula(s: Bound, depth: number): Formula {
    const r = this.r;
    if (depth <= 0 || r.chance(0.3)) {
      if (s.items.length >= 2 && r.chance(0.08)) {
        return { t: r.chance(0.5) ? "eq" : "ne", a: { v: r.pick(s.items) }, b: this.itemTerm(s.items) };
      }
      return this.atom(s.items, s.texts.length);
    }
    const roll = r.next();
    const sub = (): Formula => this.formula(s, depth - 1);
    if (roll < 0.2) {
      return { t: "and", a: sub(), b: sub() };
    }
    if (roll < 0.35) {
      return { t: "or", a: sub(), b: sub() };
    }
    if (roll < 0.55) {
      return { t: "not", a: sub() };
    }
    if (roll < 0.62) {
      return { t: "when", a: sub(), b: sub() };
    }
    if (roll < 0.85) {
      const v = "u" + (s.fresh + 1);
      const inner: Bound = { ...s, items: [...s.items, v], fresh: s.fresh + 1 };
      const kind = r.pick(["some", "some", "every", "no"] as const);
      if (r.chance(0.15)) {
        const list = [...new Set([r.pick(this.items), r.pick(this.items), r.pick(ITEMS)])];
        return { t: kind, v, typed: true, over: list, body: this.formula(inner, depth - 1) };
      }
      if (this.points.length > 0 && r.chance(0.15)) {
        const m = "m" + (s.fresh + 1);
        const onPoints: Bound = { ...s, points: [...(s.points ?? []), m], fresh: s.fresh + 1 };
        const later: Formula = { t: "lt", a: { v: m }, b: { c: r.pick(this.points).name } };
        const at: Formula = { t: "atv", a: this.formula(onPoints, depth - 1), v: m };
        return { t: kind, v: m, typed: true, over: "point", body: r.chance(0.4) ? { t: "and", a: later, b: at } : at };
      }
      return { t: kind, v, typed: true, body: this.formula(inner, depth - 1) };
    }
    const binders = this.preds.filter((x) => x.valued && x.card !== "sum");
    if (roll < 0.92 && binders.length > 0) {
      const t = "t" + (s.texts.length + 1);
      const inner: Bound = { items: s.items, texts: [...s.texts, t], fresh: s.fresh };
      const p = r.pick(binders);
      const bind: Formula = { t: "val", p: p.name, args: this.args(p.arity, s.items), value: { v: t } };
      return { t: "some", v: t, typed: false, body: { t: "and", a: bind, b: this.formula(inner, depth - 1) } };
    }
    if (r.chance(0.12)) {
      const a = this.atom(s.items, s.texts.length, false);
      if (a.t === "flag" || a.t === "val" || a.t === "filled") {
        return { t: "stated", a };
      }
    }
    if (s.fns === true && s.items.length > 0 && r.chance(0.08)) {
      return { t: "before", a: { v: r.pick(s.items) }, b: this.itemTerm(s.items) };
    }
    if (this.aggregates && r.chance(0.3)) {
      if (r.chance(0.5)) {
        return this.count(s.items, false);
      }
      return { t: "is", a: this.baseFormula(s, depth - 1), value: r.pick(["holds", "fails", "open"] as const) };
    }
    if (this.points.length > 0 && r.chance(0.6)) {
      return { t: "at", a: sub(), point: r.pick(this.points).name };
    }
    if (this.contexts.length > 1) {
      return { t: "in", ctx: r.pick(this.contexts.slice(1)), a: sub() };
    }
    return sub();
  }
}

function scopeOf(r: Rng, points: readonly Point[]): Scope {
  const p = (): string => r.pick(points).name;
  const roll = r.next();
  if (roll < 0.25) {
    return { k: "from", p: p() };
  }
  if (roll < 0.45) {
    return { k: "until", p: p() };
  }
  if (roll < 0.65) {
    return { k: "range", p: p(), q: p() };
  }
  if (roll < 0.85) {
    return { k: "set", ps: [...new Set([p(), p()])] };
  }
  if (roll < 0.95) {
    return { k: "except", s: { k: "from", p: p() } };
  }
  return { k: "any" };
}

function reaches(points: readonly Point[], from: string, to: string): boolean {
  if (from === to) {
    return true;
  }
  const p = points.find((x) => x.name === to);
  return p !== undefined && p.after.some((a) => reaches(points, from, a));
}

function argsOf(f: Formula): readonly Term[] {
  return f.t === "flag" || f.t === "val" || f.t === "filled" ? f.args : [];
}
