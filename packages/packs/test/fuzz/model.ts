export type Term = { readonly v: string } | { readonly c: string };

export type Formula =
  | { readonly t: "flag"; readonly p: string; readonly args: readonly Term[] }
  | { readonly t: "val"; readonly p: string; readonly args: readonly Term[]; readonly value: Term }
  | { readonly t: "filled"; readonly p: string; readonly args: readonly Term[] }
  | { readonly t: "eq" | "ne"; readonly a: Term; readonly b: Term }
  | { readonly t: "and" | "or" | "when"; readonly a: Formula; readonly b: Formula }
  | { readonly t: "not"; readonly a: Formula }
  | {
      readonly t: "some" | "every" | "no";
      readonly v: string;
      /** Over the items, the points, a list of items, or (untyped) what the body binds. */
      readonly typed: boolean;
      readonly over?: "point" | readonly string[];
      readonly body: Formula;
    }
  | { readonly t: "exists"; readonly v: string; readonly body: Formula }
  | { readonly t: "atv"; readonly a: Formula; readonly v: string }
  | { readonly t: "lt"; readonly a: Term; readonly b: Term }
  | { readonly t: "at"; readonly a: Formula; readonly point: string }
  | { readonly t: "in"; readonly ctx: string; readonly a: Formula }
  | { readonly t: "bool"; readonly value: boolean }
  | {
      readonly t: "count";
      readonly v: string;
      readonly body: Formula;
      readonly op: "=" | ">=" | "<";
      readonly n: number;
    }
  | { readonly t: "is"; readonly a: Formula; readonly value: Truth }
  | { readonly t: "believes" | "knows"; readonly k: string; readonly a: Formula }
  | { readonly t: "stated"; readonly a: Formula & { readonly t: "flag" | "val" | "filled" } }
  | { readonly t: "before"; readonly a: Term; readonly b: Term }
  | {
      readonly t: "num";
      readonly p: string;
      readonly args: readonly Term[];
      readonly op: "=" | ">=" | "<";
      readonly n: string;
    };

export type Persistence = "inertial" | "pointwise" | "fixed" | "once";

/** A pointwise statement's scope along the dimension (§5.2). */
export type Scope =
  | { readonly k: "from" | "until"; readonly p: string }
  | { readonly k: "range"; readonly p: string; readonly q: string }
  | { readonly k: "set"; readonly ps: readonly string[] }
  | { readonly k: "except"; readonly s: Scope }
  | { readonly k: "any" };

export interface Pred {
  readonly name: string;
  readonly arity: number;
  /** A valued predicate holds a text, or a number when it sums; a flag holds `true` when stated. */
  readonly valued: boolean;
  readonly card: "one" | "many" | "sum";
  readonly open: boolean;
  readonly over: boolean;
  readonly persistence?: Persistence;
}

export interface Derive {
  readonly name: string;
  readonly arity: number;
  readonly bodies: readonly Formula[];
}

export interface Stmt {
  readonly ctx: string;
  readonly p: string;
  readonly args: readonly string[];
  readonly value?: string;
  readonly at?: string;
  readonly until?: string;
  readonly voice?: string;
  readonly note?: string;
  readonly scope?: Scope;
  readonly from?: { readonly kind: string; readonly n?: number };
  /** The point a mind holds the statement from, for a statement in a mind. */
  readonly held?: string;
}

/** What a person sees of a slot at a point, or hears of it with a value, in a context. */
export interface Learn {
  readonly ctx: string;
  readonly k: string;
  readonly s: string;
  readonly p: string;
  readonly m: string;
  readonly v?: string;
}

export interface Slot {
  readonly ctx: string;
  readonly p: string;
  readonly args: readonly string[];
  readonly at?: string;
}

/** A hole, filled by a ruling when `fill` names a value, or left to the solver's `candidates`. */
export interface Hole extends Slot {
  readonly fill?: string;
  readonly candidates?: readonly string[];
}

/** A finding over one item, and over one point when the case has a dimension. */
export interface Finding {
  readonly name: string;
  readonly at: boolean;
  readonly body: Formula;
}

export interface Sheet {
  readonly name: string;
  readonly bases: readonly string[];
}

export interface Point {
  readonly name: string;
  readonly after: readonly string[];
}

/** A question's `?` column, ranging over the items or the points. */
export interface Column {
  readonly v: string;
  readonly over: "item" | "point";
}

export interface Query {
  readonly ctx: string;
  readonly f: Formula;
  readonly at?: string;
  /** Asked for its rows when it has columns, else for its truth. */
  readonly cols?: readonly Column[];
}

export interface Model {
  /** The source kinds a `rank from:` orders, highest first; empty for none. */
  readonly rank: readonly string[];
  readonly preds: readonly Pred[];
  readonly derives: readonly Derive[];
  /** Empty when the case states everything in the one workspace context. */
  readonly sheets: readonly Sheet[];
  /** Empty when the case declares no dimension. */
  readonly points: readonly Point[];
  readonly stmts: readonly Stmt[];
  readonly unsays: readonly Slot[];
  readonly holes: readonly Hole[];
  readonly findings: readonly Finding[];
  readonly queries: readonly Query[];
  /** Whether the case declares a mind per person and context, learning along the dimension. */
  readonly minds: boolean;
  readonly learns: readonly Learn[];
}

/** The mind of a person in a context, as a statement's context names it. */
export function mindOf(k: string, ctx: string): string {
  return "mind(" + k + ", " + ctx + ")";
}

export const WORKSPACE = "workspace(w)";

export type Truth = "holds" | "fails" | "open";
