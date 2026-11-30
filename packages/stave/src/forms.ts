import { ParseError } from "./expr.js";
import { type Token, tokenize } from "./lex.js";

export type SlotClass =
  | {
      readonly c: "name" | "value" | "phrase" | "rest" | "ref" | "expr" | "coordinate" | "segments" | "vocabulary";
    }
  | { readonly c: "pattern" | "duration" | "date" | "number" | "text" }
  | { readonly c: "list"; readonly of: SlotClass }
  | { readonly c: "token"; readonly name: string };

export type Element =
  | { readonly e: "lit"; readonly v: string; readonly words: readonly string[]; readonly capture?: string }
  | { readonly e: "slot"; readonly name: string; readonly cls: SlotClass }
  | { readonly e: "opt"; readonly items: readonly Element[] }
  | { readonly e: "alt"; readonly options: readonly (readonly Element[])[]; readonly capture?: string }
  | { readonly e: "all"; readonly parts: readonly (readonly Element[])[] };

export interface FormDecl {
  readonly name: string;
  readonly vocabulary: string;
  readonly inside: readonly string[];
  readonly opens?: string;
  readonly pattern: readonly Element[];
  readonly attributes: ReadonlyMap<string, SlotClass | "flag">;
  readonly means: readonly string[];
  readonly tables: ReadonlyMap<string, { by: string; rows: Map<string, string>; fallback?: string }>;
  readonly binds: ReadonlyMap<string, string>;
  readonly order: number;
}

/** A slot's match: its text, its tokens and, for a token class, a ref or a list, its parts. */
export interface Match {
  readonly text: string;
  readonly kind: "one" | "run" | "list" | "lit";
  readonly items?: readonly Match[];
  readonly sub?: ReadonlyMap<string, Match>;
  /** The value a capture or a flag binds. */
  readonly flag?: boolean;
  readonly cls?: SlotClass;
}

export interface FormMatch {
  readonly form: FormDecl;
  readonly slots: Map<string, Match>;
  readonly spec: readonly number[];
}

const SPECIFIC = { lit: 3, one: 2, list: 1, run: 0 } as const;

/** Parses a form's pattern text into elements. */
export function parsePattern(text: string): Element[] {
  const tokens = tokenize(text);
  let i = 0;
  const sequence = (closers: readonly string[]): Element[] => {
    const out: Element[] = [];
    while (
      i < tokens.length &&
      !((tokens[i] as Token).kind === "punct" && closers.includes((tokens[i] as Token).value))
    ) {
      out.push(element());
    }
    return out;
  };
  const capture = (): string | undefined => {
    if (tokens[i]?.value === ":" && !tokens[i]?.spaced && tokens[i + 1]?.kind === "name") {
      i += 2;
      return (tokens[i - 1] as Token).value;
    }
    return undefined;
  };
  const slotClass = (): SlotClass => {
    const word = (tokens[i++] as Token).value;
    if (word === "list") {
      if (tokens[i]?.value !== "of") {
        throw new ParseError("`list` takes `of <class>`");
      }
      i++;
      return { c: "list", of: slotClass() };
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
        "vocabulary",
        "pattern",
        "duration",
        "date",
        "number",
        "text",
      ].includes(word)
    ) {
      return { c: word } as SlotClass;
    }
    return { c: "token", name: word };
  };
  const element = (): Element => {
    const t = tokens[i] as Token;
    if (t.kind === "text") {
      i++;
      const cap = capture();
      const words = tokenize(t.value).map((w) => w.value);
      return { e: "lit", v: t.value, words, ...(cap === undefined ? {} : { capture: cap }) };
    }
    if (t.value === "{") {
      i++;
      const name = (tokens[i++] as Token).value;
      if (tokens[i]?.value !== ":") {
        throw new ParseError("a slot is written {name: class}");
      }
      i++;
      const cls = slotClass();
      if (tokens[i]?.value !== "}") {
        throw new ParseError("a slot is closed by }");
      }
      i++;
      return { e: "slot", name, cls };
    }
    if (t.value === "[") {
      i++;
      const items = sequence(["]"]);
      i++;
      return { e: "opt", items };
    }
    if (t.value === "(") {
      i++;
      const groups: Element[][] = [sequence(["|", "&", ")"])];
      let joint: string | undefined;
      while (tokens[i]?.value === "|" || tokens[i]?.value === "&") {
        joint = (tokens[i] as Token).value;
        i++;
        groups.push(sequence(["|", "&", ")"]));
      }
      if (tokens[i]?.value !== ")") {
        throw new ParseError("a group is closed by )");
      }
      i++;
      const cap = capture();
      if (joint === "&") {
        return { e: "all", parts: groups };
      }
      return { e: "alt", options: groups, ...(cap === undefined ? {} : { capture: cap }) };
    }
    throw new ParseError('a pattern takes literals, slots and groups, not "' + t.value + '"', t.at + 1);
  };
  return sequence([]);
}

/** What a pattern slot of a class may take. */
/** A line's head read once into tokens, for every form tried on it. */
export interface Cursor {
  readonly tokens: readonly Token[];
  readonly text: string;
  readonly tokenClasses: ReadonlyMap<string, readonly Element[]>;
}

type State = { at: number; slots: Map<string, Match>; spec: number[] };

function slice(cursor: Cursor, from: number, to: number): string {
  if (from >= to) {
    return "";
  }
  return cursor.text.slice((cursor.tokens[from] as Token).at, (cursor.tokens[to - 1] as Token).end);
}

function isWord(t: Token | undefined): boolean {
  return t !== undefined && t.kind !== "punct" && t.kind !== "pattern";
}

function single(t: Token | undefined, cls: string): boolean {
  if (t === undefined) {
    return false;
  }
  switch (cls) {
    case "name":
      return t.kind === "name" || t.kind === "text" || t.kind === "number" || t.kind === "date";
    case "value":
      return t.kind !== "punct" && t.kind !== "pattern" && t.kind !== "var";
    case "duration":
      return t.kind === "duration";
    case "date":
      return t.kind === "date" || (t.kind === "number" && /^[0-9]{4}$/.test(t.value));
    case "number":
      return t.kind === "number";
    case "text":
      return t.kind === "text" || t.kind === "name";
    case "pattern":
      return t.kind === "pattern";
    default:
      return false;
  }
}

/** Every way the elements match the tokens from a state, longest phrases first. */
function* matchSeq(
  cursor: Cursor,
  elements: readonly Element[],
  index: number,
  state: State,
  end: number,
): Generator<State> {
  if (index === elements.length) {
    yield state;
    return;
  }
  const el = elements[index] as Element;
  for (const next of matchOne(cursor, el, state, end, elements, index)) {
    yield* matchSeq(cursor, elements, index + 1, next, end);
  }
}

function withSlot(state: State, name: string, match: Match, at: number, spec: number): State {
  const slots = new Map(state.slots);
  slots.set(name, match);
  return { at, slots, spec: [...state.spec, spec] };
}

function* matchOne(
  cursor: Cursor,
  el: Element,
  state: State,
  end: number,
  elements: readonly Element[],
  index: number,
): Generator<State> {
  const tokens = cursor.tokens;
  switch (el.e) {
    case "lit": {
      const n = el.words.length;
      if (n > 0 && state.at + n <= end && el.words.every((w, k) => tokens[state.at + k]?.value === w)) {
        const next = { at: state.at + n, slots: new Map(state.slots), spec: [...state.spec, SPECIFIC.lit] };
        if (el.capture !== undefined) {
          next.slots.set(el.capture, { text: el.v, kind: "lit", flag: true });
        }
        yield next;
      }
      return;
    }
    case "opt": {
      yield* matchSeq(cursor, el.items, 0, state, end);
      yield state;
      return;
    }
    case "alt": {
      for (const option of el.options) {
        for (const s of matchSeq(cursor, option, 0, state, end)) {
          if (el.capture !== undefined) {
            const lit = option.find((o) => o.e === "lit") as { v: string } | undefined;
            const slots = new Map(s.slots);
            slots.set(el.capture, { text: lit?.v ?? "", kind: "lit", flag: true });
            yield { ...s, slots };
          } else {
            yield s;
          }
        }
      }
      return;
    }
    case "all": {
      yield* matchAll(cursor, el.parts, new Set(), state, end);
      return;
    }
    case "slot":
      yield* matchSlot(cursor, el.name, el.cls, state, end, elements, index);
  }
}

function* matchAll(
  cursor: Cursor,
  parts: readonly (readonly Element[])[],
  used: Set<number>,
  state: State,
  end: number,
): Generator<State> {
  for (let p = 0; p < parts.length; p++) {
    if (used.has(p)) {
      continue;
    }
    for (const s of matchSeq(cursor, parts[p] as Element[], 0, state, end)) {
      if (s.at === state.at) {
        continue;
      }
      const nextUsed = new Set(used);
      nextUsed.add(p);
      yield* matchAll(cursor, parts, nextUsed, s, end);
    }
  }
  yield state;
}

function* matchSlot(
  cursor: Cursor,
  name: string,
  cls: SlotClass,
  state: State,
  end: number,
  elements: readonly Element[],
  index: number,
): Generator<State> {
  const tokens = cursor.tokens;
  const at = state.at;
  switch (cls.c) {
    case "name":
    case "value":
    case "duration":
    case "date":
    case "number":
    case "text":
    case "pattern": {
      const t = tokens[at];
      if (at < end && single(t, cls.c)) {
        yield withSlot(state, name, { text: (t as Token).value, kind: "one", cls }, at + 1, SPECIFIC.one);
      } else if (
        (cls.c === "value" || cls.c === "number") &&
        t?.value === "-" &&
        tokens[at + 1]?.kind === "number" &&
        at + 1 < end &&
        !tokens[at + 1]?.spaced
      ) {
        yield withSlot(
          state,
          name,
          { text: "-" + (tokens[at + 1] as Token).value, kind: "one", cls },
          at + 2,
          SPECIFIC.one,
        );
      }
      return;
    }
    case "coordinate": {
      const t = tokens[at];
      if (at < end && single(t, "name")) {
        if (tokens[at + 1]?.value === "/" && tokens[at + 2]?.kind === "number" && at + 2 < end) {
          yield withSlot(state, name, { text: slice(cursor, at, at + 3), kind: "one", cls }, at + 3, SPECIFIC.one);
        }
        yield withSlot(state, name, { text: (t as Token).value, kind: "one", cls }, at + 1, SPECIFIC.one);
      }
      return;
    }
    case "vocabulary": {
      let j = at;
      if (j < end && tokens[j]?.kind === "name") {
        j++;
        while (j + 1 < end && tokens[j]?.value === "." && !tokens[j]?.spaced && tokens[j + 1]?.kind === "name") {
          j += 2;
        }
        if (j + 1 < end && tokens[j]?.value === "@" && !tokens[j]?.spaced && tokens[j + 1]?.kind === "number") {
          j += 2;
        }
        yield withSlot(state, name, { text: slice(cursor, at, j), kind: "one", cls }, j, SPECIFIC.one);
      }
      return;
    }
    case "segments": {
      let j = at;
      if (j < end && tokens[j]?.kind === "number") {
        j++;
        while (j + 1 < end + 1 && tokens[j]?.value === "/" && tokens[j + 1]?.kind === "number") {
          j += 2;
        }
        yield withSlot(state, name, { text: slice(cursor, at, j), kind: "one", cls }, j, SPECIFIC.one);
      }
      return;
    }
    case "phrase": {
      let longest = at;
      while (longest < end && isWord(tokens[longest])) {
        longest++;
      }
      for (let j = longest; j > at; j--) {
        yield withSlot(state, name, { text: slice(cursor, at, j), kind: "run", cls }, j, SPECIFIC.run);
      }
      return;
    }
    case "rest":
    case "expr": {
      if (at < end) {
        const raw = slice(cursor, at, end);
        const only = end - at === 1 && tokens[at]?.kind === "text";
        yield withSlot(
          state,
          name,
          { text: only ? (tokens[at] as Token).value : raw, kind: "run", cls: only ? { c: "text" } : cls },
          end,
          SPECIFIC.run,
        );
      }
      return;
    }
    case "ref": {
      for (const [match, j] of matchRef(cursor, at, end)) {
        yield withSlot(state, name, match, j, SPECIFIC.one);
      }
      return;
    }
    case "token": {
      const pattern = cursor.tokenClasses.get(cls.name);
      if (pattern === undefined) {
        return;
      }
      for (const s of matchSeq(cursor, pattern, 0, { at, slots: new Map(), spec: [] }, end)) {
        if (s.at > at) {
          yield withSlot(
            state,
            name,
            { text: slice(cursor, at, s.at), kind: "one", sub: s.slots, cls },
            s.at,
            SPECIFIC.one,
          );
        }
      }
      return;
    }
    case "list": {
      yield* matchList(cursor, name, cls, state, end);
    }
  }
}

function* matchList(cursor: Cursor, name: string, cls: { c: "list"; of: SlotClass }, state: State, end: number) {
  const tokens = cursor.tokens;
  const items: Match[] = [];
  let j = state.at;
  for (;;) {
    let stop = j;
    let depth = 0;
    while (stop < end) {
      const v = (tokens[stop] as Token).value;
      if (v === "(" || v === "[") {
        depth++;
      } else if (v === ")" || v === "]") {
        depth--;
      } else if (v === "," && depth === 0 && (tokens[stop] as Token).kind === "punct") {
        break;
      }
      stop++;
    }
    if (stop === j) {
      return;
    }
    const inner = { at: j, slots: new Map<string, Match>(), spec: [] as number[] };
    let got: Match | undefined;
    let reached = j;
    for (const s of matchSlot(cursor, "item", cls.of, inner, stop, [], 0)) {
      if (s.at > reached) {
        got = s.slots.get("item");
        reached = s.at;
      }
      if (s.at === stop) {
        break;
      }
    }
    if (got === undefined) {
      if (items.length === 0) {
        return;
      }
      j--;
      break;
    }
    items.push(got);
    j = reached;
    if (reached === stop && tokens[j]?.value === "," && j < end) {
      j++;
      continue;
    }
    break;
  }
  if (items.length > 0) {
    yield withSlot(state, name, { text: slice(cursor, state.at, j), kind: "list", items, cls }, j, SPECIFIC.list);
  }
}

/** A statement reference: `[k:] s.p [= v]` or `@label`. */
function* matchRef(cursor: Cursor, at: number, end: number): Generator<[Match, number]> {
  const tokens = cursor.tokens;
  if (tokens[at]?.value === "@" && single(tokens[at + 1], "name") && at + 1 < end) {
    const label = (tokens[at + 1] as Token).value;
    yield [
      { text: "@" + label, kind: "one", cls: { c: "ref" }, sub: new Map([["label", { text: label, kind: "one" }]]) },
      at + 2,
    ];
    return;
  }
  let j = at;
  let believer: string | undefined;
  if (single(tokens[j], "name") && tokens[j + 1]?.value === ":" && j + 1 < end) {
    believer = (tokens[j] as Token).value;
    j += 2;
  }
  const subjectStart = j;
  while (j < end && isWord(tokens[j])) {
    if (tokens[j + 1]?.value === "+" && !tokens[j + 1]?.spaced) {
      j += 2;
      continue;
    }
    if (tokens[j + 1]?.value === "." && !tokens[j + 1]?.spaced) {
      break;
    }
    j++;
  }
  if (j >= end || tokens[j + 1]?.value !== "." || !isWord(tokens[j])) {
    return;
  }
  const subjectText = slice(cursor, subjectStart, j + 1);
  j += 2;
  if (!single(tokens[j], "name") || j >= end) {
    return;
  }
  const predicate = (tokens[j] as Token).value;
  j++;
  const sub = new Map<string, Match>([
    ["s", { text: subjectText, kind: subjectText.includes(" ") ? "run" : "one" }],
    ["p", { text: predicate, kind: "one" }],
  ]);
  if (believer !== undefined) {
    sub.set("k", { text: believer, kind: "one" });
  }
  const base = slice(cursor, at, j);
  if (tokens[j]?.value === "=" && j < end) {
    const valueText = slice(cursor, j + 1, end);
    if (valueText !== "") {
      const only = end - (j + 1) === 1 && tokens[j + 1]?.kind === "text";
      const withValue = new Map(sub);
      withValue.set("v", { text: only ? (tokens[j + 1] as Token).value : valueText, kind: "run" });
      yield [{ text: slice(cursor, at, end), kind: "one", cls: { c: "ref" }, sub: withValue }, end];
    }
    return;
  }
  yield [{ text: base, kind: "one", cls: { c: "ref" }, sub }, j];
}

/** A line's head as forms read it, or undefined where it does not tokenize. */
export function headCursor(head: string, tokenClasses: ReadonlyMap<string, readonly Element[]>): Cursor | undefined {
  try {
    return { tokens: tokenize(head), text: head, tokenClasses };
  } catch {
    return undefined;
  }
}

/** Every match of a form over a line's head, best first. */
export function matchForm(form: FormDecl, cursor: Cursor): FormMatch | undefined {
  const { tokens } = cursor;
  let best: FormMatch | undefined;
  for (const s of matchSeq(cursor, form.pattern, 0, { at: 0, slots: new Map(), spec: [] }, tokens.length)) {
    if (s.at === tokens.length) {
      const found = { form, slots: s.slots, spec: s.spec };
      if (best === undefined || compareSpec(found.spec, best.spec) > 0) {
        best = found;
      }
      if (best !== undefined) {
        break;
      }
    }
  }
  return best;
}

export function compareSpec(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if ((a[i] as number) !== (b[i] as number)) {
      return (a[i] as number) - (b[i] as number);
    }
  }
  return 0;
}
