import { type Token, tokenize } from "./lex.js";

export type Term =
  | { readonly k: "var"; readonly name: string }
  | { readonly k: "name"; readonly v: string }
  | { readonly k: "lit"; readonly v: string }
  | { readonly k: "path"; readonly t: Term; readonly p: string }
  | { readonly k: "call"; readonly f: string; readonly args: readonly Term[] }
  | { readonly k: "agg"; readonly op: "count" | "sum" | "min" | "max"; readonly set: SetTerm }
  | SetTerm
  | { readonly k: "list"; readonly items: readonly Term[] }
  | { readonly k: "tuple"; readonly items: readonly Term[] }
  | { readonly k: "join"; readonly members: readonly Term[] }
  | { readonly k: "val"; readonly v: import("./values.js").Value }
  | { readonly k: "this" }
  | { readonly k: "here" }
  | { readonly k: "wild" };

export interface SetTerm {
  readonly k: "setterm";
  readonly t: Term;
  readonly binders: readonly Binder[];
  readonly where?: Expr;
}

export interface Binder {
  readonly v: string;
  readonly set?: Term;
  readonly type?: string;
}

export type Expr =
  | { readonly k: "and" | "or"; readonly a: Expr; readonly b: Expr }
  | { readonly k: "not"; readonly e: Expr }
  | { readonly k: "when"; readonly c: Expr; readonly t: Expr }
  | {
      readonly k: "quant";
      readonly q: "every" | "some" | "no";
      readonly binders: readonly Binder[];
      readonly where?: Expr;
      readonly body: Expr;
    }
  | { readonly k: "in"; readonly ctx: Term; readonly e: Expr }
  | { readonly k: "at"; readonly e: Expr; readonly coords: readonly (readonly [string, Term])[] }
  | { readonly k: "held"; readonly e: Expr; readonly point: Term }
  | { readonly k: "believes" | "knows"; readonly who: Term; readonly e: Expr }
  | { readonly k: "stated"; readonly e: Expr }
  | { readonly k: "is"; readonly e: Expr; readonly value: "holds" | "fails" | "open" | "stale" }
  | { readonly k: "iskind"; readonly t: Term; readonly kind: string }
  | { readonly k: "cmp"; readonly op: string; readonly a: Term; readonly b: Term }
  | { readonly k: "has"; readonly a: Term; readonly b: Term }
  | { readonly k: "test"; readonly t: Term }
  | { readonly k: "const"; readonly v: boolean };

export class ParseError extends Error {
  readonly column?: number;

  constructor(message: string, column?: number) {
    super(message);
    if (column !== undefined) {
      this.column = column;
    }
  }
}

const RELATIONS = ["=", "!=", "<", "<=", ">", ">=", "before", "after", "within"];
const VALUES = ["holds", "fails", "open", "stale"];
const STOP = new Set(["and", "or", "then", "where", "says", "severity", "for", "in", "at", "held", "is", "has"]);

/** Parses expressions and terms over one token stream. Bare names that `vars` holds are
 * variables; every other bare name is a constant. */
export class ExprParser {
  private i = 0;
  readonly tokens: Token[];
  readonly text: string;
  readonly vars: Set<string>;
  readonly dimensions: ReadonlySet<string>;

  constructor(
    text: string,
    vars: Set<string> = new Set(),
    dimensions: ReadonlySet<string> = new Set(),
    tokens?: Token[],
  ) {
    this.text = text;
    this.vars = vars;
    this.dimensions = dimensions;
    this.tokens = tokens ?? tokenize(text);
  }

  get done(): boolean {
    return this.i >= this.tokens.length;
  }

  get position(): number {
    return this.i;
  }

  set position(at: number) {
    this.i = at;
  }

  peek(offset = 0): Token | undefined {
    return this.tokens[this.i + offset];
  }

  is(value: string, offset = 0): boolean {
    const t = this.peek(offset);
    return t !== undefined && t.value === value && (t.kind === "punct" || t.kind === "name") && !t.quoted;
  }

  take(value?: string): Token {
    const t = this.tokens[this.i];
    if (t === undefined) {
      throw new ParseError("the line ends where " + (value ?? "more") + " is expected");
    }
    if (value !== undefined && !(t.value === value && !t.quoted)) {
      throw new ParseError('"' + value + '" is expected, "' + t.value + '" is read', t.at + 1);
    }
    this.i++;
    return t;
  }

  accept(value: string): boolean {
    if (this.is(value)) {
      this.i++;
      return true;
    }
    return false;
  }

  name(): string {
    const t = this.take();
    if (t.kind !== "name" && t.kind !== "text" && t.kind !== "number" && t.kind !== "date") {
      throw new ParseError('a name is expected, "' + t.value + '" is read', t.at + 1);
    }
    return t.value;
  }

  rest(): string {
    const t = this.peek();
    return t === undefined ? "" : this.text.slice(t.at);
  }

  expr(): Expr {
    let left = this.andExpr();
    while (this.accept("or")) {
      left = { k: "or", a: left, b: this.andExpr() };
    }
    return left;
  }

  private andExpr(): Expr {
    let left = this.unary();
    while (this.accept("and")) {
      left = { k: "and", a: left, b: this.unary() };
    }
    return left;
  }

  private unary(): Expr {
    if (this.accept("not")) {
      return { k: "not", e: this.unary() };
    }
    if (this.is("for") && this.is("every", 1)) {
      this.i += 2;
      return this.quantifier("every");
    }
    if ((this.is("some") || this.is("no")) && this.quantifierAhead()) {
      const q = this.take().value as "some" | "no";
      return this.quantifier(q);
    }
    if (this.is("when")) {
      this.take();
      const c = this.expr();
      this.take("then");
      return { k: "when", c, t: this.expr() };
    }
    if (this.is("in") && !this.is("(", 1)) {
      this.take();
      const ctx = this.term();
      this.take(":");
      return { k: "in", ctx, e: this.unary() };
    }
    return this.postfix(this.primary());
  }

  private quantifierAhead(): boolean {
    const t = this.peek(1);
    const u = this.peek(2);
    return (
      t !== undefined &&
      (t.kind === "name" || t.kind === "var") &&
      u !== undefined &&
      (u.value === "in" || u.value === ":" || u.value === ",")
    );
  }

  private quantifier(q: "every" | "some" | "no"): Expr {
    const binders = this.binders();
    const where = this.accept("where") ? this.expr() : undefined;
    this.take(":");
    const body = this.expr();
    for (const b of binders) {
      this.vars.delete(b.v);
    }
    return { k: "quant", q, binders, ...(where === undefined ? {} : { where }), body };
  }

  binders(): Binder[] {
    const binders: Binder[] = [];
    do {
      const t = this.take();
      const v = t.value;
      if (this.accept("in")) {
        const set = this.term();
        binders.push({ v, set });
      } else if (this.is(":") && this.peek(1)?.kind === "name" && this.isTypeAhead()) {
        this.take(":");
        binders.push({ v, type: this.name() });
      } else {
        binders.push({ v });
      }
      this.vars.add(v);
    } while (this.accept(","));
    return binders;
  }

  private isTypeAhead(): boolean {
    // `x: kind` binds a type when the kind is followed by `,`, `where` or `:`.
    const after = this.peek(2);
    return after !== undefined && (after.value === "," || after.value === "where" || after.value === ":");
  }

  private postfix(e: Expr): Expr {
    for (;;) {
      if (this.is("at") && this.coordsAhead()) {
        this.take();
        e = { k: "at", e, coords: this.coords() };
        continue;
      }
      if (this.is("held") && this.is("at", 1)) {
        this.i += 2;
        e = { k: "held", e, point: this.term() };
        continue;
      }
      if (this.is("is") && VALUES.includes(this.peek(1)?.value ?? "") && !this.peek(1)?.quoted) {
        this.take();
        e = { k: "is", e, value: this.take().value as "holds" };
        continue;
      }
      return e;
    }
  }

  private coordsAhead(): boolean {
    const d = this.peek(1);
    return d !== undefined && d.kind === "name" && this.is(":", 2);
  }

  coords(): [string, Term][] {
    const coords: [string, Term][] = [];
    do {
      const d = this.name();
      this.take(":");
      coords.push([d, this.term()]);
    } while (this.is(",") && this.peek(1)?.kind === "name" && this.is(":", 2) && this.i++ >= 0);
    return coords;
  }

  private primary(): Expr {
    if (this.is("(")) {
      const save = this.i;
      this.take("(");
      try {
        const e = this.expr();
        if (this.accept(")") && !this.relationNext()) {
          return e;
        }
      } catch {
        // A parenthesis may open a tuple term instead.
      }
      this.i = save;
    }
    if (this.is("true") && !this.relationNext(1)) {
      this.take();
      return { k: "const", v: true };
    }
    if (this.is("false") && !this.relationNext(1)) {
      this.take();
      return { k: "const", v: false };
    }
    if (this.is("stated")) {
      this.take();
      return { k: "stated", e: this.postfix(this.primary()) };
    }
    const a = this.term();
    if (this.is("believes") || this.is("knows")) {
      const k = this.take().value as "believes" | "knows";
      return { k, who: a, e: this.primary() };
    }
    if (this.is("is") && this.peek(1)?.kind === "name" && !VALUES.includes(this.peek(1)?.value ?? "")) {
      this.take();
      return { k: "iskind", t: a, kind: this.name() };
    }
    if (this.accept("has")) {
      return { k: "has", a, b: this.term() };
    }
    const op = this.peek();
    if (op !== undefined && RELATIONS.includes(op.value) && !op.quoted) {
      this.take();
      const b = this.term();
      return { k: "cmp", op: op.value, a, b: op.value === "=" || op.value === "!=" ? this.words(b) : b };
    }
    if (op !== undefined && op.kind === "name" && !op.quoted && this.vars.size >= 0 && this.isInfix(op.value)) {
      this.take();
      return { k: "test", t: { k: "call", f: this.rename(op.value), args: [a, this.term()] } };
    }
    return { k: "test", t: a };
  }

  /** A bare name followed by more bare words, up to a keyword, is one text. */
  private words(first: Term): Term {
    if (first.k !== "name") {
      return first;
    }
    let v = first.v;
    for (let t = this.peek(); t !== undefined && t.kind === "name" && !t.quoted; t = this.peek()) {
      if (STOP.has(t.value) || this.isInfix(t.value) || RELATIONS.includes(t.value) || this.peek(1)?.value === ".") {
        break;
      }
      v += " " + this.take().value;
    }
    return v === first.v ? first : { k: "lit", v };
  }

  /** The name a predicate's reference reads in the parsed text's scope; set by the program. */
  rename: (name: string) => string = (name) => name;

  /** Infix predicates a vocabulary declares; set by the program. */
  infix: ReadonlySet<string> = new Set();

  private isInfix(name: string): boolean {
    return this.infix.has(name);
  }

  private relationNext(offset = 0): boolean {
    const t = this.peek(offset);
    return t !== undefined && !t.quoted && (RELATIONS.includes(t.value) || t.value === "has");
  }

  term(): Term {
    let t = this.atom();
    for (;;) {
      if (this.is(".") && this.peek(1)?.kind === "name" && !this.peek(1)?.spaced) {
        this.take();
        t = { k: "path", t, p: this.rename(this.take().value) };
        continue;
      }
      return t;
    }
  }

  private atom(): Term {
    const t = this.take();
    if (t.kind === "punct") {
      if (t.value === "(") {
        const items = [this.term()];
        while (this.accept(",")) {
          items.push(this.term());
        }
        this.take(")");
        return items.length === 1 ? (items[0] as Term) : { k: "tuple", items };
      }
      if (t.value === "[") {
        const items: Term[] = [];
        if (!this.is("]")) {
          do {
            items.push(this.term());
          } while (this.accept(","));
        }
        this.take("]");
        return { k: "list", items };
      }
      if (t.value === "{") {
        return this.setTerm();
      }
      if (t.value === "-") {
        const n = this.take();
        return { k: "lit", v: "-" + n.value };
      }
      throw new ParseError('a term is expected, "' + t.value + '" is read', t.at + 1);
    }
    if (t.kind === "var") {
      this.vars.add(t.value);
      return { k: "var", name: t.value };
    }
    if (t.kind === "text") {
      return { k: "lit", v: t.value };
    }
    if (t.kind !== "name") {
      return { k: "lit", v: t.value };
    }
    const word = t.value;
    if (word === "this") {
      return { k: "this" };
    }
    if (word === "here") {
      return { k: "here" };
    }
    if (word === "_") {
      return { k: "wild" };
    }
    if ((word === "count" || word === "sum" || word === "min" || word === "max") && this.is("{")) {
      this.take("{");
      return { k: "agg", op: word, set: this.setTerm() };
    }
    if (this.is("(") && !this.peek()?.spaced) {
      this.take("(");
      const args: Term[] = [];
      if (!this.is(")")) {
        do {
          args.push(this.term());
        } while (this.accept(","));
      }
      this.take(")");
      return { k: "call", f: this.rename(word), args };
    }
    if (this.is("+") && !this.peek()?.spaced && this.peek(1)?.kind === "name") {
      const members: Term[] = [{ k: "name", v: word }];
      while (this.is("+") && !this.peek()?.spaced) {
        this.take();
        members.push({ k: "name", v: this.take().value });
      }
      return { k: "join", members };
    }
    if (this.vars.has(word)) {
      return { k: "var", name: word };
    }
    return { k: "name", v: word };
  }

  private setTerm(): SetTerm {
    // `{ t for x in S where e }`: the binders are parsed before the term that uses them.
    const start = this.i;
    let depth = 0;
    let j = this.i;
    for (; j < this.tokens.length; j++) {
      const v = this.tokens[j]?.value;
      if (v === "{" || v === "(" || v === "[") {
        depth++;
      } else if (v === "}" || v === ")" || v === "]") {
        if (depth === 0) {
          break;
        }
        depth--;
      } else if (v === "for" && depth === 0) {
        break;
      }
    }
    this.i = j;
    this.take("for");
    const binders = this.binders();
    const where = this.accept("where") ? this.expr() : undefined;
    this.take("}");
    const end = this.i;
    this.i = start;
    const t = this.term();
    this.i = end;
    for (const b of binders) {
      this.vars.delete(b.v);
    }
    return { k: "setterm", t, binders, ...(where === undefined ? {} : { where }) };
  }
}
