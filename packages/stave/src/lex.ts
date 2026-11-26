import { DATE, DURATION, NUMBER } from "./values.js";

export interface Finding {
  readonly code: string;
  readonly file: string;
  readonly line: number;
  readonly text: string;
  readonly severity: "error" | "warning" | "lint";
  readonly edits?: readonly Edit[];
  readonly args?: readonly string[];
  readonly group?: string;
}

export interface Edit {
  readonly file: string;
  readonly line: number;
  readonly from: number;
  readonly endLine?: number;
  readonly to: number;
  readonly replacement: string;
}

/** One physical line as read: its number in the file, its indentation and its text with any
 * comment removed. */
export interface Line {
  readonly file: string;
  readonly no: number;
  readonly indent: number;
  readonly text: string;
  /** The text as written, comment included, for a form's free text and for edits. */
  readonly raw: string;
}

/** The lines of a document a reader sees: in a Markdown file, those fenced as Stave or as a name in
 * `fences` only. */
export function readLines(file: string, source: string, findings: Finding[], fences: readonly string[]): Line[] {
  const text = source.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const physical = text.split("\n");
  const markdown = file.endsWith(".md");
  let fenced = !markdown;
  const lines: Line[] = [];
  physical.forEach((raw, index) => {
    const no = index + 1;
    if (markdown) {
      if (/^\s*```(?!`)/.test(raw)) {
        const name = /^\s*```(\S*)\s*$/.exec(raw)?.[1];
        fenced = !fenced && name !== undefined && (name === "stave" || fences.includes(name));
        return;
      }
      if (!fenced) {
        return;
      }
    }
    const leading = /^[ \t]*/.exec(raw)?.[0] ?? "";
    if (leading.includes("\t")) {
      if (raw.trim() !== "") {
        findings.push({
          code: "lex/tab-indent",
          file,
          line: no,
          text: "a tab indents this line",
          severity: "error",
          edits: [
            {
              file,
              line: no,
              from: 1,
              to: leading.length + 1,
              replacement: leading.replace(/\t/g, "  "),
            },
          ],
        });
      }
      return;
    }
    const body = stripComment(raw);
    if (body.trim() === "") {
      return;
    }
    lines.push({ file, no, indent: leading.length, text: body.trimEnd(), raw: raw.trimEnd() });
  });
  return lines;
}

/** A line with its comment removed: from a `#` that begins the line or follows whitespace,
 * outside quotes. */
export function stripComment(raw: string): string {
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === "\\" && quoted) {
      i++;
      continue;
    }
    if (c === '"') {
      quoted = !quoted;
      continue;
    }
    if (c === "#" && !quoted && (i === 0 || /\s/.test(raw[i - 1] as string))) {
      return raw.slice(0, i);
    }
  }
  return raw;
}

export type TokenKind = "name" | "text" | "number" | "duration" | "date" | "var" | "punct" | "pattern";

export interface Token {
  readonly kind: TokenKind;
  readonly value: string;
  /** 0-based offset into the text tokenised. */
  readonly at: number;
  readonly end: number;
  readonly quoted?: boolean;
  /** True when whitespace precedes the token. */
  readonly spaced: boolean;
}

const PUNCT2 = ["!=", "<=", ">=", "->", "=>", "..", ":=", "--"];
const PUNCT1 = "()[]{},:;=.@+-<>!|&*/\\";
const NAME = /[\p{L}\p{N}_][\p{L}\p{N}_'-]*/uy;

export class LexError extends Error {}

export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const spaced = i === 0 || /\s/.test(text[i - 1] as string);
    if (c === '"') {
      let j = i + 1;
      let value = "";
      while (j < text.length && text[j] !== '"') {
        if (text[j] === "\\") {
          const next = text[j + 1];
          value += next === "n" ? "\n" : (next ?? "");
          j += 2;
          continue;
        }
        value += text[j];
        j++;
      }
      if (j >= text.length) {
        throw new LexError("a quote opened at column " + (i + 1) + " is never closed");
      }
      tokens.push({ kind: "text", value: value.normalize("NFC"), at: i, end: j + 1, quoted: true, spaced });
      i = j + 1;
      continue;
    }
    if (c === "/" && patternStarts(tokens, spaced)) {
      let j = i + 1;
      while (j < text.length && !(text[j] === "/" && text[j - 1] !== "\\")) {
        j++;
      }
      if (j < text.length) {
        tokens.push({ kind: "pattern", value: text.slice(i + 1, j).replace(/\\\//g, "/"), at: i, end: j + 1, spaced });
        i = j + 1;
        continue;
      }
    }
    if (c === "?" && NAME_START.test(text[i + 1] ?? "")) {
      NAME.lastIndex = i + 1;
      const m = NAME.exec(text) as RegExpExecArray;
      tokens.push({ kind: "var", value: m[0].normalize("NFC"), at: i, end: i + 1 + m[0].length, spaced });
      i += 1 + m[0].length;
      continue;
    }
    NAME.lastIndex = i;
    const m = NAME.exec(text);
    if (m !== null) {
      let word = m[0];
      let end = i + word.length;
      // An exact decimal reads past its point.
      if (/^[0-9]+$/.test(word) && text[end] === "." && /[0-9]/.test(text[end + 1] ?? "")) {
        const fraction = /^[0-9]+/.exec(text.slice(end + 1)) as RegExpExecArray;
        word = word + "." + fraction[0];
        end += 1 + fraction[0].length;
        // A version reads on through each further point.
        while (text[end] === "." && /[0-9]/.test(text[end + 1] ?? "")) {
          const part = /^[0-9]+/.exec(text.slice(end + 1)) as RegExpExecArray;
          word += "." + part[0];
          end += 1 + part[0].length;
        }
      }
      if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}$/.test(word) && /^:[0-9]{2}/.test(text.slice(end))) {
        let rest = text.slice(end, end + 3);
        const zone = /^(Z|[+-][0-9]{2}:[0-9]{2})/.exec(text.slice(end + 3));
        if (zone !== null) {
          rest += zone[0];
        }
        word += rest;
        end += rest.length;
      }
      tokens.push({ kind: classify(word), value: word.normalize("NFC"), at: i, end, spaced });
      i = end;
      continue;
    }
    if (c === "-" && text[i + 1] === "-" && /[0-9]/.test(text[i + 2] ?? "")) {
      const date = /^--[0-9]{2}(-[0-9]{2})?/.exec(text.slice(i)) as RegExpExecArray;
      tokens.push({ kind: "date", value: date[0], at: i, end: i + date[0].length, spaced });
      i += date[0].length;
      continue;
    }
    const two = text.slice(i, i + 2);
    if (PUNCT2.includes(two)) {
      tokens.push({ kind: "punct", value: two, at: i, end: i + 2, spaced });
      i += 2;
      continue;
    }
    if (PUNCT1.includes(c) || c === "?") {
      tokens.push({ kind: "punct", value: c, at: i, end: i + 1, spaced });
      i++;
      continue;
    }
    tokens.push({ kind: "punct", value: c, at: i, end: i + 1, spaced });
    i++;
  }
  return tokens;
}

const NAME_START = /[\p{L}\p{N}_]/u;

function patternStarts(tokens: readonly Token[], spaced: boolean): boolean {
  const last = tokens.at(-1);
  if (last === undefined) {
    return true;
  }
  return spaced || (last.kind === "punct" && "([,=:".includes(last.value));
}

function classify(word: string): TokenKind {
  if (NUMBER.test(word)) {
    return "number";
  }
  if (DURATION.test(word)) {
    return "duration";
  }
  if (DATE.test(word) && /^[0-9]{4}/.test(word) && word.length >= 4 && word.includes("-")) {
    return "date";
  }
  return "name";
}

/** Splits a line at `;` outside quotes and brackets: its head and its attribute parts. */
export function splitAttributes(text: string): { head: string; parts: { text: string; at: number }[] } {
  const cuts: number[] = [];
  let quoted = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\" && quoted) {
      i++;
      continue;
    }
    if (c === '"') {
      quoted = !quoted;
    } else if (!quoted && (c === "(" || c === "[" || c === "{")) {
      depth++;
    } else if (!quoted && (c === ")" || c === "]" || c === "}")) {
      depth--;
    } else if (!quoted && depth <= 0 && c === ";") {
      cuts.push(i);
    }
  }
  if (cuts.length === 0) {
    return { head: text, parts: [] };
  }
  const head = text.slice(0, cuts[0]);
  const parts = cuts.map((cut, index) => ({
    text: text.slice(cut + 1, cuts[index + 1] ?? text.length),
    at: cut + 1,
  }));
  return { head, parts };
}

/** Whether a line leaves a bracket or a quote open. */
export function openAtEnd(text: string): boolean {
  let quoted = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\" && quoted) {
      i++;
      continue;
    }
    if (c === '"') {
      quoted = !quoted;
    } else if (!quoted && (c === "(" || c === "[" || c === "{")) {
      depth++;
    } else if (!quoted && (c === ")" || c === "]" || c === "}")) {
      depth--;
    }
  }
  return depth > 0;
}
