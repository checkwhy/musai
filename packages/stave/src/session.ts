import { typeCheck } from "./check.js";
import { conjunctsOf, type Env, Evaluator, type Fn, type Limits, OPEN, type SlotRead, type Truth } from "./eval.js";
import { type Expr, ExprParser, ParseError, type Term } from "./expr.js";
import { builtins, spanFunction, writtenBeforeFunction, writtenJustBeforeFunction } from "./functions.js";
import type { Finding } from "./lex.js";
import { type Cond, type FillDecl, Program, type QueryDecl, type Statement } from "./program.js";
import { predicatesKnown, predicatesRead, questionFaults, safetyCheck } from "./safety.js";
import { sha256 } from "./sha256.js";
import { byText, type Ctx, equal, key, numeric, plain, type Span, show, type Value } from "./values.js";

export interface Source {
  readonly file: string;
  readonly text: string;
}

export interface PinRecord {
  readonly text: string;
  readonly value: Truth;
  readonly reads: readonly { read: SlotRead; digest: string }[];
  /** A draw's candidate set, as it stood when the fill landed. */
  readonly candidates?: readonly string[];
  /** A recorded line's computed arguments, as they were when it landed. */
  readonly args?: readonly Value[];
}

export interface EvalFinding extends Finding {
  readonly name: string;
  readonly ctx: Ctx;
  readonly args: readonly string[];
  readonly values: readonly Value[];
  readonly possible: boolean;
  /** Each placed statement its reason read, in the order read. */
  readonly rests: readonly Place[];
}

export interface Place {
  readonly file: string;
  readonly line: number;
}

/** One answer row of a question: the values of its `?` variables and the lines they rest on. */
export interface AskedRow {
  readonly values: readonly string[];
  readonly rests: readonly Place[];
}

/** A slot a question read that the documents leave undecided, with what would decide it. */
export interface Unsettled {
  readonly slot: string;
  readonly state: "hole" | "contested" | "open";
  readonly values: readonly string[];
  readonly fillers: readonly string[];
  readonly rests: readonly Place[];
}

/** A question's answer: holds where some row holds, each row resting on its lines, and apart
 * from them the rows and slots the documents leave open. */
export interface Asked {
  readonly answer: Truth;
  readonly columns: readonly string[];
  readonly rows: readonly AskedRow[];
  readonly open: readonly AskedRow[];
  readonly rests: readonly Place[];
  readonly unsettled: readonly Unsettled[];
  /** The stated predicates the question reads, through the derives and queries it names. */
  readonly reads: readonly string[];
  /** Those of them assumed open: what no statement says of them is open, not false. */
  readonly assumedOpen: readonly string[];
  /** Those of them it asks who knows or believes. */
  readonly known: readonly string[];
}

/** How many derivations deep a question's lines are followed back to the statements beneath. */
const EXPLAIN_DEPTH = 8;

/** What a domain adds to the language when it reads its documents. */
export interface Domain {
  /** The context a document states into. */
  readonly home?: (doc: Source, all: readonly Source[]) => Ctx | undefined;
  /** Functions a vocabulary's `by` names, beside the kernel's, by contribution id. */
  readonly functions?: ReadonlyMap<string, Fn>;
  /** Those of `functions` a statement's ground terms may call. */
  readonly ground?: readonly string[];
  /** Markdown fence names a document is read inside, besides `stave`. */
  readonly fences?: readonly string[];
  readonly implied?: Implied;
  /** Why a pattern does not parse in the domain's dialect, or nothing when it does. */
  readonly pattern?: (source: string) => string | undefined;
  /** How far the session's evaluation may go; absent, the evaluator's defaults. */
  readonly limits?: Limits;
}

/** The vocabulary a document naming none is read against, and where its `uses` belongs. */
export interface Implied {
  readonly vocabulary: string;
  /** The documents it applies to, by file name. */
  readonly files: RegExp;
  /** The line a `uses` joins; a document without one, beside one with it, is that one's part. */
  readonly header: RegExp;
}

/** One load of vocabularies and documents: the program, its type findings and its evaluator. */
export class Session {
  readonly program = new Program();
  readonly sources = new Map<string, string>();
  readonly types: Finding[] = [];
  evaluator!: Evaluator;
  readonly homes: Ctx[] = [];
  private readonly documentFiles: ReadonlySet<string>;

  /** Each pin as minted: its expression's text, its value then, and what it read. */
  readonly pinRecords = new Map<string, PinRecord>();

  private readonly domain: Domain;

  constructor(
    vocabularies: readonly Source[],
    documents: readonly Source[],
    domain: Domain = {},
    pinned: ReadonlyMap<string, PinRecord> = new Map(),
  ) {
    this.domain = domain;
    this.program.fences = domain.fences ?? [];
    for (const [id, fn] of this.functions()) {
      if (id.startsWith("musai.kernel/") || domain.ground?.includes(id)) {
        this.program.groundFunctions.set(id, (args) => fn(args, undefined as never) as Value | undefined);
      }
    }
    this.program.shadow(vocabularies, documents);
    for (const v of vocabularies) {
      this.sources.set(v.file, v.text);
      this.program.load(v.file, v.text);
    }
    for (const d of documents) {
      this.sources.set(d.file, d.text);
      const ctx = domain.home?.(d, documents);
      if (ctx !== undefined && !this.homes.some((h) => show(h) === show(ctx))) {
        this.homes.push(ctx);
      }
      this.program.load(d.file, d.text, ctx);
    }
    for (const d of documents) {
      const f =
        domain.implied === undefined ? undefined : unversioned(d, documents, domain.implied, this.program.vocabularies);
      if (f !== undefined) {
        this.program.findings.push(f);
      }
    }
    const documentFiles = new Set(documents.map((d) => d.file));
    this.documentFiles = documentFiles;
    const stated = [
      ...this.program.statements.filter((st) => documentFiles.has(st.file)),
      ...this.program.fills.filter((f) => documentFiles.has(f.file)),
      ...this.program.holes.filter((h) => documentFiles.has(h.file)),
      ...this.program.unsaid,
    ];
    for (const st of stated) {
      if (st.ctx.kind !== "vocabulary" && !this.homes.some((h) => show(h) === show(st.ctx))) {
        this.homes.push(st.ctx);
      }
    }
    if (this.homes.length === 0) {
      this.homes.push({ t: "ctx", kind: "workspace", args: ["w"] });
    }
    // A question naming no context is asked in the workspace, whatever block a document opens.
    const workspace = this.homes.findIndex((h) => h.kind === "workspace");
    if (domain.home === undefined && workspace > 0) {
      this.homes.unshift(...this.homes.splice(workspace, 1));
    }
    this.finish(pinned);
    this.mintPins(pinned);
  }

  /** A pin keeps the record of its first landing while its text is unchanged, and reads stale
   * once any slot it read holds other statements. */
  private mintPins(pinned: ReadonlyMap<string, PinRecord>): void {
    for (const [name, pin] of this.program.pins) {
      const before = pinned.get(name);
      const record =
        before !== undefined && before.text === pin.expr
          ? before
          : (() => {
              const e = this.parseExpr(pin.expr);
              const env: Env = { vars: new Map(), ctx: pin.ctx, coords: new Map(), held: new Map() };
              const { result, reads } = this.evaluator.withReads(() => this.evaluator.truth(e, env));
              return { text: pin.expr, value: result, reads: [...reads.values()] };
            })();
      this.pinRecords.set(name, record);
      const stale = record.reads.some((r) => this.evaluator.slotDigest(r.read) !== r.digest);
      this.evaluator.pinValues.set(name, { value: record.value, stale });
    }
    for (const f of this.program.fills) {
      const hole = this.program.holes.find((h) => h.pred === f.pred && show(h.ctx) === show(f.ctx));
      if (f.value !== undefined || hole?.query === undefined) {
        continue;
      }
      const slot = f.pred + "(" + f.args.map(key).join(",") + ")";
      const name = "draw " + slot;
      const now = (hole.candidates ?? []).map(show).sort();
      const before = pinned.get(name);
      const record = before !== undefined && before.text === "seed " + (f.seed ?? "0") ? before : undefined;
      this.pinRecords.set(
        name,
        record ?? { text: "seed " + (f.seed ?? "0"), value: "holds", reads: [], candidates: now },
      );
      const pinnedSet = record?.candidates;
      if (pinnedSet !== undefined && pinnedSet.join("\n") !== now.join("\n")) {
        const kept = (hole.candidates ?? []).filter((c) => pinnedSet.includes(show(c)));
        this.evaluator.staleDraws.set(slot, [...kept, ...pinnedSet.filter((t) => !kept.some((c) => show(c) === t))]);
      }
    }
  }

  private finish(pinned: ReadonlyMap<string, PinRecord>): void {
    const { findings, excluded } = typeCheck(this.program, this.sources);
    this.types.push(...this.program.findings, ...findings, ...safetyCheck(this.program));
    for (const st of this.program.statements) {
      const problem =
        this.domain.pattern !== undefined && this.program.preds.get(st.pred)?.valueType === "pattern"
          ? this.domain.pattern(plain(st.value))
          : undefined;
      if (problem !== undefined && !excluded.has(st.id)) {
        excluded.add(st.id);
        const column = (this.sources.get(st.file)?.split("\n")[st.line - 1] ?? "").indexOf("/") + 1;
        this.types.push({
          code: "type/bad-pattern",
          file: st.file,
          line: st.line,
          text:
            "the pattern /" + plain(st.value) + "/ at column " + Math.max(column, 1) + " does not parse: " + problem,
          severity: "error",
        });
      }
    }
    const kept = this.program.statements.filter((s) => !excluded.has(s.id));
    this.program.statements.splice(0, this.program.statements.length, ...kept);
    this.evaluator = this.makeEvaluator();
    this.resolveComputed(pinned);
    this.candidatesFromQueries();
    this.checkFills();
    this.checkHoleStatements();
    this.checkBases();
    this.evaluator = this.makeEvaluator();
  }

  /** A statement's or fill's argument that calls a function over slots, as `digest(body(p1))`,
   * holds the value the call had when the line first landed, while the line is unchanged. */
  private resolveComputed(pinned: ReadonlyMap<string, PinRecord>): void {
    const program = this.program;
    const computed = (v: Value): boolean =>
      typeof v !== "string" && v.t === "ctx" && program.fns.has(v.kind) && !program.contexts.has(v.kind);
    const term = (v: Value): Term =>
      typeof v !== "string" && v.t === "ctx" && (program.fns.has(v.kind) || program.preds.has(v.kind))
        ? { k: "call", f: v.kind, args: v.args.map(term) }
        : { k: "val", v };
    const landed = (pred: string, args: readonly Value[], ctx: Ctx): Value[] => {
      const name = "computed " + show(ctx) + " " + pred + "(" + args.map(show).join(", ") + ")";
      const env: Env = { vars: new Map(), ctx, coords: new Map(), held: new Map() };
      const values =
        pinned.get(name)?.args ?? args.map((a) => (computed(a) ? (this.evaluator.ground(term(a), env) ?? a) : a));
      this.pinRecords.set(name, { text: name, value: "holds", reads: [], args: values });
      return [...values];
    };
    for (const [i, st] of program.statements.entries()) {
      if (st.args.some(computed)) {
        program.statements[i] = { ...st, args: landed(st.pred, st.args, st.ctx) };
      }
    }
    for (const [i, f] of program.fills.entries()) {
      if (f.args.some(computed)) {
        program.fills[i] = { ...f, args: landed(f.pred, f.args, f.ctx) };
      }
    }
  }

  private functions(): Map<string, Fn> {
    return new Map([...builtins(), ...(this.domain.functions ?? [])]);
  }

  private makeEvaluator(): Evaluator {
    const ev = new Evaluator(this.program);
    if (this.domain.limits !== undefined) {
      ev.limits = this.domain.limits;
    }
    for (const [id, fn] of this.functions()) {
      ev.functions.set(id, fn);
    }
    ev.spanOf = spanFunction(ev);
    ev.functions.set("musai.kernel/written-before", writtenBeforeFunction(ev));
    ev.functions.set("musai.kernel/written-just-before", writtenJustBeforeFunction(ev));
    ev.drawIndex = (h, seed, size) => this.drawIndex(h as Hole, seed, size);
    return ev;
  }

  /** A hole whose candidates are a query's answer draws from that answer's first column. */
  private candidatesFromQueries(): void {
    this.program.holes.forEach((h, i) => {
      const only = h.candidates?.length === 1 ? h.candidates[0] : undefined;
      const call = typeof only === "string" ? /^([\w-]+)\(\)$/.exec(only) : null;
      if (call === null || !this.program.queries.has(call[1] as string)) {
        return;
      }
      const rows = this.view(call[1] as string, [], h.ctx);
      this.program.holes[i] = { ...h, candidates: rows.map((r) => r.row[0] as Value), query: call[1] as string };
    });
  }

  /** The draw's index, its predicate named with the vocabulary that declares it. */
  private drawIndex(h: Hole, seed: string, size: number): number {
    const vocabulary = this.program.preds.get(h.pred)?.vocabulary ?? "";
    return drawIndex({ ...h, pred: (vocabulary === "" ? "" : vocabulary + ".") + h.pred }, seed, size);
  }

  /** A base no document here states into reads as nothing, said once per build. */
  private checkBases(): void {
    const held = new Set(this.program.statements.map((s) => show(s.ctx)));
    const absent = new Map<string, { file: string; line: number }>();
    for (const s of this.program.statements) {
      const base = s.value;
      if (s.pred !== "bases" || typeof base === "string" || base.t !== "ctx" || held.has(show(base))) {
        continue;
      }
      if ((this.program.contexts.get(base.kind)?.derives.length ?? 0) === 0 && !absent.has(show(base))) {
        absent.set(show(base), { file: s.file, line: s.line });
      }
    }
    for (const [name, at] of absent) {
      this.types.push({
        code: "type/absent-base",
        file: at.file,
        line: at.line,
        text: name + " is a base this machine does not hold, read as no statements",
        severity: "lint",
      });
    }
  }

  /** Each fill against its hole: a filler the hole lists, a draw that names what it draws, and a
   * proposal set apart in the proposer's own context. */
  private checkFills(): void {
    const kept: FillDecl[] = [];
    for (const f of this.program.fills) {
      const hole = this.program.holes.find(
        (h) =>
          h.pred === f.pred &&
          show(h.ctx) === show(f.ctx) &&
          h.args.every((a, i) => show(a) === show(f.args[i] as Value)),
      );
      const [kind, ...rest] = f.by.split(/\s+/);
      const who = rest.join(" ");
      const settled = this.program.preds.get(f.pred)?.settledBy;
      if (hole === undefined && settled !== undefined) {
        // A run is listed by its recipe, an expression over the claim, so a run fills by kind.
        if (!settled.some((x) => x.kind === kind && (kind === "run" || x.who === who))) {
          this.fillFinding(f, "type/undeclared-filler", f.pred + " is settled by no filler " + f.by);
          continue;
        }
        if (f.value !== undefined) {
          this.program.addStatement({
            pred: f.pred,
            args: f.args,
            value: f.value,
            ctx: kind === "proposal" ? { t: "ctx", kind: "proposal", args: [f.ctx, rest.at(-1) ?? who] } : f.ctx,
            conds: f.conds,
            attrs: new Map(),
            file: f.file,
            line: f.line,
            derived: false,
            text: f.pred + "(" + f.args.map(show).join(", ") + ") = " + show(f.value),
          });
        }
        continue;
      }
      if (hole === undefined) {
        kept.push(f);
        continue;
      }
      const listed = hole.fillers.some((x) => x.kind === kind && (kind === "draw" || x.who === who));
      if (!listed) {
        this.fillFinding(f, "type/undeclared-filler", "the hole at " + f.pred + " lists no filler " + f.by);
        continue;
      }
      if (kind === "draw" && f.value !== undefined) {
        const candidates = [...(hole.candidates ?? [])].sort(byText);
        const drawn = candidates[this.drawIndex(hole, f.seed ?? "0", candidates.length)];
        if (drawn === undefined || show(drawn) !== show(f.value)) {
          this.fillFinding(
            f,
            "type/draw-mismatch",
            "the draw names " + show(f.value) + " where it draws " + (drawn === undefined ? "nothing" : show(drawn)),
          );
          continue;
        }
      }
      if (kind === "proposal" && f.value !== undefined) {
        const proposer = rest.at(-1) ?? who;
        this.program.addStatement({
          pred: f.pred,
          args: f.args,
          value: f.value,
          ctx: { t: "ctx", kind: "proposal", args: [f.ctx, proposer] },
          conds: f.conds,
          attrs: new Map(),
          file: f.file,
          line: f.line,
          derived: false,
          text: f.pred + "(" + f.args.map(show).join(", ") + ") = " + show(f.value),
        });
        continue;
      }
      kept.push(f);
    }
    this.program.fills.splice(0, this.program.fills.length, ...kept);
  }

  /** A statement into a hole's own slot names no filler the hole lists, so it is refused. */
  private checkHoleStatements(): void {
    const fills = new Set(this.program.fills.map((f) => f.file + ":" + f.line));
    const point = (c: Cond | undefined): string => (c?.k === "point" ? show(c.v) : "");
    const refused = new Set<number>();
    for (const st of this.program.statements) {
      if (st.derived || fills.has(st.file + ":" + st.line)) {
        continue;
      }
      const hole = this.program.holes.find(
        (h) =>
          h.pred === st.pred &&
          show(h.ctx) === show(st.ctx) &&
          h.args.length === st.args.length &&
          h.args.every((a, i) => show(a) === show(st.args[i] as Value)) &&
          [...h.conds].every(([d, c]) => point(c) === point(st.conds.get(d))),
      );
      if (hole === undefined) {
        continue;
      }
      const by = hole.fillers.map((f) => (f.kind + " " + f.who).trim()).join(", ");
      this.types.push({
        code: "type/undeclared-filler",
        file: st.file,
        line: st.line,
        text:
          st.text +
          " states the hole at " +
          hole.file +
          ":" +
          hole.line +
          (by === "" ? ", which nothing fills" : "; write it as a fill by " + by),
        severity: "error",
      });
      refused.add(st.id);
    }
    if (refused.size > 0) {
      const kept = this.program.statements.filter((s) => !refused.has(s.id));
      this.program.statements.splice(0, this.program.statements.length, ...kept);
    }
  }

  private fillFinding(f: FillDecl, code: string, text: string): void {
    const finding: Finding = { code, file: f.file, line: f.line, text, severity: "error" };
    this.types.push(finding);
  }

  /** Rebuilds the evaluator over the program as it stands. */
  refresh(): void {
    this.evaluator = this.makeEvaluator();
  }

  /** Whether a statement is one a document states, not a vocabulary's or a derive's. */
  documentStatement(s: Statement): boolean {
    return !s.derived && s.ctx.kind !== "vocabulary" && this.documentFiles.has(s.file);
  }

  /** A ground term's value, as `colour(p)` or `ref(cass, plan)`. */
  parseValue(text: string): Value {
    const env: Env = { vars: new Map(), ctx: this.homes[0] as Ctx, coords: new Map(), held: new Map() };
    const v = this.evaluator.ground(this.parseTerm(text), env);
    if (v === undefined) {
      throw new ParseError("not a ground value: " + text);
    }
    return v;
  }

  parseExpr(text: string, vars: string[] = []): Expr {
    const p = new ExprParser(text, new Set(vars), new Set(this.program.dims.keys()));
    p.infix = this.program.infixNames();
    const e = p.expr();
    if (!p.done) {
      throw new ParseError("the expression does not end where it should: " + p.rest());
    }
    return e;
  }

  parseTerm(text: string, vars: string[] = []): Term {
    const p = new ExprParser(text, new Set(vars), new Set(this.program.dims.keys()));
    return p.term();
  }

  /** An expression's value; a stale pin decides it only where reading the pin as open would
   * not give the same value. */
  truth(text: string, ctx?: Ctx): Truth {
    const e = this.parseExpr(text);
    const env: Env = { vars: new Map(), ctx: ctx ?? (this.homes[0] as Ctx), coords: new Map(), held: new Map() };
    const read = this.evaluator.truth(e, env);
    if (![...this.evaluator.pinValues.values()].some((p) => p.stale) && this.evaluator.staleDraws.size === 0) {
      return read;
    }
    this.evaluator.staleAs = "open";
    const unsure = this.evaluator.truth(e, env);
    this.evaluator.staleAs = "value";
    return read === unsure ? read : "stale";
  }

  /** The stated predicates a question reads, those assumed open and those asked who knows,
   * found without evaluating it; refused as `ask` refuses. */
  reads(text: string): Pick<Asked, "reads" | "assumedOpen" | "known"> {
    const where = this.question(text).where;
    const reads = predicatesRead(where, this.program);
    return {
      reads,
      assumedOpen: reads.filter((p) => this.program.preds.get(p)?.assume === "open"),
      known: predicatesKnown(where, this.program),
    };
  }

  /** The point a question's answer cannot move past: every place it reads lies at or before it,
   * so once the record is whole up to there, what comes after changes no row. */
  horizon(text: string): string | undefined {
    const where = this.question(text).where;
    const ats: { readonly term: Term; readonly dim: string; readonly edges: readonly Edge[] }[] = [];
    let unplaced = false;
    const reads = (t: Term): boolean =>
      t.k === "path" ||
      (t.k === "call" && (this.program.preds.has(t.f) || this.program.derives.has(t.f))) ||
      Object.values(t).some((v) => typeof v === "object" && v !== null && "k" in v && reads(v as Term));
    const walk = (e: Expr, edges: readonly Edge[], placed: boolean): void => {
      switch (e.k) {
        case "and": {
          const conjuncts = conjunctsOf(e);
          const here = [...edges, ...conjuncts.flatMap(edgesOf)];
          for (const c of conjuncts) {
            walk(c, here, placed);
          }
          return;
        }
        case "or":
          walk(e.a, edges, placed);
          walk(e.b, edges, placed);
          return;
        case "when":
          walk(e.c, edges, placed);
          walk(e.t, edges, placed);
          return;
        case "quant": {
          const conjuncts = [...(e.where === undefined ? [] : conjunctsOf(e.where)), ...conjunctsOf(e.body)];
          const here = [...edges, ...conjuncts.flatMap(edgesOf)];
          for (const c of conjuncts) {
            walk(c, here, placed);
          }
          return;
        }
        case "at":
          for (const [dim, term] of e.coords) {
            ats.push({ term, dim, edges });
          }
          walk(e.e, edges, true);
          return;
        case "not":
        case "stated":
        case "in":
        case "held":
        case "believes":
        case "knows":
        case "is":
          walk(e.e, edges, placed);
          return;
        case "cmp":
        case "has":
          unplaced ||= !placed && (reads(e.a) || reads(e.b));
          return;
        case "test":
        case "iskind":
          unplaced ||= !placed && reads(e.t);
          return;
        case "const":
          return;
      }
    };
    walk(where, edgesOf(where), false);
    if (unplaced || ats.length === 0) {
      return undefined;
    }
    const names = new Set([
      ...ats.flatMap(({ edges }) => edges.flatMap(([, later]) => (later.k === "name" ? [later.v] : []))),
      ...ats.flatMap(({ term }) => (term.k === "name" ? [term.v] : [])),
    ]);
    const dim = (ats[0] as { dim: string }).dim;
    if (ats.some((a) => a.dim !== dim)) {
      return undefined;
    }
    const bounds = (x: string): boolean =>
      ats.every(({ term, edges }) => {
        const bounded = new Set<string>();
        for (let grew = true; grew; ) {
          grew = false;
          for (const [early, later] of edges) {
            const under = (later.k === "name" && later.v === x) || (later.k === "var" && bounded.has(later.name));
            if (under && early.k === "var" && !bounded.has(early.name)) {
              bounded.add(early.name);
              grew = true;
            }
          }
        }
        if (term.k === "var") {
          return bounded.has(term.name);
        }
        return term.k === "name" && this.evaluator.le(dim, term.v, x);
      });
    const found = [...names].filter(bounds);
    return found.find((x) => found.every((y) => this.evaluator.le(dim, x, y)));
  }

  private question(text: string): { readonly where: Expr; readonly q: QueryDecl; readonly columns: string[] } {
    const where = this.parseExpr(text);
    const q: QueryDecl = {
      use: "query",
      name: "ask",
      params: [],
      result: "*",
      where,
      vocabulary: "",
      file: "",
      line: 0,
    };
    const columns = this.evaluator.resultColumns(q);
    const faults = questionFaults(where, columns, this.program, new Set(this.functions().keys()));
    if (faults.unknown.length > 0) {
      throw new ParseError("the question names what no vocabulary in scope declares: " + faults.unknown.join(", "));
    }
    if (faults.unbound.length > 0) {
      throw new ParseError("no positive test binds " + faults.unbound.map((c) => "?" + c).join(", "));
    }
    return { where, q, columns };
  }

  /** Asks an expression, its `?` variables the columns of its answer; refused where a column is
   * bound by no positive test or a name is declared nowhere in scope. */
  ask(text: string, ctx?: Ctx): Asked {
    const { where, q, columns } = this.question(text);
    const here = ctx ?? (this.homes[0] as Ctx);
    const whole = this.readsUnder(where, new Map(), here);
    const reads = predicatesRead(where, this.program);
    const assumedOpen = reads.filter((p) => this.program.preds.get(p)?.assume === "open");
    const known = predicatesKnown(where, this.program);
    if (columns.length === 0) {
      return {
        answer: this.truth(text, here),
        columns,
        rows: [],
        open: [],
        rests: whole.rests,
        unsettled: whole.unsettled,
        reads,
        assumedOpen,
        known,
      };
    }
    const { holds, open } = this.evaluator.rows(q, [], here);
    const row = (values: readonly Value[]): AskedRow & { unsettled: readonly Unsettled[] } => {
      const read = this.readsUnder(where, new Map(columns.map((c, i) => [c, values[i] as Value])), here);
      return { values: values.map(plain), rests: read.rests, unsettled: read.unsettled };
    };
    const sorted = (rows: readonly Value[][]): Value[][] =>
      [...rows].sort((a, b) => byText(a.map(show).join("\u0000"), b.map(show).join("\u0000")));
    const held = sorted(holds).map(row);
    const undecided = sorted(open).map(row);
    const unsettled = new Map([...undecided, ...held].flatMap((r) => r.unsettled).map((u) => [u.slot, u]));
    return {
      answer: holds.length > 0 ? "holds" : open.length > 0 ? "open" : "fails",
      columns,
      rows: held.map(({ values, rests }) => ({ values, rests })),
      open: undecided.map(({ values, rests }) => ({ values, rests })),
      rests: [],
      unsettled: [...unsettled.values()].sort((a, b) => byText(a.slot, b.slot)),
      reads,
      assumedOpen,
      known,
    };
  }

  /** The placed statements an evaluation of `where` reads, and the slots it leaves undecided. */
  private readsUnder(
    where: Expr,
    vars: ReadonlyMap<string, Value>,
    ctx: Ctx,
  ): { readonly rests: Place[]; readonly unsettled: Unsettled[] } {
    const env: Env = { vars, ctx, coords: new Map(), held: new Map() };
    const read = this.slotsRead(where, env);
    const placed: Statement[] = [];
    const explained = new Set<Statement>();
    const explain = (statements: readonly Statement[], depth: number): void => {
      for (const s of statements) {
        const support = s.file === "" ? this.evaluator.support.get(s) : undefined;
        if (s.file !== "") {
          placed.push(s);
        } else if (support !== undefined && depth < EXPLAIN_DEPTH && !explained.has(s)) {
          explained.add(s);
          const under = this.slotsRead(support.body, support.env);
          explain([...under.slots.flatMap(({ slot }) => slot.statements), ...under.cited], depth + 1);
        }
      }
    };
    explain([...read.slots.flatMap(({ slot }) => slot.statements), ...read.cited], 0);
    const rests = [...new Map(placed.map((s) => [s.file + ":" + s.line, { file: s.file, line: s.line }])).values()];
    return {
      rests: rests.sort((a, b) => byText(a.file, b.file) || a.line - b.line),
      unsettled: this.unsettled(read.slots),
    };
  }

  /** Each slot an evaluation reads, with what it holds there, and what a function cited. */
  private slotsRead(
    where: Expr,
    env: Env,
  ): {
    readonly slots: { readonly read: SlotRead; readonly slot: ReturnType<Evaluator["slot"]> }[];
    readonly cited: readonly Statement[];
  } {
    const { reads, cited } = this.evaluator.withReads(() => this.evaluator.truth(where, env));
    const slots = [...reads.values()].map(({ read }) => ({
      read,
      slot: this.evaluator.slot(
        read.ctx,
        read.pred,
        read.args,
        { ...env, ctx: read.ctx, coords: read.coords, held: read.held },
        "K",
      ),
    }));
    return { slots, cited };
  }

  /** Each slot read that a hole, a contest or an open assumption leaves undecided. */
  private unsettled(
    slots: readonly { readonly read: SlotRead; readonly slot: ReturnType<Evaluator["slot"]> }[],
  ): Unsettled[] {
    const out = new Map<string, Unsettled>();
    for (const { read, slot } of slots) {
      if (slot.state !== "hole" && slot.state !== "contested" && slot.state !== "open") {
        continue;
      }
      const name = read.pred + "(" + read.args.map(plain).join(", ") + ")";
      const hole = this.program.holes.find(
        (h) =>
          h.pred === read.pred &&
          show(h.ctx) === show(read.ctx) &&
          h.args.length === read.args.length &&
          h.args.every((a, i) => equal(a, read.args[i] as Value)),
      );
      const rests = [...slot.statements, ...(hole === undefined ? [] : [hole])]
        .filter((s) => s.file !== "")
        .map((s) => ({ file: s.file, line: s.line }));
      out.set(name + "|" + show(read.ctx), {
        slot: name,
        state: slot.state,
        values: slot.values
          .filter((v) => v !== OPEN)
          .map(plain)
          .sort((a, b) => byText(a, b)),
        fillers: (hole?.fillers ?? []).map((f) => f.kind + " " + f.who),
        rests: [...new Map(rests.map((r) => [r.file + ":" + r.line, r])).values()],
      });
    }
    return [...out.values()].sort((a, b) => byText(a.slot, b.slot));
  }

  /** Every finding the vocabularies declare, evaluated in each context the documents state into. */
  findings(options: { readonly possible?: boolean; readonly groups?: ReadonlySet<string> } = {}): EvalFinding[] {
    const out: EvalFinding[] = [];
    for (const ctx of this.homes) {
      for (const q of this.program.queries.values()) {
        if (q.use !== "finding" || (options.groups !== undefined && !options.groups.has(q.group ?? ""))) {
          continue;
        }
        for (const args of this.paramTuples(q)) {
          const { holds, open } = this.evaluator.rows(q, args, ctx);
          for (const row of holds) {
            out.push(this.finding(q, args, row, ctx, false));
          }
          if (options.possible) {
            for (const row of open) {
              out.push(this.finding(q, args, row, ctx, true));
            }
          }
        }
      }
    }
    return out;
  }

  /** Whether a finding's context is sealed from a party, who is then shown its count alone. */
  withheld(f: EvalFinding, party: Value): boolean {
    const decl = this.program.contexts.get(f.ctx.kind);
    if (decl?.sealedFrom === undefined) {
      return false;
    }
    const vars = new Map<string, Value>(decl.params.map((p, i) => [p.name, f.ctx.args[i] as Value]));
    const env: Env = { vars, ctx: f.ctx, coords: new Map(), held: new Map() };
    return [...this.evaluator.termValues(decl.sealedFrom, env, "K")].some(([v]) => show(v) === show(party));
  }

  /** The rows of a named query or view, a parameter not given ranging over its kind. */
  view(name: string, args: readonly Value[], ctx?: Ctx): ({ row: Value[]; text: string; rests: Place[] } & Place)[] {
    const q = this.program.queries.get(name);
    if (q === undefined) {
      return [];
    }
    const here = ctx ?? (this.homes[0] as Ctx);
    const tuples = args.length === 0 && q.params.length > 0 ? this.paramTuples(q) : [args];
    return tuples.flatMap((given) =>
      this.evaluator.rows(q, given, here).holds.map((row) => ({
        row,
        text: this.text(q, given, row, here),
        ...this.located(q, given, row, here),
      })),
    );
  }

  paramTuples(q: QueryDecl): Value[][] {
    let tuples: Value[][] = [[]];
    for (const p of q.params) {
      const domain = this.evaluator.domain(p.type);
      tuples = tuples.flatMap((t) => domain.map((v) => [...t, v]));
    }
    return tuples;
  }

  private rowVars(q: QueryDecl, args: readonly Value[], row: readonly Value[]): Map<string, Value> {
    const vars = new Map<string, Value>();
    for (const [i, p] of q.params.entries()) {
      vars.set(p.name, args[i] as Value);
    }
    for (const [i, c] of this.evaluator.resultColumns(q).entries()) {
      vars.set(c, row[i] as Value);
    }
    return vars;
  }

  private text(q: QueryDecl, args: readonly Value[], row: readonly Value[], ctx: Ctx): string {
    const vars = this.rowVars(q, args, row);
    return q.says === undefined
      ? q.name + "(" + [...args, ...row].map(show).join(", ") + ")"
      : this.evaluator.render(q.says, vars, ctx, (t, v) => this.parseTerm(t.replace(/^\?/, ""), v));
  }

  private finding(
    q: QueryDecl,
    args: readonly Value[],
    row: readonly Value[],
    ctx: Ctx,
    possible: boolean,
  ): EvalFinding {
    const values = [...args, ...row];
    const { rests, ...place } = this.located(q, args, row, ctx);
    const severity = (q.severity ?? "error") as Finding["severity"];
    return {
      code: q.name,
      name: q.name,
      ctx,
      file: place.file,
      line: place.line,
      text: this.text(q, args, row, ctx),
      severity: severity === "warning" || severity === "lint" ? severity : "error",
      ...(q.group === undefined ? {} : { group: q.group }),
      args: values.map(show),
      values,
      possible,
      rests,
    };
  }

  /** Where a row lands, on a statement about its first value where one exists, and all it
   * reads. */
  private located(q: QueryDecl, args: readonly Value[], row: readonly Value[], ctx: Ctx): Place & { rests: Place[] } {
    const read = this.reason(q, args, row, ctx);
    const lead = row[0] ?? args[0];
    const isAbout = (s: Statement): boolean =>
      lead !== undefined && s.file !== "" && s.args[0] !== undefined && equal(s.args[0], lead);
    const about = read.filter(isAbout);
    const own =
      about.find((s) => s.conds.size > 0) ?? about[0] ?? this.program.statements.find((s) => !s.derived && isAbout(s));
    const first = own ?? read.find((s) => s.conds.size > 0) ?? read[0];
    const declared = typeof lead === "string" ? this.program.declaredAt.get(lead) : undefined;
    const at = (s: Statement): Place => ({ file: s.file, line: s.line });
    const rests = [...new Map(read.map((s) => [s.file + ":" + s.line, at(s)])).values()];
    const span = this.spanOf(q, args, row, ctx);
    if (span !== undefined) {
      return { file: span.file, line: span.line, rests };
    }
    if (own === undefined && declared !== undefined && declared.file !== "") {
      return { file: declared.file, line: declared.line, rests };
    }
    return { ...(first === undefined ? this.place([...args, ...row]) : at(first)), rests };
  }

  /** The span a query's `located` names for a row, which places its finding over any statement. */
  private spanOf(q: QueryDecl, args: readonly Value[], row: readonly Value[], ctx: Ctx): Span | undefined {
    if (q.located === undefined) {
      return undefined;
    }
    const env: Env = { vars: this.rowVars(q, args, row), ctx, coords: new Map(), held: new Map() };
    for (const [v] of this.evaluator.termValues(q.located, env, "K")) {
      if (typeof v !== "string" && v.t === "span") {
        return v;
      }
    }
    return undefined;
  }

  /** The placed statements a finding's row reads in its reason, first read first. */
  private reason(q: QueryDecl, args: readonly Value[], row: readonly Value[], ctx: Ctx): Statement[] {
    const vars = this.rowVars(q, args, row);
    const env: Env = { vars, ctx, coords: new Map(), held: new Map() };
    const { reads, cited } = this.evaluator.withReads(() => this.evaluator.truth(q.where, env));
    const out: Statement[] = [];
    for (const { read } of reads.values()) {
      const ctxText = show(read.ctx);
      for (const x of this.statementsAbout(read.pred, read.args[0])) {
        if (
          x.file !== "" &&
          !out.includes(x) &&
          show(x.ctx) === ctxText &&
          x.args.length === read.args.length &&
          x.args.every((a, i) => equal(a, read.args[i] as Value)) &&
          [...x.conds].every(([d, c]) => {
            const v = read.coords.get(d);
            return c.k === "point" && v !== undefined && equal(c.v, v);
          })
        ) {
          out.push(x);
        }
      }
    }
    for (const x of cited) {
      if (x.file !== "" && !out.includes(x)) {
        out.push(x);
      }
    }
    return out;
  }

  private byPred: Map<string, Statement[]> | undefined;
  private bySubject: Map<string, Statement[]> | undefined;

  /** The statements of a predicate whose first argument may be `subject`; a number is compared,
   * having a second spelling, so its predicate's statements are all returned. */
  private statementsAbout(pred: string, subject: Value | undefined): readonly Statement[] {
    if (this.byPred === undefined || this.bySubject === undefined) {
      this.byPred = new Map();
      this.bySubject = new Map();
      const file = (index: Map<string, Statement[]>, k: string, x: Statement): void => {
        const list = index.get(k);
        if (list === undefined) {
          index.set(k, [x]);
        } else {
          list.push(x);
        }
      };
      for (const x of this.program.statements) {
        file(this.byPred, x.pred, x);
        if (x.args[0] !== undefined) {
          file(this.bySubject, x.pred + "\u0001" + key(x.args[0]), x);
        }
      }
    }
    if (subject === undefined || (typeof subject === "string" && numeric(subject))) {
      return this.byPred.get(pred) ?? [];
    }
    return this.bySubject.get(pred + "\u0001" + key(subject)) ?? [];
  }

  /** Where a finding lands: the statement sharing the longest run of its leading values, else the
   * first statement it cites. */
  private place(values: readonly Value[]): { file: string; line: number } {
    let best: { file: string; line: number } | undefined;
    let longest = 0;
    for (const s of this.program.statements) {
      let n = 0;
      while (n < s.args.length && n < values.length && equal(s.args[n] as Value, values[n] as Value)) {
        n++;
      }
      if (s.file !== "" && n > longest) {
        longest = n;
        best = { file: s.file, line: s.line };
      }
    }
    if (best !== undefined) {
      return best;
    }
    for (const v of values) {
      const s =
        typeof v === "string" || v.t !== "stmt" ? undefined : this.program.statements.find((x) => x.id === v.id);
      if (s !== undefined) {
        return { file: s.file, line: s.line };
      }
    }
    return { file: "", line: 0 };
  }
}

/** A document naming no vocabulary version, with the `uses` it was read against as its edit: on
 * its header line where it has one, else as a line of its own. */
function unversioned(
  doc: Source,
  all: readonly Source[],
  implied: Implied,
  versions: ReadonlyMap<string, string>,
): Finding | undefined {
  const version = versions.get(implied.vocabulary);
  if (version === undefined || !implied.files.test(doc.file)) {
    return undefined;
  }
  const lines = doc.text.split("\n");
  if (lines.some((l) => /^uses\s/.test(l))) {
    return undefined;
  }
  const uses = implied.vocabulary + "@" + version;
  const text = "this document names no vocabulary version; it was read against " + uses;
  const headerAt = lines.findIndex((l) => implied.header.test(l));
  if (headerAt < 0) {
    if (all.some((d) => d.text.split("\n").some((l) => implied.header.test(l)))) {
      return undefined;
    }
    const edit = { file: doc.file, line: 1, from: 1, to: 1, replacement: "uses " + uses + "\n" };
    return { code: "type/unversioned", file: doc.file, line: 1, text, severity: "lint", edits: [edit] };
  }
  const line = (lines[headerAt] as string).replace(/\s*(#.*)?$/, "");
  if (/\suses\s/.test(line)) {
    return undefined;
  }
  const end = line.length + 1;
  const edit = { file: doc.file, line: headerAt + 1, from: end, to: end, replacement: " uses " + uses };
  return { code: "type/unversioned", file: doc.file, line: headerAt + 1, text, severity: "lint", edits: [edit] };
}

type Hole = { pred: string; args: readonly Value[]; ctx: Ctx; conds: ReadonlyMap<string, { k: string; v?: Value }> };

/** The candidate a seeded draw picks (spec §8.4). */
export function drawIndex(h: Hole, seed: string, size: number): number {
  const conditions: Record<string, string> = {};
  for (const [d, c] of h.conds) {
    if (c.v !== undefined) {
      conditions[d] = show(c.v);
    }
  }
  const slot = { context: show(h.ctx), predicate: h.pred, arguments: h.args.map(show), conditions };
  const text = canonical({ hole: slot, seed });
  const n = new DataView(sha256(text).buffer).getBigUint64(0);
  return Number(n % BigInt(size));
}

export { OPEN };

type Json = string | readonly Json[] | { readonly [k: string]: Json };

/** RFC 8785 text of strings, arrays and objects, the only values a draw's slot holds. */
function canonical(v: Json): string {
  if (typeof v === "string") {
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) {
    return "[" + v.map(canonical).join(",") + "]";
  }
  const o = v as { readonly [k: string]: Json };
  const keys = Object.keys(o).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonical(o[k] as Json)).join(",") + "}";
}

/** An order test, earlier term first: `a before b` and `b after a` are both (a, b). */
type Edge = readonly [Term, Term];

function edgesOf(e: Expr): Edge[] {
  if (e.k !== "cmp" || (e.op !== "before" && e.op !== "after")) {
    return [];
  }
  return [e.op === "before" ? [e.a, e.b] : [e.b, e.a]];
}
