import {
  type Formula,
  type Hole,
  type Model,
  mindOf,
  type Pred,
  type Query,
  type Scope,
  type Slot,
  type Stmt,
  type Term,
  type Truth,
  WORKSPACE,
} from "./model.js";

/** A slow evaluator written from SPEC.md alone, sharing no code with the one it checks: the
 * well-founded model of §9.3 by the alternating fixpoint over every ground atom. */
export class Reference {
  private readonly preds = new Map<string, Pred>();
  private readonly derived = new Map<string, Formula[]>();
  private readonly arity = new Map<string, number>();
  private readonly visibleMemo = new Map<string, Stmt[]>();
  private readonly holesMemo = new Map<string, Hole[]>();
  private readonly itemsMemo = new Map<string, string[]>();
  private readonly texts: string[];
  private readonly below = new Map<string, Set<string>>();
  private lower = new Set<string>();
  private upper = new Set<string>();
  private readonly points: (string | undefined)[];
  private readonly contexts: string[];
  private readonly allItems: string[];
  private readonly mindMemo = new Map<string, Stmt[]>();
  private readonly learnt = new WeakSet<Stmt>();

  constructor(private readonly m: Model) {
    for (const p of m.preds) {
      this.preds.set(p.name, p);
      this.arity.set(p.name, p.arity);
    }
    for (const d of m.derives) {
      this.derived.set(d.name, [...d.bodies]);
      this.arity.set(d.name, d.arity);
    }
    const texts = new Set<string>();
    const items = new Set<string>();
    const sums = new Set(m.preds.filter((p) => p.card === "sum").map((p) => p.name));
    for (const s of m.stmts) {
      if (s.value !== undefined && !sums.has(s.p)) {
        texts.add(s.value);
      }
      for (const a of s.args) {
        items.add(a);
      }
    }
    for (const h of m.holes) {
      for (const t of [...(h.fill === undefined ? [] : [h.fill]), ...(h.candidates ?? [])]) {
        texts.add(t);
      }
    }
    for (const h of [...m.holes, ...m.unsays]) {
      for (const a of h.args) {
        items.add(a);
      }
    }
    for (const l of m.learns) {
      items.add(l.s);
      if (l.v !== undefined) {
        texts.add(l.v);
      }
    }
    const visit = (f: Formula): void => {
      switch (f.t) {
        case "flag":
        case "filled":
        case "val":
        case "num":
          for (const a of f.args) {
            if ("c" in a) {
              items.add(a.c);
            }
          }
          if (f.t === "val" && "c" in f.value) {
            texts.add(f.value.c);
          }
          return;
        case "eq":
        case "ne":
          for (const a of [f.a, f.b]) {
            if ("c" in a) {
              items.add(a.c);
            }
          }
          return;
        case "and":
        case "or":
        case "when":
          visit(f.a);
          visit(f.b);
          return;
        case "not":
        case "at":
        case "in":
        case "atv":
          visit(f.a);
          return;
        case "exists":
          visit(f.body);
          return;
        case "lt":
          return;
        case "some":
        case "every":
        case "no":
          if (Array.isArray(f.over)) {
            for (const i of f.over) {
              items.add(i);
            }
          }
          visit(f.body);
          return;
        case "count":
          visit(f.body);
          return;
        case "is":
        case "believes":
        case "knows":
        case "stated":
          visit(f.a);
          return;
        case "before":
          for (const a of [f.a, f.b]) {
            if ("c" in a) {
              items.add(a.c);
            }
          }
          return;
        case "bool":
          return;
      }
    };
    for (const bodies of this.derived.values()) {
      bodies.forEach(visit);
    }
    for (const q of m.queries) {
      visit(q.f);
    }
    // A slot open or a hole may hold a value no statement names; one stand-in value is that value.
    this.texts = [...[...texts].sort(), UNNAMED];
    this.allItems = [...items].sort();
    for (const p of m.points) {
      this.below.set(p.name, new Set([p.name]));
    }
    let moved = true;
    while (moved) {
      moved = false;
      for (const p of m.points) {
        const set = this.below.get(p.name) as Set<string>;
        for (const a of p.after) {
          for (const b of this.below.get(a) ?? []) {
            if (!set.has(b)) {
              set.add(b);
              moved = true;
            }
          }
        }
      }
    }
    this.points = [undefined, ...m.points.map((p) => p.name)];
    const bases = [WORKSPACE, ...m.sheets.map((s) => "sheet(" + s.name + ")")];
    const minds = m.minds
      ? PERSONS.flatMap((k) => bases.flatMap((c) => m.points.map((h) => mindOf(k, c) + "@" + h.name)))
      : [];
    this.contexts = [...bases, ...minds];
    this.solve();
  }

  private le(a: string, b: string): boolean {
    return this.below.get(b)?.has(a) ?? a === b;
  }

  private basesOf(ctx: string): string[] {
    const name = /^sheet\((.*)\)$/.exec(ctx)?.[1];
    const sheet = this.m.sheets.find((s) => s.name === name);
    return (sheet?.bases ?? []).map((b) => "sheet(" + b + ")");
  }

  /** The slot a statement fills, without its context: a `many` slot holds its value too. */
  private slotOf(s: Stmt | Slot): string {
    const p = this.preds.get(s.p);
    const many = p?.card === "many" && "value" in s && s.value !== undefined ? "=" + s.value : "";
    const value = p?.card === "sum" ? "~" + ("note" in s ? (s.note ?? "") : "") : many;
    return s.p + "(" + s.args.join(",") + ")" + value + "@" + (s.at ?? "");
  }

  private visible(ctx: string): Stmt[] {
    const memo = this.visibleMemo.get(ctx);
    if (memo !== undefined) {
      return memo;
    }
    const own = this.m.stmts.filter((s) => s.ctx === ctx);
    const ownSlots = new Set(own.map((s) => this.slotOf(s)));
    // An unsay naming no point retracts the slot at every point (the evaluator's reading).
    const unsays = this.m.unsays.filter((u) => u.ctx === ctx);
    const retracted = (r: Stmt): boolean =>
      unsays.some((u) => u.p === r.p && u.args.join(",") === r.args.join(",") && (u.at === undefined || u.at === r.at));
    const out = new Set<Stmt>(own);
    for (const b of this.basesOf(ctx)) {
      for (const r of this.visible(b)) {
        if (!ownSlots.has(this.slotOf(r)) && !retracted(r)) {
          out.add(r);
        }
      }
    }
    const list = [...out];
    this.visibleMemo.set(ctx, list);
    return list;
  }

  /** The holes a context reads: its own and those of its bases, whose slots it does not unsay. */
  private holes(ctx: string): Hole[] {
    const memo = this.holesMemo.get(ctx);
    if (memo !== undefined) {
      return memo;
    }
    const own = this.m.holes.filter((h) => h.ctx === ctx);
    const out = new Set<Hole>(own);
    const retracted = new Set(
      this.m.unsays.filter((u) => u.ctx === ctx).map((u) => u.p + "(" + u.args.join(",") + ")"),
    );
    for (const b of this.basesOf(ctx)) {
      for (const h of this.holes(b)) {
        if (!retracted.has(h.p + "(" + h.args.join(",") + ")")) {
          out.add(h);
        }
      }
    }
    const list = [...out];
    this.holesMemo.set(ctx, list);
    return list;
  }

  /** The items a quantifier ranges over: those any statement or hole names, as §4.2's "the
   * context knows" is read across contexts. */
  private items(_ctx: string): string[] {
    const memo = this.itemsMemo.get("");
    if (memo !== undefined) {
      return memo;
    }
    const named = [...this.m.stmts, ...this.m.holes].flatMap((s) => s.args);
    const list = [...new Set([...named, ...this.m.learns.map((l) => l.s)])].sort();
    this.itemsMemo.set("", list);
    return list;
  }

  private contains(scope: Scope, x: string): boolean {
    switch (scope.k) {
      case "from":
        return this.le(scope.p, x);
      case "until":
        return !this.le(scope.p, x);
      case "range":
        return this.le(scope.p, x) && this.le(x, scope.q);
      case "set":
        return scope.ps.includes(x);
      case "except":
        return !this.contains(scope.s, x);
      case "any":
        return true;
    }
  }

  private applies(s: Stmt, p: Pred, x: string | undefined, all: readonly Stmt[]): boolean {
    if (!p.over) {
      return true;
    }
    if (x === undefined) {
      return this.appliesAtEnd(s, p, all);
    }
    if (s.scope !== undefined) {
      return this.contains(s.scope, x);
    }
    if (s.at === undefined) {
      return true;
    }
    const persistence = p.persistence ?? "inertial";
    if (persistence === "fixed") {
      return true;
    }
    if (persistence === "pointwise") {
      return s.at === x;
    }
    if (!this.le(s.at, x)) {
      return false;
    }
    if (persistence === "once") {
      return true;
    }
    if (s.until !== undefined && this.le(s.until, x)) {
      return false;
    }
    if (p.card !== "one") {
      return true;
    }
    const at = s.at;
    return !all.some(
      (o) =>
        o !== s &&
        o.p === s.p &&
        o.args.join(",") === s.args.join(",") &&
        (o.voice === s.voice || o.voice === undefined) &&
        o.at !== undefined &&
        o.at !== at &&
        this.le(at, o.at) &&
        this.le(o.at, x),
    );
  }

  /** Read naming no point: past every point, where a persisting statement's latest word stands. */
  private appliesAtEnd(s: Stmt, p: Pred, all: readonly Stmt[]): boolean {
    const persistence = p.persistence ?? "inertial";
    if (persistence === "fixed" || persistence === "pointwise") {
      return true;
    }
    if (s.at === undefined || persistence === "once") {
      return true;
    }
    if (s.until !== undefined) {
      return false;
    }
    if (p.card !== "one") {
      return true;
    }
    const at = s.at;
    return !all.some(
      (o) =>
        o !== s &&
        o.p === s.p &&
        o.args.join(",") === s.args.join(",") &&
        (o.voice === s.voice || o.voice === undefined) &&
        o.at !== undefined &&
        o.at !== at &&
        this.le(at, o.at),
    );
  }

  /** The value of a stated slot at a point: the values that apply and no rank overrules, a sum,
   * a fill, or open for a hole. */
  private slot(
    ctx: string,
    p: Pred,
    args: readonly string[],
    x: string | undefined,
    stmts: readonly Stmt[] = this.visible(ctx),
    stated = false,
  ): "hole" | string[] {
    const key = args.join(",");
    const all = stmts.filter((s) => s.p === p.name && s.args.join(",") === key);
    // What is stated is what a statement says at the point asked, not what persists to it.
    const placed = (s: Stmt): boolean =>
      !stated || (!this.learnt.has(s) && (s.scope !== undefined || !p.over || x === undefined || s.at === x));
    const applying = all.filter((s) => this.applies(s, p, x, all) && placed(s));
    const hole = this.holes(ctx).find((h) => h.p === p.name && h.args.join(",") === key);
    if (hole !== undefined && applying.length === 0) {
      return hole.fill === undefined ? (stated ? [] : "hole") : [hole.fill];
    }
    if (p.card === "sum") {
      const source = (s: Stmt): string => (s.voice ?? "") + "/" + (s.from?.kind ?? "") + (s.from?.n ?? "");
      const distinct = new Map(applying.map((s) => [this.slotOf(s) + "=" + s.value + "/" + source(s), s]));
      const tenths = [...distinct.values()].reduce((t, s) => t + Math.round(Number(s.value) * 10), 0);
      return [String(tenths / 10)];
    }
    const standing = p.card === "one" ? this.ranked(applying) : applying;
    return [...new Set(standing.map((s) => s.value ?? "true"))].sort();
  }

  /** §5.5's rank, pair by pair: a statement stands unless one of another value from a higher
   * source, or a later number of its kind, overrules it. */
  private ranked(applying: readonly Stmt[]): readonly Stmt[] {
    const order = (s: Stmt): [number, number] | undefined => {
      const k = this.m.rank.indexOf(s.from?.kind ?? "");
      return k < 0 ? undefined : [k, s.from?.n ?? Number.NEGATIVE_INFINITY];
    };
    const beats = (a: Stmt, b: Stmt): boolean => {
      const [x, y] = [order(a), order(b)];
      return x !== undefined && y !== undefined && (x[0] !== y[0] ? x[0] < y[0] : x[1] > y[1]);
    };
    return applying.filter((s) => !applying.some((o) => o.value !== s.value && beats(o, s)));
  }

  private baseTest(
    f: Formula & { t: "flag" | "val" | "filled" | "num" },
    ctx: string,
    x: string | undefined,
    env: Env,
    stated = false,
  ): Truth {
    const p = this.preds.get(f.p) as Pred;
    const args = f.args.map((a) => value(a, env));
    const mind = MIND.exec(ctx);
    if (mind !== null) {
      // A belief a learning only may make stands on the optimistic side alone.
      const [low, up] = [false, true].map((o) =>
        this.testSlot(f, p, this.slot(ctx, p, args, x, this.mind(mind, o), stated), env, stated),
      );
      return low === up ? (low as Truth) : "open";
    }
    return this.testSlot(f, p, this.slot(ctx, p, args, x, this.visible(ctx), stated), env, stated);
  }

  private testSlot(
    f: Formula & { t: "flag" | "val" | "filled" | "num" },
    p: Pred,
    values: "hole" | string[],
    env: Env,
    stated = false,
  ): Truth {
    if (values === "hole") {
      return "open";
    }
    if (f.t === "num") {
      const total = Number(values[0] ?? "0");
      const n = Number(f.n);
      const holds = f.op === "=" ? total === n : f.op === ">=" ? total >= n : total < n;
      return holds ? "holds" : "fails";
    }
    const empty: Truth = p.open && !stated ? "open" : "fails";
    if (values.length === 0) {
      return empty;
    }
    if (p.card === "one" && values.length > 1) {
      return "open";
    }
    if (f.t === "val") {
      return values.includes(value(f.value, env)) ? "holds" : "fails";
    }
    return "holds";
  }

  private key(ctx: string, x: string | undefined, p: string, args: readonly string[]): string {
    return ctx + "|" + (x ?? "") + "|" + p + "(" + args.join(",") + ")";
  }

  /**
   * Two-valued reading of a formula: positive derived atoms read `pos`, negative ones `neg`, and a
   * base test that is open reads true only on the optimistic side.
   */
  private bool(f: Formula, ctx: string, x: string | undefined, env: Env, pos: Side, neg: Side): boolean {
    switch (f.t) {
      case "flag":
        if (this.derived.has(f.p)) {
          return pos.set.has(
            this.key(
              ctx,
              x,
              f.p,
              f.args.map((a) => value(a, env)),
            ),
          );
        }
        return this.readBase(f, ctx, x, env, pos);
      case "val":
      case "filled":
      case "num":
        return this.readBase(f, ctx, x, env, pos);
      case "eq":
        return value(f.a, env) === value(f.b, env);
      case "ne":
        return value(f.a, env) !== value(f.b, env);
      case "and":
        return this.bool(f.a, ctx, x, env, pos, neg) && this.bool(f.b, ctx, x, env, pos, neg);
      case "or":
        return this.bool(f.a, ctx, x, env, pos, neg) || this.bool(f.b, ctx, x, env, pos, neg);
      case "when":
        return !this.bool(f.a, ctx, x, env, neg, pos) || this.bool(f.b, ctx, x, env, pos, neg);
      case "not":
        return !this.bool(f.a, ctx, x, env, neg, pos);
      case "some":
        return this.domain(f, ctx).some((v) => this.bool(f.body, ctx, x, bind(env, f.v, v), pos, neg));
      case "no":
        return !this.domain(f, ctx).some((v) => this.bool(f.body, ctx, x, bind(env, f.v, v), neg, pos));
      case "every":
        return this.domain(f, ctx).every((v) => this.bool(f.body, ctx, x, bind(env, f.v, v), pos, neg));
      case "at":
        return this.bool(f.a, ctx, f.point, env, pos, neg);
      case "atv":
        return this.bool(f.a, ctx, value({ v: f.v }, env), env, pos, neg);
      case "lt": {
        const [a, b] = [value(f.a, env), value(f.b, env)];
        return a !== b && this.le(a, b);
      }
      case "exists":
        return this.allItems.some((v) => this.bool(f.body, ctx, x, bind(env, f.v, v), pos, neg));
      case "in":
        return this.bool(f.a, f.ctx, x, env, pos, neg);
      case "bool":
        return f.value;
      case "believes":
        return this.bool(f.a, mindOf(f.k, ctx) + "@" + x, x, env, pos, neg);
      case "stated": {
        // What the record states is decided: an empty slot states nothing, open or not.
        const t = this.baseTest(f.a, ctx, x, env, true);
        return t === "holds" || (t === "open" && pos.optimistic);
      }
      case "before":
        return codePointsBefore(value(f.a, env), value(f.b, env));
      case "knows": {
        const mind = mindOf(f.k, ctx) + "@" + x;
        const p = f.a.t === "filled" ? this.preds.get(f.a.p) : undefined;
        if (f.a.t === "filled" && p !== undefined && p.arity === 1) {
          // Knowing a slot is believing the value that holds there (§4.3).
          const a = f.a;
          return this.texts.some((v) => {
            const test: Formula = { t: "val", p: a.p, args: a.args, value: { c: v } };
            return this.bool(test, ctx, x, env, pos, neg) && this.bool(test, mind, x, env, pos, neg);
          });
        }
        return this.bool(f.a, ctx, x, env, pos, neg) && this.bool(f.a, mind, x, env, pos, neg);
      }
      case "count":
      case "is": {
        const t = this.value3(f, ctx, x, env);
        return t === "holds" || (t === "open" && pos.optimistic);
      }
    }
  }

  /** The three-valued value of a formula under the model solved so far. */
  private value3(f: Formula, ctx: string, x: string | undefined, env: Env): Truth {
    if (f.t === "count") {
      let n = 0;
      let open = false;
      for (const v of this.items(ctx)) {
        const t = this.value3(f.body, ctx, x, bind(env, f.v, v));
        n += t === "holds" ? 1 : 0;
        open ||= t === "open";
      }
      if (open) {
        return "open";
      }
      const holds = f.op === "=" ? n === f.n : f.op === ">=" ? n >= f.n : n < f.n;
      return holds ? "holds" : "fails";
    }
    if (f.t === "is") {
      return this.value3(f.a, ctx, x, env) === f.value ? "holds" : "fails";
    }
    const low: Side = { set: this.lower, optimistic: false };
    const up: Side = { set: this.upper, optimistic: true };
    if (this.bool(f, ctx, x, env, low, up)) {
      return "holds";
    }
    return this.bool(f, ctx, x, env, up, low) ? "open" : "fails";
  }

  private readBase(
    f: Formula & { t: "flag" | "val" | "filled" | "num" },
    ctx: string,
    x: string | undefined,
    env: Env,
    side: Side,
  ): boolean {
    const t = this.baseTest(f, ctx, x, env);
    return t === "holds" || (t === "open" && side.optimistic);
  }

  private domain(f: Formula & { t: "some" | "every" | "no" }, ctx: string): readonly string[] {
    if (f.over === "point") {
      return this.m.points.map((p) => p.name);
    }
    if (f.over !== undefined) {
      return f.over;
    }
    if (f.typed) {
      return this.items(ctx);
    }
    return f.v.startsWith("t") ? this.texts : this.allItems;
  }

  /** A mind's statements held at its point, stated and learned (§6.1, §6.3), the later held of
   * one slot superseding the earlier. */
  private mind(key: RegExpExecArray, optimistic: boolean): Stmt[] {
    const memo = this.mindMemo.get(key[0] + optimistic);
    if (memo !== undefined) {
      return memo;
    }
    const [, name, k, c, h] = key as unknown as [string, string, string, string, string];
    const all = [...this.m.stmts.filter((s) => s.ctx === name), ...this.learned(name, k, c, optimistic)];
    const held = all.filter((s) => s.held !== undefined && this.le(s.held, h));
    const sameAbout = (a: Stmt, b: Stmt): boolean => {
      const p = this.preds.get(a.p);
      return !p?.over || p.persistence === "fixed" || a.at === b.at;
    };
    const list = held.filter(
      (s) =>
        this.preds.get(s.p)?.card !== "one" ||
        !held.some(
          (o) =>
            o !== s &&
            o.p === s.p &&
            o.args.join(",") === s.args.join(",") &&
            sameAbout(s, o) &&
            o.held !== s.held &&
            this.le(s.held as string, o.held as string),
        ),
    );
    this.mindMemo.set(key[0] + optimistic, list);
    return list;
  }

  private learned(name: string, k: string, c: string, optimistic: boolean): Stmt[] {
    const reach = (ctx: string): string[] => [ctx, ...this.basesOf(ctx).flatMap(reach)];
    const contexts = new Set(reach(c));
    const out: Stmt[] = [];
    for (const l of this.m.learns.filter((x) => x.k === k && contexts.has(x.ctx))) {
      const p = this.preds.get(l.p) as Pred;
      const belief = (v: string): Stmt => {
        const s: Stmt = { ctx: name, p: l.p, args: [l.s], value: v, held: l.m, ...(p.over ? { at: l.m } : {}) };
        this.learnt.add(s);
        return s;
      };
      if (l.v !== undefined) {
        out.push(belief(l.v));
        continue;
      }
      for (const v of this.texts.filter((t) => t !== UNNAMED)) {
        const t = this.testSlot(
          { t: "val", p: l.p, args: [{ c: l.s }], value: { c: v } },
          p,
          this.slot(c, p, [l.s], l.m),
          new Map(),
        );
        if (t === "holds" || (t === "open" && optimistic)) {
          out.push(belief(v));
        }
      }
    }
    const seen = new Set<string>();
    return out.filter((s) => {
      const key = JSON.stringify(s);
      return seen.has(key) ? false : (seen.add(key), true);
    });
  }

  private atoms(): { key: string; ctx: string; x: string | undefined; p: string; args: string[] }[] {
    const out: { key: string; ctx: string; x: string | undefined; p: string; args: string[] }[] = [];
    for (const ctx of this.contexts) {
      for (const x of this.points) {
        for (const [p, n] of this.derived.entries()) {
          for (const args of tuples(this.allItems, this.arity.get(p) ?? n.length)) {
            out.push({ key: this.key(ctx, x, p, args), ctx, x, p, args });
          }
        }
      }
    }
    return out;
  }

  private headEnv(args: readonly string[]): Env {
    return new Map(HEAD.slice(0, args.length).map((v, i) => [v, args[i] as string]));
  }

  private lfp(atoms: ReturnType<Reference["atoms"]>, optimistic: boolean, neg: Side): Set<string> {
    const set = new Set<string>();
    const pos: Side = { set, optimistic };
    let moved = true;
    while (moved) {
      moved = false;
      for (const a of atoms) {
        if (set.has(a.key)) {
          continue;
        }
        const env = this.headEnv(a.args);
        if ((this.derived.get(a.p) ?? []).some((b) => this.bool(b, a.ctx, a.x, env, pos, neg))) {
          set.add(a.key);
          moved = true;
        }
      }
    }
    return set;
  }

  private solve(): void {
    const atoms = this.atoms();
    let lower = new Set<string>();
    for (;;) {
      const upper = this.lfp(atoms, true, { set: lower, optimistic: false });
      const next = this.lfp(atoms, false, { set: upper, optimistic: true });
      this.upper = upper;
      if (next.size === lower.size && [...next].every((k) => lower.has(k))) {
        break;
      }
      lower = next;
    }
    this.lower = lower;
  }

  /** The value of a closed formula in a context at a point, by the well-founded model. */
  truth(q: Query): Truth {
    return this.value3(q.f, q.ctx, q.at, new Map());
  }

  /** A question's rows that hold and, apart from them, those left open, over every binding. */
  rows(q: Query): { holds: string[][]; open: string[][] } {
    const cols = q.cols ?? [];
    const domain = (c: (typeof cols)[number]): string[] =>
      c.over === "point" ? this.m.points.map((p) => p.name) : this.allItems;
    const bindings = cols.reduce<string[][]>((acc, c) => acc.flatMap((r) => domain(c).map((v) => [...r, v])), [[]]);
    const out = { holds: [] as string[][], open: [] as string[][] };
    for (const row of bindings) {
      const t = this.value3(q.f, q.ctx, q.at, new Map(cols.map((c, i) => [c.v, row[i] as string])));
      if (t !== "fails") {
        out[t === "holds" ? "holds" : "open"].push(row);
      }
    }
    return out;
  }

  /** Each finding's rows that hold or are open, in every context a document writes into. */
  findings(): { name: string; ctx: string; args: string[]; possible: boolean }[] {
    const homes = [
      ...new Set([...this.m.stmts, ...this.m.unsays, ...this.m.holes, ...this.m.learns].map((s) => s.ctx)),
    ];
    if (this.m.points.length > 0 || this.m.sheets.some((x) => x.bases.length > 0)) {
      homes.push(WORKSPACE);
    }
    const out: { name: string; ctx: string; args: string[]; possible: boolean }[] = [];
    for (const ctx of [...new Set(homes.length === 0 ? [WORKSPACE] : homes)]) {
      for (const f of this.m.findings) {
        for (const item of this.allItems) {
          for (const m of f.at ? this.m.points.map((p) => p.name) : [undefined]) {
            const t = this.value3(f.body, ctx, m, new Map([["x", item]]));
            if (t !== "fails") {
              out.push({ name: f.name, ctx, args: m === undefined ? [item] : [item, m], possible: t === "open" });
            }
          }
        }
      }
    }
    return out;
  }
}

type Env = Map<string, string>;

const HEAD = ["x", "y", "z"];

const UNNAMED = "\u0000unnamed";

const PERSONS = ["ann", "bob"];

const MIND = /^(mind\((\w+), (.+)\))@(\w+)$/;

interface Side {
  readonly set: ReadonlySet<string>;
  readonly optimistic: boolean;
}

function value(t: Term, env: Env): string {
  return "c" in t ? t.c : (env.get(t.v) ?? "?" + t.v);
}

function codePointsBefore(a: string, b: string): boolean {
  const [x, y] = [Array.from(a, (c) => c.codePointAt(0) ?? 0), Array.from(b, (c) => c.codePointAt(0) ?? 0)];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    if (x[i] !== y[i]) {
      return (x[i] ?? 0) < (y[i] ?? 0);
    }
  }
  return x.length < y.length;
}

function bind(env: Env, v: string, x: string): Env {
  const out = new Map(env);
  out.set(v, x);
  return out;
}

function tuples(items: readonly string[], n: number): string[][] {
  if (n === 0) {
    return [[]];
  }
  return tuples(items, n - 1).flatMap((t) => items.map((i) => [...t, i]));
}
