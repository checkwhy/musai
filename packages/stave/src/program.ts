import { type Binder, type Expr, ExprParser, ParseError, type Term } from "./expr.js";
import {
  compareSpec,
  type Element,
  type FormDecl,
  headCursor,
  type Match,
  matchForm,
  parsePattern,
  type SlotClass,
} from "./forms.js";
import { type Finding, LexError, type Line, openAtEnd, readLines, splitAttributes, tokenize } from "./lex.js";
import { nearest } from "./near.js";
import { type Ctx, plain, type Value } from "./values.js";

export interface Param {
  readonly name: string;
  readonly type: string;
  readonly many: boolean;
  /** Whether the parameter is written with no kind, so only its body can make it safe. */
  readonly untyped?: true;
}

export interface PredDecl {
  readonly name: string;
  readonly params: readonly Param[];
  readonly valueType: string;
  readonly flag: boolean;
  readonly card: "one" | "many" | "sum";
  readonly over: readonly string[];
  readonly persistence?: string;
  readonly change: "free" | "caused";
  readonly assume: "closed" | "open";
  /** Assumed open, the spans of a dimension its source was read through for it, first and last. */
  readonly covered?: readonly (readonly [string, string])[];
  readonly infix: boolean;
  readonly keyedBy?: string;
  readonly means?: string;
  /** The fillers that settle a statement of it asserted as a claim; unfilled, it reads a hole. */
  readonly settledBy?: readonly Filler[];
  readonly file: string;
  readonly line: number;
  readonly part: boolean;
  /** The vocabulary that declares it, empty for a document's own. */
  readonly vocabulary: string;
}

export interface Filler {
  readonly kind: string;
  readonly who: string;
}

export interface DimDecl {
  readonly name: string;
  readonly type: string;
  readonly of?: string;
  readonly orderBy: readonly string[];
  readonly order?: string;
  readonly persistence: string;
  readonly metric: boolean;
  readonly fallback?: string;
}

export interface KindDecl {
  readonly name: string;
  readonly parent?: string;
  readonly open: boolean;
}

export interface FnDecl {
  readonly name: string;
  readonly params: readonly Param[];
  readonly result: string;
  readonly many: boolean;
  readonly by: string;
  readonly steps: number;
}

export interface DeriveDecl {
  readonly name: string;
  readonly params: readonly Param[];
  readonly body: Expr;
  readonly file: string;
  readonly line: number;
}

export interface CtxDerive {
  readonly args: readonly Term[];
  readonly coords: readonly (readonly [string, Term])[];
  readonly held?: Term;
  readonly body: Expr;
  readonly vars: readonly string[];
  readonly file: string;
  readonly line: number;
}

export interface CtxDecl {
  readonly name: string;
  readonly params: readonly Param[];
  readonly over?: Term;
  readonly heldBy?: Term;
  /** The dimension a mind holds its beliefs along, empty for a mind with no clock. */
  readonly mind?: string;
  readonly sealedFrom?: Term;
  readonly derives: CtxDerive[];
}

export interface QueryDecl {
  readonly use: "query" | "finding" | "view" | "opening" | "brief";
  readonly name: string;
  readonly params: readonly Param[];
  readonly result: readonly Param[] | "*";
  readonly where: Expr;
  readonly says?: string;
  readonly severity?: string;
  readonly group?: string;
  readonly located?: Term;
  readonly level?: string;
  readonly vocabulary: string;
  readonly file: string;
  readonly line: number;
}

export type Cond =
  /** `line` is where a block wrote the coordinate, when a block did. */
  | { readonly k: "point"; readonly v: Value; readonly line?: number }
  | { readonly k: "from"; readonly v: Value }
  | { readonly k: "until"; readonly v: Value }
  | { readonly k: "range"; readonly a: Value; readonly b: Value }
  | { readonly k: "set"; readonly vs: readonly Value[] }
  | { readonly k: "except"; readonly c: Cond }
  | { readonly k: "any" };

export interface Statement {
  readonly id: number;
  readonly pred: string;
  readonly args: readonly Value[];
  readonly value: Value;
  readonly ctx: Ctx;
  readonly conds: ReadonlyMap<string, Cond>;
  readonly attrs: ReadonlyMap<string, string>;
  readonly file: string;
  readonly line: number;
  readonly held?: Value;
  readonly derived: boolean;
  readonly text: string;
}

export interface HoleFamily {
  readonly pred: string;
  readonly fillers: readonly Filler[];
  readonly file: string;
  readonly line: number;
}

export interface HoleDecl {
  readonly pred: string;
  readonly args: readonly Value[];
  readonly ctx: Ctx;
  readonly conds: ReadonlyMap<string, Cond>;
  readonly fillers: readonly Filler[];
  readonly candidates?: readonly Value[];
  /** The query whose answer is the candidate set, when one is. */
  readonly query?: string;
  readonly file: string;
  readonly line: number;
}

export interface FillDecl {
  readonly pred: string;
  readonly args: readonly Value[];
  readonly value?: Value;
  readonly ctx: Ctx;
  readonly conds: ReadonlyMap<string, Cond>;
  readonly by: string;
  readonly seed?: string;
  readonly file: string;
  readonly line: number;
}

export interface ExampleDecl {
  readonly vocabulary: string;
  readonly name: string;
  readonly body: Line[];
  readonly file: string;
  readonly line: number;
}

/** A tree of lines by indentation. */
export interface Node {
  readonly line: Line;
  readonly children: Node[];
}

export function tree(lines: readonly Line[]): Node[] {
  const roots: Node[] = [];
  const stack: Node[] = [];
  for (const line of lines) {
    const node: Node = { line, children: [] };
    while (stack.length > 0 && (stack.at(-1) as Node).line.indent >= line.indent) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(node);
    } else {
      (stack.at(-1) as Node).children.push(node);
    }
    stack.push(node);
  }
  return roots;
}

const CONTINUES = /^(;|->|and\b|or\b|then\b|\[|\{|\(|&|\|)/;

/** The text of a core item and the continuation lines it takes, with what remains its children. */
function joinCore(node: Node, all: boolean): { text: string; children: Node[] } {
  let text = node.line.text;
  const children: Node[] = [];
  const flatten = (n: Node): void => {
    text += " " + n.line.text.trim();
    n.children.forEach(flatten);
  };
  for (const child of node.children) {
    const trimmed = child.line.text.trim();
    if (all || openAtEnd(text) || /[,\\]$/.test(text.trimEnd()) || (children.length === 0 && CONTINUES.test(trimmed))) {
      text = text.replace(/\\$/, "");
      flatten(child);
    } else {
      children.push(child);
    }
  }
  return { text: text.trim(), children };
}

const RESERVED_STARTS = new Set([
  "vocabulary",
  "uses",
  "dimension",
  "kind",
  "predicate",
  "function",
  "operation",
  "derive",
  "query",
  "finding",
  "view",
  "opening",
  "brief",
  "context",
  "hole",
  "fill",
  "filler",
  "form",
  "token",
  "join",
  "same",
  "rank",
  "example",
  "migration",
  "channel",
  "unsay",
  "pin",
  "in",
  "at",
]);

export interface Scope {
  readonly ctx: Ctx;
  readonly conds: ReadonlyMap<string, Cond>;
  readonly block?: { readonly name: string; readonly slots: ReadonlyMap<string, Match> };
  /** Whether lines come from a form's expansion. */
  readonly expanded: boolean;
}

export interface Pending {
  readonly text: string;
  readonly scope: Scope;
  readonly file: string;
  readonly line: number;
  readonly expanded: boolean;
  readonly children: readonly Node[];
}

const KERNEL_ATTRIBUTES = ["until", "voice", "from", "note", "because", "name", "held", "key"];

export class Program {
  readonly dims = new Map<string, DimDecl>();
  readonly kinds = new Map<string, KindDecl>();
  readonly preds = new Map<string, PredDecl>();
  readonly fns = new Map<string, FnDecl>();
  readonly derives = new Map<string, DeriveDecl[]>();
  readonly contexts = new Map<string, CtxDecl>();
  readonly queries = new Map<string, QueryDecl>();
  readonly forms: FormDecl[] = [];
  readonly tokenClasses = new Map<string, readonly Element[]>();
  readonly holes: HoleDecl[] = [];
  /** Holes over typed parameters: every slot of the predicate is one until a fill decides it. */
  readonly holeFamilies = new Map<string, HoleFamily>();
  readonly fills: FillDecl[] = [];
  readonly examples: ExampleDecl[] = [];
  readonly statements: Statement[] = [];
  readonly isa = new Map<string, Set<string>>();
  /** Where each thing was first declared, and how many statements were read by then. */
  readonly declaredAt = new Map<string, { file: string; line: number; read: number }>();
  readonly sames = new Map<string, string>();
  readonly samePredicates = new Map<string, string>();
  readonly ranks: string[] = [];
  /** Each `pin <name>: <expr>`, by its name. */
  readonly pins = new Map<string, { expr: string; ctx: Ctx; file: string; line: number }>();
  readonly unsaid: { ctx: Ctx; pred?: string; args: Value[]; conds: ReadonlyMap<string, Cond>; thing?: Value }[] = [];
  readonly channels: DeriveDecl[] = [];
  readonly findings: Finding[] = [];
  readonly vocabularies = new Map<string, string>();
  readonly fillers = new Map<string, { holds: Expr; fails: Expr }>();
  /** Lines no form and no core item reads. */
  readonly unread: { file: string; line: number; text: string }[] = [];
  joinFunction?: string;
  private nextId = 1;
  private formOrder = 0;
  /** The context a document states into, by file. */
  readonly homes = new Map<string, Ctx>();
  /** Markdown fence names a document is read inside, besides `stave`. */
  fences: readonly string[] = [];

  /** Pure functions a statement's ground terms may call, by contribution id. */
  readonly groundFunctions = new Map<string, (args: readonly Value[]) => Value | undefined>();

  /** Loads a vocabulary or a document. */
  load(file: string, source: string, defaultCtx?: Ctx): void {
    const lines = readLines(file, source, this.findings, this.fences);
    this.sourceLines.set(file, source.replace(/\r\n?/g, "\n").split("\n"));
    const nodes = tree(lines);
    const vocabulary = /^vocabulary\s+([\w.-]+)@/m.exec(source)?.[1];
    const home: Ctx =
      vocabulary !== undefined
        ? { t: "ctx", kind: "vocabulary", args: [vocabulary] }
        : (defaultCtx ?? this.homes.get(file) ?? { t: "ctx", kind: "workspace", args: ["w"] });
    const scope: Scope = { ctx: home, conds: new Map(), expanded: false };
    this.vocabulary = vocabulary ?? "";
    this.items(nodes, scope, undefined, file);
  }

  /** A statement a filler supplies, as a line of the fill would state it. */
  addStatement(st: Omit<Statement, "id">): void {
    this.statements.push({ ...st, id: this.nextId++ });
  }

  infixNames(): Set<string> {
    return new Set([...this.preds.values()].filter((p) => p.infix).map((p) => this.shown(p.name)));
  }

  private vocabulary = "";

  items(nodes: readonly Node[], scope: Scope, blockForm: string | undefined, file: string): void {
    for (const node of nodes) {
      this.item(node, scope, blockForm, file);
    }
  }

  private item(node: Node, scope: Scope, blockForm: string | undefined, file: string): void {
    const text = node.line.text.trim();
    const first = /^[^\s(]+/.exec(text)?.[0] ?? "";
    if (blockForm !== undefined || !RESERVED_STARTS.has(first) || first === "in" || first === "at") {
      if (blockForm !== undefined || !RESERVED_STARTS.has(first)) {
        if (this.tryForms(node, scope, blockForm, file)) {
          return;
        }
      }
      if (this.tryCore(node, scope, file)) {
        return;
      }
      this.unreadLine(node, file);
      return;
    }
    if (this.tryCore(node, scope, file)) {
      return;
    }
    if (this.tryForms(node, scope, blockForm, file)) {
      return;
    }
    this.unreadLine(node, file);
  }

  private unreadLine(node: Node, file: string): void {
    this.unread.push({ file, line: node.line.no, text: node.line.text.trim() });
    if (openAtEnd(joinCore(node, false).text)) {
      this.findings.push({
        code: "lex/unclosed",
        file,
        line: node.line.no,
        text: "a bracket or a quote this line opens is still open where its block ends",
        severity: "error",
      });
      return;
    }
    this.findings.push({
      code: "parse/unread",
      file,
      line: node.line.no,
      text: "no form and no core item reads this line: " + node.line.text.trim(),
      severity: "error",
    });
  }

  private formsIn(blockForm: string | undefined): FormDecl[] {
    return this.forms.filter((f) =>
      blockForm === undefined ? f.inside.length === 0 : f.inside.includes(blockForm) || f.inside.length === 0,
    );
  }

  private tryForms(node: Node, scope: Scope, blockForm: string | undefined, file: string): boolean {
    let text = node.line.text.trim();
    const children = [...node.children];
    while (text.endsWith("\\") && children.length > 0) {
      text = text.slice(0, -1) + " " + (children.shift() as Node).line.text.trim();
    }
    const { head, parts } = splitAttributes(text);
    let best: ReturnType<typeof matchForm>;
    let tie: FormDecl | undefined;
    const cursor = headCursor(head.trim(), this.tokenClasses);
    if (cursor === undefined) {
      return false;
    }
    for (const form of this.formsIn(blockForm)) {
      const found = matchForm(form, cursor);
      if (found === undefined) {
        continue;
      }
      if (best === undefined) {
        best = found;
        tie = undefined;
        continue;
      }
      const c = compareSpec(found.spec, best.spec);
      if (c > 0 || (c === 0 && found.spec.length > best.spec.length)) {
        best = found;
        tie = undefined;
      } else if (c === 0 && found.spec.length === best.spec.length && found.form.vocabulary === best.form.vocabulary) {
        tie = found.form;
      }
    }
    if (best === undefined) {
      return false;
    }
    if (tie !== undefined) {
      this.findings.push({
        code: "type/ambiguous-form",
        file,
        line: node.line.no,
        text: "forms " + best.form.name + " and " + tie.name + " both read this line",
        severity: "error",
      });
      return true;
    }
    const attributes = new Map<string, string>();
    for (const part of parts) {
      const t = part.text.trim();
      const m = /^([\p{L}\p{N}_][\p{L}\p{N}_'-]*)\s*(.*)$/su.exec(t);
      if (m === null) {
        continue;
      }
      if (attributes.has(m[1] as string)) {
        this.findings.push({
          code: "lex/attribute-twice",
          file,
          line: node.line.no,
          text: "attribute " + m[1] + " appears twice",
          severity: "error",
        });
        continue;
      }
      attributes.set(m[1] as string, (m[2] as string).trim());
    }
    this.expandForm(best.form, best.slots, attributes, node, children, scope, file);
    return true;
  }

  private expandForm(
    form: FormDecl,
    slots: Map<string, Match>,
    attributes: Map<string, string>,
    node: Node,
    children: readonly Node[],
    scope: Scope,
    file: string,
  ): void {
    const all = new Map(slots);
    const passThrough: string[] = [];
    for (const [key, value] of attributes) {
      const cls = form.attributes.get(key);
      if (cls !== undefined) {
        all.set(key, attributeMatch(value, cls, this.tokenClasses));
        if (!form.means.some((m) => m.includes("{" + key + "}") || m.includes("{" + key + "."))) {
          passThrough.push(key + " " + value);
        }
      } else if (KERNEL_ATTRIBUTES.includes(key)) {
        passThrough.push(key + " " + value);
      } else {
        this.findings.push({
          code: "type/undeclared-attribute",
          file,
          line: node.line.no,
          text: "attribute " + key + " is declared by neither the kernel nor form " + form.name,
          severity: "error",
        });
      }
    }
    if (scope.block !== undefined) {
      for (const [k, v] of scope.block.slots) {
        all.set("block." + k, v);
      }
    }
    for (const [k, m] of all) {
      const resolved = this.labelled(m);
      if (resolved !== m) {
        all.set(k, resolved);
      }
    }
    const lines: string[] = [];
    for (const means of form.means) {
      lines.push(...expandMeans(means, all, form, this.joinFunction !== undefined));
    }
    let passed = false;
    const blockScope = (): Scope => {
      const blockSlots = new Map<string, Match>();
      for (const [k, v] of slots) {
        blockSlots.set(k, v);
      }
      for (const [target, source] of form.binds) {
        const m = all.get(source);
        if (m !== undefined) {
          blockSlots.set(target, m);
        }
      }
      return {
        ...scope,
        block: { name: form.opens ?? form.name, slots: blockSlots },
      };
    };
    let childScope = scope;
    for (const line of lines) {
      let text = line;
      if (!passed && passThrough.length > 0 && !/^(at|in)\s/.test(line) && !/\bis\s+[\p{L}-]+$/u.test(line)) {
        text = line + " ; " + passThrough.join(" ; ");
        passed = true;
      }
      if (/^at\s/.test(text) && form.opens !== undefined) {
        const conds = this.parseCoordsLine(text.slice(3), file, node.line.no);
        childScope = { ...scope, conds: new Map([...scope.conds, ...conds]) };
        continue;
      }
      const sub = tree(
        text.split("\n").map((t, i) => ({
          file,
          no: node.line.no,
          indent: i === 0 ? 0 : (/^ */.exec(t)?.[0].length ?? 0) + 2,
          text: t,
          raw: t,
        })),
      );
      for (const n of sub) {
        if (!this.tryCore(n, { ...scope, expanded: true }, file)) {
          this.findings.push({
            code: "parse/expansion",
            file,
            line: node.line.no,
            text: "form " + form.name + " expands to a line no core item reads: " + text,
            severity: "error",
          });
        }
      }
    }
    if (form.opens !== undefined) {
      const bs = blockScope();
      this.items(children, { ...childScope, block: bs.block } as Scope, form.opens, file);
    } else if (children.length > 0) {
      this.items(children, scope, undefined, file);
    }
  }

  private parseCoordsLine(text: string, file: string, line: number): Map<string, Cond> {
    const p = new ExprParser(text);
    const conds = new Map<string, Cond>();
    try {
      for (const [d, t] of p.coords()) {
        conds.set(d, { k: "point", v: this.ground(t), line });
      }
    } catch (e) {
      this.findings.push({
        code: "parse/unread",
        file,
        line,
        text: "coordinates do not parse: " + (e as Error).message,
        severity: "error",
      });
    }
    return conds;
  }

  ground(term: Term): Value {
    if (term.k === "call" && term.f !== "ref") {
      const fn = this.fns.get(term.f);
      const impl = fn === undefined ? undefined : this.groundFunctions.get(fn.by);
      const args = term.args.map((a) => this.ground(a));
      // A call over a slot is computed once the evaluator can read it, never over its own text.
      const overSlots = args.some(
        (a) => typeof a !== "string" && a.t === "ctx" && (this.fns.has(a.kind) || this.preds.has(a.kind)),
      );
      if (impl !== undefined && !overSlots) {
        const value = impl(args);
        if (value !== undefined) {
          return value;
        }
      }
      return { t: "ctx", kind: term.f, args };
    }
    if (term.k === "list" || term.k === "tuple") {
      return { t: "tuple", items: term.items.map((a) => this.ground(a)) };
    }
    return defaultGround(term);
  }

  private parser(text: string, vars: string[] = []): ExprParser {
    const p = new ExprParser(text, new Set(vars), new Set(this.dims.keys()));
    p.infix = this.infixNames();
    p.rename = (name) => this.own(name);
    return p;
  }

  /** A vocabulary's predicates a document declares again with other parameters, each by the name
   * it takes inside the vocabularies, so the document's own shadows it instead of clashing. */
  private readonly shadowed = new Map<string, string>();

  /** The predicate a name means where the text being loaded reads it. */
  private own(name: string): string {
    return this.vocabulary === "" ? name : (this.shadowed.get(name) ?? name);
  }

  /** Finds each predicate a document declares with parameters other than a vocabulary's
   * declaration or derive of that name, before any source loads, so neither drops the other. */
  shadow(vocabularies: readonly { readonly text: string }[], documents: readonly { readonly text: string }[]): void {
    const declared = new Map<string, { vocabulary: string; types: string }>();
    for (const v of vocabularies) {
      const vocabulary = /^vocabulary\s+([\w.-]+)@/m.exec(v.text)?.[1] ?? "";
      let kind = "";
      for (const line of v.text.split("\n")) {
        const k = /^kind\s+([\w-]+)/.exec(line);
        if (k !== null) {
          kind = k[1] as string;
          continue;
        }
        const part = /^\s+(?:part|state)\s+([\w-]+)/.exec(line);
        const decl = /^\s*(?:predicate|derive)\s+([\p{L}\p{N}_][\p{L}\p{N}_'-]*)\s*\(([^)]*)\)/u.exec(line);
        const derived = /^\s*derive\s/.test(line);
        if (part !== null && kind !== "") {
          declared.set(part[1] as string, { vocabulary, types: kind });
        } else if (decl !== null) {
          declared.set(decl[1] as string, { vocabulary, types: derived ? "derived" : typesOf(decl[2] as string) });
        }
      }
    }
    for (const d of documents) {
      for (const line of d.text.split("\n")) {
        const decl = /^\s*predicate\s+([\p{L}\p{N}_][\p{L}\p{N}_'-]*)\s*\(([^)]*)\)/u.exec(line);
        const theirs = decl === null ? undefined : declared.get(decl[1] as string);
        if (decl !== null && theirs !== undefined && theirs.types !== typesOf(decl[2] as string)) {
          this.shadowed.set(decl[1] as string, theirs.vocabulary + "/" + decl[1]);
        }
      }
    }
  }

  /** The name a vocabulary's predicate is read by outside the vocabularies. */
  shown(name: string): string {
    for (const [plainName, internal] of this.shadowed) {
      if (internal === name) {
        return plainName;
      }
    }
    return name;
  }

  /** Reads a node as a core item; false when it is no core item. */
  tryCore(node: Node, scope: Scope, file: string): boolean {
    const raw = node.line.text.trim();
    const word = /^[^\s(]+/.exec(raw)?.[0] ?? "";
    // A reserved word directly followed by `(` names a predicate.
    const first = raw[word.length] === "(" ? "" : word;
    try {
      switch (first) {
        case "vocabulary": {
          const { text } = joinCore(node, true);
          const m = /^vocabulary\s+([\w.-]+)@(\d+)$/.exec(text);
          if (m === null) {
            return false;
          }
          this.vocabulary = m[1] as string;
          this.vocabularies.set(m[1] as string, m[2] as string);
          return true;
        }
        case "uses": {
          const { text } = joinCore(node, true);
          return /^uses\s+[\w.@-]+(\s*,\s*[\w.@-]+)*$/.test(text);
        }
        case "dimension":
          return this.dimension(joinCore(node, true).text);
        case "kind":
          return this.kind(node, file);
        case "predicate":
          return this.predicate(joinCore(node, true).text, file, node.line.no, undefined);
        case "function":
        case "operation":
          return this.fn(joinCore(node, true).text);
        case "derive":
        case "channel":
          return this.derive(node, file);
        case "query":
        case "finding":
        case "view":
        case "opening":
        case "brief":
          return this.query(node, file);
        case "context":
          return this.context(node, file);
        case "form":
          return this.form(node);
        case "token":
          return this.token(joinCore(node, true).text);
        case "join": {
          const m = /^join\s+([\w-]+)$/.exec(joinCore(node, true).text);
          if (m === null) {
            return false;
          }
          this.joinFunction = m[1];
          return true;
        }
        case "same": {
          const m = /^same\s+(predicate\s+)?("[^"]*"|\S+)\s*=\s*("[^"]*"|\S+)$/.exec(joinCore(node, true).text);
          if (m === null) {
            return false;
          }
          (m[1] ? this.samePredicates : this.sames).set(unquote(m[2] as string), unquote(m[3] as string));
          return true;
        }
        case "rank": {
          const m = /^rank\s+from\s*:\s*(.+)$/.exec(joinCore(node, true).text);
          if (m === null) {
            return false;
          }
          this.ranks.splice(0, this.ranks.length, ...(m[1] as string).split(",").map((s) => s.trim()));
          return true;
        }
        case "example": {
          const m = /^example\s+([\w-]+)$/.exec(raw);
          if (m === null) {
            return false;
          }
          const body: Line[] = [];
          const collect = (n: Node): void => {
            body.push(n.line);
            n.children.forEach(collect);
          };
          node.children.forEach(collect);
          this.examples.push({ vocabulary: this.vocabulary, name: m[1] as string, body, file, line: node.line.no });
          return true;
        }
        case "filler":
          return this.filler(node);
        case "hole":
          return this.hole(joinCore(node, true).text, scope, file, node.line.no);
        case "fill":
          return this.fill(joinCore(node, true).text, scope, file, node.line.no);
        case "unsay":
          return this.unsay(joinCore(node, true).text, scope);
        case "in": {
          const p = this.parser(raw.slice(2));
          const ctxTerm = p.term();
          if (!p.done) {
            return false;
          }
          const ctx = this.ground(ctxTerm);
          if (typeof ctx === "string" || ctx.t !== "ctx") {
            return false;
          }
          this.items(node.children, { ...scope, ctx }, undefined, file);
          return true;
        }
        case "at": {
          const conds = this.parseCoordsLine(raw.slice(2), file, node.line.no);
          this.items(node.children, { ...scope, conds: new Map([...scope.conds, ...conds]) }, undefined, file);
          return true;
        }
        case "pin": {
          const pin = /^pin\s+([\p{L}\p{N}_][\p{L}\p{N}_'-]*)\s*:\s*(.+)$/u.exec(joinCore(node, true).text);
          if (pin === null) {
            return false;
          }
          this.pins.set(pin[1] as string, { expr: pin[2] as string, ctx: scope.ctx, file, line: node.line.no });
          return true;
        }
        case "migration":
          return true;
        default:
          break;
      }
      return this.statement(joinCore(node, true).text, scope, file, node.line.no);
    } catch (e) {
      if (e instanceof ParseError || e instanceof LexError) {
        return false;
      }
      throw e;
    }
  }

  private params(text: string): Param[] {
    if (text.trim() === "") {
      return [];
    }
    return splitTop(text, ",").map((part) => {
      const m = /^\s*([\p{L}\p{N}_?][\p{L}\p{N}_'-]*)\s*(?::\s*(many\s+)?([\p{L}\p{N}_.-]+))?\s*$/u.exec(part);
      if (m === null) {
        throw new ParseError("a parameter is written name: type");
      }
      const name = (m[1] as string).replace(/^\?/, "");
      return m[3] === undefined
        ? { name, type: "thing", many: m[2] !== undefined, untyped: true as const }
        : { name, type: m[3], many: m[2] !== undefined };
    });
  }

  private dimension(text: string): boolean {
    const { head, parts } = splitAttributes(text);
    const m = /^dimension\s+([\w-]+)\s*:\s*(\w+)(?:\s+of\s+([\w-]+))?\s*$/.exec(head.trim());
    if (m === null) {
      return false;
    }
    const attrs = attrMap(parts.map((p) => p.text));
    const orderText = attrs.get("order") ?? "";
    const orderBy = orderText.startsWith("by ")
      ? orderText
          .slice(3)
          .split(",")
          .map((s) => s.trim())
      : [];
    this.dims.set(m[1] as string, {
      name: m[1] as string,
      type: m[2] as string,
      ...(m[3] === undefined ? {} : { of: m[3] }),
      orderBy,
      ...(orderText !== "" && !orderText.startsWith("by ") ? { order: orderText } : {}),
      persistence: attrs.get("persistence") ?? (m[2] === "identity" ? "pointwise" : "pointwise"),
      metric: attrs.has("metric"),
      ...(attrs.has("default") ? { fallback: attrs.get("default") as string } : {}),
    });
    return true;
  }

  private kind(node: Node, file: string): boolean {
    const { text, children } = joinCore(node, false);
    const { head, parts } = splitAttributes(text);
    const m = /^kind\s+([\w-]+)(?:\s+is\s+([\w-]+))?\s*$/.exec(head.trim());
    if (m === null) {
      return false;
    }
    const name = m[1] as string;
    const open = parts.some((p) => p.text.trim() === "open");
    this.kinds.set(name, { name, ...(m[2] === undefined ? {} : { parent: m[2] }), open });
    for (const child of children) {
      const c = joinCore(child, true).text;
      const part = /^part\s+([\w-]+)\s*:\s*(.*)$/.exec(c);
      if (part !== null) {
        const { head: partHead, parts: partAttrs } = splitAttributes(part[2] as string);
        const pm = /^(one|many|sum)?\s*([\w.-]+)\s*$/.exec(partHead.trim());
        if (pm === null) {
          return false;
        }
        const decl = [
          "predicate " + part[1] + "(this: " + name + ") -> " + pm[2],
          pm[1] ?? "one",
          ...partAttrs.map((a) => a.text.trim()),
        ].join(" ; ");
        this.predicate(decl, file, child.line.no, name);
        continue;
      }
      const state = /^state\s+([\w-]+)(?:\s+from\s+([\w-]+))?(?:\s+when\s+(.*))?$/.exec(c);
      if (state !== null) {
        if (state[3] !== undefined) {
          const p = this.parser(state[3] as string, ["this"]);
          const body = p.expr();
          this.addDerive({
            name: state[1] as string,
            params: [{ name: "this", type: name, many: false }],
            body,
            file,
            line: child.line.no,
          });
        } else if (!this.preds.has(state[1] as string)) {
          this.predicate("predicate " + state[1] + "(this: " + name + ") ; one", file, child.line.no, name);
        }
        continue;
      }
      return false;
    }
    return true;
  }

  predicate(text: string, file: string, line: number, partOf: string | undefined): boolean {
    const { head, parts } = splitAttributes(text);
    const m = /^predicate\s+([\p{L}\p{N}_][\p{L}\p{N}_'-]*)\s*\((.*)\)\s*(?:->\s*(.+))?$/u.exec(head.trim());
    if (m === null) {
      return false;
    }
    const name = this.own(m[1] as string);
    const params = this.params(m[2] as string);
    const flag = m[3] === undefined;
    let card: "one" | "many" | "sum" = "one";
    const props: Record<string, string> = {};
    for (const part of parts) {
      const t = part.text.trim();
      if (t === "one" || t === "many" || t === "sum") {
        card = t;
        continue;
      }
      if (t === "infix") {
        props["infix"] = "true";
        continue;
      }
      const pm = /^([\w-]+(?:\s+by)?)\s*(.*)$/s.exec(t);
      if (pm !== null) {
        props[(pm[1] as string).replace(/\s+by$/, "")] = (pm[2] as string).trim();
      }
    }
    const existing = this.preds.get(name);
    const decl: PredDecl = {
      name,
      params,
      valueType: flag ? "bool" : (m[3] as string).trim(),
      flag,
      card,
      over: props["over"] === undefined ? [] : (props["over"] as string).split(",").map((s) => s.trim()),
      ...(props["persistence"] === undefined ? {} : { persistence: props["persistence"] }),
      change: props["change"] === "caused" ? "caused" : "free",
      assume: unquote(props["assume"] ?? "") === "open" ? "open" : "closed",
      ...(props["covered"] === undefined ? {} : { covered: spansOf(props["covered"] as string) }),
      infix: props["infix"] === "true",
      ...(props["keyed"] === undefined ? {} : { keyedBy: (props["keyed"] as string).split(":")[0]?.trim() }),
      ...(props["means"] === undefined ? {} : { means: unquote(props["means"] as string) }),
      ...(props["settled"] === undefined ? {} : { settledBy: fillerList(props["settled"] as string) }),
      file,
      line,
      part: partOf !== undefined,
      vocabulary: this.vocabulary,
    };
    if (existing !== undefined) {
      if (existing.part && decl.part) {
        if (existing.card !== decl.card || existing.valueType !== decl.valueType) {
          this.findings.push({
            code: "type/redeclared",
            file,
            line,
            text: "part " + name + " is declared by another kind with another cardinality or value, " + first(existing),
            severity: "error",
          });
        }
        return true;
      }
      const related = (a: string, b: string): boolean => a === b || this.isBelow(a, b) || this.isBelow(b, a);
      if (
        existing.card !== decl.card ||
        existing.persistence !== decl.persistence ||
        !related(existing.valueType, decl.valueType)
      ) {
        this.findings.push({
          code: "type/redeclared",
          file,
          line,
          text: "predicate " + name + " is restated with other properties than its declaration's, " + first(existing),
          severity: "error",
        });
        return true;
      }
      const narrower = this.isBelow(decl.valueType, existing.valueType) ? decl.valueType : existing.valueType;
      // A restatement may ask that each change have a cause; it never drops that demand.
      const change = existing.change === "caused" || decl.change === "caused" ? "caused" : "free";
      this.preds.set(name, {
        ...existing,
        valueType: narrower,
        change,
        over: [...new Set([...existing.over, ...decl.over])],
      });
      return true;
    }
    this.preds.set(name, decl);
    return true;
  }

  private undeclaredAttribute(key: string, pred: string, file: string, line: number): void {
    const raw = this.sourceLines.get(file)?.[line - 1] ?? "";
    const at = new RegExp(";\\s*(" + key.replace(/[-]/g, "\\-") + ")\\b").exec(raw);
    const near = nearest(key, KERNEL_ATTRIBUTES);
    const from = at === null ? 0 : at.index + at[0].length - key.length + 1;
    this.findings.push({
      code: "type/undeclared-attribute",
      file,
      line,
      text: "attribute " + key + " is declared by neither the kernel nor predicate " + pred,
      severity: "error",
      ...(near === undefined || at === null
        ? {}
        : { edits: [{ file, line, from, to: from + key.length, replacement: near }] }),
    });
  }

  private readonly sourceLines = new Map<string, string[]>();

  /** A `@label` reference with the subject, predicate and value of the statement it names. */
  private labelled(m: Match): Match {
    const label = m.cls?.c === "ref" ? m.sub?.get("label") : undefined;
    if (label === undefined) {
      return m;
    }
    const st = this.statements.find((x) => x.attrs.get("name") === label.text && x.args.length > 0);
    if (st === undefined) {
      return m;
    }
    const one = (v: Value): Match => ({ text: plain(v), kind: "one", cls: { c: "name" } });
    const sub = new Map(m.sub);
    sub.set("s", one(st.args[0] as Value));
    sub.set("p", { text: st.pred, kind: "one", cls: { c: "name" } });
    sub.set("v", one(st.value));
    return { ...m, sub };
  }

  private isBelow(k: string, kind: string): boolean {
    let at: string | undefined = k;
    for (let i = 0; at !== undefined && i < 50; i++) {
      if (at === kind) {
        return true;
      }
      at = this.kinds.get(at)?.parent;
    }
    return false;
  }

  private fn(text: string): boolean {
    const { head, parts } = splitAttributes(text);
    const m = /^(?:function|operation)\s+([\w-]+)\s*\((.*)\)\s*->\s*(many\s+)?(.+)$/.exec(head.trim());
    if (m === null) {
      return false;
    }
    const attrs = attrMap(parts.map((p) => p.text));
    this.fns.set(m[1] as string, {
      name: m[1] as string,
      params: this.params(m[2] as string),
      result: (m[4] as string).trim(),
      many: m[3] !== undefined,
      by: attrs.get("by") ?? "",
      steps: Number(attrs.get("steps") ?? "1000"),
    });
    return true;
  }

  private addDerive(decl: DeriveDecl): void {
    const d = { ...decl, name: this.own(decl.name) };
    const list = this.derives.get(d.name) ?? [];
    list.push(d);
    this.derives.set(d.name, list);
  }

  private derive(node: Node, file: string): boolean {
    const { text } = joinCore(node, true);
    const m = /^(derive|channel)\s+([\p{L}\p{N}_][\p{L}\p{N}_'-]*)\s*\(([^)]*)\)\s+when\s+(.*)$/su.exec(text);
    if (m === null) {
      return false;
    }
    const params = this.params(m[3] as string);
    const p = this.parser(
      m[4] as string,
      params.map((x) => x.name),
    );
    const body = p.expr();
    if (!p.done) {
      throw new ParseError("the body does not end where it should: " + p.rest());
    }
    const d = { name: m[2] as string, params, body, file, line: node.line.no };
    if (m[1] === "channel") {
      this.channels.push(d);
    }
    this.addDerive(d);
    return true;
  }

  private query(node: Node, file: string): boolean {
    const { text, children } = joinCore(node, false);
    const m =
      /^(query|finding|view|opening|brief)\s+([\p{L}\p{N}_][\p{L}\p{N}_'/-]*)\s*\(([^)]*)\)\s*(?:->\s*(\*|\((.*)\)))?\s*(?:;(.*))?$/su.exec(
        text,
      );
    if (m === null) {
      return false;
    }
    const params = this.params(m[3] as string);
    const result = m[4] === "*" ? "*" : this.params(m[5] ?? "");
    const vars = [...params.map((x) => x.name), ...(result === "*" ? [] : result.map((x) => x.name))];
    let where: Expr = { k: "const", v: true };
    let says: string | undefined;
    const attrs: Record<string, string> = {};
    for (const a of (m[6] ?? "").split(";")) {
      const am = /^\s*([\w-]+)\s+(.*)$/.exec(a);
      if (am !== null) {
        attrs[am[1] as string] = (am[2] as string).trim();
      }
    }
    let located: Term | undefined;
    for (const child of children) {
      const c = joinCore(child, true).text;
      const word = /^[\w-]+/.exec(c)?.[0];
      const rest = c.slice((word ?? "").length).trim();
      if (word === "where") {
        const p = this.parser(rest, vars);
        where = p.expr();
        if (!p.done) {
          throw new ParseError("the body does not end where it should: " + p.rest());
        }
      } else if (word === "says") {
        const { head, parts } = splitAttributes(rest);
        says = unquote(head.trim());
        for (const part of parts) {
          const am = /^\s*([\w-]+)\s+(.*)$/.exec(part.text);
          if (am !== null) {
            attrs[am[1] as string] = (am[2] as string).trim();
          }
        }
      } else if (word === "located") {
        located = this.parser(rest, vars).term();
      } else if (word !== undefined) {
        const { head, parts } = splitAttributes(c);
        for (const part of [{ text: head }, ...parts]) {
          const am = /^\s*([\w-]+)\s+(.*)$/.exec(part.text);
          if (am !== null) {
            attrs[am[1] as string] = (am[2] as string).trim();
          }
        }
      }
    }
    this.queries.set(m[2] as string, {
      use: m[1] as QueryDecl["use"],
      name: m[2] as string,
      params,
      result,
      where,
      ...(says === undefined ? {} : { says }),
      ...(attrs["severity"] === undefined ? {} : { severity: attrs["severity"] }),
      ...(attrs["group"] === undefined ? {} : { group: attrs["group"] }),
      ...(attrs["level"] === undefined ? {} : { level: attrs["level"] }),
      ...(located === undefined ? {} : { located }),
      vocabulary: this.vocabulary,
      file,
      line: node.line.no,
    });
    return true;
  }

  private context(node: Node, file: string): boolean {
    const { text, children } = joinCore(node, false);
    const { head, parts } = splitAttributes(text);
    const m = /^context\s+([\w-]+)\s*\(([^)]*)\)\s*(?:over\s+(.+?))?\s*(?:of\s+(.+))?$/.exec(head.trim());
    if (m === null) {
      return false;
    }
    const params = this.params(m[2] as string);
    const vars = params.map((x) => x.name);
    const attrs = attrMap(parts.map((p) => p.text));
    const over = m[3] === undefined || m[3].trim() === "nothing" ? undefined : this.parser(m[3], vars).term();
    const mindText = attrs.get("mind");
    const decl: CtxDecl = {
      name: m[1] as string,
      params,
      ...(over === undefined ? {} : { over }),
      ...(attrs.has("held")
        ? { heldBy: this.parser((attrs.get("held") as string).replace(/^by\s+/, ""), vars).term() }
        : {}),
      ...(attrs.has("sealed")
        ? { sealedFrom: this.parser((attrs.get("sealed") as string).replace(/^from\s+/, ""), vars).term() }
        : {}),
      ...(mindText !== undefined
        ? { mind: /^along\s+([\w-]+)/.exec(mindText)?.[1] ?? "" }
        : parts.some((p) => p.text.trim() === "mind")
          ? { mind: "" }
          : {}),
      derives: [],
    };
    for (const child of children) {
      const { text: c } = joinCore(child, true);
      const dm = /^derive\s+says\s*\((.*?)\)\s*(.*?)\s+when\s+(.*)$/s.exec(c);
      if (dm === null) {
        return false;
      }
      const { head: dhead, parts: dparts } = splitAttributes(dm[2] as string);
      const p = this.parser(dm[1] as string, ["this", ...vars]);
      const args: Term[] = [p.term()];
      while (p.accept(",")) {
        args.push(p.term());
      }
      let coords: [string, Term][] = [];
      const at = dhead.trim();
      if (at.startsWith("at ")) {
        coords = this.parser(at.slice(3), [...p.vars]).coords();
      }
      let held: Term | undefined;
      for (const part of dparts) {
        const hm = /^\s*held\s+(.*)$/.exec(part.text);
        if (hm !== null) {
          held = this.parser(hm[1] as string, [...p.vars]).term();
        }
      }
      const bp = this.parser(dm[3] as string, [...p.vars]);
      const body = bp.expr();
      if (!bp.done) {
        throw new ParseError("the body does not end where it should: " + bp.rest());
      }
      decl.derives.push({
        args,
        coords,
        ...(held === undefined ? {} : { held }),
        body,
        vars: [...bp.vars],
        file: child.line.file,
        line: child.line.no,
      });
    }
    this.contexts.set(decl.name, decl);
    return true;
  }

  private filler(node: Node): boolean {
    const { text, children } = joinCore(node, false);
    const m = /^filler\s+([\w-]+)\s*\(([^)]*)\)$/.exec(text);
    if (m === null) {
      return false;
    }
    const params = this.params(m[2] as string);
    let holds: Expr = { k: "const", v: false };
    let fails: Expr = { k: "const", v: false };
    for (const child of children) {
      const c = joinCore(child, true).text;
      const fm = /^(holds|fails)\s+when\s+(.*)$/.exec(c);
      if (fm === null) {
        return false;
      }
      const e = this.parser(
        fm[2] as string,
        params.map((x) => x.name),
      ).expr();
      if (fm[1] === "holds") {
        holds = e;
      } else {
        fails = e;
      }
    }
    this.fillers.set(m[1] as string, { holds, fails });
    this.addDerive({ name: m[1] as string, params, body: holds, file: "", line: node.line.no });
    return true;
  }

  private form(node: Node): boolean {
    const { text, children } = joinCore(node, false);
    const m = /^form\s+([\w-]+)(?:\s+inside\s+([\w-]+(?:\s*,\s*[\w-]+)*))?(?:\s+opens\s+([\w-]+))?\s*$/.exec(text);
    const m2 = m ?? /^form\s+([\w-]+)\s+opens\s+([\w-]+)\s*$/.exec(text);
    if (m2 === null) {
      return false;
    }
    const opens = m === null ? (m2[2] as string) : m[3];
    const inside = m !== null && m[2] !== undefined ? m[2].split(",").map((s) => s.trim()) : [];
    let pattern: Element[] = [];
    const attributes = new Map<string, SlotClass | "flag">();
    const means: string[] = [];
    const tables = new Map<string, { by: string; rows: Map<string, string>; fallback?: string }>();
    const binds = new Map<string, string>();
    for (const child of children) {
      const word = /^\S+/.exec(child.line.text.trim())?.[0];
      if (word === "means") {
        const { text: first, children: rest } = joinCore(child, false);
        const body: string[] = [first.replace(/^means\s+/, "")];
        const collect = (n: Node, depth: number): void => {
          const { text: t, children: cs } = joinCore(n, false);
          body.push("  ".repeat(depth) + t);
          for (const c of cs) {
            collect(c, depth + 1);
          }
        };
        for (const r of rest) {
          collect(r, 1);
        }
        means.push(body.join("\n"));
        continue;
      }
      const c = joinCore(child, word === "table").text;
      if (word === "pattern") {
        pattern = parsePattern(c.replace(/^pattern\s+/, ""));
      } else if (word === "attributes") {
        for (const part of splitTop(c.replace(/^attributes\s+/, ""), ",")) {
          const am = /^\s*([\w-]+)\s*:\s*(.+?)\s*$/.exec(part);
          if (am === null) {
            continue;
          }
          const cls = (am[2] as string).trim();
          attributes.set(am[1] as string, cls === "flag" ? "flag" : slotClassOf(cls));
        }
      } else if (word === "table") {
        const tm = /^table\s+([\w-]+)\s+by\s+([\w-]+)/.exec(child.line.text.trim());
        if (tm === null) {
          return false;
        }
        const rows = new Map<string, string>();
        let fallback: string | undefined;
        for (const row of child.children) {
          const rm = /^\s*("[^"]*"|[\w-]+)\s*:\s*(.*)$/.exec(row.line.text);
          if (rm === null) {
            continue;
          }
          const k = unquote(rm[1] as string);
          const v = (rm[2] as string).trim();
          if (k === "default") {
            fallback = unquote(v);
          } else {
            rows.set(k, v.startsWith('"') ? unquote(v) : v);
          }
        }
        tables.set(tm[1] as string, { by: tm[2] as string, rows, ...(fallback === undefined ? {} : { fallback }) });
      } else if (word === "binds") {
        for (const part of c.replace(/^binds\s+/, "").split(",")) {
          const bm = /^\s*([\w.-]+)\s*=\s*\{([\w.-]+)\}\s*$/.exec(part);
          if (bm !== null) {
            binds.set((bm[1] as string).replace(/^block\./, ""), bm[2] as string);
          }
        }
      }
    }
    this.forms.push({
      name: m2[1] as string,
      vocabulary: this.vocabulary,
      inside,
      ...(opens === undefined ? {} : { opens }),
      pattern,
      attributes,
      means,
      tables,
      binds,
      order: this.formOrder++,
    });
    return true;
  }

  private token(text: string): boolean {
    const m = /^token\s+([\w-]+)\s*:\s*(.+)$/.exec(text);
    if (m === null) {
      return false;
    }
    this.tokenClasses.set(m[1] as string, parsePattern(m[2] as string));
    return true;
  }

  private hole(text: string, scope: Scope, file: string, line: number): boolean {
    const { head, parts } = splitAttributes(text);
    const family = /^hole\s+([\w-]+)\s*\([^)]*:/.exec(head);
    if (family !== null) {
      const pred = family[1] as string;
      if (
        !this.preds.has(pred) &&
        !this.predicate("predicate " + head.replace(/^hole\s+/, ""), file, line, undefined)
      ) {
        return false;
      }
      const by = attrMap(parts.map((x) => x.text)).get("by");
      this.holeFamilies.set(pred, { pred, fillers: by === undefined ? [] : fillerList(by), file, line });
      return true;
    }
    const p = this.parser(head.replace(/^hole\s+/, ""));
    const t = p.term();
    if (t.k !== "call") {
      return false;
    }
    let conds = new Map(scope.conds);
    if (p.accept("at")) {
      for (const [d, ct] of p.coords()) {
        conds.set(d, { k: "point", v: this.ground(ct) });
      }
    }
    const pred = this.preds.get(t.f);
    conds = pred === undefined ? conds : new Map([...conds].filter(([d]) => pred.over.includes(d)));
    const attrs = attrMap(parts.map((x) => x.text));
    const by = attrs.get("by");
    const fillers = by === undefined ? [] : fillerList(by);
    const candidates = attrs.get("candidates");
    this.holes.push({
      pred: t.f,
      args: t.args.map((a) => this.ground(a)),
      ctx: scope.ctx,
      conds,
      fillers,
      ...(candidates === undefined
        ? {}
        : { candidates: splitTop(candidates.replace(/^\[|\]$/g, ""), ",").map((c) => unquote(c.trim())) }),
      file,
      line,
    });
    return true;
  }

  private fill(text: string, scope: Scope, file: string, line: number): boolean {
    const { head, parts } = splitAttributes(text);
    const p = this.parser(head.replace(/^fill\s+/, ""));
    const t = p.term();
    if (t.k !== "call") {
      return false;
    }
    let value: Value | undefined;
    if (p.accept("=")) {
      value = this.ground(p.term());
    }
    const conds = new Map(scope.conds);
    if (p.accept("at")) {
      for (const [d, ct] of p.coords()) {
        conds.set(d, { k: "point", v: this.ground(ct) });
      }
    }
    const attrs = attrMap(parts.map((x) => x.text));
    const by = unquote((attrs.get("by") ?? "").trim());
    const seed = attrs.get("seed")?.trim() ?? /seed\s+(\S+)/.exec(by)?.[1];
    this.fills.push({
      pred: t.f,
      args: t.args.map((a) => this.ground(a)),
      ...(value === undefined ? {} : { value }),
      ctx: scope.ctx,
      conds,
      by: by.replace(/\s*seed\s+\S+/, ""),
      ...(seed === undefined ? {} : { seed }),
      file,
      line,
    });
    return true;
  }

  private unsay(text: string, scope: Scope): boolean {
    const p = this.parser(text.replace(/^unsay\s+/, ""));
    const t = p.term();
    const over = t.k === "call" ? (this.preds.get(t.f)?.over ?? []) : [];
    const conds = new Map([...scope.conds].filter(([d, c]) => c.k === "point" && over.includes(d)));
    if (p.accept("at")) {
      for (const [d, ct] of p.coords()) {
        conds.set(d, { k: "point", v: this.ground(ct) });
      }
    }
    if (t.k === "call") {
      this.unsaid.push({ ctx: scope.ctx, pred: t.f, args: t.args.map((a) => this.ground(a)), conds });
    } else {
      this.unsaid.push({ ctx: scope.ctx, args: [], conds, thing: this.ground(t) });
    }
    return true;
  }

  /** A core statement: `p(args) [= v] [at coords] [under …] ; attributes`, or `x is kind`. */
  private statement(text: string, scope: Scope, file: string, line: number): boolean {
    const { head, parts } = splitAttributes(text);
    const isa = /^(.+?)\s+is\s+([\p{L}\p{N}_][\p{L}\p{N}_'-]*)$/u.exec(head.trim());
    if (isa !== null && !/[=]/.test(isa[1] as string)) {
      const p = this.parser(isa[1] as string);
      const thing = this.ground(p.term());
      if (!p.done) {
        return false;
      }
      this.declareThing(thing, isa[2] as string, file, line);
      return true;
    }
    const p = this.parser(head);
    const t = p.term();
    let pred: string;
    let argTerms: readonly Term[];
    if (t.k === "call") {
      pred = t.f;
      argTerms = t.args;
    } else if (t.k === "path") {
      pred = t.p;
      argTerms = [t.t];
    } else {
      return false;
    }
    pred = this.samePredicates.get(pred) ?? pred;
    const decl = this.preds.get(pred);
    let value: Value = "true";
    if (p.accept("=")) {
      if (decl !== undefined && (decl.valueType === "statement-ref" || decl.valueType === "ref")) {
        value = this.refValue(p);
      } else {
        value = this.ground(p.term());
      }
    }
    const conds = new Map<string, Cond>();
    const explicit = new Map<string, Cond>();
    while (!p.done) {
      if (p.accept("at")) {
        for (const [d, ct] of p.coords()) {
          explicit.set(d, { k: "point", v: this.ground(ct) });
        }
        continue;
      }
      if (p.accept("under")) {
        do {
          const d = p.name();
          p.take(":");
          explicit.set(d, this.scopeOf(p));
        } while (p.accept(","));
        continue;
      }
      return false;
    }
    const over = decl?.over ?? [];
    for (const [d, c] of scope.conds) {
      if (over.includes(d)) {
        conds.set(d, c);
      }
    }
    for (const [d, c] of explicit) {
      if (over.includes(d) || decl === undefined) {
        conds.set(d, c);
      } else if (!scope.expanded && d !== "context") {
        this.findings.push({
          code: "type/undeclared-dimension",
          file,
          line,
          text: "predicate " + pred + " is not over " + d,
          severity: "error",
        });
        return true;
      }
    }
    const attrs = new Map<string, string>();
    let held: Value | undefined;
    for (const part of parts) {
      const am = /^\s*([\p{L}\p{N}_][\p{L}\p{N}_'-]*)\s*(.*)$/su.exec(part.text);
      if (am === null) {
        continue;
      }
      const [key, val] = [am[1] as string, (am[2] as string).trim()];
      if (key === "held") {
        held = this.ground(this.parser(val).term());
        continue;
      }
      if (attrs.has(key)) {
        this.findings.push({
          code: "lex/attribute-twice",
          file,
          line,
          text: "attribute " + key + " appears twice",
          severity: "error",
        });
      }
      if (!scope.expanded && !KERNEL_ATTRIBUTES.includes(key)) {
        this.undeclaredAttribute(key, pred, file, line);
        continue;
      }
      attrs.set(key, val);
    }
    const args = argTerms.map((a, i) => {
      const type = decl?.params[i]?.type;
      if ((type === "statement-ref" || type === "ref") && a.k !== "call") {
        return this.refValue(this.parser(termText(a)));
      }
      return this.ground(a);
    });
    this.statements.push({
      id: this.nextId++,
      pred,
      args: args.map((a) => (typeof a === "string" ? (this.sames.get(a) ?? a) : a)),
      value: typeof value === "string" ? (this.sames.get(value) ?? value) : value,
      ctx: scope.ctx,
      conds,
      attrs,
      file,
      line,
      ...(held === undefined ? {} : { held }),
      derived: false,
      text: head.trim(),
    });
    return true;
  }

  private scopeOf(p: ExprParser): Cond {
    if (p.accept("from")) {
      return { k: "from", v: this.ground(p.term()) };
    }
    if (p.accept("until")) {
      return { k: "until", v: this.ground(p.term()) };
    }
    if (p.accept("any")) {
      return { k: "any" };
    }
    if (p.accept("except")) {
      return { k: "except", c: this.scopeOf(p) };
    }
    const t = p.term();
    if (t.k === "list") {
      return { k: "set", vs: t.items.map((i) => this.ground(i)) };
    }
    const a = this.ground(t);
    if (p.accept("..")) {
      return { k: "range", a, b: this.ground(p.term()) };
    }
    return { k: "point", v: a };
  }

  /** A statement reference written `[k:] s.p [= v]`. */
  refValue(p: ExprParser): Value {
    const t = p.peek();
    if (t !== undefined && t.kind === "name" && p.is(":", 1)) {
      const k = p.take().value;
      p.take(":");
      const inner = this.refValue(p);
      return typeof inner === "string" ? inner : ({ ...(inner as object), k } as Value);
    }
    const term = p.term();
    if (term.k === "call" && term.f === "ref") {
      return this.ground(term);
    }
    if (term.k !== "path") {
      return this.ground(term);
    }
    const s = this.ground(term.t);
    if (p.accept("=")) {
      const v = this.ground(p.term());
      return { t: "ref", s, p: term.p, v };
    }
    return { t: "ref", s, p: term.p };
  }

  declareThing(thing: Value, kind: string, file: string, line: number): void {
    const k = typeof thing === "string" ? thing : "\u0000" + JSON.stringify(thing);
    const set = this.isa.get(k) ?? new Set();
    set.add(kind);
    this.isa.set(k, set);
    if (!this.declaredAt.has(k)) {
      this.declaredAt.set(k, { file, line, read: this.statements.length });
    }
  }
}

function termText(t: Term): string {
  switch (t.k) {
    case "path":
      return termText(t.t) + "." + t.p;
    case "name":
    case "lit":
      return JSON.stringify(t.v);
    case "var":
      return "?" + t.name;
    case "join":
      return t.members.map(termText).join("+");
    default:
      return "";
  }
}

export function defaultGround(term: Term): Value {
  switch (term.k) {
    case "name":
    case "lit":
      return term.v;
    case "call":
      if (term.f === "ref") {
        const [s, p, v, k] = term.args.map((a) => (a.k === "wild" ? undefined : defaultGround(a)));
        return {
          t: "ref",
          s: s as Value,
          p: p as string,
          ...(v === undefined ? {} : { v }),
          ...(k === undefined ? {} : { k }),
        };
      }
      return { t: "ctx", kind: term.f, args: term.args.map(defaultGround) };
    case "join":
      return term.members
        .map((m) => defaultGround(m) as string)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .join("+");
    case "list":
      return { t: "tuple", items: term.items.map(defaultGround) };
    case "tuple":
      return { t: "tuple", items: term.items.map(defaultGround) };
    case "path":
      return { t: "ref", s: defaultGround(term.t), p: term.p };
    default:
      throw new ParseError("a statement takes ground terms");
  }
}

/** A `; covered` list: spans `a..b` and single points, comma-separated. */
function spansOf(text: string): (readonly [string, string])[] {
  return unquote(text)
    .split(",")
    .map((each) => each.trim())
    .filter((each) => each !== "")
    .map((each) => {
      const [from, to] = each.split("..").map((x) => unquote(x.trim()));
      return [from as string, to ?? (from as string)] as const;
    });
}

/** A `; by` or `; settled by` list: each filler's kind, and the party, recipe or crew it names. */
function fillerList(text: string): Filler[] {
  return splitTop(text, ",")
    .map((x) => unquote(x.trim()))
    .filter((f) => f !== "")
    .map((f) => {
      const fm = /^\s*(ruling|run|solver|draw|proposal|status)\s*(.*)$/.exec(f);
      return fm === null ? { kind: "ruling", who: f.trim() } : { kind: fm[1] as string, who: (fm[2] as string).trim() };
    });
}

/** Where a clashing declaration is first made, and by which vocabulary. */
function first(decl: PredDecl): string {
  const shape = [decl.card, decl.persistence, decl.valueType].filter((x) => x !== undefined).join(" ");
  return "which is " + shape + " in " + decl.vocabulary + " at " + decl.file + ":" + decl.line + "; rename one of them";
}

export function unquote(text: string): string {
  const t = text.trim();
  if (t.startsWith('"') && t.endsWith('"') && t.length >= 2) {
    return JSON.parse(t) as string;
  }
  return t;
}

function attrMap(parts: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of parts) {
    const m = /^\s*([\w-]+)\s*(.*)$/s.exec(part);
    if (m !== null) {
      map.set(m[1] as string, (m[2] as string).trim());
    }
  }
  return map;
}

export function splitTop(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' && text[i - 1] !== "\\") {
      quoted = !quoted;
    } else if (!quoted && (c === "(" || c === "[" || c === "{")) {
      depth++;
    } else if (!quoted && (c === ")" || c === "]" || c === "}")) {
      depth--;
    } else if (!quoted && depth === 0 && c === sep) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.filter((s) => s.trim() !== "");
}

function slotClassOf(text: string): SlotClass {
  const t = text.trim();
  if (t.startsWith("list of ")) {
    return { c: "list", of: slotClassOf(t.slice(8)) };
  }
  if (
    [
      "name",
      "value",
      "phrase",
      "rest",
      "ref",
      "expr",
      "coordinate",
      "segments",
      "pattern",
      "duration",
      "date",
      "number",
      "text",
    ].includes(t)
  ) {
    return { c: t } as SlotClass;
  }
  return { c: "name" };
}

/** An attribute's value matched as its declared class. */
function attributeMatch(
  value: string,
  cls: SlotClass | "flag",
  tokenClasses: ReadonlyMap<string, readonly Element[]>,
): Match {
  if (cls === "flag") {
    return { text: "true", kind: "lit", flag: true };
  }
  if (cls.c === "list") {
    const items = splitTop(value, ",").map((part) => attributeMatch(part.trim(), cls.of, tokenClasses));
    return { text: value, kind: "list", items, cls };
  }
  if (cls.c === "ref") {
    const form: FormDecl = {
      name: "ref",
      vocabulary: "",
      inside: [],
      pattern: [{ e: "slot", name: "r", cls }],
      attributes: new Map(),
      means: [],
      tables: new Map(),
      binds: new Map(),
      order: 0,
    };
    const cursor = headCursor(value, tokenClasses);
    const found = cursor === undefined ? undefined : matchForm(form, cursor);
    const m = found?.slots.get("r");
    if (m !== undefined) {
      return m;
    }
  }
  let tokens: ReturnType<typeof tokenize> = [];
  try {
    tokens = tokenize(value);
  } catch {
    tokens = [];
  }
  if (tokens.length === 1 && tokens[0]?.kind === "text") {
    return { text: tokens[0].value, kind: "one", cls: { c: "text" } };
  }
  return { text: value, kind: tokens.length === 1 ? "one" : "run", cls };
}

const BARE = /^[\p{L}\p{N}_][\p{L}\p{N}_'-]*$/u;

/** A slot's text as core syntax takes it: bare where it is a name, quoted otherwise. */
function quoteSlot(m: Match, join: boolean): string {
  const cls = m.cls;
  if (cls?.c === "ref") {
    const sub = m.sub as ReadonlyMap<string, Match>;
    if (sub.has("label")) {
      return "@" + (sub.get("label") as Match).text;
    }
    const s = subjectText((sub.get("s") as Match).text, join);
    const k = sub.get("k");
    const v = sub.get("v");
    const p = (sub.get("p") as Match).text;
    if (k !== undefined) {
      return (
        "ref(" + s + ", " + p + ", " + (v === undefined ? "_" : quoteText(v.text)) + ", " + quoteText(k.text) + ")"
      );
    }
    return "ref(" + s + ", " + p + (v === undefined ? "" : ", " + quoteText(v.text)) + ")";
  }
  if (cls?.c === "expr" || cls?.c === "vocabulary") {
    return m.text;
  }
  if (cls?.c === "list") {
    return (m.items ?? []).map((i) => quoteSlot(i, join)).join(", ");
  }
  if (cls?.c === "text") {
    return JSON.stringify(m.text);
  }
  if (m.kind === "lit") {
    return quoteText(m.text);
  }
  if (cls?.c === "phrase" || cls?.c === "rest" || cls?.c === "name" || cls?.c === "value") {
    return subjectText(m.text, join);
  }
  return quoteText(m.text);
}

function subjectText(text: string, join: boolean): string {
  if (join && /^[\p{L}\p{N}_][\p{L}\p{N}_'-]*(\+[\p{L}\p{N}_][\p{L}\p{N}_'-]*)+$/u.test(text)) {
    return JSON.stringify(
      text
        .split("+")
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .join("+"),
    );
  }
  return quoteText(text);
}

function quoteText(text: string): string {
  if (BARE.test(text) || /^-?[0-9]+(\.[0-9]+)?$/.test(text) || /^"(?:[^"\\]|\\.)*"$/.test(text)) {
    return text;
  }
  return JSON.stringify(text);
}

/** Expands one `means` line of a form against its matched slots. */
export function expandMeans(means: string, slots: ReadonlyMap<string, Match>, form: FormDecl, join: boolean): string[] {
  let body = means;
  const conditions: { when: boolean; slot: string }[] = [];
  for (;;) {
    const m = /\s+(when|unless)\s+\{([\w.-]+)\}\s*$/.exec(body.split("\n")[0] as string);
    if (m === null) {
      break;
    }
    conditions.unshift({ when: m[1] === "when", slot: m[2] as string });
    const firstLine = body.split("\n")[0] as string;
    body = firstLine.slice(0, firstLine.length - m[0].length) + body.slice(firstLine.length);
  }
  const present = (name: string): boolean => lookup(slots, name) !== undefined;
  for (const c of conditions) {
    if (present(c.slot) !== c.when) {
      return [];
    }
  }
  const each = /^for each \{([\w-]+)\} in \{([\w.-]+)\}:\s*(.*)$/s.exec(body);
  if (each !== null) {
    const list = lookup(slots, each[2] as string);
    if (list === undefined) {
      return [];
    }
    const items = list.items ?? [list];
    return items.flatMap((item) => {
      const inner = new Map(slots);
      inner.set(each[1] as string, item);
      return substitute(each[3] as string, inner, form, join);
    });
  }
  return substitute(body, slots, form, join);
}

function lookup(slots: ReadonlyMap<string, Match>, name: string): Match | undefined {
  const direct = slots.get(name);
  if (direct !== undefined) {
    return direct;
  }
  const dot = name.lastIndexOf(".");
  if (dot < 0) {
    return undefined;
  }
  const parent = lookup(slots, name.slice(0, dot));
  return parent?.sub?.get(name.slice(dot + 1));
}

/** Every name a form's pattern, attributes, tables or `for each` binders can give a value. */
function formNames(form: FormDecl): ReadonlySet<string> {
  const held = namesOfForm.get(form);
  if (held !== undefined) {
    return held;
  }
  const names = namesIn(form);
  namesOfForm.set(form, names);
  return names;
}

const namesOfForm = new WeakMap<FormDecl, ReadonlySet<string>>();

function namesIn(form: FormDecl): Set<string> {
  const names = new Set<string>([...form.attributes.keys(), ...form.tables.keys()]);
  const visit = (elements: readonly Element[]): void => {
    for (const e of elements) {
      if (e.e === "slot") {
        names.add(e.name);
      } else if (e.e === "opt") {
        visit(e.items);
      } else if (e.e === "alt") {
        if (e.capture !== undefined) {
          names.add(e.capture);
        }
        e.options.forEach(visit);
      } else if (e.e === "all") {
        e.parts.forEach(visit);
      } else if (e.capture !== undefined) {
        names.add(e.capture);
      }
    }
  };
  visit(form.pattern);
  for (const m of form.means.join("\n").matchAll(/for each \{([\w-]+)\}/g)) {
    names.add(m[1] as string);
  }
  return names;
}

/** A form's meaning with its slots filled; a `{name}` the form cannot fill, as a finding's own
 * column in its `says`, stays as written. */
function substitute(text: string, slots: ReadonlyMap<string, Match>, form: FormDecl, join: boolean): string[] {
  const known = formNames(form);
  const value = (name: string): string | undefined => {
    const root = name.split(".")[0] as string;
    if (!known.has(root) && root !== "block") {
      return "{" + name + "}";
    }
    const table = form.tables.get(name);
    if (table !== undefined) {
      const by = lookup(slots, table.by);
      const k = by?.text ?? table.fallback;
      if (k === undefined) {
        return undefined;
      }
      return table.rows.get(k) ?? table.rows.get(table.fallback ?? "");
    }
    const m = lookup(slots, name);
    const dot = name.lastIndexOf(".");
    // A ref's subject is a subject wherever it is written, so a joined name reads as its relation.
    if (m !== undefined && name.slice(dot + 1) === "s" && lookup(slots, name.slice(0, dot))?.cls?.c === "ref") {
      return subjectText(m.text, join);
    }
    return m === undefined ? undefined : quoteSlot(m, join);
  };
  const lines = text.split("\n");
  const out: string[] = [];
  for (const [index, line] of lines.entries()) {
    const { head, parts } = splitAttributes(line);
    const keptParts: string[] = [];
    for (const part of parts) {
      const refs = [...part.text.matchAll(/\{([\w.-]+)\}/g)].map((r) => r[1] as string);
      if (refs.every((r) => value(r) !== undefined)) {
        keptParts.push(fill(part.text, value));
      }
    }
    let h = head.replace(/\[([^[\]]*)\]/g, (whole, inner: string) => {
      if (!/\{[\w.-]+\}/.test(inner)) {
        return whole;
      }
      const items = splitTop(inner, ",").filter((item) =>
        [...item.matchAll(/\{([\w.-]+)\}/g)].every((r) => value(r[1] as string) !== undefined),
      );
      return "[" + items.map((i) => i.trim()).join(", ") + "]";
    });
    h = h.replace(/\bat\s+([\w-]+\s*:\s*[^,;]+(?:,\s*[\w-]+\s*:\s*[^,;]+)*)\s*$/, (whole, coords: string) => {
      const kept = splitTop(coords, ",").filter((c) =>
        [...c.matchAll(/\{([\w.-]+)\}/g)].every((r) => value(r[1] as string) !== undefined),
      );
      return kept.length === 0 ? "" : "at " + kept.map((c) => c.trim()).join(", ");
    });
    const refs = [...h.matchAll(/\{([\w.-]+)\}/g)].map((r) => r[1] as string);
    if (refs.some((r) => value(r) === undefined)) {
      if (index === 0) {
        return [];
      }
      continue;
    }
    out.push([fill(h, value).trimEnd(), ...keptParts.map((p) => p.trim())].join(" ; ").replace(/ ; $/, ""));
  }
  return [out.join("\n")];
}

function fill(text: string, value: (name: string) => string | undefined): string {
  return text.replace(/\{([\w.-]+)\}/g, (_, name: string) => value(name) ?? "");
}

export type { Binder };
export { matchForm };

function typesOf(params: string): string {
  return params
    .split(",")
    .map((p) => p.split(":")[1]?.trim().split(/\s+/)[0] ?? "")
    .join(",");
}
