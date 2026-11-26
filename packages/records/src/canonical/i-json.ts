import { isPlainObject } from "./plain-object.js";

/** JSON text as `JSON.parse` reads it, with why it is not I-JSON (RFC 7493) where it is not. */
export interface ParsedJsonText {
  readonly value: unknown;
  readonly problem: string | null;
}

/** A string token whole, or one structural character; what lies between is a number or literal. */
const TOKEN = /"(?:[^"\\]|\\.)*"|[{}[\],:]/g;

/** Under the `u` flag a surrogate pair reads as one code point, so this matches a lone one. */
const UNPAIRED_SURROGATE = /\p{Cs}/u;

/** The first name one object of valid JSON `text` gives two members, which `JSON.parse` keeps the
 * last of and RFC 7493 refuses. */
function repeatedName(text: string): string | null {
  const open: (Set<string> | null)[] = [];
  let naming = false;
  for (const [token] of text.matchAll(TOKEN)) {
    const names = open.at(-1) ?? null;
    if (token === "{" || token === "[") {
      open.push(token === "{" ? new Set() : null);
      naming = token === "{";
    } else if (token === "," || token === "}" || token === "]" || token === ":") {
      if (token === "}" || token === "]") {
        open.pop();
      }
      naming = token === "," && names !== null;
    } else if (naming && names !== null) {
      const name = JSON.parse(token) as string;
      if (names.has(name)) {
        return `names the member ${JSON.stringify(name)} twice in one object`;
      }
      names.add(name);
      naming = false;
    }
  }
  return null;
}

/** Why a parsed value holds what RFC 7493 refuses: an unpaired surrogate, or a number past a
 * double's range, which `JSON.parse` reads as an infinity. */
function unheldValue(value: unknown): string | null {
  if (typeof value === "string") {
    return UNPAIRED_SURROGATE.test(value) ? "holds a string with an unpaired surrogate" : null;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? null : "holds a number past the range of a double";
  }
  const entries = Array.isArray(value)
    ? value.map((item) => ["", item] as const)
    : isPlainObject(value)
      ? Object.entries(value)
      : [];
  for (const [name, member] of entries) {
    const problem = unheldValue(name) ?? unheldValue(member);
    if (problem !== null) {
      return problem;
    }
  }
  return null;
}

/** `text` parsed, or `undefined` where it is no JSON at all. */
export function parseJsonText(text: string): ParsedJsonText | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  return { value, problem: repeatedName(text) ?? unheldValue(value) };
}
