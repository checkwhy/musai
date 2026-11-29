import { dateBefore } from "./dates.js";
import type { Binder, Expr, SetTerm, Term } from "./expr.js";
import type {
  Cond,
  CtxDecl,
  DeriveDecl,
  DimDecl,
  HoleDecl,
  PredDecl,
  Program,
  QueryDecl,
  Statement,
} from "./program.js";
import {
  addDecimal,
  byText,
  type Ctx,
  compare,
  DURATION,
  equal,
  type Interval,
  key,
  minutes,
  numeric,
  plain,
  type Ref,
  type Span,
  show,
  type Value,
} from "./values.js";

/** The value an expression evaluates to, with what decided it. */
export type Truth = "holds" | "fails" | "open" | "stale";

/** Lower is the pessimistic reading (true only when it holds), upper the optimistic one (true
 * unless it fails); a three-valued value is the pair. */
type Mode = "K" | "U";
const flip = (m: Mode): Mode => (m === "K" ? "U" : "K");

/** A value nobody has decided: a hole, a contest or an open assumption, read optimistically. */
export const OPEN: Value = "\u0000open";
const UNNAMED = "\u0000unnamed";

/** How far one session's evaluation may go, counted rather than timed, so a pack answers alike on
 * every machine and a hostile one ends with a refusal rather than a hang. */
export interface Limits {
  /** Expressions solved and functions called, the measure of time. */
  readonly steps: number;
  /** Steps more for each statement read: a large program gets room a small hostile one does not. */
  readonly stepsPerStatement: number;
  /** Tuples one recursive solve derives, or rows one set or query keeps: the measure of memory. */
  readonly facts: number;
  /** Characters a function may return in one value, as a concatenation doubled in a loop would. */
  readonly valueLength: number;
}

export const DEFAULT_LIMITS: Limits = {
  steps: 20_000_000,
  stepsPerStatement: 2_000,
  facts: 5_000_000,
  valueLength: 1_000_000,
};

/** An evaluation that ran past one of its limits. */
export class LimitExceeded extends Error {
  readonly limit: LimitName;
  readonly bound: number;
  constructor(limit: LimitName, bound: number) {
    super("the evaluation ran past its limit of " + bound + " " + LIMIT_NOUNS[limit] + ", so it answers nothing");
    // A host reads the name, since the error crosses into its realm from a bundled copy of Stave.
    this.name = "LimitExceeded";
    this.limit = limit;
    this.bound = bound;
  }
}

type LimitName = Exclude<keyof Limits, "stepsPerStatement">;

const LIMIT_NOUNS: Record<LimitName, string> = {
  steps: "steps",
  facts: "derived facts",
  valueLength: "characters in one value",
};

export interface Env {
  readonly vars: ReadonlyMap<string, Value>;
  readonly ctx: Ctx;
  readonly coords: ReadonlyMap<string, Value>;
  readonly held: ReadonlyMap<string, Value>;
  readonly self?: Value;
  readonly stated?: boolean;
  /** The declared kind of a query's result column, which it ranges over while unbound. */
  readonly types?: ReadonlyMap<string, string>;
}

export interface SlotRead {
  readonly ctx: Ctx;
  readonly pred: string;
  readonly args: readonly Value[];
  readonly coords: ReadonlyMap<string, Value>;
  readonly held: ReadonlyMap<string, Value>;
}

function readKey(r: SlotRead): string {
  const coords = (m: ReadonlyMap<string, Value>): string => [...m].map(([d, v]) => d + "=" + key(v)).join(",");
  return [show(r.ctx), r.pred, r.args.map(key).join(","), coords(r.coords), coords(r.held)].join("|");
}

/** A relation's tuples, by the keys of their values. */
type Relation = Map<string, Value[]>;

interface BottomUp {
  readonly pass: Mode;
  readonly cur: Map<string, Relation>;
  readonly other: Solved;
  /** The tuples the last round added, which the occurrence `occ` alone reads in the pass's mode;
   * a read in the other mode is fixed through the pass, so it reads the other relation whole. */
  delta: Map<string, Relation>;
  occ: Term | undefined;
  readonly envs: Map<string, Env>;
  readonly scc: ReadonlySet<string>;
  added: boolean;
  crossed: boolean;
}

/** A pass's relations, with the environments it solved them in. */
interface Solved {
  readonly rels: Map<string, Relation>;
  readonly envs: ReadonlySet<string>;
}

interface RecursiveReads {
  readonly nodes: readonly Term[];
  /** A read under a count or an `is`, where more tuples can take an answer back. */
  readonly nonMonotone: boolean;
}

export type Fn = (args: readonly Value[], ev: Evaluator) => Value | readonly Value[] | undefined;

interface Slot {
  readonly values: readonly Value[];
  readonly state: "ok" | "contested" | "empty" | "hole" | "open";
  readonly statements: readonly Statement[];
}

interface SlotIndex {
  readonly all: Map<string, [string, Value]>;
  readonly byPred: Map<string, Map<string, [string, Value]>>;
  readonly bySubject: Map<string, Map<string, [string, Value]>>;
}

interface Order {
  /** Each coordinate's place when the order is total, so `a < b` is a comparison of places. */
  readonly rank: ReadonlyMap<string, number> | undefined;
  /** Reachability: whether a < b. */
  readonly precedes: (a: string, b: string) => boolean;
  /** The coordinate standing for the points the dimension's steps join to `a`, values aside. */
  readonly line: (a: string) => string;
  /** Each coordinate's place in one topological order, which every `a < b` keeps. */
  readonly extension: ReadonlyMap<string, number>;
  /** Pairs stated order puts first and later whose dates say otherwise, none dated between. */
  readonly misdated: readonly (readonly [string, string])[];
  /** Each coordinate's stated steps before it, dates aside. */
  readonly steps: ReadonlyMap<string, ReadonlySet<string>>;
}

export class Evaluator {
  private readonly orders = new Map<string, Order>();
  private readonly byPred = new Map<string, Statement[]>();
  private readonly derived = new Map<string, { K: Statement[]; U: Statement[]; final: boolean }>();
  private readonly ctxSolving = new Set<string>();
  private ctxChanged = false;
  /** Whether the round being solved read a context whose derived statements are not final. */
  private ctxProvisional = false;
  private readonly memo = new Map<string, { value: boolean; split: boolean }>();
  /** Whether a read since it was cleared answered the two modes differently: until one does, an
   * evaluation in one mode stands for the other. */
  private split = false;
  private readonly recursive = new Set<string>();
  private rec:
    | {
        pass: Mode;
        cur: Map<string, boolean>;
        other: Map<string, boolean>;
        demanded: Map<string, (m: Mode) => boolean>;
      }
    | undefined;
  private readonly recFinal = new Map<string, { lo: boolean; hi: boolean }>();
  /** Each recursive predicate's strongly connected component: the predicates solved with it. */
  private readonly sccs = new Map<string, ReadonlySet<string>>();
  /** A recursive predicate's whole extension in one environment, by `name@envKey`. */
  private readonly relFinal = new Map<string, { lo: Relation; hi: Relation }>();
  private bu: BottomUp | undefined;
  private nextId = 1_000_000;
  steps = 0;
  limits: Limits = DEFAULT_LIMITS;
  readonly functions = new Map<string, Fn>();
  private readonly domainCache = new Map<string, Value[]>();
  private candidateCache: Value[] | undefined;

  readonly program: Program;

  constructor(program: Program) {
    this.program = program;
    for (const s of program.statements) {
      const list = this.byPred.get(s.pred) ?? [];
      list.push(s);
      this.byPred.set(s.pred, list);
    }
    this.findRecursion();
  }

  private orderOf(dim: string): Order {
    const found = this.orders.get(dim);
    if (found !== undefined) {
      return found;
    }
    const decl = this.program.dims.get(dim);
    const edges = new Map<string, Set<string>>();
    const misdated: (readonly [string, string])[] = [];
    let steps = new Map<string, Set<string>>();
    const roots = new Map<string, string>();
    const root = (a: string): string => {
      const up = roots.get(a);
      if (up === undefined || up === a) {
        return a;
      }
      const top = root(up);
      roots.set(a, top);
      return top;
    };
    const step = (a: string, b: string): void => {
      add(a, b);
      roots.set(root(a), root(b));
    };
    const add = (a: string, b: string): void => {
      const set = edges.get(b) ?? new Set();
      set.add(a);
      edges.set(b, set);
    };
    if (decl !== undefined) {
      const by = decl.orderBy;
      const after = by.includes("after") ? (this.byPred.get("after") ?? []) : [];
      for (const s of after) {
        step(plain(s.value), plain(s.args[0] as Value));
      }
      for (const s of by.includes("wait-after") ? (this.byPred.get("wait-after") ?? []) : []) {
        const v = s.value;
        if (typeof v !== "string" && v.t === "ctx") {
          step(plain(v.args[0] as Value), plain(s.args[0] as Value));
        }
      }
      if (by.includes("within")) {
        for (const s of this.byPred.get("within") ?? []) {
          const [m, w] = [plain(s.args[0] as Value), plain(s.value)];
          step(w, m);
          for (const a of after) {
            if (plain(a.value) === w) {
              step(m, plain(a.args[0] as Value));
            }
          }
        }
      }
      steps = new Map([...edges].map(([b, a]) => [b, new Set(a)]));
      if (by.includes("on")) {
        const dated = (this.byPred.get("on") ?? []).map((s) => [plain(s.args[0] as Value), plain(s.value)] as const);
        // A date orders only what stated order leaves open: one misread date closes no cycle.
        const stated = dated.length < 2 ? () => false : reachability(steps);
        const contradicted: (readonly [string, string])[] = [];
        for (const [a, da] of dated) {
          for (const [b, db] of dated) {
            if (!dateBefore(da, db)) {
              continue;
            }
            if (stated(b, a)) {
              contradicted.push([b, a]);
            } else {
              add(a, b);
            }
          }
        }
        for (const [first, later] of contradicted) {
          if (!dated.some(([c]) => stated(first, c) && stated(c, later))) {
            misdated.push([first, later]);
          }
        }
      }
    }
    const rank = totalRank(edges);
    let precedes: ((a: string, b: string) => boolean) | undefined;
    const order: Order = {
      rank,
      extension: rank ?? linearRank(edges),
      precedes: (a, b) => {
        precedes ??= reachability(edges);
        return precedes(a, b);
      },
      line: root,
      misdated,
      steps,
    };
    this.orders.set(dim, order);
    return order;
  }

  /** Strictly before, along a dimension. */
  lt(dim: string, a: Value, b: Value): boolean {
    const decl = this.program.dims.get(dim);
    if (decl?.order === "segments" || decl?.order === "numeric") {
      return segmentCompare(plain(a), plain(b)) < 0;
    }
    if (decl?.order === "semver") {
      return segmentCompare(plain(a).replace(/[-+].*$/, ""), plain(b).replace(/[-+].*$/, ""), ".") < 0;
    }
    if (decl?.order === "iso-date" || decl?.order === "lexicographic") {
      return plain(a) < plain(b);
    }
    const [x, y] = [stepped(plain(a)), stepped(plain(b))];
    if (x.base === y.base) {
      return x.step < y.step;
    }
    const order = this.orderOf(dim);
    if (order.rank !== undefined) {
      const [rx, ry] = [order.rank.get(x.base), order.rank.get(y.base)];
      return rx !== undefined && ry !== undefined && rx < ry;
    }
    return order.precedes(x.base, y.base);
  }

  le(dim: string, a: Value, b: Value): boolean {
    return equal(a, b) || this.lt(dim, a, b);
  }

  /** The dimension whose coordinates a value names, by the kind of thing it is. */
  dimOf(v: Value): string | undefined {
    for (const d of this.program.dims.values()) {
      if (d.of !== undefined && this.isa(v, d.of)) {
        return d.name;
      }
    }
    return undefined;
  }

  isa(v: Value, kind: string): boolean {
    if (kind === "thing" || kind === "value") {
      return true;
    }
    const kinds = this.program.isa.get(typeof v === "string" ? v : "\u0000" + JSON.stringify(v));
    if (kinds !== undefined) {
      for (const k of kinds) {
        if (this.below(k, kind)) {
          return true;
        }
      }
    }
    if (typeof v !== "string" && v.t === "ctx" && kind === "context") {
      return true;
    }
    if (typeof v !== "string" && v.t === "ref" && (kind === "statement-ref" || kind === "ref")) {
      return true;
    }
    const decl = this.program.kinds.get(kind);
    if (decl?.open && typeof v === "string" && kinds === undefined) {
      return this.domain(kind).some((x) => equal(x, v));
    }
    return false;
  }

  below(k: string, kind: string): boolean {
    if (kind === "thing") {
      return true;
    }
    let at: string | undefined = k;
    for (let i = 0; at !== undefined && i < 50; i++) {
      if (at === kind) {
        return true;
      }
      at = this.program.kinds.get(at)?.parent;
    }
    return false;
  }

  private candidates(): Value[] {
    if (this.candidateCache === undefined) {
      const out = new Map<string, Value>([[UNNAMED, UNNAMED]]);
      for (const s of this.program.statements) {
        for (const v of [...s.args, s.value]) {
          if (typeof v === "string" && !v.startsWith("\u0000")) {
            out.set(v, v);
          }
        }
      }
      this.candidateCache = [...out.values()];
    }
    return this.candidateCache;
  }

  /** Every thing of a kind the statements know. */
  domain(kind: string): Value[] {
    const cached = this.domainCache.get(kind);
    if (cached !== undefined) {
      return cached;
    }
    const out = new Map<string, Value>();
    for (const [name, kinds] of this.program.isa) {
      if ([...kinds].some((k) => this.below(k, kind)) && !name.startsWith("\u0000")) {
        out.set(name, name);
      }
    }
    const decl = this.program.kinds.get(kind);
    const sub = [...this.program.kinds.values()].filter((k) => this.below(k.name, kind));
    if (kind === "thing" || decl?.open || sub.some((k) => k.open)) {
      const openKinds = new Set(sub.filter((k) => k.open || k.name === kind).map((k) => k.name));
      const holes = this.program.holes.map((h) => ({ pred: h.pred, args: h.args, value: undefined }));
      for (const s of [...this.program.statements, ...holes]) {
        const pred = this.program.preds.get(s.pred);
        if (pred === undefined) {
          if (kind === "thing") {
            for (const a of s.args) {
              if (typeof a === "string") {
                out.set(a, a);
              }
            }
          }
          continue;
        }
        pred.params.forEach((p, i) => {
          const a = s.args[i];
          if (
            a !== undefined &&
            typeof a === "string" &&
            (openKinds.has(p.type) || kind === "thing" || this.below(p.type, kind))
          ) {
            if (this.declaredOther(a, kind)) {
              return;
            }
            out.set(a, a);
          }
        });
        if (typeof s.value === "string" && (openKinds.has(pred.valueType) || this.below(pred.valueType, kind))) {
          out.set(s.value, s.value);
        }
        // A coordinate of a dimension of an open kind is a thing of that kind, as any use is.
        for (const [d, cond] of "conds" in s ? s.conds : []) {
          const of = this.program.dims.get(d)?.of;
          if (of !== undefined && openKinds.has(of) && cond.k === "point" && typeof cond.v === "string") {
            out.set(cond.v, cond.v);
          }
        }
      }
    }
    const list = [...out.values()].sort((a, b) => (show(a) < show(b) ? -1 : show(a) > show(b) ? 1 : 0));
    this.domainCache.set(kind, list);
    return list;
  }

  private declaredOther(name: string, kind: string): boolean {
    const kinds = this.program.isa.get(name);
    return kinds !== undefined && ![...kinds].some((k) => this.below(k, kind));
  }

  ctxKey(c: Ctx): string {
    return ctxText(c);
  }

  private ctxDecl(c: Ctx): CtxDecl | undefined {
    return this.program.contexts.get(c.kind);
  }

  /** The clock of a mind context. */
  clockOf(c: Ctx): string | undefined {
    return this.ctxDecl(c)?.mind;
  }

  private readonly baseCache = new Map<string, Ctx[]>();

  bases(c: Ctx): Ctx[] {
    const k = this.ctxKey(c);
    const cached = this.baseCache.get(k);
    if (cached !== undefined) {
      return cached;
    }
    this.baseCache.set(k, []);
    const decl = this.ctxDecl(c);
    const out: Ctx[] = [];
    if (decl?.over !== undefined) {
      const vars = new Map<string, Value>();
      decl.params.forEach((p, i) => {
        vars.set(p.name, c.args[i] as Value);
      });
      const env: Env = { vars, ctx: WORKSPACE, coords: new Map(), held: new Map(), self: c };
      for (const [v] of this.termValues(decl.over, env, "U")) {
        if (typeof v !== "string" && v.t === "ctx") {
          out.push(v);
        } else if (typeof v !== "string" && v.t === "tuple") {
          for (const item of v.items) {
            if (typeof item !== "string" && item.t === "ctx") {
              out.push(item);
            }
          }
        }
      }
    }
    for (const s of this.byPred.get("bases") ?? []) {
      if (
        typeof s.args[0] !== "string" &&
        equal(s.args[0] as Value, c) &&
        typeof s.value !== "string" &&
        s.value.t === "ctx"
      ) {
        out.push(s.value);
      }
    }
    if (c.kind !== "vocabulary") {
      for (const name of this.program.vocabularies.keys()) {
        out.push({ t: "ctx", kind: "vocabulary", args: [name] });
      }
    }
    const unique = [...new Map(out.map((b) => [this.ctxKey(b), b])).values()].filter((b) => this.ctxKey(b) !== k);
    this.baseCache.set(k, unique);
    return unique;
  }

  /** The statements a context asserts, stated and derived. */
  own(c: Ctx, mode: Mode): Statement[] {
    const k = this.ctxKey(c);
    const stated = this.ownStated(k);
    const decl = this.ctxDecl(c);
    if (decl === undefined || decl.derives.length === 0) {
      return stated;
    }
    return [...stated, ...this.derivedOf(c, mode)];
  }

  /** The statements of one predicate a context asserts, stated and derived, in the order `own`
   * lists them. */
  ownOf(c: Ctx, pred: string, mode: Mode): readonly Statement[] {
    const stated = this.ofPred(this.ownStated(this.ctxKey(c)), pred);
    const decl = this.ctxDecl(c);
    if (decl === undefined || decl.derives.length === 0) {
      return stated;
    }
    return [...stated, ...this.ofPred(this.derivedOf(c, mode), pred)];
  }

  /** The statements of one predicate a context asserts whose arguments match those asked. */
  private ownMatching(c: Ctx, pred: string, args: readonly (Value | undefined)[], mode: Mode): readonly Statement[] {
    // A name has one spelling, so it is looked up; a number or a duration is compared.
    const plainName = (a: Value | undefined): a is string => typeof a === "string" && !numeric(a);
    if (!args.every(plainName)) {
      const lead = args[0];
      if (args.length > 1 && plainName(lead)) {
        const asked = pred + "\u0002" + lead;
        const of = (list: Statement[]): Statement[] => this.ofArgs(list, asked).filter((s) => argsMatch(s.args, args));
        const decl = this.ctxDecl(c);
        const stated = of(this.ownStated(this.ctxKey(c)));
        return decl === undefined || decl.derives.length === 0 ? stated : [...stated, ...of(this.derivedOf(c, mode))];
      }
      return this.ownOf(c, pred, mode).filter((s) => argsMatch(s.args, args));
    }
    const asked = pred + "\u0001" + (args as string[]).join("\u0001");
    const stated = this.ofArgs(this.ownStated(this.ctxKey(c)), asked);
    const decl = this.ctxDecl(c);
    if (decl === undefined || decl.derives.length === 0) {
      return stated;
    }
    return [...stated, ...this.ofArgs(this.derivedOf(c, mode), asked)];
  }

  private readonly argsIndex = new WeakMap<Statement[], Map<string, Statement[]>>();

  /** One list's statements of a predicate and plain arguments, or of a predicate and a plain first
   * argument, in the list's order. */
  private ofArgs(list: Statement[], asked: string): readonly Statement[] {
    let index = this.argsIndex.get(list);
    if (index === undefined) {
      index = new Map();
      const file = (k: string, s: Statement): void => {
        const of = (index as Map<string, Statement[]>).get(k);
        if (of === undefined) {
          (index as Map<string, Statement[]>).set(k, [s]);
        } else {
          of.push(s);
        }
      };
      for (const s of list) {
        file(s.pred + "\u0001" + s.args.map(key).join("\u0001"), s);
        if (s.args.length > 1) {
          file(s.pred + "\u0002" + key(s.args[0] as Value), s);
        }
      }
      this.argsIndex.set(list, index);
    }
    return index.get(asked) ?? [];
  }

  private readonly predIndex = new WeakMap<Statement[], Map<string, Statement[]>>();

  /** One list's statements of a predicate, in the list's order. A list is indexed once: a list of
   * stated or derived statements is replaced when it changes, never added to. */
  private ofPred(list: Statement[], pred: string): readonly Statement[] {
    let index = this.predIndex.get(list);
    if (index === undefined) {
      index = new Map();
      for (const s of list) {
        const of = index.get(s.pred);
        if (of === undefined) {
          index.set(s.pred, [s]);
        } else {
          of.push(s);
        }
      }
      this.predIndex.set(list, index);
    }
    return index.get(pred) ?? [];
  }

  private statedByCtx: Map<string, Statement[]> | undefined;

  private ownStated(k: string): Statement[] {
    if (this.statedByCtx === undefined) {
      this.statedByCtx = new Map();
      for (const s of this.program.statements) {
        const key = this.ctxKey(s.ctx);
        const list = this.statedByCtx.get(key);
        if (list === undefined) {
          this.statedByCtx.set(key, [s]);
        } else {
          list.push(s);
        }
      }
    }
    return this.statedByCtx.get(k) ?? [];
  }

  private derivedOf(c: Ctx, mode: Mode): Statement[] {
    const k = this.ctxKey(c);
    this.ctxByKey.set(k, c);
    const found = this.derived.get(k);
    if (found !== undefined && (found.final || this.ctxSolving.has(k))) {
      if (!found.final) {
        this.ctxProvisional = true;
      }
      this.split ||= !found.final || found.K.length !== found.U.length;
      return found[mode];
    }
    if (this.ctxSolving.size > 0) {
      this.derived.set(k, { K: [], U: [], final: false });
      this.ctxSolving.add(k);
      this.ctxChanged = true;
      this.ctxProvisional = true;
      this.split = true;
      return [];
    }
    // Solve the reached contexts to their least fixpoint, apart from the recursion that asked.
    const outerRec = this.rec;
    const outerBu = this.bu;
    this.rec = undefined;
    this.bu = undefined;
    // A derived statement is explained by its support, so the fixpoint's own reads are not logged.
    const [outerReads, outerCited] = [this.reads, this.cited];
    this.reads = undefined;
    this.cited = undefined;
    this.derived.set(k, { K: [], U: [], final: false });
    this.ctxSolving.add(k);
    for (let round = 0; round < 50; round++) {
      this.ctxChanged = false;
      this.ctxProvisional = false;
      for (const each of [...this.ctxSolving]) {
        const ctx = this.ctxByKey.get(each) as Ctx;
        const before = this.derived.get(each) as { K: Statement[]; U: Statement[] };
        const next = this.computeDerived(ctx);
        if (sig(next.K) !== sig(before.K) || sig(next.U) !== sig(before.U)) {
          this.ctxChanged = true;
        }
        this.derived.set(each, { ...next, final: false });
      }
      this.memo.clear();
      this.forgetRecursion();
      // A round that read no unfinished context would be derived the same again.
      if (!this.ctxChanged || !this.ctxProvisional) {
        break;
      }
    }
    for (const each of this.ctxSolving) {
      const d = this.derived.get(each) as { K: Statement[]; U: Statement[] };
      this.derived.set(each, { ...d, final: true });
    }
    this.ctxSolving.clear();
    this.memo.clear();
    this.forgetRecursion();
    this.reads = outerReads;
    this.cited = outerCited;
    this.rec = outerRec;
    this.bu = outerBu;
    const solved = this.derived.get(k) as { K: Statement[]; U: Statement[] };
    this.split ||= solved.K.length !== solved.U.length;
    return solved[mode];
  }

  private readonly ctxByKey = new Map<string, Ctx>();

  /** The body and bindings each statement a context derives was found under, to explain it by. */
  readonly support = new WeakMap<Statement, { readonly body: Expr; readonly env: Env }>();

  private computeDerived(c: Ctx): { K: Statement[]; U: Statement[] } {
    this.ctxByKey.set(this.ctxKey(c), c);
    const decl = this.ctxDecl(c) as CtxDecl;
    const vars = new Map<string, Value>();
    decl.params.forEach((p, i) => {
      vars.set(p.name, c.args[i] as Value);
    });
    const K: Statement[] = [];
    const U: Statement[] = [];
    const seen = new Set<string>();
    // A context's derives read the context it is about, or else the workspace.
    const about = c.args.find((a): a is Ctx => typeof a !== "string" && a.t === "ctx") ?? WORKSPACE;
    const outer = this.split;
    for (const d of decl.derives) {
      const env: Env = { vars, ctx: about, coords: new Map(), held: new Map(), self: c };
      this.split = false;
      const found: [Statement, Env][] = [];
      for (const sol of this.solve(d.body, env, "U")) {
        const args = d.args.map((a) => this.ground(a, sol));
        if (args.some((a) => a === undefined)) {
          continue;
        }
        const [target, s, p, v] = args as Value[];
        if (target === undefined || typeof p !== "string" || v === undefined || s === undefined || v === OPEN) {
          continue;
        }
        const pred = this.program.preds.get(p);
        const conds = new Map<string, Cond>();
        for (const [dim, t] of d.coords) {
          const at = this.ground(t, sol);
          if (at !== undefined && (pred === undefined || pred.over.includes(dim))) {
            conds.set(dim, { k: "point", v: at });
          }
        }
        const held = d.held === undefined ? undefined : this.ground(d.held, sol);
        const statement: Statement = {
          id: this.nextId++,
          pred: p,
          args: [s],
          value: v,
          ctx: c,
          conds,
          attrs: new Map(),
          file: "",
          line: 0,
          ...(held === undefined ? {} : { held }),
          derived: true,
          text: p + "(" + show(s) + ") = " + show(v),
        };
        const sk = statementKey(statement);
        if (seen.has(sk)) {
          continue;
        }
        seen.add(sk);
        U.push(statement);
        found.push([statement, sol]);
        this.support.set(statement, { body: d.body, env: sol });
      }
      const decided = !this.split;
      for (const [statement, sol] of found) {
        if (decided || this.test(d.body, { ...sol, vars: new Map(sol.vars) }, "K")) {
          K.push(statement);
        }
      }
    }
    this.split = outer;
    return { K, U };
  }

  private readonly visibleCache = new Map<string, { list: Statement[]; split: boolean }>();

  /** Statements visible in a context for one predicate and arguments; kept once no context is
   * being solved, since every context's derived statements are final then. */
  visible(c: Ctx, pred: string, args: readonly (Value | undefined)[], mode: Mode): Statement[] {
    if (this.ctxSolving.size > 0 && !this.derivesNothing(c)) {
      return this.visibleIn(c, pred, args, mode, 0);
    }
    const k = this.ctxKey(c) + "|" + pred + "|" + args.map((a) => (a === undefined ? "?" : key(a))).join(",") + mode;
    const hit = this.visibleCache.get(k);
    if (hit !== undefined) {
      this.split ||= hit.split;
      return hit.list;
    }
    const outer = this.split;
    this.split = false;
    const list = this.visibleIn(c, pred, args, mode, 0);
    this.visibleCache.set(k, { list, split: this.split });
    this.split ||= outer;
    return list;
  }

  private readonly fixedContexts = new Map<string, boolean>();

  /** Whether neither a context nor any it reads derives statements, so what it shows is fixed. */
  private derivesNothing(c: Ctx): boolean {
    const k = this.ctxKey(c);
    let found = this.fixedContexts.get(k);
    if (found === undefined) {
      this.fixedContexts.set(k, false);
      found = (this.ctxDecl(c)?.derives.length ?? 0) === 0 && this.bases(c).every((b) => this.derivesNothing(b));
      this.fixedContexts.set(k, found);
    }
    return found;
  }

  private visibleIn(
    c: Ctx,
    pred: string,
    args: readonly (Value | undefined)[],
    mode: Mode,
    depth: number,
  ): Statement[] {
    const own = this.ownMatching(c, pred, args, mode);
    if (depth > 20) {
      return [...own];
    }
    let ownSlots: Set<string> | undefined;
    let seen: Set<number> | undefined;
    const out = [...own];
    for (const b of this.bases(c)) {
      for (const s of this.visibleIn(b, pred, args, mode, depth + 1)) {
        ownSlots ??= new Set(own.map((x) => this.slotOf(x)));
        seen ??= new Set(own.map((x) => x.id));
        if (seen.has(s.id) || ownSlots.has(this.slotOf(s)) || this.retracted(c, s)) {
          continue;
        }
        seen.add(s.id);
        out.push(s);
      }
    }
    return out;
  }

  /** A statement's slot in its context: a `many` slot holds its value, or its key when keyed,
   * and a `sum` slot its note, so a fork's own value of one hides no other value of its base's. */
  private slotOf(s: Statement): string {
    const decl = this.program.preds.get(s.pred);
    if (decl?.card === "many") {
      return slotIn(s) + "|" + (decl.keyedBy === undefined ? key(s.value) : (s.attrs.get("key") ?? ""));
    }
    if (decl?.card === "sum") {
      return slotIn(s) + "|" + (s.attrs.get("note") ?? "");
    }
    return slotIn(s);
  }

  private retracted(c: Ctx, s: Statement): boolean {
    return this.program.unsaid.some((u) => {
      if (this.ctxKey(u.ctx) !== this.ctxKey(c)) {
        return false;
      }
      if (u.thing !== undefined) {
        return s.args[0] !== undefined && equal(s.args[0], u.thing);
      }
      if (u.pred !== s.pred || !argsMatch(s.args, u.args)) {
        return false;
      }
      for (const [d, cond] of u.conds) {
        const own = s.conds.get(d);
        if (own === undefined || cond.k !== "point" || own.k !== "point" || !equal(own.v, cond.v)) {
          return false;
        }
      }
      return true;
    });
  }

  /** The value of slot `pred(args)` in a context at the coordinates asked, logged while a pin
   * is minted. */
  slot(c: Ctx, pred: string, args: readonly Value[], env: Env, mode: Mode): Slot {
    const slot = this.slotRead(c, pred, args, env, mode);
    if (this.reads !== undefined) {
      const read: SlotRead = { ctx: c, pred, args, coords: this.coordsFor(env), held: env.held };
      this.reads.set(readKey(read), { read, digest: this.slotDigest(read) });
    }
    return slot;
  }

  /** The reads a pin being minted makes, by slot and coordinates. */
  reads: Map<string, { read: SlotRead; digest: string }> | undefined;

  /** The statements a function read while reads are logged, which no slot read names. */
  private cited: Statement[] | undefined;

  /** Whether reads are being logged, so a function's citations are wanted. */
  get citing(): boolean {
    return this.cited !== undefined;
  }

  /** Logs a statement a function read, so a finding resting on its answer cites it. */
  cite(s: Statement): void {
    this.cited?.push(s);
  }

  /** What a pin reads `pinned(<name>)` as: its value, and whether its reads have moved. */
  readonly pinValues = new Map<string, { value: Truth; stale: boolean }>();

  /** Runs an evaluation afresh, returning what it gave and each slot it read. */
  withReads<T>(run: () => T): {
    result: T;
    reads: Map<string, { read: SlotRead; digest: string }>;
    cited: Statement[];
  } {
    this.memo.clear();
    this.forgetRecursion();
    this.reads = new Map();
    this.cited = [];
    try {
      return { result: run(), reads: this.reads, cited: this.cited };
    } finally {
      this.reads = undefined;
      this.cited = undefined;
      this.memo.clear();
      this.forgetRecursion();
    }
  }

  private readonly closedCache = new Map<string, ReadonlySet<string>>();

  /** Whether an open predicate reads closed at these coordinates: covered there along a dimension,
   * and at every point before, since a value read there may have been stated at any of them. */
  private closedAt(decl: PredDecl, coords: ReadonlyMap<string, Value>): boolean {
    if (decl.covered === undefined) {
      return false;
    }
    for (const [d, x] of coords) {
      if (this.closedPoints(decl, d).has(key(x))) {
        return true;
      }
    }
    return false;
  }

  /** The points of `d` a predicate's covered spans close: in a span, no uncovered point before. */
  private closedPoints(decl: PredDecl, d: string): ReadonlySet<string> {
    const k = decl.name + "\u0001" + d;
    let found = this.closedCache.get(k);
    if (found === undefined) {
      const points = this.coordinates(d);
      const named = new Map(points.map((v) => [plain(v), v]));
      const spans = (decl.covered ?? []).flatMap(([a, b]) => {
        const [from, to] = [named.get(a), named.get(b)];
        return from === undefined || to === undefined ? [] : [[from, to] as const];
      });
      const inSpan = (v: Value): boolean => spans.some(([a, b]) => this.le(d, a, v) && this.le(d, v, b));
      const covered = spans.length === 0 ? [] : points.filter(inSpan);
      const uncovered = spans.length === 0 ? [] : points.filter((v) => !inSpan(v));
      const least = uncovered.filter((u) => !uncovered.some((w) => !equal(w, u) && this.lt(d, w, u)));
      found = new Set(covered.filter((v) => !least.some((u) => this.le(d, u, v))).map(key));
      this.closedCache.set(k, found);
    }
    return found;
  }

  /** The points of `d` where an open predicate reads open, in `coordinates` order. */
  private openPoints(decl: PredDecl, d: string): Value[] {
    const closed = this.closedPoints(decl, d);
    return this.coordinates(d).filter((v) => !closed.has(key(v)));
  }

  /** Draws whose candidate set has moved since the fill pinned it, by slot, with the set pinned. */
  readonly staleDraws = new Map<string, readonly Value[]>();

  /** How a stale pin is read while the decisive-operand rule weighs it. */
  staleAs: "value" | "open" = "value";

  /** A digest of the statements a slot reads, as they stand now. */
  slotDigest(read: SlotRead): string {
    const saved = this.reads;
    this.reads = undefined;
    const env: Env = { vars: new Map(), ctx: read.ctx, coords: read.coords, held: read.held };
    const slot = this.slotRead(read.ctx, read.pred, read.args, env, "K");
    this.reads = saved;
    return [slot.state, ...slot.values.map(key).sort(), ...slot.statements.map((x) => x.text).sort()].join("\u0001");
  }

  private slotRead(c: Ctx, pred: string, args: readonly Value[], env: Env, mode: Mode): Slot {
    const decl = this.program.preds.get(pred);
    const coords = this.coordsFor(env);
    const clock = this.clockOf(c);
    const heldAt = clock === undefined ? undefined : (env.held.get(clock) ?? coords.get(clock));
    const seen = this.visible(c, pred, args, mode);
    const placedHole = this.placedHoleAt(c, pred, args, coords);
    // A timeline is kept with a list `visible` keeps, once what the context shows is fixed.
    const fixed = this.ctxSolving.size === 0 || this.derivesNothing(c);
    const read =
      clock === undefined && fixed && placedHole === undefined ? this.timelineRead(seen, decl, coords, env) : undefined;
    if (read !== undefined && "slot" in read) {
      return read.slot;
    }
    let live: Statement[];
    if (read !== undefined) {
      live = read.live;
    } else {
      const candidates = seen.filter((s) => this.applies(s, decl, coords, clock, heldAt));
      // A later statement that has stopped applying, by its `until`, still ends an earlier one.
      const held = seen.filter(
        (s) => clock === undefined || s.held === undefined || heldAt === undefined || this.le(clock, s.held, heldAt),
      );
      live = this.unsuperseded(candidates, held, decl, coords, clock, heldAt);
    }
    if (placedHole !== undefined && (decl?.card ?? "one") === "one") {
      live = live.filter((s) => !this.endsAt(placedHole, s, decl));
    }
    if (env.stated) {
      live = live.filter((s) => !s.derived && this.placedAt(s, coords));
    }
    const hole = this.holeAt(c, pred, args, coords);
    const card = decl?.card ?? "one";
    if (live.length === 0 && env.stated && hole?.state !== "ok") {
      // What the record states is decided: an unfilled hole states nothing.
      return { values: [], state: "empty", statements: [] };
    }
    if (live.length === 0) {
      if (hole !== undefined) {
        return hole;
      }
      if (decl?.settledBy !== undefined) {
        return { values: [], state: "hole", statements: [] };
      }
      if (decl?.assume === "open" && !this.closedAt(decl, coords)) {
        return { values: [], state: "open", statements: [] };
      }
      if (card === "sum") {
        return { values: ["0"], state: "ok", statements: [] };
      }
      return { values: [], state: "empty", statements: [] };
    }
    if (card === "sum") {
      const amounts = new Map(live.map((s) => [this.amountKey(s), s]));
      let total = "0";
      for (const s of amounts.values()) {
        total = addDecimal(total, plain(s.value));
      }
      // Assumed open, a total is what the record has so far, never the whole of it.
      return {
        values: [total],
        state: decl?.assume === "open" && !this.closedAt(decl, coords) ? "open" : "ok",
        statements: live,
      };
    }
    if (card === "many" && decl?.keyedBy === undefined) {
      const values = uniqueValues(live.map((s) => s.value));
      return { values, state: "ok", statements: live };
    }
    if (card === "many") {
      const groups = new Map<string, Statement[]>();
      for (const s of live) {
        const k = s.attrs.get("key") ?? "";
        groups.set(k, [...(groups.get(k) ?? []), s]);
      }
      const values: Value[] = [];
      let contested = false;
      for (const group of groups.values()) {
        const ranked = this.ranked(group);
        const vals = uniqueValues(ranked.map((s) => s.value));
        if (vals.length > 1) {
          contested = true;
        }
        values.push(...vals);
      }
      return { values: uniqueValues(values), state: contested ? "contested" : "ok", statements: live };
    }
    const ranked = this.ranked(live);
    const values = uniqueValues(ranked.map((s) => s.value));
    if (values.length === 1 && mode === "K" && (this.ctxDecl(c)?.derives.length ?? 0) > 0) {
      // A value the context may yet derive would contest the slot, so it is not settled yet.
      const wider = this.slotRead(c, pred, args, env, "U");
      if (wider.state === "contested") {
        this.split = true;
        return { ...wider, values };
      }
    }
    return { values, state: values.length > 1 ? "contested" : "ok", statements: ranked };
  }

  private placedAt(s: Statement, coords: ReadonlyMap<string, Value>): boolean {
    for (const [d, cond] of s.conds) {
      const x = coords.get(d);
      if (x !== undefined && cond.k === "point" && !equal(cond.v, x) && d !== "face") {
        return false;
      }
    }
    return true;
  }

  /** The hole a slot reads in a context: its own, or one a base holds and the context does not
   * unsay, since a fork sees its bases' open questions as it sees their statements. */
  private holeAt(
    c: Ctx,
    pred: string,
    args: readonly Value[],
    coords: ReadonlyMap<string, Value>,
    depth = 0,
  ): Slot | undefined {
    const own = this.ownHoleAt(c, pred, args, coords) ?? this.familyFillAt(c, pred, args);
    if (own !== undefined || depth > 20) {
      return own;
    }
    for (const b of this.bases(c)) {
      const inherited = this.holeAt(b, pred, args, coords, depth + 1);
      if (inherited !== undefined && !this.unsaysSlot(c, pred, args)) {
        return inherited;
      }
    }
    return depth === 0 && this.program.holeFamilies.has(pred)
      ? { values: [], state: "hole", statements: [] }
      : undefined;
  }

  private familyFillAt(c: Ctx, pred: string, args: readonly Value[]): Slot | undefined {
    if (!this.program.holeFamilies.has(pred)) {
      return undefined;
    }
    const fill = this.program.fills.find(
      (f) => f.pred === pred && argsMatch(f.args, args) && this.ctxKey(f.ctx) === this.ctxKey(c),
    );
    return fill?.value === undefined ? undefined : { values: [fill.value], state: "ok", statements: [] };
  }

  private unsaysSlot(c: Ctx, pred: string, args: readonly Value[]): boolean {
    return this.program.unsaid.some(
      (u) =>
        this.ctxKey(u.ctx) === this.ctxKey(c) &&
        (u.thing !== undefined
          ? args[0] !== undefined && equal(args[0], u.thing)
          : u.pred === pred && argsMatch(args, u.args)),
    );
  }

  /** The latest hole of a slot in a context that applies at the coordinates read. */
  private ownHole(
    c: Ctx,
    pred: string,
    args: readonly Value[],
    coords: ReadonlyMap<string, Value>,
  ): HoleDecl | undefined {
    let latest: HoleDecl | undefined;
    for (const h of this.program.holes) {
      if (h.pred !== pred || !argsMatch(h.args, args) || this.ctxKey(h.ctx) !== this.ctxKey(c)) {
        continue;
      }
      const applies = [...h.conds].every(([d, cond]) => {
        const x = coords.get(d);
        return x === undefined || cond.k !== "point" || this.le(d, cond.v, x);
      });
      if (applies && (latest === undefined || this.endsAt(h, latest, undefined))) {
        latest = h;
      }
    }
    return latest;
  }

  /** A hole placed at a point, own or a base's, that a read at these coordinates meets. */
  private placedHoleAt(
    c: Ctx,
    pred: string,
    args: readonly Value[],
    coords: ReadonlyMap<string, Value>,
    depth = 0,
  ): HoleDecl | undefined {
    const own = this.ownHole(c, pred, args, coords);
    if (own !== undefined || depth > 20) {
      return own !== undefined && [...own.conds.values()].some((cond) => cond.k === "point") ? own : undefined;
    }
    for (const b of this.bases(c)) {
      const inherited = this.placedHoleAt(b, pred, args, coords, depth + 1);
      if (inherited !== undefined && !this.unsaysSlot(c, pred, args)) {
        return inherited;
      }
    }
    return undefined;
  }

  /** Whether a hole ends a statement placed before it along an inertial dimension, as a statement
   * at the hole's point would supersede it. */
  private endsAt(h: HoleDecl, s: { readonly conds: ReadonlyMap<string, Cond> }, decl: PredDecl | undefined): boolean {
    for (const [d, cond] of h.conds) {
      const at = s.conds.get(d);
      if (
        cond.k === "point" &&
        at?.k === "point" &&
        (decl === undefined || this.persistence(decl, this.program.dims.get(d)) === "inertial") &&
        !equal(at.v, cond.v) &&
        this.le(d, at.v, cond.v)
      ) {
        return true;
      }
    }
    return false;
  }

  private ownHoleAt(
    c: Ctx,
    pred: string,
    args: readonly Value[],
    coords: ReadonlyMap<string, Value>,
  ): Slot | undefined {
    const h = this.ownHole(c, pred, args, coords);
    if (h !== undefined) {
      const fill = this.program.fills.find(
        (f) => f.pred === pred && argsMatch(f.args, args) && this.ctxKey(f.ctx) === this.ctxKey(c),
      );
      const pinned = this.staleDraws.get(pred + "(" + args.map(key).join(",") + ")");
      if (fill !== undefined && !(pinned !== undefined && this.staleAs === "open")) {
        const value =
          fill.value ?? this.draw(pinned === undefined ? h : { ...h, candidates: pinned }, fill.seed ?? "0");
        if (value !== undefined) {
          return { values: [value], state: "ok", statements: [] };
        }
      }
      return { values: [], state: "hole", statements: [] };
    }
    return undefined;
  }

  draw(
    h: {
      pred: string;
      args: readonly Value[];
      ctx: Ctx;
      conds: ReadonlyMap<string, Cond>;
      candidates?: readonly Value[];
    },
    seed: string,
  ): Value | undefined {
    const candidates = [...(h.candidates ?? [])].sort(byText);
    if (candidates.length === 0) {
      return undefined;
    }
    const index = this.drawIndex(h, seed, candidates.length);
    return candidates[index];
  }

  drawIndex: (h: unknown, seed: string, size: number) => number = () => 0;

  /** The coordinates a read is asked at, a dimension's default filling what it does not name. */
  coordsFor(env: Env): Map<string, Value> {
    const coords = new Map(env.coords);
    for (const d of this.program.dims.values()) {
      if (d.fallback !== undefined && !coords.has(d.name)) {
        coords.set(d.name, d.fallback);
      }
    }
    return coords;
  }

  private persistence(decl: PredDecl | undefined, dim: DimDecl | undefined): string {
    return decl?.persistence ?? dim?.persistence ?? "pointwise";
  }

  private applies(
    s: Statement,
    decl: PredDecl | undefined,
    coords: ReadonlyMap<string, Value>,
    clock: string | undefined,
    heldAt: Value | undefined,
  ): boolean {
    if (clock !== undefined && s.held !== undefined && heldAt !== undefined && !this.le(clock, s.held, heldAt)) {
      return false;
    }
    for (const [d, cond] of s.conds) {
      const x = coords.get(d);
      const dim = this.program.dims.get(d);
      const p = this.persistence(decl, dim);
      if (x === undefined) {
        // A read naming no coordinate on a persisting dimension is read past its every one.
        if ((p === "inertial" || p === "once") && (!atEnd(cond) || (p === "inertial" && s.attrs.has("until")))) {
          return false;
        }
        continue;
      }
      if (!this.condApplies(d, cond, x, p)) {
        return false;
      }
      const until = s.attrs.get("until");
      if (until !== undefined && p === "inertial" && this.le(d, until, x)) {
        return false;
      }
    }
    if (decl?.flag && decl.persistence === "once" && s.value === "false") {
      return false;
    }
    return true;
  }

  private condApplies(d: string, cond: Cond, x: Value, persistence: string): boolean {
    switch (cond.k) {
      case "point":
        if (persistence === "fixed") {
          return true;
        }
        if (persistence === "inertial" || persistence === "once") {
          return this.le(d, cond.v, x) || this.expandsTo(d, cond.v, x);
        }
        return equal(cond.v, x) || this.expandsTo(d, cond.v, x);
      case "from":
        return this.le(d, cond.v, x);
      case "until":
        return !this.le(d, cond.v, x);
      case "range":
        return this.le(d, cond.a, x) && this.le(d, x, cond.b);
      case "set":
        return cond.vs.some((v) => equal(v, x));
      case "except":
        return !this.condApplies(d, cond.c, x, persistence);
      case "any":
        return true;
    }
  }

  private expandsTo(d: string, coarse: Value, x: Value): boolean {
    return (
      (this.byPred.get("within") ?? []).some((s) => equal(s.args[0] as Value, x) && equal(s.value, coarse)) && d !== ""
    );
  }

  private readonly timelines = new WeakMap<readonly Statement[], Timeline | null>();

  /** A slot's statements in the order of their one inertial coordinate, when every statement is
   * placed at one point of one totally ordered dimension and nothing else conditions it. */
  private timelineOf(seen: readonly Statement[], decl: PredDecl | undefined): Timeline | undefined {
    const known = this.timelines.get(seen);
    if (known !== undefined) {
      return known ?? undefined;
    }
    const built = this.buildTimeline(seen, decl);
    this.timelines.set(seen, built ?? null);
    return built;
  }

  private buildTimeline(seen: readonly Statement[], decl: PredDecl | undefined): Timeline | undefined {
    const first = seen[0];
    if (first === undefined || first.conds.size !== 1 || (decl?.flag && decl.persistence === "once")) {
      return undefined;
    }
    if ((this.byPred.get("within") ?? []).length > 0) {
      return undefined;
    }
    const dim = [...first.conds.keys()][0] as string;
    if (this.persistence(decl, this.program.dims.get(dim)) !== "inertial") {
      return undefined;
    }
    const card = decl?.card ?? "one";
    const entries: { s: Statement; at: Place; index: number }[] = [];
    const spelling = new Map<string, string>();
    const partial = this.partial(dim);
    for (const [index, s] of seen.entries()) {
      const cond = s.conds.get(dim);
      if (s.conds.size !== 1 || cond?.k !== "point" || s.held !== undefined || s.attrs.has("until")) {
        return undefined;
      }
      const at = partial ? this.extensionPlace(dim, cond.v) : this.placeOf(dim, cond.v);
      if (at === undefined) {
        return undefined;
      }
      const name = spelling.get(at.join("/"));
      if (name !== undefined && name !== key(cond.v)) {
        return undefined;
      }
      spelling.set(at.join("/"), key(cond.v));
      entries.push({ s, at, index });
    }
    entries.sort((a, b) => (before(a.at, b.at) ? -1 : before(b.at, a.at) ? 1 : a.index - b.index));
    const pointOf = (s: Statement): Value => (s.conds.get(dim) as { v: Value }).v;
    // Along a partial order a timeline holds only a slot whose points one chain orders.
    if (
      partial &&
      entries.some((e, i) => i > 0 && !this.le(dim, pointOf((entries[i - 1] as typeof e).s), pointOf(e.s)))
    ) {
      return undefined;
    }
    const classes = new Map<string, number[]>();
    const classOf = entries.map(({ s }, i) => {
      const c = voiceClass(s, card);
      const list = classes.get(c);
      if (list === undefined) {
        classes.set(c, [i]);
      } else {
        list.push(i);
      }
      return c;
    });
    const totals = ["0"];
    if (card === "sum") {
      const counted = new Set<string>();
      for (const { s } of entries) {
        const k = this.amountKey(s);
        const last = totals.at(-1) as string;
        totals.push(counted.has(k) ? last : addDecimal(last, plain(s.value)));
        counted.add(k);
      }
    }
    return {
      dim,
      card,
      chained: partial,
      points: entries.map((e) => pointOf(e.s)),
      statements: entries.map((e) => e.s),
      places: entries.map((e) => e.at),
      indexes: entries.map((e) => e.index),
      ordinal: entries.reduce((out, e, i) => {
        out[e.index] = i;
        return out;
      }, new Array<number>(entries.length)),
      sorted: entries.every((e, i) => e.index === i),
      spelling,
      classes,
      classOf,
      totals,
    };
  }

  /** A slot's live statements at the coordinates asked, read off its timeline; a whole slot for a
   * total read; undefined where the slot has no timeline. */
  private timelineRead(
    seen: readonly Statement[],
    decl: PredDecl | undefined,
    coords: ReadonlyMap<string, Value>,
    env: Env,
  ): { live: Statement[] } | { slot: Slot } | undefined {
    const tl = this.timelineOf(seen, decl);
    if (tl === undefined) {
      return this.strandsRead(seen, decl, coords, env);
    }
    const x = coords.get(tl.dim);
    let end = tl.statements.length;
    if (x !== undefined && tl.chained) {
      // On a chain the points at or before x are a prefix of it, whatever x is unordered against.
      const points = tl.points;
      let [lo, hi] = [0, points.length];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (this.le(tl.dim, points[mid] as Value, x)) {
          lo = mid + 1;
        } else {
          hi = mid;
        }
      }
      end = lo;
    } else if (x !== undefined) {
      const at = this.placeOf(tl.dim, x);
      if (at === undefined) {
        return undefined;
      }
      const name = tl.spelling.get(at.join("/"));
      if (name !== undefined && name !== key(x)) {
        return undefined;
      }
      end = upperBound(tl.places, at);
    }
    return this.timelineLive(tl, seen, decl, end, env);
  }

  private readonly seenOrders = new WeakMap<readonly Statement[], ReadonlyMap<Statement, number>>();

  private seenOrder(seen: readonly Statement[]): ReadonlyMap<Statement, number> {
    let order = this.seenOrders.get(seen);
    if (order === undefined) {
      order = new Map(seen.map((x, i) => [x, i]));
      this.seenOrders.set(seen, order);
    }
    return order;
  }

  /** One amount written twice in one slot by one source is one statement, counted once. */
  private amountKey(s: Statement): string {
    return [this.slotOf(s), key(s.value), s.attrs.get("voice") ?? "", s.attrs.get("from") ?? ""].join("|");
  }

  private readonly strandCache = new WeakMap<readonly Statement[], (readonly Statement[])[] | null>();

  /** A slot's statements along a partial order split into chains of it, each read as a timeline;
   * undefined where they cannot be, or for a sum with one amount counted once in two of them. */
  private strandsOf(seen: readonly Statement[], decl: PredDecl | undefined): (readonly Statement[])[] | undefined {
    const known = this.strandCache.get(seen);
    if (known !== undefined) {
      return known ?? undefined;
    }
    const first = seen[0];
    const dim = first === undefined || first.conds.size !== 1 ? undefined : ([...first.conds.keys()][0] as string);
    let strands: (readonly Statement[])[] | undefined;
    if (dim !== undefined && this.partial(dim)) {
      const pointOf = (x: Statement): Value | undefined => {
        const cond = x.conds.get(dim);
        return x.conds.size === 1 && cond?.k === "point" ? cond.v : undefined;
      };
      if (seen.every((x) => pointOf(x) !== undefined)) {
        const placed = seen.map((x) => ({ x, at: this.extensionPlace(dim, pointOf(x) as Value) }));
        placed.sort((a, b) => (before(a.at, b.at) ? -1 : before(b.at, a.at) ? 1 : 0));
        const chains: Statement[][] = [];
        for (const { x } of placed) {
          const onto = chains.find((c) => this.le(dim, pointOf(c.at(-1) as Statement) as Value, pointOf(x) as Value));
          if (onto === undefined) {
            chains.push([x]);
          } else {
            onto.push(x);
          }
        }
        const order = new Map(seen.map((x, i) => [x, i]));
        strands = chains.map((c) => c.sort((a, b) => (order.get(a) as number) - (order.get(b) as number)));
        if (strands.some((c) => this.timelineOf(c, decl) === undefined)) {
          strands = undefined;
        } else if ((decl?.card ?? "one") === "sum" && !countedApart(strands, (x) => this.amountKey(x))) {
          strands = undefined;
        }
      }
    }
    this.strandCache.set(seen, strands ?? null);
    return strands;
  }

  /** A slot's live statements read off its strands: each strand's live ones, less those a later
   * one in another strand supersedes, since what a strand supersedes its live ones do too. */
  private strandsRead(
    seen: readonly Statement[],
    decl: PredDecl | undefined,
    coords: ReadonlyMap<string, Value>,
    env: Env,
  ): { live: Statement[] } | { slot: Slot } | undefined {
    const strands = this.strandsOf(seen, decl);
    if (strands === undefined) {
      return undefined;
    }
    const live: Statement[] = [];
    const order = this.seenOrder(seen);
    const bySeen = (a: Statement, b: Statement): number => (order.get(a) as number) - (order.get(b) as number);
    if ((decl?.card ?? "one") === "sum" && !env.stated) {
      let total = "0";
      const read: (readonly Statement[])[] = [];
      for (const strand of strands) {
        const one = this.timelineRead(strand, decl, coords, env);
        if (one === undefined) {
          return undefined;
        }
        if ("slot" in one) {
          total = addDecimal(total, plain(one.slot.values[0] as Value));
          read.push(one.slot.statements);
        }
      }
      const statements = read.length === 1 ? (read[0] as readonly Statement[]) : read.flat().sort(bySeen);
      return read.length === 0 ? { live } : { slot: { values: [total], state: "ok", statements } };
    }
    for (const strand of strands) {
      const read = this.timelineRead(strand, decl, coords, env);
      if (read === undefined || !("live" in read)) {
        return undefined;
      }
      for (const s of read.live) {
        live.push(s);
      }
    }
    const kept = this.unsuperseded(live, live, decl, coords, undefined, undefined);
    return { live: kept.sort(bySeen) };
  }

  /** What a timeline holds live before position `end`: a sum's total, else its live statements. */
  private timelineLive(
    tl: Timeline,
    seen: readonly Statement[],
    decl: PredDecl | undefined,
    end: number,
    env: Env,
  ): { live: Statement[] } | { slot: Slot } {
    if (end === 0) {
      return { live: [] };
    }
    if (tl.card === "sum" && !env.stated) {
      const statements = tl.sorted
        ? tl.statements.slice(0, end)
        : seen.filter((_, i) => (tl.ordinal[i] as number) < end);
      return { slot: { values: [tl.totals[end] as string], state: "ok", statements } };
    }
    if (tl.card !== "one" && !(tl.card === "many" && decl?.keyedBy !== undefined)) {
      return { live: seen.filter((_, i) => (tl.ordinal[i] as number) < end) };
    }
    const latest = new Map<string, number>();
    for (const [c, list] of tl.classes) {
      const last = upperIndex(list, end) - 1;
      if (last >= 0) {
        latest.set(c, list[last] as number);
      }
    }
    const placeIn = (c: string): Place | undefined => {
      const i = latest.get(c);
      return i === undefined ? undefined : (tl.places[i] as Place);
    };
    const live: number[] = [];
    for (const [c, i] of latest) {
      const at = tl.places[i] as Place;
      const rivals = rivalClasses(c).map(placeIn);
      if (rivals.some((r) => r !== undefined && before(at, r))) {
        continue;
      }
      for (let j = i; j >= 0 && !before(tl.places[j] as Place, at); j--) {
        if (tl.classOf[j] === c) {
          live.push(j);
        }
      }
    }
    return {
      live: live
        .map((j) => tl.indexes[j] as number)
        .sort((a, b) => a - b)
        .map((i) => seen[i] as Statement),
    };
  }

  /** The candidates no later statement of their slot supersedes. Where the order is total and
   * nothing is held at a mind's clock, a statement's latest rival in its group decides. */
  private unsuperseded(
    candidates: readonly Statement[],
    all: readonly Statement[],
    decl: PredDecl | undefined,
    coords: ReadonlyMap<string, Value>,
    clock: string | undefined,
    heldAt: Value | undefined,
  ): Statement[] {
    const card = decl?.card ?? "one";
    if (card !== "one" && !(card === "many" && decl?.keyedBy !== undefined)) {
      return [...candidates];
    }
    const slow = (): Statement[] => candidates.filter((s) => !this.superseded(s, all, decl, coords, clock, heldAt));
    const voiceOf = (x: Statement): string => (x.attrs.has("voice") ? "v:" + x.attrs.get("voice") : "none");
    // Along a mind's clock, the latest belief held by `heldAt` in each group of like conditions.
    let heldLatest: Map<string, Place> | undefined;
    let heldCrowns: Map<string, Value[]> | undefined;
    let heldSkip = "";
    if (clock !== undefined && heldAt !== undefined && all.some((x) => x.held !== undefined) && this.partial(clock)) {
      heldSkip = this.persistence(decl, this.program.dims.get(clock)) === "fixed" ? clock : "";
      const skip = heldSkip;
      heldCrowns = this.crowns(
        clock,
        all,
        heldAt,
        (x) => x.held,
        (x) => rivalGroup(x, skip, card, voiceOf(x)),
      );
    } else if (clock !== undefined && heldAt !== undefined && all.some((x) => x.held !== undefined)) {
      const upTo = this.placeOf(clock, heldAt);
      if (upTo === undefined) {
        return slow();
      }
      heldSkip = this.persistence(decl, this.program.dims.get(clock)) === "fixed" ? clock : "";
      heldLatest = new Map();
      for (const other of all) {
        if (other.held === undefined) {
          continue;
        }
        const at = this.placeOf(clock, other.held);
        if (at === undefined) {
          return slow();
        }
        if (before(upTo, at)) {
          continue;
        }
        const g = rivalGroup(other, heldSkip, card, voiceOf(other));
        const best = heldLatest.get(g);
        if (best === undefined || before(best, at)) {
          heldLatest.set(g, at);
        }
      }
    }
    const latest = new Map<string, Map<string, Place>>();
    const dims = new Set<string>();
    for (const s of candidates) {
      for (const [d, cond] of s.conds) {
        if (cond.k === "point" && this.persistence(decl, this.program.dims.get(d)) === "inertial") {
          dims.add(d);
        }
      }
    }
    const crowned = new Map<string, Map<string, Value[]>>();
    for (const d of dims) {
      const x = coords.get(d);
      if (this.partial(d)) {
        const point = (o: Statement): Value | undefined => {
          const at = o.conds.get(d);
          return at?.k === "point" ? at.v : undefined;
        };
        crowned.set(
          d,
          this.crowns(d, all, x, point, (o) => rivalGroup(o, d, card, voiceOf(o))),
        );
        continue;
      }
      const upTo = x === undefined ? undefined : this.placeOf(d, x);
      if (x !== undefined && upTo === undefined) {
        return slow();
      }
      const groups = new Map<string, Place>();
      for (const other of all) {
        const o = other.conds.get(d);
        if (o === undefined || o.k !== "point") {
          continue;
        }
        const at = this.placeOf(d, o.v);
        if (at === undefined) {
          return slow();
        }
        if (x !== undefined && !equal(o.v, x) && !before(at, upTo as Place)) {
          continue;
        }
        const g = rivalGroup(other, d, card, voiceOf(other));
        const best = groups.get(g);
        if (best === undefined || before(best, at)) {
          groups.set(g, at);
        }
      }
      latest.set(d, groups);
    }
    return candidates.filter((s) => {
      if (heldCrowns !== undefined && s.held !== undefined) {
        const held = s.held;
        const voice = "v:" + (s.attrs.get("voice") ?? "");
        for (const g of [rivalGroup(s, heldSkip, card, voice), rivalGroup(s, heldSkip, card, "none")]) {
          if (heldCrowns.get(g)?.some((m) => this.lt(clock as string, held, m))) {
            return false;
          }
        }
      }
      if (heldLatest !== undefined && s.held !== undefined) {
        const at = this.placeOf(clock as string, s.held);
        if (at === undefined) {
          return !this.superseded(s, all, decl, coords, clock, heldAt);
        }
        const voice = "v:" + (s.attrs.get("voice") ?? "");
        for (const g of [rivalGroup(s, heldSkip, card, voice), rivalGroup(s, heldSkip, card, "none")]) {
          const best = heldLatest.get(g);
          if (best !== undefined && before(at, best)) {
            return false;
          }
        }
      }
      for (const [d, cond] of s.conds) {
        const crowns = crowned.get(d);
        if (crowns !== undefined && cond.k === "point") {
          const voice = "v:" + (s.attrs.get("voice") ?? "");
          for (const g of [rivalGroup(s, d, card, voice), rivalGroup(s, d, card, "none")]) {
            if (crowns.get(g)?.some((m) => this.lt(d, cond.v, m))) {
              return false;
            }
          }
          continue;
        }
        const groups = latest.get(d);
        if (groups === undefined || cond.k !== "point") {
          continue;
        }
        const at = this.placeOf(d, cond.v);
        if (at === undefined) {
          return !this.superseded(s, all, decl, coords, clock, heldAt);
        }
        const voice = "v:" + (s.attrs.get("voice") ?? "");
        for (const g of [rivalGroup(s, d, card, voice), rivalGroup(s, d, card, "none")]) {
          const best = groups.get(g);
          if (best !== undefined && before(at, best)) {
            return false;
          }
        }
      }
      return true;
    });
  }

  /** A coordinate's place in its dimension's topological order, which every `a < b` keeps. */
  private extensionPlace(d: string, v: Value): Place {
    const at = stepped(plain(v));
    return [this.orderOf(d).extension.get(at.base) ?? -1, at.step];
  }

  /** Whether a dimension's order is a graph of steps that leaves some coordinates unordered. */
  private partial(d: string): boolean {
    const order = this.program.dims.get(d)?.order;
    return (order === undefined || !COMPARED_ORDERS.has(order)) && this.orderOf(d).rank === undefined;
  }

  /** In each rival group, the latest points at or before `x` along a partial order: a point is
   * superseded where one is after it, since any rival after it is at or before one of them. */
  private crowns(
    d: string,
    all: readonly Statement[],
    x: Value | undefined,
    pointOf: (s: Statement) => Value | undefined,
    groupOf: (s: Statement) => string,
  ): Map<string, Value[]> {
    const rivals: { readonly s: Statement; readonly v: Value; readonly at: Place }[] = [];
    for (const other of all) {
      const o = pointOf(other);
      if (o !== undefined && (x === undefined || equal(o, x) || this.lt(d, o, x))) {
        rivals.push({ s: other, v: o, at: this.extensionPlace(d, o) });
      }
    }
    rivals.sort((a, b) => (before(a.at, b.at) ? 1 : before(b.at, a.at) ? -1 : 0));
    const crowns = new Map<string, Value[]>();
    for (const { s, v } of rivals) {
      const g = groupOf(s);
      const kept = crowns.get(g) ?? [];
      if (!kept.some((m) => equal(m, v) || this.lt(d, v, m))) {
        kept.push(v);
        crowns.set(g, kept);
      }
    }
    return crowns;
  }

  /** A coordinate's place along a totally ordered dimension, or undefined where none is known. */
  private placeOf(dim: string, v: Value): Place | undefined {
    const decl = this.program.dims.get(dim);
    if (decl?.order !== undefined && COMPARED_ORDERS.has(decl.order)) {
      return undefined;
    }
    const rank = this.orderOf(dim).rank;
    if (rank === undefined) {
      return undefined;
    }
    const x = stepped(plain(v));
    const r = rank.get(x.base);
    return r === undefined ? undefined : [r, x.step];
  }

  private superseded(
    s: Statement,
    all: readonly Statement[],
    decl: PredDecl | undefined,
    coords: ReadonlyMap<string, Value>,
    clock: string | undefined,
    heldAt: Value | undefined,
  ): boolean {
    const card = decl?.card ?? "one";
    if (card !== "one" && !(card === "many" && decl?.keyedBy !== undefined)) {
      return false;
    }
    for (const other of all) {
      // A voice's later word supersedes its own; the holder's unvoiced word supersedes any voice's.
      if (other.id === s.id || !(sameVoice(s, other) || !other.attrs.has("voice"))) {
        continue;
      }
      if (card === "many" && (s.attrs.get("key") ?? "") !== (other.attrs.get("key") ?? "")) {
        continue;
      }
      // Along the mind's clock a later belief supersedes; a fixed slot is one at every point.
      if (clock !== undefined && s.held !== undefined && other.held !== undefined && heldAt !== undefined) {
        const same =
          this.persistence(decl, this.program.dims.get(clock)) === "fixed"
            ? sameOtherConds(s, other, clock)
            : sameConds(s, other);
        if (same && this.lt(clock, s.held, other.held) && this.le(clock, other.held, heldAt)) {
          return true;
        }
      }
      for (const [d, cond] of s.conds) {
        const dim = this.program.dims.get(d);
        if (this.persistence(decl, dim) !== "inertial" || cond.k !== "point") {
          continue;
        }
        const o = other.conds.get(d);
        if (o === undefined || o.k !== "point") {
          continue;
        }
        const x = coords.get(d);
        if (!sameOtherConds(s, other, d)) {
          continue;
        }
        if (this.lt(d, cond.v, o.v) && (x === undefined || this.le(d, o.v, x))) {
          return true;
        }
      }
    }
    return false;
  }

  private ranked(statements: readonly Statement[]): Statement[] {
    const ranks = this.program.ranks;
    if (ranks.length === 0 || statements.length < 2) {
      return [...statements];
    }
    const sourceOf = (s: Statement): { rank: number; within: string } | undefined => {
      const from = s.attrs.get("from");
      if (from === undefined) {
        return undefined;
      }
      const [kind, ...rest] = from.split(/\s+/);
      const rank = ranks.indexOf(kind as string);
      return rank < 0 ? undefined : { rank: ranks.length - rank, within: rest.join(" ") };
    };
    const sources = new Map(statements.map((s) => [s, sourceOf(s)]));
    const beats = (a: Statement, b: Statement): boolean => {
      const [x, y] = [sources.get(a), sources.get(b)];
      return x !== undefined && y !== undefined && (x.rank - y.rank || compare(x.within, y.within)) > 0;
    };
    // Rank orders pairs: a statement stands unless one of another value outranks it.
    return statements.filter((s) => !statements.some((o) => !equal(o.value, s.value) && beats(o, s)));
  }

  /** `contested(c, s, p)`: the slot `p(s)` holds two values in `c` that nothing ranks apart;
   * `disputed` when those values come from more than one voice. */
  private statedSlots: (readonly [Value, string])[] | undefined;

  /** Every one-argument slot of a declared predicate some statement fills, in statement order. */
  private allSlots(): readonly (readonly [Value, string])[] {
    if (this.statedSlots === undefined) {
      const slots = new Map<string, [Value, string]>();
      for (const st of this.program.statements) {
        if (st.args.length === 1 && this.program.preds.has(st.pred)) {
          slots.set(key(st.args[0] as Value) + "|" + st.pred, [st.args[0] as Value, st.pred]);
        }
      }
      this.statedSlots = [...slots.values()];
    }
    return this.statedSlots;
  }

  private statedSlotsByPred: Map<string, (readonly [Value, string])[]> | undefined;

  private slotsByPred(): ReadonlyMap<string, readonly (readonly [Value, string])[]> {
    if (this.statedSlotsByPred === undefined) {
      this.statedSlotsByPred = new Map();
      for (const slot of this.allSlots()) {
        const of = this.statedSlotsByPred.get(slot[1]);
        if (of === undefined) {
          this.statedSlotsByPred.set(slot[1], [slot]);
        } else {
          of.push(slot);
        }
      }
    }
    return this.statedSlotsByPred;
  }

  /** `unordered(a, b)`: a and b are two coordinates of one dimension, neither before the other. */
  private *unordered(args: readonly [Term, Term], env: Env, mode: Mode): Generator<Env> {
    const [first, second] = args.map((t) => (t.k === "var" && !env.vars.has(t.name) ? undefined : this.ground(t, env)));
    for (const d of this.program.dims.keys()) {
      // Both given, the answer is one lookup, not a walk along either's partners.
      if (first !== undefined && second !== undefined) {
        if (this.unorderedKeys(d).get(key(first))?.has(key(second)) === true) {
          yield env;
        }
        continue;
      }
      // The pairs go both ways round, so a coordinate given on either side is looked up first.
      const given = first ?? second;
      if (given !== undefined) {
        for (const other of this.unorderedWith(d).get(key(given)) ?? []) {
          const [a, b] = first === undefined ? [other, given] : [given, other];
          const one = this.unify(args[0], a, env, mode);
          const two = one === undefined ? undefined : this.unify(args[1], b, one, mode);
          if (two !== undefined) {
            yield two;
          }
        }
        continue;
      }
      for (const [a, b] of this.unorderedPairs(d)) {
        const one = this.unify(args[0], a, env, mode);
        const two = one === undefined ? undefined : this.unify(args[1], b, one, mode);
        if (two !== undefined) {
          yield two;
        }
      }
    }
  }

  /** `meets(a, b)`: a and b are unordered, and no step stated just before a is unordered with b,
   * nor any just after b with a: where a run of one line of steps meets the end of another. */
  private *meets(args: readonly [Term, Term], env: Env, mode: Mode): Generator<Env> {
    for (const d of this.program.dims.keys()) {
      for (const [a, b] of this.meetingPairs(d)) {
        const one = this.unify(args[0], a, env, mode);
        const two = one === undefined ? undefined : this.unify(args[1], b, one, mode);
        if (two === undefined) {
          continue;
        }
        if (this.citing) {
          // A meeting rests on the steps stated for either side, a date aside.
          for (const side of [plain(a), plain(b)]) {
            for (const by of (this.program.dims.get(d)?.orderBy ?? []).filter((p) => p !== "on")) {
              for (const s of this.byPred.get(by) ?? []) {
                if (plain(s.args[0] as Value) === side) {
                  this.cite(s);
                }
              }
            }
          }
        }
        yield two;
      }
    }
  }

  private readonly meetingCache = new Map<string, readonly (readonly [Value, Value])[]>();

  private meetingPairs(d: string): readonly (readonly [Value, Value])[] {
    const kept = this.meetingCache.get(d);
    if (kept !== undefined) {
      return kept;
    }
    const { steps } = this.orderOf(d);
    const base = (v: Value): string => stepped(plain(v)).base;
    const unordered = new Map<string, Set<string>>();
    for (const [a, b] of this.unorderedPairs(d)) {
      unordered.set(base(a), (unordered.get(base(a)) ?? new Set<string>()).add(base(b)));
    }
    const after = new Map<string, string[]>();
    for (const [b, before] of steps) {
      for (const a of before) {
        after.set(a, [...(after.get(a) ?? []), b]);
      }
    }
    const pairs: (readonly [Value, Value])[] = [];
    for (const [a, b] of this.unorderedPairs(d)) {
      const [x, y] = [base(a), base(b)];
      const earlier = [...(steps.get(x) ?? [])].some((n) => unordered.get(n)?.has(y) === true);
      if (!earlier && !(after.get(y) ?? []).some((c) => unordered.get(c)?.has(x) === true)) {
        pairs.push([a, b]);
      }
    }
    this.meetingCache.set(d, pairs);
    return pairs;
  }

  /** `joined(a, b)`: two coordinates of one dimension its steps join, whatever their values. */
  private *joined(args: readonly [Term, Term], env: Env, mode: Mode): Generator<Env> {
    const t = args[0];
    const given = t.k === "var" && !env.vars.has(t.name) ? undefined : this.ground(t, env);
    for (const d of this.program.dims.keys()) {
      const { lines, lineOf } = this.linesOf(d);
      const from = given === undefined ? [...lines.values()].flat() : lineOf.has(key(given)) ? [given] : [];
      for (const a of from) {
        const one = this.unify(args[0], a, env, mode);
        if (one === undefined) {
          continue;
        }
        const u = args[1];
        const other = u.k === "var" && !one.vars.has(u.name) ? undefined : this.ground(u, one);
        if (other !== undefined) {
          // Both given, the answer is whether they share a line: no walk along it.
          if (lineOf.get(key(other)) === lineOf.get(key(a))) {
            yield one;
          }
          continue;
        }
        for (const b of lines.get(lineOf.get(key(a)) as string) ?? []) {
          const two = this.unify(args[1], b, one, mode);
          if (two !== undefined) {
            yield two;
          }
        }
      }
    }
  }

  private readonly linesCache = new Map<string, Lines>();

  /** A dimension's coordinates grouped by the line its steps join them into. */
  private linesOf(d: string): Lines {
    const kept = this.linesCache.get(d);
    if (kept !== undefined) {
      return kept;
    }
    const order = this.orderOf(d);
    const lines = new Map<string, Value[]>();
    const lineOf = new Map<string, string>();
    for (const v of this.coordinates(d)) {
      const at = order.line(stepped(plain(v)).base);
      const line = lines.get(at);
      if (line === undefined) {
        lines.set(at, [v]);
      } else {
        line.push(v);
      }
      lineOf.set(key(v), at);
    }
    const out = { lines, lineOf };
    this.linesCache.set(d, out);
    return out;
  }

  private readonly unorderedCache = new Map<string, readonly (readonly [Value, Value])[]>();
  private readonly unorderedWithCache = new Map<string, Map<string, Value[]>>();

  private readonly unorderedKeysCache = new Map<string, Map<string, Set<string>>>();

  private unorderedKeys(d: string): Map<string, Set<string>> {
    let kept = this.unorderedKeysCache.get(d);
    if (kept === undefined) {
      kept = new Map([...this.unorderedWith(d)].map(([at, partners]) => [at, new Set(partners.map(key))]));
      this.unorderedKeysCache.set(d, kept);
    }
    return kept;
  }

  /** Each coordinate's unordered partners, in the order its pairs are listed. */
  private unorderedWith(d: string): Map<string, Value[]> {
    const kept = this.unorderedWithCache.get(d);
    if (kept !== undefined) {
      return kept;
    }
    const out = new Map<string, Value[]>();
    for (const [a, b] of this.unorderedPairs(d)) {
      const at = key(a);
      const partners = out.get(at);
      if (partners === undefined) {
        out.set(at, [b]);
      } else {
        partners.push(b);
      }
    }
    this.unorderedWithCache.set(d, out);
    return out;
  }

  /** A dimension's unordered pairs, both ways round, in the order its coordinates are listed:
   * where the order is total, only those a coordinate outside it takes part in. */
  private unorderedPairs(d: string): readonly (readonly [Value, Value])[] {
    const kept = this.unorderedCache.get(d);
    if (kept !== undefined) {
      return kept;
    }
    const coords = this.coordinates(d);
    const rank = COMPARED_ORDERS.has(this.program.dims.get(d)?.order ?? "") ? undefined : this.orderOf(d).rank;
    const outside =
      rank === undefined ? undefined : new Set(coords.filter((v) => !rank.has(stepped(plain(v)).base)).map(key));
    // A long array spread into push overflows the stack, so the pairs are taken whole.
    const pairs: (readonly [Value, Value])[] = outside === undefined ? this.unorderedAlongChains(d, coords) : [];
    if (outside !== undefined) {
      const strays = coords.filter((v) => outside.has(key(v)));
      for (const a of coords) {
        for (const b of outside.has(key(a)) ? coords : strays) {
          if (!equal(a, b) && !this.lt(d, a, b) && !this.lt(d, b, a)) {
            pairs.push([a, b]);
          }
        }
      }
    }
    this.unorderedCache.set(d, pairs);
    return pairs;
  }

  /** Unordered pairs over a cover of chains: along a chain what precedes a point is a prefix and
   * what follows it a suffix, so the points unordered with it are the run between. */
  private unorderedAlongChains(d: string, coords: readonly Value[]): (readonly [Value, Value])[] {
    const listed = new Map(coords.map((v, i) => [key(v), i]));
    const byExtension = [...coords].sort((a, b) => {
      const [x, y] = [this.extensionPlace(d, a), this.extensionPlace(d, b)];
      return before(x, y) ? -1 : before(y, x) ? 1 : 0;
    });
    const chains: Value[][] = [];
    for (const v of byExtension) {
      const onto = chains.find((c) => this.lt(d, c.at(-1) as Value, v));
      if (onto === undefined) {
        chains.push([v]);
      } else {
        onto.push(v);
      }
    }
    const firstWhere = (chain: readonly Value[], holds: (v: Value) => boolean): number => {
      let [lo, hi] = [0, chain.length];
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (holds(chain[mid] as Value)) {
          hi = mid;
        } else {
          lo = mid + 1;
        }
      }
      return lo;
    };
    const pairs: (readonly [Value, Value])[] = [];
    for (const a of coords) {
      const others: Value[] = [];
      for (const chain of chains) {
        const from = firstWhere(chain, (v) => !this.lt(d, v, a));
        const to = firstWhere(chain, (v) => this.lt(d, a, v));
        for (let i = from; i < to; i++) {
          const b = chain[i] as Value;
          if (!equal(a, b)) {
            others.push(b);
          }
        }
      }
      others.sort((x, y) => (listed.get(key(x)) as number) - (listed.get(key(y)) as number));
      for (const b of others) {
        pairs.push([a, b]);
      }
    }
    return pairs;
  }

  private readonly contestableCache = new Map<string, readonly (readonly [Value, string])[]>();

  /** The slots a context could hold two values in: where it derives nothing, those whose visible
   * statements give two values; else every slot. */
  private contestable(c: Ctx, mode: Mode): readonly (readonly [Value, string])[] {
    if ((this.ctxDecl(c)?.derives.length ?? 0) > 0 || this.ctxSolving.size > 0) {
      return this.allSlots();
    }
    const k = this.ctxKey(c) + mode;
    let found = this.contestableCache.get(k);
    if (found === undefined) {
      found = this.allSlots().filter(
        ([subject, pred]) => uniqueValues(this.visible(c, pred, [subject], mode).map((s) => s.value)).length > 1,
      );
      this.contestableCache.set(k, found);
    }
    return found;
  }

  /** `next-stated(c, s, p, a, b)`: in c, slot p(s) is stated at a and at b along the one ordered
   * dimension p is over, a before b, and at no point between. */
  private *nextStated(args: readonly [Term, Term, Term, Term, Term], env: Env, mode: Mode): Generator<Env> {
    for (const [c, env2] of this.termValues(args[0], env, mode)) {
      if (typeof c === "string" || c.t !== "ctx") {
        continue;
      }
      const pt = args[2];
      const named = pt.k === "var" && !env2.vars.has(pt.name) ? undefined : this.ground(pt, env2);
      const slots = named === undefined ? this.allSlots() : (this.slotsByPred().get(plain(named)) ?? []);
      // In the order a read of the later point along the dimension would find them.
      const found: { env: Env; at: number; slot: number }[] = [];
      for (const [i, [subject, pred]] of slots.entries()) {
        let out = this.unify(args[1], subject, env2, mode);
        out = out === undefined ? undefined : this.unify(args[2], pred, out, mode);
        if (out === undefined) {
          continue;
        }
        for (const [a, b, dim] of this.statedPairs(c, pred, subject, mode)) {
          const one = this.unify(args[3], a, out, mode);
          const two = one === undefined ? undefined : this.unify(args[4], b, one, mode);
          if (two !== undefined) {
            found.push({ env: two, at: this.coordinatePlaces(dim).get(key(b)) ?? -1, slot: i });
          }
        }
      }
      found.sort((x, y) => x.at - y.at || x.slot - y.slot);
      for (const f of found) {
        yield f.env;
      }
    }
  }

  private readonly pairsCache = new Map<string, (readonly [Value, Value, string])[]>();

  /** Each two points with none between along a partial order, read off chains of it: a point's
   * next ones are, of each chain's first point after it, those no other of them precedes. */
  private coveringPairs(dim: string, listed: readonly Value[]): [Value, Value, string][] {
    const placed = listed.map((v, i) => ({ v, i, at: this.extensionPlace(dim, v) }));
    placed.sort((a, b) => (before(a.at, b.at) ? -1 : before(b.at, a.at) ? 1 : a.i - b.i));
    const chains: (typeof placed)[] = [];
    for (const p of placed) {
      const onto = chains.find((c) => this.lt(dim, (c.at(-1) as (typeof placed)[number]).v, p.v));
      if (onto === undefined) {
        chains.push([p]);
      } else {
        onto.push(p);
      }
    }
    const pairs: [Value, Value, string][] = [];
    for (const a of listed) {
      const firsts: (typeof placed)[number][] = [];
      for (const c of chains) {
        let [lo, hi] = [0, c.length];
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (this.lt(dim, a, (c[mid] as (typeof placed)[number]).v)) {
            hi = mid;
          } else {
            lo = mid + 1;
          }
        }
        if (lo < c.length) {
          firsts.push(c[lo] as (typeof placed)[number]);
        }
      }
      const next = firsts.filter((b) => !firsts.some((x) => x !== b && this.lt(dim, x.v, b.v)));
      for (const b of next.sort((x, y) => x.i - y.i)) {
        pairs.push([a, b.v, dim]);
      }
    }
    return pairs;
  }

  /** Each two points a slot is stated at with none stated between, along its one dimension. */
  private statedPairs(c: Ctx, pred: string, subject: Value, mode: Mode): readonly (readonly [Value, Value, string])[] {
    const k = this.ctxKey(c) + "\u0001" + pred + "\u0001" + key(subject) + mode;
    const kept = this.pairsCache.get(k);
    if (kept !== undefined) {
      return kept;
    }
    const over = (this.program.preds.get(pred)?.over ?? []).filter((d) => {
      const decl = this.program.dims.get(d);
      return decl !== undefined && (decl.orderBy.length > 0 || decl.order !== undefined);
    });
    const dim = over[0];
    const pairs: [Value, Value, string][] = [];
    if (over.length === 1 && dim !== undefined) {
      const points = new Map<string, Value>();
      for (const s of this.visible(c, pred, [subject], mode)) {
        const cond = s.conds.get(dim);
        if (!s.derived && cond?.k === "point") {
          points.set(key(cond.v), cond.v);
        }
      }
      const listed = [...points.values()];
      const places = listed.map((v) => this.placeOf(dim, v));
      if (places.every((p) => p !== undefined)) {
        const sorted = listed
          .map((v, i) => [v, places[i] as Place] as const)
          .sort(([, a], [, b]) => (before(a, b) ? -1 : before(b, a) ? 1 : 0));
        for (let i = 1; i < sorted.length; i++) {
          const [a, pa] = sorted[i - 1] as readonly [Value, Place];
          const [b, pb] = sorted[i] as readonly [Value, Place];
          if (before(pa, pb)) {
            pairs.push([a, b, dim]);
          }
        }
      } else {
        for (const pair of this.coveringPairs(dim, listed)) {
          pairs.push(pair);
        }
      }
    }
    if (this.ctxSolving.size === 0) {
      this.pairsCache.set(k, pairs);
    }
    return pairs;
  }

  private *contested(args: readonly [Term, Term, Term], voices: boolean, env: Env, mode: Mode): Generator<Env> {
    for (const [c, env2] of this.termValues(args[0], env, mode)) {
      if (typeof c === "string" || c.t !== "ctx") {
        continue;
      }
      for (const [subject, pred] of this.contestable(c, mode)) {
        let out = this.unify(args[1], subject, env2, mode);
        out = out === undefined ? undefined : this.unify(args[2], pred, out, mode);
        const slot = out === undefined ? undefined : this.slot(c, pred, [subject], out, mode);
        if (out !== undefined && slot?.state === "contested") {
          const many = new Set(slot.statements.map((x) => x.attrs.get("voice") ?? "")).size > 1;
          if (many === voices) {
            // A contest rests on the statements giving its values, persisting ones included.
            for (const x of slot.statements) {
              this.cite(x);
            }
            yield out;
          }
        }
      }
    }
  }

  /** Statements a rank overrules. */
  overruledStatements(): Statement[] {
    if (this.overruledCache !== undefined) {
      return this.overruledCache;
    }
    const out: Statement[] = [];
    const groups = new Map<string, Statement[]>();
    for (const s of this.program.statements) {
      const k = slotKey(s);
      groups.set(k, [...(groups.get(k) ?? []), s]);
    }
    for (const group of groups.values()) {
      if (group.length < 2) {
        continue;
      }
      const kept = new Set(this.ranked(group).map((s) => s.id));
      for (const s of group) {
        if (!kept.has(s.id)) {
          out.push(s);
        }
      }
    }
    this.overruledCache = out;
    return out;
  }

  private overruledCache: Statement[] | undefined;

  private findRecursion(): void {
    const graph = new Map<string, Set<string>>();
    const derived = new Set(this.program.derives.keys());
    for (const [name, list] of this.program.derives) {
      const calls = new Set<string>();
      for (const d of list) {
        collectCalls(d.body, calls);
      }
      graph.set(name, new Set([...calls].filter((c) => derived.has(c))));
    }
    const reach = new Map<string, Set<string>>();
    for (const name of derived) {
      const seen = new Set<string>();
      const stack = [...(graph.get(name) ?? [])];
      while (stack.length > 0) {
        const n = stack.pop() as string;
        if (seen.has(n)) {
          continue;
        }
        seen.add(n);
        stack.push(...(graph.get(n) ?? []));
      }
      reach.set(name, seen);
      if (seen.has(name)) {
        this.recursive.add(name);
      }
    }
    for (const name of this.recursive) {
      const scc = new Set([...this.recursive].filter((o) => reach.get(name)?.has(o) && reach.get(o)?.has(name)));
      this.sccs.set(name, scc);
    }
  }

  /** Forgets every solved recursive answer, which a change to what the rules read invalidates. */
  private forgetRecursion(): void {
    this.recFinal.clear();
    this.relFinal.clear();
  }

  /** Whether a recursive predicate's extension can be solved bottom-up: no derive in its
   * component binds `this` from a parameter, which a body read with free arguments leaves unset. */
  private bottomUpOk(name: string): boolean {
    const scc = this.sccs.get(name) as ReadonlySet<string>;
    return [...scc].every((p) => (this.program.derives.get(p) ?? []).every((d) => d.params[0]?.name !== "this"));
  }

  /** A recursive predicate's extension where `env` reads it, solved bottom-up with its component:
   * each round evaluates a body once, reading the tuples the round before added (semi-naive). */
  private relation(name: string, env: Env): { lo: Relation; hi: Relation } {
    const rk = name + "@" + this.envKey(env);
    const found = this.relFinal.get(rk);
    if (found !== undefined) {
      return found;
    }
    const scc = this.sccs.get(name) as ReadonlySet<string>;
    const decls = [...scc].flatMap((p) => (this.program.derives.get(p) ?? []).map((d) => ({ p, d })));
    const occurrences = new Map(decls.map(({ d }) => [d, recursiveReads(d.body, scc)]));
    const naive = [...occurrences.values()].some((o) => o.nonMonotone);
    const envs = new Map<string, Env>([[this.envKey(env), env]]);
    const outerSplit = this.split;
    const outerBu = this.bu;
    let crossed = false;
    const lfp = (pass: Mode, other: Solved): Solved => {
      const cur = new Map<string, Relation>();
      let derived = 0;
      const b: BottomUp = { pass, cur, other, delta: new Map(), occ: undefined, envs, scc, added: false, crossed };
      this.bu = b;
      const started = new Set<string>();
      for (;;) {
        const next = new Map<string, Relation>();
        const add = (p: string, ek: string, tuple: Value[]): void => {
          const relKey = p + "@" + ek;
          const tk = tuple.map(key).join("\u0001");
          if (cur.get(relKey)?.has(tk) || next.get(relKey)?.has(tk)) {
            return;
          }
          if (++derived > this.limits.facts) {
            throw new LimitExceeded("facts", this.limits.facts);
          }
          const rel = next.get(relKey) ?? new Map<string, Value[]>();
          rel.set(tk, tuple);
          next.set(relKey, rel);
        };
        for (const [ek, e] of [...envs]) {
          const fresh = naive || !started.has(ek);
          started.add(ek);
          for (const { p, d } of decls) {
            const occ = occurrences.get(d) as RecursiveReads;
            if (fresh) {
              b.occ = undefined;
              for (const tuple of this.bodyTuples(d, e, pass)) {
                add(p, ek, tuple);
              }
              continue;
            }
            for (const o of occ.nodes) {
              b.occ = o;
              for (const tuple of this.bodyTuples(d, e, pass)) {
                add(p, ek, tuple);
              }
            }
          }
        }
        b.occ = undefined;
        for (const [relKey, rel] of next) {
          const into = cur.get(relKey) ?? new Map<string, Value[]>();
          for (const [tk, t] of rel) {
            into.set(tk, t);
          }
          cur.set(relKey, into);
        }
        b.delta = next;
        const grew = next.size > 0 || b.added;
        b.added = false;
        if (!grew) {
          break;
        }
      }
      crossed ||= b.crossed;
      return { rels: cur, envs: new Set(envs.keys()) };
    };
    let K: Solved = { rels: new Map(), envs: new Set() };
    let U: Solved = { rels: new Map(), envs: new Set() };
    try {
      for (let round = 0; round < 100; round++) {
        const size = envs.size;
        U = lfp("U", K);
        const next = lfp("K", U);
        const same = envs.size === size && sameRelations(next.rels, K.rels);
        K = next;
        if ((same && round > 0) || (!crossed && envs.size === size)) {
          break;
        }
      }
    } finally {
      this.bu = outerBu;
    }
    let split = false;
    for (const p of scc) {
      for (const ek of envs.keys()) {
        const lo = K.rels.get(p + "@" + ek) ?? new Map();
        const hi = U.rels.get(p + "@" + ek) ?? new Map();
        split ||= lo.size !== hi.size;
        this.relFinal.set(p + "@" + ek, { lo, hi });
      }
    }
    this.memo.clear();
    this.split = outerSplit || split;
    return this.relFinal.get(rk) as { lo: Relation; hi: Relation };
  }

  /** A derive's argument tuples in its parameters' kinds; a parameter the body first reads where
   * nothing binds it, as under a negation, ranges over its kind before the body runs. */
  private *bodyTuples(d: DeriveDecl, env: Env, mode: Mode): Generator<Value[]> {
    const seen = new Set<string>();
    let starts: Map<string, Value>[] = [new Map()];
    for (const p of d.params) {
      if (firstUse(d.body, p.name) !== "binds") {
        const domain = this.domain(p.type);
        starts = starts.flatMap((m) => domain.map((v) => new Map([...m, [p.name, v]])));
      }
    }
    for (const vars of starts) {
      for (const sol of this.solve(d.body, { ...env, vars }, mode)) {
        const partial = d.params.map((p) => sol.vars.get(p.name));
        const tuples: Value[][] = partial.every((v) => v !== undefined)
          ? [partial as Value[]]
          : this.completions(d, partial, env, mode);
        for (const t of tuples) {
          const tk = t.map(key).join("\u0001");
          if (seen.has(tk) || !t.every((v, i) => this.inDomain(v, (d.params[i] as { type: string }).type))) {
            continue;
          }
          seen.add(tk);
          yield t;
        }
      }
    }
  }

  /** The tuples a body's solution leaves a parameter of, each unbound one ranging over its kind. */
  private completions(d: DeriveDecl, partial: readonly (Value | undefined)[], env: Env, mode: Mode): Value[][] {
    let tuples: Value[][] = [[]];
    for (const [i, v] of partial.entries()) {
      const domain = v === undefined ? this.domain((d.params[i] as { type: string }).type) : [v];
      tuples = tuples.flatMap((t) => domain.map((x) => [...t, x]));
    }
    return tuples.filter((t) => {
      const vars = new Map(d.params.map((p, i) => [p.name, t[i] as Value]));
      return this.test(d.body, { ...env, vars }, mode);
    });
  }

  /** The tuples of a relation that match the ground arguments, each bound into the free ones. */
  private *matching(
    rel: ReadonlyMap<string, Value[]>,
    groundArgs: readonly (Value | undefined)[],
    free: readonly { i: number; name: string }[],
    env: Env,
  ): Generator<Env> {
    // A ground ask is a lookup, unless a number's second spelling could match another key.
    if (free.length === 0 && !groundArgs.some((g) => typeof g === "string" && /^[-+0-9]/.test(g))) {
      if (rel.has((groundArgs as Value[]).map(key).join("\u0001"))) {
        yield env;
      }
      return;
    }
    for (const t of [...rel.values()]) {
      if (!groundArgs.every((g, i) => g === undefined || equal(g, t[i] as Value))) {
        continue;
      }
      const out = bindFree(
        env,
        free,
        free.map((f) => t[f.i] as Value),
      );
      if (out !== undefined) {
        yield out;
      }
    }
  }

  private readonly domainKeys = new Map<string, ReadonlySet<string>>();

  /** Whether a value is among the things of a kind, which a relation's tuples range over. */
  private inDomain(v: Value, kind: string): boolean {
    let keys = this.domainKeys.get(kind);
    if (keys === undefined) {
      keys = new Set(this.domain(kind).map(key));
      this.domainKeys.set(kind, keys);
    }
    return keys.has(key(v));
  }

  private withoutBottomUp<T>(run: () => T): T {
    const outer = this.bu;
    this.bu = undefined;
    try {
      return run();
    } finally {
      this.bu = outer;
    }
  }

  /** A read of a predicate of the component being solved bottom-up, from the round's tuples. */
  private *readBottomUp(
    b: BottomUp,
    name: string,
    occ: Term,
    groundArgs: readonly (Value | undefined)[],
    free: readonly { i: number; name: string }[],
    env: Env,
    mode: Mode,
    params: readonly { type: string }[],
  ): Generator<Env> {
    const ek = this.envKey(env);
    if (!b.envs.has(ek)) {
      b.envs.set(ek, env);
      b.added = true;
    }
    this.split = true;
    const rk = name + "@" + ek;
    if (mode === b.pass) {
      const rel = (b.occ === occ ? b.delta : b.cur).get(rk);
      if (rel !== undefined) {
        yield* this.matching(rel, groundArgs, free, env);
      }
      return;
    }
    b.crossed = true;
    if (b.other.envs.has(ek)) {
      yield* this.matching(b.other.rels.get(rk) ?? new Map(), groundArgs, free, env);
      return;
    }
    // Unsolved in the other mode: the lower reading is false, the upper true of every tuple.
    if (b.pass === "U") {
      return;
    }
    let tuples: Value[][] = [[]];
    for (const [i, g] of groundArgs.entries()) {
      const domain = g === undefined ? this.domain((params[i] as { type: string }).type) : [g];
      tuples = tuples.flatMap((t) => domain.map((x) => [...t, x]));
    }
    yield* this.matching(new Map(tuples.map((t) => [t.map(key).join("\u0001"), t])), groundArgs, free, env);
  }

  private envKey(env: Env): string {
    return (
      this.ctxKey(env.ctx) +
      "|" +
      [...this.coordsFor(env)].map(([d, v]) => d + "=" + key(v)).join(",") +
      "|" +
      [...env.held].map(([d, v]) => d + "=" + key(v)).join(",")
    );
  }

  /** The truth of a derived atom in a mode. */
  private atom(name: string, args: readonly Value[], env: Env, mode: Mode): boolean {
    const k = name + "(" + args.map(key).join(",") + ")@" + this.envKey(env);
    if (!this.recursive.has(name)) {
      const mk = k + "#" + mode;
      const cached = this.memo.get(mk);
      if (cached !== undefined) {
        this.split ||= cached.split;
        return cached.value;
      }
      this.memo.set(mk, { value: false, split: true });
      const outer = this.split;
      this.split = false;
      const value = this.deriveBody(name, args, env, mode);
      this.memo.set(mk, { value, split: this.split });
      this.split ||= outer;
      return value;
    }
    const final = this.recFinal.get(k);
    if (final !== undefined) {
      this.split ||= final.lo !== final.hi;
      return mode === "K" ? final.lo : final.hi;
    }
    const compute = (m: Mode): boolean => this.deriveBody(name, args, env, m);
    if (this.rec !== undefined) {
      const r = this.rec;
      if (!r.demanded.has(k)) {
        r.demanded.set(k, compute);
      }
      this.split = true;
      if (mode === r.pass) {
        return r.cur.get(k) ?? false;
      }
      return r.other.get(k) ?? r.pass === "K";
    }
    const outer = this.split;
    const value = this.solveRecursive(k, compute, mode);
    const f = this.recFinal.get(k) as { lo: boolean; hi: boolean };
    this.split = outer || f.lo !== f.hi;
    return value;
  }

  private solveRecursive(k: string, compute: (m: Mode) => boolean, mode: Mode): boolean {
    const demanded = new Map<string, (m: Mode) => boolean>([[k, compute]]);
    const lfp = (pass: Mode, other: Map<string, boolean>): Map<string, boolean> => {
      const cur = new Map<string, boolean>();
      const r = { pass, cur, other, demanded };
      this.rec = r;
      for (let round = 0; round < 500; round++) {
        let changed = false;
        const known = demanded.size;
        for (const [dk, f] of [...demanded]) {
          this.memo.clear();
          const value = f(pass);
          if (value !== (cur.get(dk) ?? false)) {
            changed = true;
          }
          cur.set(dk, value);
        }
        changed ||= demanded.size > known;
        if (!changed) {
          break;
        }
      }
      this.rec = undefined;
      return cur;
    };
    let K = new Map<string, boolean>();
    let U = new Map<string, boolean>();
    for (let round = 0; round < 100; round++) {
      const size = demanded.size;
      U = lfp("U", K);
      const next = lfp("K", U);
      const same =
        demanded.size === size && [...demanded.keys()].every((x) => (next.get(x) ?? false) === (K.get(x) ?? false));
      K = next;
      if (same && round > 0) {
        break;
      }
    }
    for (const x of demanded.keys()) {
      this.recFinal.set(x, { lo: K.get(x) ?? false, hi: U.get(x) ?? false });
    }
    this.memo.clear();
    const f = this.recFinal.get(k) as { lo: boolean; hi: boolean };
    return mode === "K" ? f.lo : f.hi;
  }

  private deriveBody(name: string, args: readonly Value[], env: Env, mode: Mode): boolean {
    for (const d of this.program.derives.get(name) ?? []) {
      const vars = new Map<string, Value>();
      for (const [i, p] of d.params.entries()) {
        vars.set(p.name, args[i] as Value);
      }
      const self = d.params[0]?.name === "this" ? args[0] : env.self;
      if (this.test(d.body, { ...env, vars, ...(self === undefined ? {} : { self }) }, mode)) {
        return true;
      }
    }
    return false;
  }

  /** The three-valued value of a closed expression. */
  truth(e: Expr, env: Env): Truth {
    const lo = this.test(e, env, "K");
    if (lo) {
      return "holds";
    }
    const hi = this.test(e, env, "U");
    return hi ? "open" : "fails";
  }

  test(e: Expr, env: Env, mode: Mode): boolean {
    for (const _ of this.solve(e, env, mode)) {
      return true;
    }
    return false;
  }

  private step(): void {
    const bound = this.limits.steps + this.limits.stepsPerStatement * this.program.statements.length;
    if (++this.steps > bound) {
      throw new LimitExceeded("steps", bound);
    }
  }

  /** A row or member kept for one answer, which may hold no more than the facts limit. */
  private hold<T>(into: Map<string, T>, at: string, value: T): void {
    if (into.size >= this.limits.facts && !into.has(at)) {
      throw new LimitExceeded("facts", this.limits.facts);
    }
    into.set(at, value);
  }

  private measure(result: Value | readonly Value[] | undefined): void {
    const values = result === undefined ? [] : Array.isArray(result) ? (result as readonly Value[]) : [result as Value];
    for (const value of values) {
      if (typeof value === "string" && value.length > this.limits.valueLength) {
        throw new LimitExceeded("valueLength", this.limits.valueLength);
      }
    }
  }

  *solve(e: Expr, env: Env, mode: Mode): Generator<Env> {
    this.step();
    switch (e.k) {
      case "const":
        if (e.v) {
          yield env;
        }
        return;
      case "and":
        for (const a of this.solve(e.a, env, mode)) {
          yield* this.solve(e.b, a, mode);
        }
        return;
      case "or":
        yield* this.solve(e.a, env, mode);
        yield* this.solve(e.b, env, mode);
        return;
      case "not":
        if (!this.test(e.e, env, flip(mode))) {
          yield env;
        }
        return;
      case "when":
        yield* this.solve({ k: "or", a: { k: "not", e: e.c }, b: e.t }, env, mode);
        return;
      case "quant":
        yield* this.quant(e, env, mode);
        return;
      case "in": {
        for (const [c, env2] of this.termValues(e.ctx, env, mode)) {
          if (typeof c !== "string" && c.t === "ctx") {
            for (const out of this.solve(e.e, { ...env2, ctx: c }, mode)) {
              yield { ...out, ctx: env.ctx };
            }
          }
        }
        return;
      }
      case "at":
        yield* this.solveAt(e.e, e.coords, 0, env, mode, new Map(env.coords), bounding.get(e), existential.get(e));
        return;
      case "held": {
        for (const [p, env2] of this.termValues(e.point, env, mode)) {
          const held = new Map(env2.held);
          for (const d of this.program.dims.keys()) {
            if (this.isClock(d)) {
              held.set(d, p);
            }
          }
          for (const out of this.solve(e.e, { ...env2, held }, mode)) {
            yield { ...out, held: env.held };
          }
        }
        return;
      }
      case "believes":
      case "knows":
        yield* this.believes(e, env, mode);
        return;
      case "stated":
        for (const out of this.solve(e.e, { ...env, stated: true }, mode)) {
          const { stated: _, ...rest } = out;
          yield rest as Env;
        }
        return;
      case "is": {
        const unknown = [...env.vars].filter(([name, v]) => v === OPEN && reads(e.e, name)).map(([n]) => n);
        if (unknown.length > 0) {
          // An open value is one of the values the statements name, or one they do not.
          const answers = new Set<Truth>();
          for (const v of this.candidates()) {
            answers.add(
              this.truthUnder(
                e.e,
                unknown.reduce((acc, n) => bind(acc, n, v), env),
              ),
            );
          }
          this.split ||= answers.size > 1;
          if (mode === "U" ? answers.has(e.value) : answers.size === 1 && answers.has(e.value)) {
            yield env;
          }
          return;
        }
        const t = this.truthUnder(e.e, env);
        const want = e.value;
        if (t === want) {
          yield env;
        }
        return;
      }
      case "iskind":
        for (const [v, env2] of this.termValues(e.t, env, mode, e.kind)) {
          if (v === OPEN) {
            this.split = true;
            if (mode === "U") {
              yield env2;
            }
            continue;
          }
          if (this.isa(v, e.kind)) {
            yield env2;
          }
        }
        return;
      case "cmp":
        yield* this.cmp(e.op, e.a, e.b, env, mode);
        return;
      case "has":
        yield* this.has(e.a, e.b, env, mode);
        return;
      case "test":
        yield* this.testTerm(e.t, env, mode);
        return;
    }
  }

  private truthUnder(e: Expr, env: Env): Truth {
    const lo = this.test(e, env, "K");
    if (lo) {
      return "holds";
    }
    return this.test(e, env, "U") ? "open" : "fails";
  }

  private isClock(d: string): boolean {
    return [...this.program.contexts.values()].some((c) => c.mind === d);
  }

  private *solveAt(
    e: Expr,
    coords: readonly (readonly [string, Term])[],
    i: number,
    env: Env,
    mode: Mode,
    acc: Map<string, Value>,
    tests?: readonly Expr[],
    projected?: ReadonlySet<string>,
  ): Generator<Env> {
    if (i === coords.length) {
      const inner: Env = { ...env, coords: acc };
      for (const out of this.solve(e, inner, mode)) {
        yield { ...out, coords: env.coords };
      }
      return;
    }
    const [d, t] = coords[i] as readonly [string, Term];
    const free = t.k === "var" && !env.vars.has(t.name) ? t.name : undefined;
    const hinted =
      free === undefined
        ? undefined
        : (this.statedPoints(e, d, env, mode) ??
          this.contestedPoints(e, d, env, mode) ??
          (projected?.has(free) === true ? this.valuePoints(e, d, free, env, mode, tests ?? []) : undefined));
    const values: Iterable<[Value, Env]> =
      hinted === undefined || free === undefined
        ? this.coordValues(d, t, env, mode)
        : this.inRange(hinted, d, free, env, tests ?? [])
            .map((v): [Value, Env] => [v, bind(env, free, v)])
            .filter(([, bound]) => (tests ?? []).every((c) => !ready(c, bound) || this.test(c, bound, mode)));
    for (const [v, env2] of values) {
      const next = new Map(acc);
      next.set(d, v);
      yield* this.solveAt(e, coords, i + 1, env2, mode, next, tests, projected);
    }
  }

  /** The coordinates of `d` a stated read can hold at, in the order `coordinates` lists them:
   * the points its slot's statements name. Undefined where something else could fill the slot. */
  private statedPoints(e: Expr, d: string, env: Env, mode: Mode): Value[] | undefined {
    if (env.stated !== true || e.k !== "test" || e.t.k !== "call" || e.t.f !== "says") {
      return undefined;
    }
    const [ct, st, pt] = e.t.args as [Term, Term, Term];
    const one = (term: Term): Value | null | undefined => {
      if (term.k === "var" && !env.vars.has(term.name)) {
        return null;
      }
      const values = [...this.termValues(term, env, mode)];
      return values.length === 1 ? (values[0] as [Value, Env])[0] : undefined;
    };
    const [c, subject, pred] = [one(ct), one(st), one(pt)];
    if (c === undefined || c === null || typeof c === "string" || c.t !== "ctx" || subject === undefined) {
      return undefined;
    }
    if (pred === undefined || (pred !== null && typeof pred !== "string")) {
      return undefined;
    }
    const k = [this.ctxKey(c), subject === null ? "?" : key(subject), pred ?? "?", d].join("\u0001");
    if (!this.pointsCache.has(k)) {
      this.pointsCache.set(k, this.slotPoints(c, subject, pred, d) ?? null);
    }
    return this.pointsCache.get(k) ?? undefined;
  }

  /** The coordinates of `d` a slot's value can first hold at, where only whether one exists is
   * asked: its statements' points, each a value reaches no earlier than where it is stated. */
  private valuePoints(
    e: Expr,
    d: string,
    free: string,
    env: Env,
    mode: Mode,
    tests: readonly Expr[],
  ): Value[] | undefined {
    if (env.stated === true || e.k !== "cmp" || e.op !== "=") {
      return undefined;
    }
    const path = e.a.k === "path" ? e.a : e.b.k === "path" ? e.b : undefined;
    if (path === undefined || (path.t.k !== "var" && path.t.k !== "name")) {
      return undefined;
    }
    const decl = this.program.preds.get(path.p);
    const open = decl?.assume === "open" && mode === "U";
    if (decl === undefined || decl.params.length !== 1 || (open && decl.covered === undefined)) {
      return undefined;
    }
    const persistence = this.persistence(decl, this.program.dims.get(d));
    // A value carried forward from before a lower bound holds past it with no statement there.
    const lower = tests.some(
      (t) =>
        t.k === "cmp" &&
        ((t.op === "after" && t.a.k === "var" && t.a.name === free) ||
          (t.op === "before" && t.b.k === "var" && t.b.name === free)),
    );
    if (persistence !== "pointwise" && (persistence !== "inertial" || lower)) {
      return undefined;
    }
    let subject: Value | null = null;
    if (path.t.k === "name" || env.vars.has(path.t.name)) {
      const values = [...this.termValues(path.t, env, mode)];
      if (values.length !== 1) {
        return undefined;
      }
      subject = (values[0] as [Value, Env])[0];
      if (subject === OPEN) {
        return undefined;
      }
    }
    const c = env.ctx;
    const k = [this.ctxKey(c), subject === null ? "?" : key(subject), path.p, d, open ? "open" : "value"].join(
      "\u0001",
    );
    if (!this.pointsCache.has(k)) {
      const stated = this.slotPoints(c, subject, path.p, d);
      // Read open, a slot is open also wherever its source was not read through for it.
      const points =
        stated === undefined ? undefined : open ? this.unionPoints(d, stated, this.openPoints(decl, d)) : stated;
      this.pointsCache.set(k, points === undefined ? null : this.withinPoints(d, points));
    }
    return this.pointsCache.get(k) ?? undefined;
  }

  private unionPoints(d: string, a: readonly Value[], b: readonly Value[]): Value[] {
    const place = this.coordinatePlaces(d);
    const out = new Map([...a, ...b].map((v) => [key(v), v]));
    return [...out.entries()].sort(([x], [y]) => (place.get(x) ?? 0) - (place.get(y) ?? 0)).map(([, v]) => v);
  }

  /** The points, each followed by the points declared within it, which a statement there covers. */
  private withinPoints(d: string, points: Value[]): Value[] {
    const within = this.byPred.get("within") ?? [];
    if (within.length === 0) {
      return points;
    }
    const place = this.coordinatePlaces(d);
    const out = new Map(points.map((v) => [key(v), v]));
    for (const s of within) {
      const child = s.args[0] as Value;
      if (out.has(key(s.value)) && place.has(key(child))) {
        out.set(key(child), child);
      }
    }
    return [...out.entries()].sort(([a], [b]) => (place.get(a) ?? 0) - (place.get(b) ?? 0)).map(([, v]) => v);
  }

  private readonly pointsCache = new Map<string, Value[] | null>();

  private readonly pointPlaces = new WeakMap<Value[], { sorted: [Place, number][]; unplaced: number[] }>();

  /** The points a `before` or `after` test against a bound coordinate leaves, found by place, in
   * the order given; the tests still decide each one. */
  private inRange(points: Value[], d: string, free: string, env: Env, tests: readonly Expr[]): Value[] {
    let lo: Place | undefined;
    let hi: Place | undefined;
    for (const t of tests) {
      if (t.k !== "cmp" || (t.op !== "before" && t.op !== "after")) {
        continue;
      }
      const [x, y] = t.op === "after" ? [t.b, t.a] : [t.a, t.b];
      const side = (term: Term): Place | undefined => {
        const v = term.k === "var" ? env.vars.get(term.name) : undefined;
        return v === undefined || this.dimOf(v) !== d ? undefined : this.placeOf(d, v);
      };
      if (x.k === "var" && x.name === free) {
        const at = side(y);
        if (at !== undefined && (hi === undefined || before(at, hi))) {
          hi = at;
        }
      } else if (y.k === "var" && y.name === free) {
        const at = side(x);
        if (at !== undefined && (lo === undefined || before(lo, at))) {
          lo = at;
        }
      }
    }
    if (lo === undefined && hi === undefined) {
      return points;
    }
    let placed = this.pointPlaces.get(points);
    if (placed === undefined) {
      const sorted: [Place, number][] = [];
      const unplaced: number[] = [];
      points.forEach((v, i) => {
        const at = this.placeOf(d, v);
        if (at === undefined) {
          unplaced.push(i);
        } else {
          sorted.push([at, i]);
        }
      });
      sorted.sort(([a], [b]) => (before(a, b) ? -1 : before(b, a) ? 1 : 0));
      placed = { sorted, unplaced };
      this.pointPlaces.set(points, placed);
    }
    const first = (pass: (at: Place) => boolean): number => {
      let [l, h] = [0, (placed as { sorted: [Place, number][] }).sorted.length];
      while (l < h) {
        const mid = (l + h) >> 1;
        if (pass(((placed as { sorted: [Place, number][] }).sorted[mid] as [Place, number])[0])) {
          h = mid;
        } else {
          l = mid + 1;
        }
      }
      return l;
    };
    const from = lo === undefined ? 0 : first((at) => before(lo as Place, at));
    const to = hi === undefined ? placed.sorted.length : first((at) => !before(at, hi as Place));
    const kept = [...placed.sorted.slice(from, Math.max(from, to)).map(([, i]) => i), ...placed.unplaced];
    return kept.sort((a, b) => a - b).map((i) => points[i] as Value);
  }

  private slotPoints(c: Ctx, subject: Value | null, pred: string | null, d: string): Value[] | undefined {
    // An unnamed predicate meets only the holes and family fills of the slots its subject has.
    const about = (args: readonly Value[]): boolean =>
      subject === null || (args[0] !== undefined && equal(args[0], subject));
    const holed =
      pred === null
        ? this.program.holes.some((h) => about(h.args)) ||
          this.program.fills.some((f) => this.program.holeFamilies.has(f.pred) && about(f.args))
        : this.program.holes.some((h) => h.pred === pred) || this.program.holeFamilies.has(pred);
    if (holed) {
      return undefined;
    }
    const contexts = new Map<string, Ctx>();
    const reach = (x: Ctx, depth: number): void => {
      contexts.set(this.ctxKey(x), x);
      if (depth < 20) {
        for (const b of this.bases(x)) {
          reach(b, depth + 1);
        }
      }
    };
    reach(c, 0);
    const points = new Map<string, Value>();
    for (const [k, x] of contexts) {
      if ((this.ctxDecl(x)?.derives.length ?? 0) > 0) {
        return undefined;
      }
      const own = this.ownStated(k);
      let list: readonly Statement[];
      if (pred !== null) {
        list = this.ofPred(own, pred);
      } else if (typeof subject === "string" && !numeric(subject)) {
        const slots = this.slotIndex(own).bySubject.get(subject)?.values() ?? [];
        list = [...slots].flatMap(([p]) => this.ofArgs(own, p + "\u0001" + subject));
      } else {
        list = own;
      }
      for (const s of list) {
        if (s.args.length !== 1 || (subject !== null && !equal(s.args[0] as Value, subject))) {
          continue;
        }
        const cond = s.conds.get(d);
        if (cond?.k !== "point") {
          return undefined;
        }
        points.set(key(cond.v), cond.v);
      }
    }
    const place = this.coordinatePlaces(d);
    return [...points.entries()]
      .filter(([k]) => place.has(k))
      .sort(([a], [b]) => (place.get(a) as number) - (place.get(b) as number))
      .map(([, v]) => v);
  }

  /** The coordinates of `d` a `contested` or `disputed` read can hold at, in the order
   * `coordinates` lists them: those whose live statements give two values. */
  private contestedPoints(e: Expr, d: string, env: Env, mode: Mode): Value[] | undefined {
    if (env.stated === true || e.k !== "test" || e.t.k !== "call") {
      return undefined;
    }
    if (e.t.f !== "contested" && e.t.f !== "disputed") {
      return undefined;
    }
    const [ct, st, pt] = e.t.args as [Term, Term, Term];
    const contexts = [...this.termValues(ct, env, mode)];
    const c = contexts.length === 1 ? (contexts[0] as [Value, Env])[0] : undefined;
    if (c === undefined || typeof c === "string" || c.t !== "ctx" || !this.derivesNothing(c)) {
      return undefined;
    }
    const points = this.coordinates(d);
    const placed = points.map((v) => this.placeOf(d, v));
    const hit = new Set<number>();
    for (const [subject, pred] of this.contestable(c, mode)) {
      const out = this.unify(st, subject, env, mode);
      if (out === undefined || this.unify(pt, pred, out, mode) === undefined) {
        continue;
      }
      if (this.program.holes.some((h) => h.pred === pred) || this.program.holeFamilies.has(pred)) {
        return undefined;
      }
      const decl = this.program.preds.get(pred);
      const seen = this.visible(c, pred, [subject], mode);
      if (seen.every((x) => !x.conds.has(d))) {
        // Nothing places the slot along `d`, so it reads one way at every coordinate.
        const saved = this.reads;
        this.reads = undefined;
        const once = this.slotRead(c, pred, [subject], out, mode);
        this.reads = saved;
        if (once.state === "contested") {
          return undefined;
        }
        continue;
      }
      const tl = this.timelineOf(seen, decl);
      if (tl === undefined || tl.dim !== d) {
        return undefined;
      }
      const ends = new Set<number>();
      const read = new Set<number>();
      for (const at of tl.places) {
        const end = upperBound(tl.places, at);
        if (read.has(end)) {
          continue;
        }
        read.add(end);
        const live = this.timelineLive(tl, seen, decl, end, env);
        if ("live" in live && uniqueValues(live.live.map((x) => x.value)).length > 1) {
          ends.add(end);
        }
      }
      if (ends.size === 0) {
        continue;
      }
      placed.forEach((at, i) => {
        const name = at === undefined ? undefined : tl.spelling.get(at.join("/"));
        const odd = at === undefined || (name !== undefined && name !== key(points[i] as Value));
        if (odd || ends.has(upperBound(tl.places, at))) {
          hit.add(i);
        }
      });
    }
    return [...hit].sort((x, y) => x - y).map((i) => points[i] as Value);
  }

  private readonly placesCache = new Map<string, Map<string, number>>();

  /** Each coordinate of a dimension by its position in `coordinates`. */
  private coordinatePlaces(d: string): Map<string, number> {
    let found = this.placesCache.get(d);
    if (found === undefined) {
      found = new Map(this.coordinates(d).map((v, i) => [key(v), i]));
      this.placesCache.set(d, found);
    }
    return found;
  }

  private *coordValues(d: string, t: Term, env: Env, mode: Mode): Generator<[Value, Env]> {
    if (t.k === "var" && !env.vars.has(t.name)) {
      for (const v of this.coordinates(d)) {
        yield [v, bind(env, t.name, v)];
      }
      return;
    }
    yield* this.termValues(t, env, mode);
  }

  /** Every coordinate of a dimension the statements name. */
  coordinates(d: string): Value[] {
    const decl = this.program.dims.get(d);
    if (decl?.of !== undefined) {
      return this.domain(decl.of);
    }
    const out = new Map<string, Value>();
    for (const s of this.program.statements) {
      const c = s.conds.get(d);
      if (c?.k === "point") {
        out.set(key(c.v), c.v);
      }
    }
    return [...out.values()];
  }

  private *quant(e: Extract<Expr, { k: "quant" }>, env: Env, mode: Mode): Generator<Env> {
    if (e.q === "some") {
      // Bound by its body alone, a `some` has the same solutions in any order of its conjuncts.
      const ordered = e.binders.every((b) => b.set === undefined && b.type === undefined) ? existence(e) : e;
      if (ordered.k === "quant" && ordered.body !== e.body) {
        yield* this.quant(ordered, env, mode);
        return;
      }
      for (const b of this.bindAll(e.binders, 0, env, mode)) {
        const w = e.where;
        const passes = w === undefined ? [b] : this.solve(w, b, mode);
        for (const b2 of passes) {
          for (const out of this.solve(e.body, b2, mode)) {
            yield unbind(
              out,
              e.binders.map((x) => x.v),
              env,
            );
          }
        }
      }
      return;
    }
    if (e.q === "no") {
      const some = existence(e);
      if (!this.test(some, env, flip(mode))) {
        yield env;
      }
      return;
    }
    // for every x in S where w: b  ==  no x in S where w: not b, an untyped x ranging over things
    const body: Expr = { k: "not", e: e.body };
    const binders = e.binders.map((b) => (b.set === undefined && b.type === undefined ? { ...b, type: "thing" } : b));
    const some: Expr = { k: "quant", q: "some", binders, ...(e.where === undefined ? {} : { where: e.where }), body };
    if (!this.test(some, env, flip(mode))) {
      yield env;
    }
  }

  private *bindAll(binders: readonly Binder[], i: number, env: Env, mode: Mode): Generator<Env> {
    if (i === binders.length) {
      yield env;
      return;
    }
    const b = binders[i] as Binder;
    if (b.set === undefined && b.type === undefined) {
      // An untyped binder is bound by the body, as a query's variables are.
      const vars = new Map(env.vars);
      vars.delete(b.v);
      yield* this.bindAll(binders, i + 1, { ...env, vars }, mode);
      return;
    }
    for (const [v, env2] of this.binderValues(b, env, mode)) {
      yield* this.bindAll(binders, i + 1, bind(env2, b.v, v), mode);
    }
  }

  private *binderValues(b: Binder, env: Env, mode: Mode): Generator<[Value, Env]> {
    if (b.set !== undefined) {
      if (b.set.k === "name" && (this.program.kinds.has(b.set.v) || b.set.v === "statement")) {
        if (b.set.v === "statement") {
          for (const s of this.program.statements) {
            yield [{ t: "stmt", id: s.id, text: s.text }, env];
          }
          return;
        }
        for (const v of this.domain(b.set.v)) {
          yield [v, env];
        }
        return;
      }
      for (const [v, env2] of this.termValues(b.set, env, mode)) {
        if (typeof v !== "string" && v.t === "tuple" && b.set.k === "list") {
          for (const item of v.items) {
            yield [item, env2];
          }
          continue;
        }
        yield [v, env2];
      }
      return;
    }
    for (const v of this.domain(b.type as string)) {
      yield [v, env];
    }
  }

  private *believes(e: Extract<Expr, { k: "believes" | "knows" }>, env: Env, mode: Mode): Generator<Env> {
    const holders: [Value, Env][] =
      e.who.k === "var" && !env.vars.has(e.who.name)
        ? this.mindHolders().map((v) => [v, bind(env, (e.who as { name: string }).name, v)])
        : [...this.termValues(e.who, env, mode)];
    for (const [k, env2] of holders) {
      if (k === OPEN) {
        continue;
      }
      const mind = this.mindFor(k, env2.ctx);
      if (mind === undefined) {
        continue;
      }
      const clock = this.clockOf(mind) as string;
      const held = new Map(env2.held);
      if (!held.has(clock)) {
        const at = env2.coords.get(clock);
        if (at !== undefined) {
          held.set(clock, at);
        }
      }
      const inner: Env = { ...env2, ctx: mind, held };
      for (const [believed, env4] of this.outerCoords(e.e, env2, mode)) {
        yield* this.believed(e.k, believed, env, env4, { ...inner, vars: env4.vars }, mode);
      }
    }
  }

  /** An `at` the believed expression names is read where the believer is, not in the mind. */
  private *outerCoords(e: Expr, env: Env, mode: Mode): Generator<[Expr, Env]> {
    if (e.k !== "at") {
      yield [e, env];
      return;
    }
    const go = function* (
      this: Evaluator,
      i: number,
      done: (readonly [string, Term])[],
      env2: Env,
    ): Generator<[Expr, Env]> {
      if (i === e.coords.length) {
        yield [{ k: "at", e: e.e, coords: done }, env2];
        return;
      }
      const [d, t] = e.coords[i] as readonly [string, Term];
      if (t.k === "var" && !env2.vars.has(t.name)) {
        yield* go.call(this, i + 1, [...done, [d, t]], env2);
        return;
      }
      for (const [v, env3] of this.termValues(t, env2, mode)) {
        if (v !== OPEN) {
          yield* go.call(this, i + 1, [...done, [d, lit(v)]], env3);
        }
      }
    };
    yield* go.call(this, 0, [], env);
  }

  private *believed(
    which: "believes" | "knows",
    believed: Expr,
    env: Env,
    env2: Env,
    inner: Env,
    mode: Mode,
  ): Generator<Env> {
    const content = this.statementOf(believed, env2, mode);
    if (which === "believes") {
      const expr: Expr =
        content.kind === "slot" ? { k: "test", t: { k: "call", f: content.p, args: [lit(content.s)] } } : content.expr;
      for (const out of this.solve(expr, inner, mode)) {
        yield { ...out, ctx: env.ctx, held: env.held, coords: env.coords };
      }
      return;
    }
    if (content.kind === "expr") {
      for (const env3 of this.solve(content.expr, env2, mode)) {
        for (const _ of this.solve(content.expr, { ...inner, vars: env3.vars }, mode)) {
          yield { ...env3, ctx: env.ctx, held: env.held };
          break;
        }
      }
      return;
    }
    // Knowing a slot is believing the value that holds there.
    const { s, p } = content;
    const belief = (v: Value): Expr => ({ k: "cmp", op: "=", a: { k: "call", f: p, args: [lit(s)] }, b: lit(v) });
    for (const [v, env3] of this.termValues({ k: "call", f: p, args: [lit(s)] }, env2, mode)) {
      const values = v === OPEN ? this.candidates() : [v];
      this.split ||= v === OPEN;
      if (v === OPEN && mode === "K") {
        continue;
      }
      if (values.some((x) => !this.solve(belief(x), { ...inner, vars: env3.vars }, mode).next().done)) {
        yield { ...env3, ctx: env.ctx, held: env.held };
      }
    }
  }

  /** What a believed expression says: a slot reference without a value, or an expression. */
  private statementOf(
    e: Expr,
    env: Env,
    mode: Mode,
  ): { kind: "slot"; s: Value; p: string } | { kind: "expr"; expr: Expr } {
    if (e.k === "test") {
      const t = e.t;
      if (
        t.k === "path" ||
        (t.k === "call" && this.program.preds.has(t.f) && !this.program.preds.get(t.f)?.flag && t.args.length === 1)
      ) {
        const subject = t.k === "path" ? t.t : (t.args[0] as Term);
        const p = t.k === "path" ? t.p : t.f;
        const pred = this.program.preds.get(p);
        if (pred !== undefined && !pred.flag) {
          for (const [s] of this.termValues(subject, env, mode)) {
            return { kind: "slot", s, p };
          }
        }
      }
      for (const [v] of this.termValues(t, env, mode)) {
        if (typeof v !== "string" && v.t === "ref") {
          return v.v === undefined ? { kind: "slot", s: v.s, p: v.p } : { kind: "expr", expr: refExpr(v) };
        }
        break;
      }
    }
    return { kind: "expr", expr: e };
  }

  private mindHolders(): Value[] {
    const out = new Map<string, Value>();
    for (const c of this.program.contexts.values()) {
      if (c.mind !== undefined && c.params[0] !== undefined) {
        for (const v of this.domain(c.params[0].type)) {
          out.set(key(v), v);
        }
      }
    }
    return [...out.values()];
  }

  /** The mind of a holder in the context asked: the mind kind whose holder takes its kind. */
  mindFor(k: Value, here: Ctx): Ctx | undefined {
    for (const c of this.program.contexts.values()) {
      if (c.mind === undefined || c.params.length < 1) {
        continue;
      }
      const holderType = (c.params[0] as { type: string }).type;
      if (
        this.isa(k, holderType) ||
        (typeof k === "string" && this.program.kinds.get(holderType)?.open && !this.declaredOther(k, holderType))
      ) {
        return { t: "ctx", kind: c.name, args: c.params.length > 1 ? [k, here] : [k] };
      }
    }
    return undefined;
  }

  private *cmp(op: string, a: Term, b: Term, env: Env, mode: Mode): Generator<Env> {
    if (op === "=" && b.k === "call" && b.f === "ref") {
      for (const [va, env2] of this.termValues(a, env, mode)) {
        if (typeof va === "string" || va.t !== "ref") {
          continue;
        }
        const parts: (Value | undefined)[] = [va.s, va.p, va.v];
        let out: Env | undefined = env2;
        for (const [i, t] of b.args.entries()) {
          const part = parts[i];
          if (out === undefined || part === undefined) {
            out = undefined;
            break;
          }
          out = this.unify(t, part, out, mode);
        }
        if (out !== undefined) {
          yield out;
        }
      }
      return;
    }
    if (op === "=" && b.k === "var" && !env.vars.has(b.name)) {
      for (const [va, env2] of this.termValues(a, env, mode)) {
        yield bind(env2, b.name, va);
      }
      return;
    }
    if (op === "=" && a.k === "var" && !env.vars.has(a.name)) {
      for (const [vb, env2] of this.termValues(b, env, mode)) {
        yield bind(env2, a.name, vb);
      }
      return;
    }
    for (const [va, env2] of this.termValues(a, env, mode)) {
      for (const [vb, env3] of this.termValues(b, env2, mode)) {
        if (va === OPEN || vb === OPEN) {
          this.split = true;
          if (mode === "U") {
            // An open slot's value is one value: equated to a known one, it is that one.
            yield op === "=" ? narrowed(env3, a, va, b, vb) : env3;
          }
          continue;
        }
        const r = this.compareOp(op, va, vb, mode);
        if (r) {
          yield env3;
        }
      }
    }
  }

  private compareOp(op: string, a: Value, b: Value, mode: Mode): boolean {
    if ((typeof a !== "string" && a.t === "iv") || (typeof b !== "string" && b.t === "iv")) {
      const lo = intervalCompare(op, a, b, "K");
      const hi = intervalCompare(op, a, b, "U");
      this.split ||= lo !== hi;
      return mode === "K" ? lo : hi;
    }
    switch (op) {
      case "=":
        return equal(a, b);
      case "!=":
        return !equal(a, b);
      case "<":
      case "<=":
      case ">":
      case ">=": {
        const [x, y] = op[0] === ">" ? [b, a] : [a, b];
        const dim = this.dimOf(x) ?? this.dimOf(y);
        if (dim === undefined) {
          const c = compare(x, y);
          return op.length === 2 ? c <= 0 : c < 0;
        }
        return op.length === 2 ? this.le(dim, x, y) : this.lt(dim, x, y);
      }
      case "before":
      case "after":
      case "within": {
        const [x, y] = op === "after" ? [b, a] : [a, b];
        const dim = this.dimOf(x) ?? this.dimOf(y);
        if (op === "within") {
          return (this.byPred.get("within") ?? []).some((s) => equal(s.args[0] as Value, a) && equal(s.value, b));
        }
        if (dim === undefined) {
          return segmentCompare(plain(x), plain(y)) < 0;
        }
        return this.lt(dim, x, y);
      }
      default:
        return false;
    }
  }

  private *has(a: Term, b: Term, env: Env, mode: Mode): Generator<Env> {
    if (b.k === "tuple") {
      for (const [v, env2] of this.termValues(a, env, mode)) {
        if (typeof v === "string" || v.t !== "tuple") {
          continue;
        }
        let out: Env | undefined = env2;
        for (const [i, item] of b.items.entries()) {
          if (out === undefined) {
            break;
          }
          const value = v.items[i];
          if (value === undefined) {
            out = undefined;
            break;
          }
          out = this.unify(item, value, out, mode);
        }
        if (out !== undefined) {
          yield out;
        }
      }
      return;
    }
    yield* this.cmp("=", a, b, env, mode);
  }

  private unify(t: Term, v: Value, env: Env, mode: Mode): Env | undefined {
    if (t.k === "wild") {
      return env;
    }
    if (t.k === "var" && !env.vars.has(t.name)) {
      return bind(env, t.name, v);
    }
    for (const [x, env2] of this.termValues(t, env, mode)) {
      if (equal(x, v)) {
        return env2;
      }
    }
    return undefined;
  }

  private *testTerm(t: Term, env: Env, mode: Mode): Generator<Env> {
    const filler = t.k === "call" ? this.program.fillers.get(t.f) : undefined;
    if (filler !== undefined && t.k === "call") {
      const decl = (this.program.derives.get(t.f) as DeriveDecl[])[0] as DeriveDecl;
      const vars = new Map<string, Value>();
      for (const [i, p] of decl.params.entries()) {
        const v = this.ground(t.args[i] as Term, env);
        if (v === undefined) {
          return;
        }
        vars.set(p.name, v);
      }
      const inner = { ...env, vars };
      const holds = (m: Mode): boolean => this.test(filler.holds, inner, m);
      const fails = (m: Mode): boolean => this.test(filler.fails, inner, m);
      const lo = holds("K") && !fails("U");
      const hi = !(fails("K") && !holds("U"));
      this.split ||= lo !== hi;
      if (mode === "K" ? lo : hi) {
        yield env;
      }
      return;
    }
    // A flag or derived predicate holds, another slot is filled, a reference as its statement does.
    if (t.k === "call" && this.program.derives.has(t.f) && !BUILTIN.has(t.f)) {
      yield* this.callDerived(t, env, mode);
      return;
    }
    if (t.k === "call" && t.f === "says") {
      yield* this.says(t.args, env, mode);
      return;
    }
    if (t.k === "call" && t.f === "pinned" && t.args.length === 1) {
      const name = t.args[0] as Term;
      const pin = this.pinValues.get(name.k === "name" || name.k === "lit" ? name.v : "");
      const value = pin === undefined ? "open" : pin.stale && this.staleAs === "open" ? "open" : pin.value;
      this.split ||= value === "open";
      if (mode === "K" ? value === "holds" : value !== "fails") {
        yield env;
      }
      return;
    }
    if (t.k === "call" && t.f === "unordered" && t.args.length === 2) {
      yield* this.unordered(t.args as readonly [Term, Term], env, mode);
      return;
    }
    if (t.k === "call" && t.f === "misdated" && t.args.length === 2) {
      for (const d of this.program.dims.keys()) {
        for (const [a, b] of this.orderOf(d).misdated) {
          const one = this.unify(t.args[0] as Term, a, env, mode);
          const two = one === undefined ? undefined : this.unify(t.args[1] as Term, b, one, mode);
          if (two === undefined) {
            continue;
          }
          if (this.citing) {
            for (const s of this.byPred.get("on") ?? []) {
              const at = plain(s.args[0] as Value);
              if (at === a || at === b) {
                this.cite(s);
              }
            }
          }
          yield two;
        }
      }
      return;
    }
    if (t.k === "call" && t.f === "joined" && t.args.length === 2) {
      yield* this.joined(t.args as readonly [Term, Term], env, mode);
      return;
    }
    if (t.k === "call" && t.f === "meets" && t.args.length === 2) {
      yield* this.meets(t.args as readonly [Term, Term], env, mode);
      return;
    }
    if (t.k === "call" && t.f === "next-stated" && t.args.length === 5) {
      yield* this.nextStated(t.args as readonly [Term, Term, Term, Term, Term], env, mode);
      return;
    }
    if (t.k === "call" && (t.f === "contested" || t.f === "disputed") && t.args.length === 3) {
      yield* this.contested(t.args as readonly [Term, Term, Term], t.f === "disputed", env, mode);
      return;
    }
    if (t.k === "call" && t.f === "overruled" && t.args.length === 1) {
      for (const st of this.overruledStatements()) {
        const v: Value = { t: "stmt", id: st.id, text: st.text };
        const bound = this.unify(t.args[0] as Term, v, env, mode);
        if (bound !== undefined) {
          yield bound;
        }
      }
      return;
    }
    const decl =
      t.k === "call" ? this.program.preds.get(t.f) : t.k === "path" ? this.program.preds.get(t.p) : undefined;
    for (const [v, env2] of this.termValues(t, env, mode)) {
      if (v === OPEN) {
        this.split = true;
        if (mode === "U") {
          yield env2;
        }
        continue;
      }
      if (typeof v !== "string" && v.t === "ref") {
        if (this.test(refExpr(v), env2, mode)) {
          yield env2;
        }
        continue;
      }
      if (decl !== undefined && !decl.flag && decl.valueType !== "bool") {
        yield env2;
        continue;
      }
      if (v === "true") {
        yield env2;
      }
    }
  }

  private *callDerived(t: Extract<Term, { k: "call" }>, env: Env, mode: Mode, occ: Term = t): Generator<Env> {
    const decls = this.program.derives.get(t.f) as DeriveDecl[];
    const params = (decls[0] as DeriveDecl).params;
    const groundArgs: (Value | undefined)[] = [];
    const free: { i: number; name: string }[] = [];
    let env2 = env;
    for (const [i, a] of t.args.entries()) {
      if (a.k === "var" && !env.vars.has(a.name)) {
        free.push({ i, name: a.name });
        groundArgs.push(undefined);
        continue;
      }
      if (a.k === "wild") {
        free.push({ i, name: "_" + i });
        groundArgs.push(undefined);
        continue;
      }
      let got: Value | undefined;
      for (const [v, e2] of this.termValues(a, env2, mode)) {
        got = v;
        env2 = e2;
        break;
      }
      if (got === undefined) {
        return;
      }
      groundArgs.push(got);
    }
    if (this.rec === undefined && this.recursive.has(t.f)) {
      const b = this.bu;
      if (b?.scc.has(t.f)) {
        yield* this.readBottomUp(b, t.f, occ, groundArgs, free, env2, mode, params);
        return;
      }
      const solved = this.relFinal.get(t.f + "@" + this.envKey(env2));
      // A reason is read ground, by demand, so it cites the statements one answer rests on.
      const whole =
        (free.length > 0 || this.reads === undefined) &&
        groundArgs.every((g, i) => g === undefined || this.inDomain(g, (params[i] as { type: string }).type));
      if (solved !== undefined || (whole && this.bottomUpOk(t.f))) {
        const r = solved ?? this.withoutBottomUp(() => this.relation(t.f, env2));
        this.split ||= r.lo.size !== r.hi.size;
        yield* this.matching(mode === "K" ? r.lo : r.hi, groundArgs, free, env2);
        return;
      }
    }
    if (free.length === 0) {
      if (this.atom(t.f, groundArgs as Value[], env2, mode)) {
        yield env2;
      }
      return;
    }
    if (!this.recursive.has(t.f)) {
      const seen = new Set<string>();
      for (const d of decls) {
        // A derive's body sees its parameters alone, so a caller's variable never binds its own.
        const vars = new Map<string, Value>();
        for (const [i, p] of d.params.entries()) {
          const g = groundArgs[i];
          if (g !== undefined) {
            vars.set(p.name, g);
          }
        }
        for (const sol of this.solve(d.body, { ...env2, vars }, mode)) {
          const values = free.map((f) => sol.vars.get((d.params[f.i] as { name: string }).name));
          if (values.some((v) => v === undefined)) {
            continue;
          }
          const k = values.map((v) => key(v as Value)).join("|");
          if (seen.has(k)) {
            continue;
          }
          seen.add(k);
          const out = bindFree(env2, free, values as Value[]);
          if (out !== undefined) {
            yield out;
          }
        }
      }
      return;
    }
    // A recursive predicate is asked ground, over its parameters' kinds.
    const choose = function* (this: Evaluator, j: number, acc: (Value | undefined)[]): Generator<Value[]> {
      if (j === free.length) {
        yield acc as Value[];
        return;
      }
      const f = free[j] as { i: number };
      for (const v of this.domain((params[f.i] as { type: string }).type)) {
        const next = [...acc];
        next[f.i] = v;
        yield* choose.call(this, j + 1, next);
      }
    };
    for (const args of choose.call(this, 0, groundArgs)) {
      const out = bindFree(
        env2,
        free,
        free.map((f) => args[f.i] as Value),
      );
      if (out !== undefined && this.atom(t.f, args, env2, mode)) {
        yield out;
      }
    }
  }

  /** `says(c, s, p, v)`: in context c, slot p(s) has value v at the coordinates asked. */
  private *says(args: readonly Term[], env: Env, mode: Mode): Generator<Env> {
    const [ct, st, pt, vt] = args as [Term, Term, Term, Term];
    for (const [c, env1] of this.termValues(ct, env, mode)) {
      if (typeof c === "string" || c.t !== "ctx") {
        continue;
      }
      const preds: [Value, Env][] =
        pt.k === "var" && !env1.vars.has(pt.name) ? [] : [...this.termValues(pt, env1, mode)];
      const subjects: [Value, Env][] =
        st.k === "var" && !env1.vars.has(st.name) ? [] : [...this.termValues(st, env1, mode)];
      const slots = this.slotsOf(c, preds.length === 0 ? undefined : (preds[0]?.[0] as string), subjects[0]?.[0], mode);
      for (const [p, s] of slots) {
        let env2 = env1;
        if (pt.k === "var" && !env1.vars.has(pt.name)) {
          env2 = bind(env2, pt.name, p);
        } else if (preds.length > 0 && !equal(preds[0]?.[0] as Value, p)) {
          continue;
        }
        if (st.k === "var" && !env1.vars.has(st.name)) {
          env2 = bind(env2, st.name, s);
        } else if (subjects.length > 0 && !equal(subjects[0]?.[0] as Value, s)) {
          continue;
        }
        const slot = this.slot(c, p, [s], env2, mode);
        yield* this.slotMatches(slot, vt, env2, mode);
      }
    }
  }

  private *slotMatches(slot: Slot, vt: Term, env: Env, mode: Mode): Generator<Env> {
    if (slot.state === "contested" || slot.state === "hole" || slot.state === "open") {
      this.split = true;
      if (mode === "K") {
        return;
      }
      if (vt.k === "var" && !env.vars.has(vt.name)) {
        for (const v of slot.values) {
          yield bind(env, vt.name, v);
        }
        return;
      }
      yield env;
      return;
    }
    for (const v of slot.values) {
      const out = this.unify(vt, v, env, mode);
      if (out !== undefined) {
        yield out;
      }
    }
  }

  private readonly slotIndexes = new WeakMap<Statement[], SlotIndex>();

  /** One list's one-argument slots in the order the list first names them, and by predicate. */
  private slotIndex(list: Statement[]): SlotIndex {
    let index = this.slotIndexes.get(list);
    if (index === undefined) {
      index = { all: new Map(), byPred: new Map(), bySubject: new Map() };
      for (const s of list) {
        if (s.args.length !== 1) {
          continue;
        }
        const subject = key(s.args[0] as Value);
        const k = s.pred + "|" + subject;
        if (index.all.has(k)) {
          continue;
        }
        const slot: [string, Value] = [s.pred, s.args[0] as Value];
        index.all.set(k, slot);
        const of = index.byPred.get(s.pred) ?? new Map<string, [string, Value]>();
        of.set(k, slot);
        index.byPred.set(s.pred, of);
        const about = index.bySubject.get(subject) ?? new Map<string, [string, Value]>();
        about.set(k, slot);
        index.bySubject.set(subject, about);
      }
      this.slotIndexes.set(list, index);
    }
    return index;
  }

  /** The slots (predicate, subject) a context holds statements in. */
  private slotsOf(c: Ctx, pred: string | undefined, subject: Value | undefined, mode: Mode): [string, Value][] {
    const out = new Map<string, [string, Value]>();
    // A number has a second spelling, so only another subject is looked up by its key.
    const asked = subject === undefined || (typeof subject === "string" && numeric(subject)) ? undefined : key(subject);
    const slots = (index: SlotIndex): Iterable<[string, [string, Value]]> => {
      if (asked === undefined) {
        const all = (pred === undefined ? index.all : index.byPred.get(pred)) ?? [];
        return subject === undefined ? all : [...all].filter(([, slot]) => equal(slot[1], subject));
      }
      if (pred === undefined) {
        return index.bySubject.get(asked) ?? [];
      }
      const slot = index.all.get(pred + "|" + asked);
      return slot === undefined ? [] : [[pred + "|" + asked, slot]];
    };
    const visit = (ctx: Ctx, depth: number): void => {
      const decl = this.ctxDecl(ctx);
      const lists = [this.ownStated(this.ctxKey(ctx))];
      if (decl !== undefined && decl.derives.length > 0) {
        lists.push(this.derivedOf(ctx, mode));
      }
      for (const list of lists) {
        for (const [k, slot] of slots(this.slotIndex(list))) {
          out.set(k, slot);
        }
      }
      if (depth < 20) {
        for (const b of this.bases(ctx)) {
          visit(b, depth + 1);
        }
      }
    };
    visit(c, 0);
    if (pred !== undefined && subject !== undefined && out.size === 0) {
      out.set(pred + "|" + key(subject), [pred, subject]);
    }
    for (const h of this.program.holes) {
      if (this.ctxKey(h.ctx) === this.ctxKey(c) && h.args.length === 1 && (pred === undefined || h.pred === pred)) {
        if (subject === undefined || equal(h.args[0] as Value, subject)) {
          out.set(h.pred + "|" + key(h.args[0] as Value), [h.pred, h.args[0] as Value]);
        }
      }
    }
    return [...out.values()];
  }

  ground(t: Term, env: Env): Value | undefined {
    for (const [v] of this.termValues(t, env, "U")) {
      return v;
    }
    return undefined;
  }

  *termValues(t: Term, env: Env, mode: Mode, kindHint?: string): Generator<[Value, Env]> {
    switch (t.k) {
      case "var": {
        const v = env.vars.get(t.name);
        if (v !== undefined) {
          yield [v, env];
          return;
        }
        for (const x of this.domain(env.types?.get(t.name) ?? kindHint ?? "thing")) {
          yield [x, bind(env, t.name, x)];
        }
        return;
      }
      case "name": {
        const v = this.program.sames.get(t.v) ?? t.v;
        yield [v, env];
        return;
      }
      case "lit":
      case "val":
        yield [t.v, env];
        return;
      case "this":
        if (env.self !== undefined) {
          yield [env.self, env];
        }
        return;
      case "here":
        yield [env.ctx, env];
        return;
      case "wild":
        return;
      case "join": {
        const names: string[] = [];
        for (const m of t.members) {
          const v = this.ground(m, env);
          if (v === undefined) {
            return;
          }
          names.push(plain(v));
        }
        yield [names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join("+"), env];
        return;
      }
      case "list": {
        const items: Value[] = [];
        for (const item of t.items) {
          const v = this.ground(item, env);
          if (v === undefined) {
            return;
          }
          items.push(v);
        }
        yield [{ t: "tuple", items }, env];
        return;
      }
      case "tuple": {
        const items: Value[] = [];
        for (const item of t.items) {
          const v = this.ground(item, env);
          if (v === undefined) {
            return;
          }
          items.push(v);
        }
        yield [{ t: "tuple", items }, env];
        return;
      }
      case "setterm": {
        yield [{ t: "tuple", items: this.setMembers(t, env, mode) }, env];
        return;
      }
      case "agg": {
        const lo = this.setMembers(t.set, env, "K");
        const hi = this.setMembers(t.set, env, "U");
        const value = (items: readonly Value[]): Value => {
          switch (t.op) {
            case "count":
              return String(items.length);
            case "sum":
              return items.reduce<string>((a, b) => addDecimal(a, plain(b)), "0");
            case "min":
              return [...items].sort(compare)[0] ?? "";
            case "max":
              return [...items].sort(compare).at(-1) ?? "";
          }
        };
        const [a, b] = [value(lo), value(hi)];
        if (equal(a, b)) {
          yield [a, env];
          return;
        }
        this.split = true;
        if (mode === "U") {
          yield [OPEN, env];
        }
        return;
      }
      case "path":
        yield* this.callValues(t.p, [t.t], env, mode, t);
        return;
      case "call":
        yield* this.callValues(t.f, t.args, env, mode, t);
        return;
    }
  }

  private setMembers(s: SetTerm, env: Env, mode: Mode): Value[] {
    const out = new Map<string, Value>();
    for (const b of this.bindAll(s.binders, 0, env, mode)) {
      const passes = s.where === undefined ? [b] : this.solve(s.where, b, mode);
      for (const b2 of passes) {
        this.step();
        for (const [v] of this.termValues(s.t, b2, mode)) {
          this.hold(out, key(v), v);
        }
      }
    }
    return [...out.values()];
  }

  private *callValues(f: string, args: readonly Term[], env: Env, mode: Mode, occ?: Term): Generator<[Value, Env]> {
    // A statement reference's parts.
    if (REF_PARTS.has(f) && args.length === 1) {
      let isRef = false;
      for (const [v, env2] of this.termValues(args[0] as Term, env, mode)) {
        if (typeof v !== "string" && v.t === "ref") {
          isRef = true;
          const part = f === "subject" ? v.s : f === "predicate" ? v.p : f === "value" ? v.v : v.k;
          if (part !== undefined) {
            yield [part, env2];
          }
        }
        break;
      }
      if (isRef) {
        return;
      }
    }
    if (SPAN_PARTS.has(f) && args.length === 1) {
      let isSpan = false;
      for (const [v, env2] of this.termValues(args[0] as Term, env, mode)) {
        if (typeof v !== "string" && v.t === "span") {
          isSpan = true;
          yield [spanPart(v, f), env2];
        }
      }
      if (isSpan) {
        return;
      }
    }
    switch (f) {
      case "ref": {
        const vals = args.map((a) => (a.k === "wild" ? undefined : this.ground(a, env)));
        const [s, p, v, k] = vals;
        if (s === undefined || p === undefined) {
          return;
        }
        if (args.length > 2 && v === undefined) {
          // A reference whose value is unbound ranges over the slot's values.
          const vt = args[2] as Term;
          if (vt.k === "var") {
            yield [{ t: "ref", s, p: plain(p) }, env];
          }
          return;
        }
        yield [{ t: "ref", s, p: plain(p), ...(v === undefined ? {} : { v }), ...(k === undefined ? {} : { k }) }, env];
        return;
      }
      case "cardinality":
      case "persistence":
      case "change":
      case "value-type":
      case "means": {
        const p = this.ground(args[0] as Term, env);
        const decl = p === undefined ? undefined : this.program.preds.get(plain(p));
        if (decl === undefined) {
          return;
        }
        const value =
          f === "cardinality"
            ? decl.card
            : f === "change"
              ? decl.change
              : f === "value-type"
                ? decl.valueType
                : f === "means"
                  ? (decl.means ?? "")
                  : (decl.persistence ??
                    this.program.dims.get(plain(this.ground(args[1] as Term, env) ?? ""))?.persistence ??
                    "");
        yield [value, env];
        return;
      }
      case "span": {
        const a = this.ground(args[0] as Term, env);
        const b = this.ground(args[1] as Term, env);
        if (a === undefined || b === undefined) {
          return;
        }
        yield [this.span(a, b), env];
        return;
      }
      case "bases": {
        const c = this.ground(args[0] as Term, env);
        if (c !== undefined && typeof c !== "string" && c.t === "ctx") {
          for (const b of this.bases(c)) {
            yield [b, env];
          }
        }
        return;
      }
      case "context-of": {
        const s = this.ground(args[0] as Term, env);
        if (s !== undefined && typeof s !== "string" && s.t === "stmt") {
          const st = this.program.statements.find((x) => x.id === s.id);
          if (st !== undefined) {
            yield [st.ctx, env];
          }
        }
        return;
      }
      case "overruled":
        return;
      default:
        break;
    }
    const contextDecl = this.program.contexts.get(f);
    if (contextDecl !== undefined && !this.program.preds.has(f)) {
      yield* this.product(args, env, mode, (vals, env2) => [[{ t: "ctx", kind: f, args: vals }, env2]]);
      return;
    }
    const fn = this.program.fns.get(f);
    const impl = this.functions.get(f) ?? (fn === undefined ? undefined : this.functions.get(fn.by));
    if (impl !== undefined) {
      const sets = fn?.params.map((p) => p.many) ?? [];
      yield* this.product(
        args,
        env,
        mode,
        (vals, env2) => {
          if (vals.some((v) => v === OPEN)) {
            this.split = true;
            return mode === "U" ? [[OPEN, env2]] : [];
          }
          this.step();
          const r = impl(vals, this);
          this.measure(r);
          if (r === undefined) {
            this.split = true;
            return mode === "U" ? [[OPEN, env2]] : [];
          }
          if (Array.isArray(r)) {
            return (r as Value[]).map((v) => [v, env2] as [Value, Env]);
          }
          return [[r as Value, env2]];
        },
        sets,
      );
      return;
    }
    if (this.program.queries.has(f)) {
      yield* this.product(args, env, mode, (vals, env2) =>
        this.queryRows(this.program.queries.get(f) as QueryDecl, vals, env2, mode).map((row) => [
          row.length === 1 ? (row[0] as Value) : { t: "tuple", items: row },
          env2,
        ]),
      );
      return;
    }
    if (this.program.derives.has(f) && !this.program.preds.has(f)) {
      const call: Term = { k: "call", f, args };
      for (const env2 of this.callDerived(call, env, mode, occ ?? call)) {
        yield ["true", env2];
      }
      return;
    }
    // A stated predicate: the values of its slot, binding unbound arguments from statements.
    const pred = this.program.preds.get(f);
    const unbound = args.some((a) => (a.k === "var" && !env.vars.has(a.name)) || a.k === "wild");
    if (unbound) {
      yield* this.enumerateSlots(f, args, env, mode);
      return;
    }
    yield* this.product(args, env, mode, (vals, env2) => {
      if (vals.some((v) => v === OPEN)) {
        this.split = true;
        return mode === "U" ? [[OPEN, env2]] : [];
      }
      const slot = this.slot(env2.ctx, f, vals, env2, mode);
      if (slot.state === "ok") {
        return slot.values.map((v) => [v, env2] as [Value, Env]);
      }
      if (slot.state === "empty") {
        if (pred === undefined && this.program.derives.has(f)) {
          return [];
        }
        return [];
      }
      this.split = true;
      if (mode === "K") {
        return slot.state === "contested" && pred?.card === "many" ? [] : [];
      }
      return slot.values.length > 0
        ? slot.values.map((v) => [v, env2] as [Value, Env]).concat([[OPEN, env2]])
        : [[OPEN, env2]];
    });
  }

  private readonly pointIndex = new WeakMap<
    readonly Statement[],
    Map<string, { readonly at: Map<string, Statement[]>; readonly loose: readonly Statement[] }>
  >();

  /** The statements of a list a stated read at these coordinates can find, in the list's order:
   * those placed there, or placed nowhere along a dimension the coordinates name. */
  private placedAmong(list: readonly Statement[], coords: ReadonlyMap<string, Value>): readonly Statement[] {
    let byDim = this.pointIndex.get(list);
    if (byDim === undefined) {
      byDim = new Map();
      const dims = new Set(list.flatMap((s) => [...s.conds].filter(([d, c]) => c.k === "point" && d !== "face")));
      for (const d of new Set([...dims].map(([d]) => d))) {
        const at = new Map<string, Statement[]>();
        const loose: Statement[] = [];
        for (const s of list) {
          const cond = s.conds.get(d);
          if (cond?.k === "point") {
            const k = key(cond.v);
            at.set(k, [...(at.get(k) ?? []), s]);
          } else {
            loose.push(s);
          }
        }
        byDim.set(d, { at, loose });
      }
      this.pointIndex.set(list, byDim);
    }
    for (const [d, x] of coords) {
      const found = byDim.get(d);
      if (found !== undefined) {
        const here = [...(found.at.get(key(x)) ?? []), ...found.loose].filter((s) => this.placedAt(s, coords));
        return here.sort((p, q) => p.id - q.id);
      }
    }
    return list;
  }

  private *enumerateSlots(f: string, args: readonly Term[], env: Env, mode: Mode): Generator<[Value, Env]> {
    const known: (Value | undefined)[] = args.map((a) =>
      (a.k === "var" && !env.vars.has(a.name)) || a.k === "wild" ? undefined : this.ground(a, env),
    );
    const seen = new Set<string>();
    const statements: { args: readonly Value[] }[] = [];
    const contexts = new Set<string>();
    const coords = env.stated === true ? this.coordsFor(env) : undefined;
    const collect = (c: Ctx, depth: number): void => {
      // A stated read finds no derived statement, so it looks among what is stated, by place.
      const own =
        coords === undefined
          ? this.ownMatching(c, f, known, mode)
          : this.placedAmong(this.ofPred(this.ownStated(this.ctxKey(c)), f), coords).filter((s) =>
              argsMatch(s.args, known),
            );
      for (const s of own) {
        statements.push(s);
      }
      contexts.add(this.ctxKey(c));
      if (depth < 20) {
        for (const b of this.bases(c)) {
          collect(b, depth + 1);
        }
      }
    };
    collect(env.ctx, 0);
    // A hole names its slot as a statement does, so a slot only a hole or its fill holds is found.
    statements.push(...this.program.holes.filter((h) => h.pred === f && contexts.has(this.ctxKey(h.ctx))));
    for (const s of statements) {
      if (!argsMatch(s.args, known)) {
        continue;
      }
      const k = s.args.map(key).join("|");
      if (seen.has(k)) {
        continue;
      }
      seen.add(k);
      const env2 = bindArgs(env, args, known, s.args);
      if (env2 === undefined) {
        continue;
      }
      const slot = this.slot(env.ctx, f, s.args, env2, mode);
      if (slot.state === "ok") {
        for (const v of slot.values) {
          yield [v, env2];
        }
      } else if (slot.state !== "empty") {
        this.split = true;
        if (mode === "K") {
          continue;
        }
        for (const v of slot.values) {
          yield [v, env2];
        }
        yield [OPEN, env2];
      }
    }
    const decl = this.program.preds.get(f);
    if (decl?.assume !== "open") {
      return;
    }
    this.split = true;
    if (mode !== "U") {
      return;
    }
    // Assumed open, a slot no statement names is open for every thing of its kinds.
    let tuples: Value[][] = [[]];
    for (const [i, k] of known.entries()) {
      const type = (decl.params[i] as { type: string } | undefined)?.type ?? "thing";
      tuples = tuples.flatMap((t) => (k !== undefined ? [[...t, k]] : this.domain(type).map((v) => [...t, v])));
    }
    for (const tuple of tuples) {
      if (seen.has(tuple.map(key).join("|"))) {
        continue;
      }
      const env2 = bindArgs(env, args, known, tuple);
      if (env2 === undefined) {
        continue;
      }
      const slot = this.slot(env.ctx, f, tuple, env2, mode);
      if (slot.state !== "ok" && slot.state !== "empty") {
        yield [OPEN, env2];
      }
    }
  }

  private *product(
    args: readonly Term[],
    env: Env,
    mode: Mode,
    f: (vals: Value[], env: Env) => [Value, Env][],
    sets: readonly boolean[] = [],
    i = 0,
    acc: Value[] = [],
  ): Generator<[Value, Env]> {
    if (i === args.length) {
      yield* f(acc, env);
      return;
    }
    const t = args[i] as Term;
    if (sets[i] === true && t.k !== "list" && t.k !== "setterm") {
      yield* this.product(args, env, mode, f, sets, i + 1, [...acc, this.gathered(t, env, mode)]);
      return;
    }
    for (const [v, env2] of this.termValues(t, env, mode)) {
      yield* this.product(args, env2, mode, f, sets, i + 1, [...acc, v]);
    }
  }

  /** A `many` argument's values as one set, sorted by canonical text, open if any member is. */
  private gathered(t: Term, env: Env, mode: Mode): Value {
    const seen = new Map<string, Value>();
    for (const [v] of this.termValues(t, env, mode)) {
      if (v === OPEN) {
        return OPEN;
      }
      seen.set(key(v), v);
    }
    const items = [...seen.values()].sort(byText);
    return { t: "tuple", items };
  }

  /** The interval of durations from a to b that the coordinates' statements allow. */
  span(a: Value, b: Value): Interval {
    return this.spanOf(plain(a), plain(b));
  }

  spanOf: (a: string, b: string) => Interval = () => ({ t: "iv", lo: 0, hi: Number.POSITIVE_INFINITY });

  /** The result rows of a query: each that holds, and apart from them each that is open. */
  rows(q: QueryDecl, args: readonly Value[], ctx: Ctx): { holds: Value[][]; open: Value[][] } {
    const env: Env = {
      vars: new Map(q.params.map((p, i) => [p.name, args[i] as Value])),
      ctx,
      coords: new Map(),
      held: new Map(),
    };
    const outer = this.split;
    this.split = false;
    const upper = this.collectRows(q, env, "U");
    const holds = this.split ? this.collectRows(q, env, "K") : upper;
    this.split = outer;
    const lowKeys = new Set(holds.map((r) => r.map(key).join("|")));
    const open = upper.filter((r) => !lowKeys.has(r.map(key).join("|")) && !r.includes(OPEN));
    return { holds, open };
  }

  private queryRows(q: QueryDecl, args: readonly Value[], env: Env, mode: Mode): Value[][] {
    const inner: Env = {
      vars: new Map(q.params.map((p, i) => [p.name, args[i] as Value])),
      ctx: env.ctx,
      coords: env.coords,
      held: env.held,
    };
    return this.collectRows(q, inner, mode);
  }

  resultColumns(q: QueryDecl): string[] {
    if (q.result === "*") {
      return questionVarsOf(q.where).filter((v) => !q.params.some((p) => p.name === v));
    }
    return q.result.map((r) => r.name);
  }

  private collectRows(q: QueryDecl, env: Env, mode: Mode): Value[][] {
    const cols = this.resultColumns(q);
    const typeOf = (c: string): string =>
      q.result === "*" ? "thing" : (q.result.find((r) => r.name === c)?.type ?? "thing");
    const typed: Env = { ...env, types: new Map(cols.map((c) => [c, typeOf(c)])) };
    const out = new Map<string, Value[]>();
    for (const sol of this.solve(q.where, typed, mode)) {
      this.step();
      const missing = cols.filter((c) => !sol.vars.has(c));
      // A column the body leaves unbound ranges over its kind.
      const fill = (j: number, e: Env): void => {
        if (j === missing.length) {
          if (missing.length === 0 || this.test(q.where, e, mode)) {
            const r = cols.map((c) => e.vars.get(c) as Value);
            this.hold(out, r.map(key).join("|"), r);
          }
          return;
        }
        for (const v of this.domain(typeOf(missing[j] as string))) {
          fill(j + 1, bind(e, missing[j] as string, v));
        }
      };
      fill(0, sol);
    }
    return [...out.values()];
  }

  /** A `says` template rendered over a row. */
  render(
    template: string,
    vars: ReadonlyMap<string, Value>,
    ctx: Ctx,
    parse: (text: string, vars: string[]) => Term,
  ): string {
    return template.replace(/\{([^{}]+)\}/g, (whole, inner: string) => {
      const wrapped = /^(value-of|reason-of)\((.*)\)$/s.exec(inner.trim());
      if (wrapped?.[1] === "reason-of") {
        const bound = (name: string): Value | undefined => vars.get(name);
        return (wrapped[2] as string).replace(/\?([A-Za-z][\w-]*)/g, (v, name: string) => {
          const value = bound(name);
          return value === undefined ? v : renderValue(value);
        });
      }
      try {
        const t = parse((wrapped?.[2] ?? inner).trim(), [...vars.keys()]);
        const env: Env = { vars, ctx, coords: new Map(), held: new Map() };
        const v = this.ground(t, env);
        return v === undefined || v === OPEN ? "" : renderValue(v);
      } catch {
        return whole;
      }
    });
  }
}

export const WORKSPACE: Ctx = { t: "ctx", kind: "workspace", args: ["w"] };

const BUILTIN = new Set(["says", "ref"]);
const REF_PARTS = new Set(["subject", "predicate", "value", "believer"]);
const SPAN_PARTS = new Set(["file", "line", "from", "end-line", "to", "text"]);

function spanPart(s: Span, part: string): Value {
  switch (part) {
    case "file":
      return s.file;
    case "text":
      return s.text;
    case "line":
      return String(s.line);
    case "from":
      return String(s.from);
    case "end-line":
      return String(s.endLine);
    default:
      return String(s.to);
  }
}

function renderValue(v: Value): string {
  if (typeof v === "string") {
    return v;
  }
  if (v.t === "iv") {
    return v.lo === v.hi ? showDur(v.lo) : showDur(v.lo) + ".." + showDur(v.hi);
  }
  if (v.t === "ref") {
    return renderValue(v.s) + "." + v.p + (v.v === undefined ? "" : " = " + renderValue(v.v));
  }
  return show(v);
}

function showDur(n: number): string {
  if (!Number.isFinite(n)) {
    return "unbounded";
  }
  const d = Math.floor(n / 1440);
  const h = Math.floor((n % 1440) / 60);
  const m = n % 60;
  return (d > 0 ? d + "d" : "") + (h > 0 ? h + "h" : "") + (m > 0 ? m + "min" : "") || "0h";
}

function intervalCompare(op: string, a: Value, b: Value, mode: Mode): boolean {
  const iv = (v: Value): [number, number] =>
    typeof v !== "string" && v.t === "iv"
      ? [v.lo, v.hi]
      : DURATION.test(plain(v))
        ? [minutes(plain(v)), minutes(plain(v))]
        : [Number.NaN, Number.NaN];
  const [[alo, ahi], [blo, bhi]] = [iv(a), iv(b)];
  const all = (f: (x: number, y: number) => boolean): boolean | undefined => {
    const corners = [f(alo, bhi), f(ahi, blo), f(alo, blo), f(ahi, bhi)];
    if (corners.every(Boolean)) {
      return true;
    }
    if (corners.every((c) => !c)) {
      return false;
    }
    return undefined;
  };
  let r: boolean | undefined;
  switch (op) {
    case "<":
      r = ahi < blo ? true : alo >= bhi ? false : undefined;
      break;
    case "<=":
      r = ahi <= blo ? true : alo > bhi ? false : undefined;
      break;
    case ">":
      r = alo > bhi ? true : ahi <= blo ? false : undefined;
      break;
    case ">=":
      r = alo >= bhi ? true : ahi < blo ? false : undefined;
      break;
    case "=":
      r = all((x, y) => x === y);
      break;
    case "!=":
      r = all((x, y) => x !== y);
      break;
    default:
      r = false;
  }
  return r === undefined ? mode === "U" : r;
}

function refExpr(v: Ref): Expr {
  const subject = lit(v.s);
  if (v.v === undefined) {
    return { k: "test", t: { k: "call", f: v.p, args: [subject] } };
  }
  return { k: "cmp", op: "=", a: { k: "call", f: v.p, args: [subject] }, b: lit(v.v) };
}

function lit(v: Value): Term {
  return typeof v === "string" ? { k: "lit", v } : { k: "val", v };
}

function reads(x: unknown, name: string): boolean {
  if (typeof x !== "object" || x === null) {
    return false;
  }
  const o = x as { k?: unknown; name?: unknown };
  if (o.k === "var" && o.name === name) {
    return true;
  }
  return Object.values(x).some((v) => reads(v, name));
}

function narrowed(env: Env, a: Term, va: Value, b: Term, vb: Value): Env {
  if (va === OPEN && vb !== OPEN && a.k === "var" && env.vars.get(a.name) === OPEN) {
    return bind(env, a.name, vb);
  }
  if (vb === OPEN && va !== OPEN && b.k === "var" && env.vars.get(b.name) === OPEN) {
    return bind(env, b.name, va);
  }
  return env;
}

function bind(env: Env, name: string, v: Value): Env {
  const vars = new Map(env.vars);
  vars.set(name, v);
  return { ...env, vars };
}

/** Binds a derived call's free variables to the values found for them; a variable written at two
 * places binds once, and two different values there match nothing. */
function bindFree(env: Env, free: readonly { name: string }[], values: readonly Value[]): Env | undefined {
  let out = env;
  for (const [j, f] of free.entries()) {
    if (f.name.startsWith("_")) {
      continue;
    }
    const v = values[j] as Value;
    const had = out.vars.get(f.name);
    if (had !== undefined) {
      if (!equal(had, v)) {
        return undefined;
      }
      continue;
    }
    out = bind(out, f.name, v);
  }
  return out;
}

/** Binds each unbound variable among a call's arguments to the value at its place; a variable
 * written twice binds once, and a tuple giving its places two values matches nothing. */
function bindArgs(
  env: Env,
  args: readonly Term[],
  known: readonly (Value | undefined)[],
  values: readonly Value[],
): Env | undefined {
  let out = env;
  for (const [i, a] of args.entries()) {
    if (known[i] !== undefined || a.k !== "var") {
      continue;
    }
    const v = values[i] as Value;
    const had = out.vars.get(a.name);
    if (had !== undefined) {
      if (!equal(had, v)) {
        return undefined;
      }
      continue;
    }
    out = bind(out, a.name, v);
  }
  return out;
}

function unbind(env: Env, names: readonly string[], outer: Env): Env {
  const vars = new Map(env.vars);
  for (const n of names) {
    if (outer.vars.has(n)) {
      vars.set(n, outer.vars.get(n) as Value);
    } else {
      vars.delete(n);
    }
  }
  return { ...env, vars };
}

function argsMatch(stated: readonly Value[], asked: readonly (Value | undefined)[]): boolean {
  if (asked.length !== stated.length) {
    return false;
  }
  return asked.every((a, i) => a === undefined || equal(a, stated[i] as Value));
}

const valueKeys = new WeakMap<object, string>();

/** The values once each, in first order; only a number is compared, having a second spelling. */
function uniqueValues(values: readonly Value[]): Value[] {
  const out: Value[] = [];
  const seen = new Set<string>();
  const numbers: Value[] = [];
  for (const v of values) {
    if (typeof v === "string" && numeric(v)) {
      if (!numbers.some((x) => equal(x, v))) {
        numbers.push(v);
        out.push(v);
      }
      continue;
    }
    let k = typeof v === "string" ? v : valueKeys.get(v);
    if (k === undefined) {
      k = key(v);
      valueKeys.set(v as object, k);
    }
    if (!seen.has(k)) {
      seen.add(k);
      out.push(v);
    }
  }
  return out;
}

function sameVoice(a: Statement, b: Statement): boolean {
  return (a.attrs.get("voice") ?? "") === (b.attrs.get("voice") ?? "");
}

function sameConds(a: Statement, b: Statement): boolean {
  if (a.conds.size !== b.conds.size) {
    return false;
  }
  for (const [d, c] of a.conds) {
    const o = b.conds.get(d);
    if (o === undefined || condText(o) !== condText(c)) {
      return false;
    }
  }
  return true;
}

function sameOtherConds(a: Statement, b: Statement, skip: string): boolean {
  for (const d of new Set([...a.conds.keys(), ...b.conds.keys()])) {
    if (d === skip) {
      continue;
    }
    if (condText(a.conds.get(d)) !== condText(b.conds.get(d))) {
      return false;
    }
  }
  return true;
}

/** A condition as text, without the line it was written on. */
function condText(c: Cond | undefined): string {
  return JSON.stringify(c, (k, v) => (k === "line" ? undefined : v)) ?? "";
}

export function slotKey(s: Statement): string {
  return ctxText(s.ctx) + "|" + slotIn(s);
}

/** A statement's slot within its own context. */
function slotIn(s: Statement): string {
  const conds = [...s.conds]
    .filter(([, c]) => c.k === "point")
    .map(([d, c]) => d + "=" + key((c as { v: Value }).v))
    .sort()
    .join(",");
  return s.pred + "(" + s.args.map(key).join(",") + ")|" + conds;
}

const ctxTexts = new WeakMap<Ctx, string>();

/** A context's canonical text, kept with the context, which is never changed. */
function ctxText(c: Ctx): string {
  let text = ctxTexts.get(c);
  if (text === undefined) {
    text = show(c);
    ctxTexts.set(c, text);
  }
  return text;
}

function statementKey(s: Statement): string {
  return slotKey(s) + "|" + key(s.value) + "|" + (s.held === undefined ? "" : key(s.held));
}

function sig(list: readonly Statement[]): string {
  return list.map(statementKey).sort().join("\n");
}

function recursiveReads(body: Expr, scc: ReadonlySet<string>): RecursiveReads {
  const nodes: Term[] = [];
  let nonMonotone = false;
  const visit = (node: unknown, under: boolean): void => {
    if (node === null || typeof node !== "object") {
      return;
    }
    const n = node as { k?: string; f?: string; p?: string };
    const inside = under || n.k === "agg" || n.k === "is";
    if ((n.k === "call" && scc.has(n.f as string)) || (n.k === "path" && scc.has(n.p as string))) {
      nodes.push(node as Term);
      nonMonotone ||= inside;
    }
    for (const v of Object.values(node)) {
      if (Array.isArray(v)) {
        for (const x of v) {
          visit(x, inside);
        }
      } else if (typeof v === "object") {
        visit(v, inside);
      }
    }
  };
  visit(body, false);
  return { nodes, nonMonotone };
}

/** How an expression first uses a variable, reading it left to right as the solver does: as a
 * positive read that binds it, as a test that needs it bound, or not at all. */
function firstUse(e: Expr, v: string): "binds" | "reads" | "absent" {
  const mentions = (node: unknown): boolean => questionVarsOf(node as Expr).includes(v);
  switch (e.k) {
    case "and": {
      const a = firstUse(e.a, v);
      return a === "absent" ? firstUse(e.b, v) : a;
    }
    case "or": {
      const [a, b] = [firstUse(e.a, v), firstUse(e.b, v)];
      return a === "reads" || b === "reads" ? "reads" : a === "binds" || b === "binds" ? "binds" : "absent";
    }
    case "when":
      return mentions(e.c) ? "reads" : firstUse(e.t, v);
    case "quant":
      if (e.binders.some((b) => b.v === v)) {
        return "absent";
      }
      if (e.q !== "some") {
        return mentions(e) ? "reads" : "absent";
      }
      return firstUse(e.where === undefined ? e.body : { k: "and", a: e.where, b: e.body }, v);
    case "in":
    case "at":
    case "held":
    case "stated":
    case "believes":
    case "knows":
      return firstUse(e.e, v) === "absent" && mentions(e) ? "binds" : firstUse(e.e, v);
    case "test":
      return !mentions(e) ? "absent" : hasAgg(e.t) ? "reads" : "binds";
    case "has":
    case "iskind":
      return mentions(e) ? "binds" : "absent";
    case "cmp":
      return !mentions(e) ? "absent" : e.op === "=" && !hasAgg(e.a) && !hasAgg(e.b) ? "binds" : "reads";
    case "not":
    case "is":
      return mentions(e) ? "reads" : "absent";
    case "const":
      return "absent";
  }
}

function hasAgg(t: Term): boolean {
  let found = false;
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object") {
      return;
    }
    if ((node as { k?: string }).k === "agg") {
      found = true;
    }
    for (const x of Object.values(node)) {
      if (typeof x === "object") {
        visit(x);
      }
    }
  };
  visit(t);
  return found;
}

function sameRelations(a: ReadonlyMap<string, Relation>, b: ReadonlyMap<string, Relation>): boolean {
  const keys = new Set([...a.keys(), ...b.keys()]);
  return [...keys].every((k) => {
    const x = a.get(k);
    const y = b.get(k);
    return (x?.size ?? 0) === (y?.size ?? 0) && [...(x?.keys() ?? [])].every((t) => y?.has(t));
  });
}

function collectCalls(e: unknown, into: Set<string>): void {
  if (e === null || typeof e !== "object") {
    return;
  }
  const n = e as { k?: string; f?: string; p?: string };
  if (n.k === "call" && typeof n.f === "string") {
    into.add(n.f);
  }
  if (n.k === "path" && typeof n.p === "string") {
    into.add(n.p);
  }
  for (const v of Object.values(e)) {
    if (Array.isArray(v)) {
      for (const x of v) {
        collectCalls(x, into);
      }
    } else if (typeof v === "object") {
      collectCalls(v, into);
    }
  }
}

function questionVarsOf(e: Expr): string[] {
  const out: string[] = [];
  const visit = (node: unknown, bound: ReadonlySet<string>): void => {
    if (node === null || typeof node !== "object") {
      return;
    }
    const n = node as { k?: string; name?: string; binders?: Binder[] };
    if (n.k === "var" && typeof n.name === "string" && !bound.has(n.name) && !out.includes(n.name)) {
      out.push(n.name);
    }
    const inner = n.binders === undefined ? bound : new Set([...bound, ...n.binders.map((b) => b.v)]);
    for (const [field, v] of Object.entries(node)) {
      // A binder's own set is read outside the variables it binds.
      const scope = field === "binders" ? bound : inner;
      if (Array.isArray(v)) {
        for (const x of v) {
          visit(x, scope);
        }
      } else if (typeof v === "object") {
        visit(v, scope);
      }
    }
  };
  visit(e, new Set());
  return out;
}

const existences = new WeakMap<Expr, Expr>();

/** The comparisons an existence check makes of the coordinates an `at` binds, which the
 * coordinates it is read at are first filtered by. */
const bounding = new WeakMap<Expr, readonly Expr[]>();

/** The coordinate variables of an `at` that only an existence check reads: bound by the check
 * and named elsewhere in it only by order tests, so any one place they can hold at answers it. */
const existential = new WeakMap<Expr, ReadonlySet<string>>();

function markExistential(e: Extract<Expr, { k: "quant" }>): void {
  const free = new Set<string>();
  const conjuncts: Expr[] = [];
  const gather = (q: Extract<Expr, { k: "quant" }>): void => {
    for (const b of q.binders) {
      if (b.set === undefined && b.type === undefined) {
        free.add(b.v);
      }
    }
    for (const c of [...(q.where === undefined ? [] : conjunctsOf(q.where)), ...conjunctsOf(q.body)]) {
      if (c.k === "quant" && c.q === "some" && c.binders.every((b) => b.set === undefined && b.type === undefined)) {
        gather(c);
      } else {
        conjuncts.push(c);
      }
    }
  };
  gather(e);
  for (const c of conjuncts) {
    const at = c.k === "stated" ? c.e : c;
    if (at.k !== "at") {
      continue;
    }
    const only = coordinateVars(c).filter(
      (v) =>
        free.has(v) &&
        conjuncts.every(
          (other) =>
            other === c || !reads(other, v) || (other.k === "cmp" && (other.op === "before" || other.op === "after")),
        ),
    );
    if (only.length > 0) {
      existential.set(at, new Set(only));
    }
  }
}

/** `some` for a `no`, its conjuncts in an order that binds a coordinate before comparing it:
 * only whether a solution exists is asked, so the order is free. */
function existence(e: Extract<Expr, { k: "quant" }>): Expr {
  let found = existences.get(e);
  if (found === undefined) {
    const conjuncts = [...(e.where === undefined ? [] : conjunctsOf(e.where)), ...conjunctsOf(e.body)];
    const free = new Set(e.binders.filter((b) => b.set === undefined && b.type === undefined).map((b) => b.v));
    const placed = new Set(conjuncts.flatMap(coordinateVars));
    const late = (c: Expr): boolean => {
      const vars = c.k === "cmp" ? [...termVars(c.a), ...termVars(c.b)] : [];
      const unbound = vars.filter((v) => free.has(v));
      // An order test binds nothing, so it can wait for the `at` that places its coordinate.
      const ordering = c.k === "cmp" && (c.op === "before" || c.op === "after") && vars.some((v) => placed.has(v));
      return ordering || (unbound.length > 0 && unbound.every((v) => placed.has(v)));
    };
    const ordered = [...conjuncts.filter((c) => !late(c)), ...conjuncts.filter(late)];
    markExistential(e);
    for (const c of conjuncts) {
      const at = c.k === "stated" ? c.e : c;
      if (at.k !== "at") {
        continue;
      }
      const placedHere = new Set(coordinateVars(c));
      const tests = conjuncts.filter(
        (t) => late(t) && t.k === "cmp" && [...termVars(t.a), ...termVars(t.b)].some((v) => placedHere.has(v)),
      );
      if (tests.length > 0) {
        bounding.set(at, tests);
      }
    }
    const body = ordered.reduce((a, b) => ({ k: "and", a, b }));
    found = ordered.every((c, i) => c === conjuncts[i])
      ? {
          k: "quant",
          q: "some",
          binders: e.binders,
          ...(e.where === undefined ? {} : { where: e.where }),
          body: e.body,
        }
      : { k: "quant", q: "some", binders: e.binders, body };
    existences.set(e, found);
  }
  return found;
}

/** Whether every variable a comparison names is bound. */
function ready(c: Expr, env: Env): boolean {
  return c.k === "cmp" && [...termVars(c.a), ...termVars(c.b)].every((v) => env.vars.has(v));
}

export function conjunctsOf(e: Expr): Expr[] {
  return e.k === "and" ? [...conjunctsOf(e.a), ...conjunctsOf(e.b)] : [e];
}

/** The variables a conjunct binds as a coordinate: `e at d: ?v`, stated or not. */
function coordinateVars(e: Expr): string[] {
  const inner = e.k === "stated" ? e.e : e;
  if (inner.k !== "at") {
    return [];
  }
  return inner.coords.flatMap(([, t]) => (t.k === "var" ? [t.name] : []));
}

function termVars(t: Term): string[] {
  const out: string[] = [];
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object") {
      return;
    }
    const n = node as { k?: string; name?: string };
    if (n.k === "var" && typeof n.name === "string") {
      out.push(n.name);
    }
    for (const v of Object.values(node)) {
      if (typeof v === "object") {
        visit(v);
      }
    }
  };
  visit(t);
  return out;
}

type Place = readonly [number, number];

interface Timeline {
  readonly dim: string;
  readonly card: string;
  /** The slot's statements by place, ties in the order `visible` gave them. */
  readonly statements: readonly Statement[];
  readonly places: readonly Place[];
  /** Each statement's index in the list `visible` gave. */
  readonly indexes: readonly number[];
  /** Each statement of the list `visible` gave by its position here. */
  readonly ordinal: readonly number[];
  /** Whether `visible` gave the statements in this order. */
  readonly sorted: boolean;
  /** The one spelling of the coordinate at each place. */
  readonly spelling: ReadonlyMap<string, string>;
  /** The positions of each class's statements, ascending. */
  readonly classes: ReadonlyMap<string, readonly number[]>;
  readonly classOf: readonly string[];
  /** For a sum, the total of the first n statements, a repeated amount counted once. */
  readonly totals: readonly string[];
  /** Whether the dimension's order is partial and the slot's points lie on one chain of it. */
  readonly chained: boolean;
  /** Each statement's point along the dimension, in the timeline's order. */
  readonly points: readonly Value[];
}

/** A statement's voice and key, the classes whose later statements end it being `voiceClass`'s
 * own and the unvoiced: an unvoiced word supersedes every voice. */
function voiceClass(s: Statement, card: string): string {
  return (
    (s.attrs.has("voice") ? "v:" + s.attrs.get("voice") : "none") +
    "|" +
    (card === "many" ? (s.attrs.get("key") ?? "") : "")
  );
}

function rivalClasses(c: string): string[] {
  const bar = c.indexOf("|");
  const [voice, rest] = [c.slice(0, bar), c.slice(bar)];
  return voice === "none" ? ["none" + rest, "v:" + rest] : [voice + rest, "none" + rest];
}

/** The first position whose place is after `at`. */
function upperBound(places: readonly Place[], at: Place): number {
  let [lo, hi] = [0, places.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (before(at, places[mid] as Place)) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  return lo;
}

/** The first index in an ascending list not below `end`. */
function upperIndex(list: readonly number[], end: number): number {
  let [lo, hi] = [0, list.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((list[mid] as number) < end) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/** The orders `lt` compares coordinates by their text, which have no ranked places. */
const COMPARED_ORDERS = new Set(["segments", "numeric", "semver", "iso-date", "lexicographic"]);

function before(a: Place, b: Place): boolean {
  return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
}

/** The statements one may supersede another within: one voice, one key, the same conditions on
 * every dimension but `dim`. */
const otherConds = new WeakMap<Statement, Map<string, string>>();

/** Whether a scope holds past every coordinate of its dimension. */
function atEnd(cond: Cond): boolean {
  switch (cond.k) {
    case "point":
    case "from":
    case "any":
      return true;
    case "until":
    case "range":
    case "set":
      return false;
    case "except":
      return !atEnd(cond.c);
  }
}

function rivalGroup(s: Statement, dim: string, card: string, voice: string): string {
  let kept = otherConds.get(s);
  if (kept === undefined) {
    kept = new Map();
    otherConds.set(s, kept);
  }
  let others = kept.get(dim);
  if (others === undefined) {
    others = [...s.conds]
      .filter(([d]) => d !== dim)
      .map(([d, c]) => d + "=" + condText(c))
      .sort()
      .join(",");
    kept.set(dim, others);
  }
  return voice + "|" + (card === "many" ? (s.attrs.get("key") ?? "") : "") + "|" + others;
}

const steppedCache = new Map<string, { base: string; step: number }>();

function stepped(v: string): { base: string; step: number } {
  let found = steppedCache.get(v);
  if (found === undefined) {
    const m = /^(.*)\/([0-9]+)$/.exec(v);
    found = m === null ? { base: v, step: 0 } : { base: m[1] as string, step: Number(m[2]) };
    steppedCache.set(v, found);
  }
  return found;
}

/** Each coordinate's place when the edges admit exactly one topological order, which makes the
 * order total; undefined otherwise. */
function totalRank(edges: ReadonlyMap<string, ReadonlySet<string>>): Map<string, number> | undefined {
  const after = new Map<string, string[]>();
  const waiting = new Map<string, number>();
  for (const [b, before] of edges) {
    waiting.set(b, before.size);
    for (const a of before) {
      const next = after.get(a);
      if (next === undefined) {
        after.set(a, [b]);
      } else {
        next.push(b);
      }
      if (!waiting.has(a)) {
        waiting.set(a, edges.get(a)?.size ?? 0);
      }
    }
  }
  const ready = [...waiting].filter(([, n]) => n === 0).map(([node]) => node);
  const rank = new Map<string, number>();
  while (ready.length === 1) {
    const node = ready.pop() as string;
    rank.set(node, rank.size);
    for (const b of after.get(node) ?? []) {
      const left = (waiting.get(b) as number) - 1;
      waiting.set(b, left);
      if (left === 0) {
        ready.push(b);
      }
    }
  }
  return rank.size === waiting.size ? rank : undefined;
}

/** Each coordinate's place in one topological order of the edges, whatever else is unordered. */
function linearRank(edges: ReadonlyMap<string, ReadonlySet<string>>): Map<string, number> {
  const rank = new Map<string, number>();
  const visit = (b: string, seen: Set<string>): void => {
    if (rank.has(b) || seen.has(b)) {
      return;
    }
    seen.add(b);
    for (const a of edges.get(b) ?? []) {
      visit(a, seen);
    }
    rank.set(b, rank.size);
  };
  for (const b of edges.keys()) {
    visit(b, new Set());
  }
  return rank;
}

/** Whether one coordinate precedes another over the edges: by chains covering them, each
 * coordinate keeping the latest place of each chain below it; by closure where that is too wide. */
function reachability(edges: ReadonlyMap<string, ReadonlySet<string>>): (a: string, b: string) => boolean {
  const after = new Map<string, string[]>();
  const waiting = new Map<string, number>();
  for (const [b, before] of edges) {
    waiting.set(b, before.size);
    for (const a of before) {
      const next = after.get(a);
      if (next === undefined) {
        after.set(a, [b]);
      } else {
        next.push(b);
      }
      if (!waiting.has(a)) {
        waiting.set(a, edges.get(a)?.size ?? 0);
      }
    }
  }
  const ready = [...waiting].filter(([, n]) => n === 0).map(([node]) => node);
  const order: string[] = [];
  while (ready.length > 0) {
    const node = ready.pop() as string;
    order.push(node);
    for (const b of after.get(node) ?? []) {
      const left = (waiting.get(b) as number) - 1;
      waiting.set(b, left);
      if (left === 0) {
        ready.push(b);
      }
    }
  }
  const chainOf = new Map<string, number>();
  const place = new Map<string, number>();
  const tails: string[] = [];
  for (const node of order) {
    const onto = [...(edges.get(node) ?? [])].find((a) => tails[chainOf.get(a) as number] === a);
    const chain = onto === undefined ? tails.length : (chainOf.get(onto) as number);
    chainOf.set(node, chain);
    place.set(node, onto === undefined ? 0 : (place.get(onto) as number) + 1);
    tails[chain] = node;
  }
  if (order.length < waiting.size || tails.length * order.length > 20_000_000) {
    const below = closure(edges);
    return (a, b) => below.get(b)?.has(a) ?? false;
  }
  const width = tails.length;
  const reach = new Map<string, Int32Array>();
  for (const node of order) {
    const under = new Int32Array(width).fill(-1);
    for (const a of edges.get(node) ?? []) {
      const of = reach.get(a) as Int32Array;
      for (let c = 0; c < width; c++) {
        under[c] = Math.max(under[c] as number, of[c] as number);
      }
      const c = chainOf.get(a) as number;
      under[c] = Math.max(under[c] as number, place.get(a) as number);
    }
    reach.set(node, under);
  }
  return (a, b) => {
    const [c, at, under] = [chainOf.get(a), place.get(a), reach.get(b)];
    return c !== undefined && at !== undefined && under !== undefined && (under[c] as number) >= at;
  };
}

/** Reachability over the edges, each coordinate's set of those before it. */
function closure(edges: ReadonlyMap<string, ReadonlySet<string>>): Map<string, Set<string>> {
  const below = new Map<string, Set<string>>();
  const visit = (b: string, seen: Set<string>): Set<string> => {
    const done = below.get(b);
    if (done !== undefined) {
      return done;
    }
    const out = new Set<string>();
    below.set(b, out);
    for (const a of edges.get(b) ?? []) {
      if (seen.has(a)) {
        continue;
      }
      out.add(a);
      seen.add(a);
      for (const x of visit(a, seen)) {
        out.add(x);
      }
      seen.delete(a);
    }
    return out;
  };
  for (const b of edges.keys()) {
    visit(b, new Set([b]));
  }
  return below;
}

export function segmentCompare(a: string, b: string, separator = "/"): number {
  const [x, y] = [a.split(separator), b.split(separator)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const [p, q] = [x[i], y[i]];
    if (p === undefined) {
      return -1;
    }
    if (q === undefined) {
      return 1;
    }
    const [np, nq] = [Number(p), Number(q)];
    if (!Number.isNaN(np) && !Number.isNaN(nq) && np !== nq) {
      return np - nq;
    }
    if (p !== q) {
      return p < q ? -1 : 1;
    }
  }
  return 0;
}

interface Lines {
  readonly lines: ReadonlyMap<string, readonly Value[]>;
  readonly lineOf: ReadonlyMap<string, string>;
}

/** Whether no key is shared by two of the strands. */
function countedApart(strands: readonly (readonly Statement[])[], keyOf: (s: Statement) => string): boolean {
  const owner = new Map<string, number>();
  for (const [i, strand] of strands.entries()) {
    for (const s of strand) {
      const k = keyOf(s);
      if ((owner.get(k) ?? i) !== i) {
        return false;
      }
      owner.set(k, i);
    }
  }
  return true;
}
