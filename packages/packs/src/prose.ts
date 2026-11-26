import { type Domain, type Evaluator, type Fn, plain, type Span, type Value } from "@musai/stave";

/** One code point of a passage, where it stands in its file. */
interface Point {
  readonly ch: string;
  readonly line: number;
  readonly col: number;
}

/** A unit's text, each code point placed, so a match in it maps back to the file. */
interface Unit {
  readonly points: readonly Point[];
  /** The file lines the unit covers, as their code points. */
  readonly lines: readonly (readonly Point[])[];
  readonly paragraphs: number;
  readonly sentences: number;
}

interface Passage {
  readonly file: string;
  readonly lines: readonly (readonly Point[])[];
}

const WORD = "[\\p{L}\\p{N}_]";
const SPACE = /^\p{White_Space}$/u;

function items(v: Value | undefined): Value[] {
  if (v === undefined) {
    return [];
  }
  return typeof v !== "string" && v.t === "tuple" ? [...v.items] : [v];
}

/** A pattern of the prose pack's dialect as a JavaScript expression, or the reason it is none. */
export function compilePattern(source: string, unit = ""): RegExp | string {
  let text = source;
  let flags = "gv";
  if (text.startsWith("(?i)")) {
    text = text.slice(4);
    flags += "i";
  }
  if (unit === "passage") {
    flags += "m";
  }
  const out: string[] = [];
  const cps = [...text];
  let depth = 0;
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i] as string;
    if (c === "\\") {
      const n = cps[++i];
      if (n === undefined) {
        return "a pattern does not end in \\";
      }
      const escaped = classEscape(n, false);
      if (escaped !== undefined) {
        out.push(escaped);
      } else if (n === "b" || n === "B") {
        const at = "(?<=" + WORD + ")(?!" + WORD + ")|(?<!" + WORD + ")(?=" + WORD + ")";
        const inside = "(?<=" + WORD + ")(?=" + WORD + ")|(?<!" + WORD + ")(?!" + WORD + ")";
        out.push("(?:" + (n === "b" ? at : inside) + ")");
      } else if (/[\p{P}\p{S}]/u.test(n)) {
        out.push("\\" + n);
      } else {
        return "\\" + n + " is no escape of the pattern dialect";
      }
      continue;
    }
    if (c === "[") {
      const end = classEnd(cps, i);
      if (end < 0) {
        return "a class [ is not closed";
      }
      const body = translateClass(cps.slice(i + 1, end));
      if (typeof body !== "string") {
        return body.problem;
      }
      out.push(body);
      i = end;
      continue;
    }
    if (c === "(") {
      if (cps[i + 1] === "?") {
        if (cps[i + 2] !== ":") {
          return "only (?: …) and a leading (?i) are groups of the pattern dialect";
        }
        out.push("(?:");
        i += 2;
      } else {
        out.push("(");
      }
      depth++;
      continue;
    }
    if (c === ")") {
      depth--;
      if (depth < 0) {
        return "a ) closes no group";
      }
      out.push(")");
      continue;
    }
    if (c === ".") {
      out.push("[^\\n]");
      continue;
    }
    out.push(c);
  }
  if (depth !== 0) {
    return "a group ( is not closed";
  }
  try {
    return new RegExp(out.join(""), flags);
  } catch (e) {
    return (e as Error).message;
  }
}

function classEscape(n: string, inClass: boolean): string | undefined {
  const sets: Record<string, string> = {
    d: "\\p{Nd}",
    w: inClass ? "\\p{L}\\p{N}_" : WORD,
    s: "\\p{White_Space}",
  };
  const set = sets[n];
  if (set !== undefined) {
    return set;
  }
  const negated = sets[n.toLowerCase()];
  if (negated !== undefined && n !== n.toLowerCase()) {
    return inClass ? "[^" + (n === "W" ? "\\p{L}\\p{N}_" : negated) + "]" : "[^" + sets[n.toLowerCase()] + "]";
  }
  return undefined;
}

function classEnd(cps: readonly string[], start: number): number {
  for (let j = start + 1; j < cps.length; j++) {
    if (cps[j] === "\\") {
      j++;
      continue;
    }
    if (cps[j] === "]" && j > start + 1 + (cps[start + 1] === "^" ? 1 : 0)) {
      return j;
    }
  }
  return -1;
}

function translateClass(body: readonly string[]): string | { problem: string } {
  const negate = body[0] === "^";
  const out: string[] = [];
  for (let j = negate ? 1 : 0; j < body.length; j++) {
    const c = body[j] as string;
    if (c === "\\") {
      const n = body[++j] as string;
      const escaped = classEscape(n, true);
      if (escaped !== undefined) {
        out.push(escaped);
      } else if (/[\p{P}\p{S}]/u.test(n)) {
        out.push("\\" + n);
      } else {
        return { problem: "\\" + n + " is no escape of the pattern dialect" };
      }
      continue;
    }
    if (c === "-" && j > (negate ? 1 : 0) && j < body.length - 1) {
      out.push("-");
      continue;
    }
    out.push(/[\p{P}\p{S}]/u.test(c) ? "\\" + c : c);
  }
  return "[" + (negate ? "^" : "") + out.join("") + "]";
}

function passageOf(ev: Evaluator, p: Value, excepts: readonly RegExp[]): Passage | undefined {
  const name = plain(p);
  const part = (pred: string): string | undefined => {
    let found: string | undefined;
    for (const s of ev.program.statements) {
      if (s.pred === pred && plain(s.args[0] as Value) === name && s.value !== undefined) {
        found = plain(s.value);
      }
    }
    return found;
  };
  const body = part("body");
  if (body === undefined) {
    return undefined;
  }
  const file = part("file-of") ?? name;
  const first = Number(part("first-line") ?? "1");
  const lines = body
    .normalize("NFC")
    .split("\n")
    .map((text, index) => {
      const blank = excepts.some((x) => {
        x.lastIndex = 0;
        return x.test(text);
      });
      return [...text].map((ch, col) => ({ ch: blank ? " " : ch, line: first + index, col: col + 1 }));
    });
  return { file, lines };
}

const blank = (line: readonly Point[]): boolean => line.every((p) => SPACE.test(p.ch));
const textOf = (line: readonly Point[]): string => line.map((p) => p.ch).join("");
const heading = (line: readonly Point[]): number => /^\s*(#{1,6}) /u.exec(textOf(line))?.[1]?.length ?? 0;
const listMarker = (line: readonly Point[]): number => {
  const m = /^(\s*)([-*+]|\d+[.)]) /u.exec(textOf(line));
  return m === null ? -1 : [...(m[0] as string)].length;
};
const tableRow = (line: readonly Point[]): boolean => /^\s*\|/u.test(textOf(line));
const indent = (line: readonly Point[]): number => line.findIndex((p) => !SPACE.test(p.ch));

/** A unit read across lines: each break and the white space about it one space. */
function joined(lines: readonly (readonly Point[])[], skip = 0): Point[] {
  const out: Point[] = [];
  for (const [index, line] of lines.entries()) {
    const from = index === 0 ? skip : 0;
    const body = line.slice(from);
    const start = body.findIndex((p) => !SPACE.test(p.ch));
    if (start < 0) {
      continue;
    }
    if (out.length > 0) {
      out.push({ ...(body[start] as Point), ch: " " });
    }
    let end = body.length;
    while (end > start && SPACE.test((body[end - 1] as Point).ch)) {
      end--;
    }
    out.push(...body.slice(start, end));
  }
  return out;
}

interface Block {
  readonly kind: "heading" | "list-item" | "table" | "paragraph";
  readonly lines: readonly (readonly Point[])[];
  readonly level: number;
  readonly skip: number;
}

function blocks(passage: Passage): Block[] {
  const out: Block[] = [];
  const lines = passage.lines;
  for (let i = 0; i < lines.length; ) {
    const line = lines[i] as readonly Point[];
    if (blank(line)) {
      i++;
      continue;
    }
    const level = heading(line);
    if (level > 0) {
      out.push({ kind: "heading", lines: [line], level, skip: 0 });
      i++;
      continue;
    }
    if (tableRow(line)) {
      out.push({ kind: "table", lines: [line], level: 0, skip: 0 });
      i++;
      continue;
    }
    const marker = listMarker(line);
    if (marker >= 0) {
      const item = [line];
      i++;
      while (i < lines.length) {
        const next = lines[i] as readonly Point[];
        if (blank(next) || listMarker(next) >= 0 || heading(next) > 0 || indent(next) < marker) {
          break;
        }
        item.push(next);
        i++;
      }
      out.push({ kind: "list-item", lines: item, level: 0, skip: marker });
      continue;
    }
    const paragraph = [line];
    i++;
    while (i < lines.length) {
      const next = lines[i] as readonly Point[];
      if (blank(next) || heading(next) > 0 || tableRow(next) || listMarker(next) >= 0) {
        break;
      }
      paragraph.push(next);
      i++;
    }
    out.push({ kind: "paragraph", lines: paragraph, level: 0, skip: 0 });
  }
  return out;
}

const CLOSERS = new Set(['"', "'", ")", "”", "’"]);

function sentences(points: readonly Point[], abbreviations: readonly string[]): Point[][] {
  const out: Point[][] = [];
  let start = 0;
  for (let i = 0; i < points.length; i++) {
    const c = (points[i] as Point).ch;
    if (c !== "." && c !== "!" && c !== "?") {
      continue;
    }
    let end = i + 1;
    while (end < points.length && CLOSERS.has((points[end] as Point).ch)) {
      end++;
    }
    if (end < points.length && !SPACE.test((points[end] as Point).ch)) {
      continue;
    }
    if (c === ".") {
      let w = i;
      while (w > 0 && !SPACE.test((points[w - 1] as Point).ch)) {
        w--;
      }
      const word = points
        .slice(w, i + 1)
        .map((p) => p.ch)
        .join("");
      if (/^[\d.]+$/u.test(word) || abbreviations.includes(word.toLowerCase())) {
        continue;
      }
    }
    out.push(points.slice(start, end));
    start = end;
    while (start < points.length && SPACE.test((points[start] as Point).ch)) {
      start++;
    }
    i = start - 1;
  }
  if (start < points.length) {
    out.push(points.slice(start));
  }
  return out.filter((s) => s.length > 0);
}

function linesOf(points: readonly Point[], passage: Passage): (readonly Point[])[] {
  const first = points[0]?.line;
  const last = points.at(-1)?.line;
  return passage.lines.filter((l) =>
    l[0] !== undefined && first !== undefined && last !== undefined
      ? (l[0] as Point).line >= first && (l[0] as Point).line <= last
      : false,
  );
}

function unitOf(points: readonly Point[], passage: Passage, inner: Block[], abbreviations: readonly string[]): Unit {
  const paragraphs = inner.filter((b) => b.kind === "paragraph");
  return {
    points,
    lines: linesOf(points, passage).filter((l) => !blank(l)),
    paragraphs: paragraphs.length,
    sentences: paragraphs.reduce((n, b) => n + sentences(joined(b.lines), abbreviations).length, 0),
  };
}

function unitsOf(passage: Passage, kind: string, abbreviations: readonly string[]): Unit[] {
  const all = blocks(passage);
  const of = (points: readonly Point[], inner: Block[]): Unit => unitOf(points, passage, inner, abbreviations);
  switch (kind) {
    case "passage": {
      const nonBlank = passage.lines.filter((l) => !blank(l));
      const points: Point[] = [];
      for (const [index, line] of passage.lines.entries()) {
        if (index > 0 && points.length > 0) {
          const prev = passage.lines[index - 1]?.at(-1) ?? passage.lines[index - 1]?.[0];
          points.push({ ch: "\n", line: prev?.line ?? (line[0]?.line as number), col: (prev?.col ?? 0) + 1 });
        }
        points.push(...line);
      }
      const trimmed = trim(points);
      return nonBlank.length === 0 ? [] : [of(trimmed, all)];
    }
    case "line":
      return passage.lines.filter((l) => !blank(l)).map((l) => of(trim(l), []));
    case "heading":
      return all.filter((b) => b.kind === "heading").map((b) => of(trim(b.lines[0] as Point[]), []));
    case "list-item":
      return all.filter((b) => b.kind === "list-item").map((b) => of(joined(b.lines, b.skip), [b]));
    case "paragraph":
      return all.filter((b) => b.kind === "paragraph").map((b) => of(joined(b.lines), [b]));
    case "sentence":
      return all
        .filter((b) => b.kind === "paragraph")
        .flatMap((b) => sentences(joined(b.lines), abbreviations).map((s) => of(s, [])));
    case "section": {
      const out: Unit[] = [];
      for (const [i, b] of all.entries()) {
        if (b.kind !== "heading") {
          continue;
        }
        const inner = [b];
        for (const next of all.slice(i + 1)) {
          if (next.kind === "heading" && next.level <= b.level) {
            break;
          }
          inner.push(next);
        }
        out.push(of(joined(inner.flatMap((x) => x.lines)), inner));
      }
      return out;
    }
    default:
      return [];
  }
}

function trim(points: readonly Point[]): Point[] {
  let a = 0;
  let b = points.length;
  while (a < b && SPACE.test((points[a] as Point).ch)) {
    a++;
  }
  while (b > a && SPACE.test((points[b - 1] as Point).ch)) {
    b--;
  }
  return points.slice(a, b);
}

function spanOf(file: string, points: readonly Point[]): Span | undefined {
  const first = points[0];
  const last = points.at(-1);
  if (first === undefined || last === undefined) {
    return undefined;
  }
  return {
    t: "span",
    file,
    line: first.line,
    from: first.col,
    endLine: last.line,
    to: last.col + 1,
    text: points.map((p) => p.ch).join(""),
  };
}

function measured(unit: Unit, m: string): number {
  const text = unit.points.map((p) => p.ch).join("");
  switch (m) {
    case "chars":
      return unit.points.length;
    case "width":
      return Math.max(0, ...unit.lines.map((l) => textOf(l).trimEnd().length && [...textOf(l).trimEnd()].length));
    case "words":
      return text.split(/\p{White_Space}+/u).filter((w) => w !== "").length;
    case "lines":
      return unit.lines.length;
    case "sentences":
      return unit.sentences;
    case "paragraphs":
      return unit.paragraphs;
    default:
      return 0;
  }
}

function matchSpans(file: string, unit: Unit, x: RegExp): { span: Span; groups: string[] }[] {
  const text = unit.points.map((p) => p.ch).join("");
  const index: number[] = [];
  let at = 0;
  for (const p of unit.points) {
    index.push(at);
    at += p.ch.length;
  }
  const pointAt = (offset: number): number => {
    const i = index.findIndex((o) => o >= offset);
    return i < 0 ? unit.points.length : i;
  };
  const out: { span: Span; groups: string[] }[] = [];
  x.lastIndex = 0;
  for (const m of text.matchAll(x)) {
    const from = pointAt(m.index);
    const to = pointAt(m.index + m[0].length);
    const span = spanOf(file, unit.points.slice(from, to));
    if (span !== undefined) {
      out.push({ span, groups: m.slice(1).map((g) => g ?? "") });
    }
  }
  return out;
}

function patterns(v: Value | undefined, unit: string): RegExp[] {
  return items(v).flatMap((e) => {
    const x = compilePattern(plain(e), unit);
    return typeof x === "string" ? [] : [x];
  });
}

function read(
  ev: Evaluator,
  p: Value | undefined,
  u: Value | undefined,
  a: Value | undefined,
  e: Value | undefined,
): { passage: Passage; units: Unit[] } | undefined {
  const passage = passageOf(ev, p as Value, patterns(e, "line"));
  if (passage === undefined) {
    return undefined;
  }
  const abbreviations = items(a).map((x) => plain(x).toLowerCase());
  return { passage, units: unitsOf(passage, plain(u as Value), abbreviations) };
}

function functions(): Map<string, Fn> {
  const fns = new Map<string, Fn>();
  fns.set("musai.prose/units", ([p, u, a], ev) => {
    const got = read(ev, p, u, a, undefined);
    return (got?.units ?? []).flatMap((unit, i) => {
      const spot = spanOf(got?.passage.file as string, unit.points);
      return spot === undefined ? [] : [{ t: "tuple", items: [String(i + 1), String(i), spot] } as Value];
    });
  });
  fns.set("musai.prose/measure", ([p, m, u, a, e], ev) => {
    const got = read(ev, p, u, a, e);
    return (got?.units ?? []).flatMap((unit, i) => {
      const spot = spanOf(got?.passage.file as string, unit.points);
      const n = String(measured(unit, plain(m as Value)));
      return spot === undefined ? [] : [{ t: "tuple", items: [String(i + 1), n, spot] } as Value];
    });
  });
  fns.set("musai.prose/matches", ([p, x, u, a, e], ev) => {
    const got = read(ev, p, u, a, e);
    const pattern = compilePattern(plain(x as Value), plain(u as Value));
    if (got === undefined || typeof pattern === "string") {
      return [];
    }
    return got.units.flatMap((unit) => matchSpans(got.passage.file, unit, pattern).map((m) => m.span));
  });
  fns.set("musai.prose/first", ([p, x, u, a], ev) => {
    const got = read(ev, p, u, a, undefined);
    const pattern = compilePattern(plain(x as Value), plain(u as Value));
    if (got === undefined || typeof pattern === "string") {
      return [];
    }
    for (const unit of got.units) {
      const found = matchSpans(got.passage.file, unit, pattern)[0];
      if (found !== undefined) {
        return [found.span];
      }
    }
    return [];
  });
  fns.set("musai.prose/capture", ([t, x]) => {
    const pattern = compilePattern(plain(x as Value));
    if (typeof pattern === "string") {
      return [];
    }
    pattern.lastIndex = 0;
    const m = pattern.exec(plain(t as Value));
    const group = m?.[1];
    return group === undefined ? [] : [group.toLowerCase()];
  });
  fns.set("musai.prose/whole", ([p], ev) => {
    const got = read(ev, p, "passage", undefined, undefined);
    const unit = got?.units[0];
    return unit === undefined ? undefined : spanOf(got?.passage.file as string, unit.points);
  });
  fns.set("musai.prose/place-of", ([p, q], ev) => {
    const got = read(ev, p, "passage", undefined, undefined);
    const unit = got?.units[0];
    if (got === undefined || unit === undefined) {
      return undefined;
    }
    const words = plain((q ?? "") as Value)
      .trim()
      .split(/\p{White_Space}+/u)
      .filter((w) => w !== "");
    if (words.length > 0) {
      const escaped = words.map((w) => w.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&"));
      const found = matchSpans(got.passage.file, unit, new RegExp(escaped.join("\\s+"), "gu"))[0];
      if (found !== undefined) {
        return found.span;
      }
    }
    return spanOf(got.passage.file, unit.points);
  });
  return fns;
}

/** What the prose pack adds when its documents are read: its functions. */
export const proseDomain: Domain = {
  functions: functions(),
  pattern: (source) => {
    const compiled = compilePattern(source);
    return typeof compiled === "string" ? compiled : undefined;
  },
};
