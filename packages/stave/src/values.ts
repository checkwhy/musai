export interface Ref {
  readonly t: "ref";
  readonly s: Value;
  readonly p: string;
  readonly v?: Value;
  readonly k?: Value;
}

/** A value an expression computes: a name, a text, a number, a date, a duration or a bool are all
 * the string written, since quoting never changes a value. */
export type Value = string | Ref | Ctx | Tuple | Span | Interval | StatementValue;

export interface Ctx {
  readonly t: "ctx";
  readonly kind: string;
  readonly args: readonly Value[];
}

export interface Tuple {
  readonly t: "tuple";
  readonly items: readonly Value[];
}

export interface Span {
  readonly t: "span";
  readonly file: string;
  readonly line: number;
  readonly from: number;
  readonly endLine: number;
  readonly to: number;
  readonly text: string;
}

/** Durations in minutes, either bound possibly infinite. */
export interface Interval {
  readonly t: "iv";
  readonly lo: number;
  readonly hi: number;
}

export interface StatementValue {
  readonly t: "stmt";
  readonly id: number;
  readonly text: string;
}

const BARE = /^[\p{L}\p{N}_][\p{L}\p{N}_'-]*$/u;

/** A value's canonical text: a name bare, any other text quoted. */
export function show(value: Value): string {
  if (typeof value === "string") {
    return BARE.test(value) || NUMBER.test(value) || DURATION.test(value) || DATE.test(value)
      ? value
      : JSON.stringify(value);
  }
  switch (value.t) {
    case "ref":
      return (
        (value.k === undefined ? "" : show(value.k) + ": ") +
        show(value.s) +
        "." +
        value.p +
        (value.v === undefined ? "" : " = " + show(value.v))
      );
    case "ctx":
      return value.args.length === 0 ? value.kind : value.kind + "(" + value.args.map(show).join(", ") + ")";
    case "tuple":
      return "(" + value.items.map(show).join(", ") + ")";
    case "span":
      return (
        value.file +
        ":" +
        value.line +
        ":" +
        value.from +
        "-" +
        (value.endLine === value.line ? "" : value.endLine + ":") +
        value.to
      );
    case "iv":
      return "[" + showMinutes(value.lo) + ", " + showMinutes(value.hi) + "]";
    case "stmt":
      return value.text;
  }
}

/** The text a `says` template inserts: a name or text as written. */
export function plain(value: Value): string {
  return typeof value === "string" ? value : show(value);
}

export function key(value: Value): string {
  return typeof value === "string" ? value : "\u0000" + show(value);
}

export function equal(a: Value, b: Value): boolean {
  if (typeof a === "string" && typeof b === "string") {
    if (a === b) {
      return true;
    }
    // Only a number or a duration has a second spelling, and either starts with a digit or a sign.
    if (!numeric(a) || !numeric(b)) {
      return false;
    }
    if (NUMBER.test(a) && NUMBER.test(b)) {
      return compareDecimal(a, b) === 0;
    }
    if (DURATION.test(a) && DURATION.test(b)) {
      return minutes(a) === minutes(b);
    }
    return false;
  }
  return key(a) === key(b);
}

export function numeric(text: string): boolean {
  const c = text.charCodeAt(0);
  return (c >= 48 && c <= 57) || c === 45;
}

export const NUMBER = /^-?[0-9]+(\.[0-9]+)?$/;
export const DURATION = /^([0-9]+(min|h|d|w|y))+$/;
export const DATE =
  /^(--[0-9]{2}(-[0-9]{2})?|[0-9]{4}(-[0-9]{2}(-[0-9]{2}(T[0-9]{2}:[0-9]{2}(Z|[+-][0-9]{2}:[0-9]{2})?)?)?)?)$/;

const UNIT: Record<string, number> = { min: 1, h: 60, d: 1440, w: 10080, y: 525600 };

export function minutes(duration: string): number {
  let total = 0;
  for (const part of duration.matchAll(/([0-9]+)(min|h|d|w|y)/g)) {
    total += Number(part[1]) * (UNIT[part[2] as string] as number);
  }
  return total;
}

export function showMinutes(total: number): string {
  if (total === Number.POSITIVE_INFINITY) {
    return "unbounded";
  }
  if (total === Number.NEGATIVE_INFINITY) {
    return "-unbounded";
  }
  if (total === 0) {
    return "0h";
  }
  let rest = Math.abs(total);
  let text = "";
  for (const [unit, size] of [
    ["d", 1440],
    ["h", 60],
    ["min", 1],
  ] as const) {
    const count = Math.floor(rest / size);
    if (count > 0) {
      text += count + unit;
      rest -= count * size;
    }
  }
  return (total < 0 ? "-" : "") + text;
}

/** Exact comparison of two decimals written as strings. */
export function compareDecimal(a: string, b: string): number {
  const [x, y] = [toScaled(a), toScaled(b)];
  const scale = Math.max(x.scale, y.scale);
  const left = x.digits * 10n ** BigInt(scale - x.scale);
  const right = y.digits * 10n ** BigInt(scale - y.scale);
  return left < right ? -1 : left > right ? 1 : 0;
}

function toScaled(text: string): { digits: bigint; scale: number } {
  const negative = text.startsWith("-");
  const [whole, fraction = ""] = (negative ? text.slice(1) : text).split(".");
  const digits = BigInt((whole as string) + fraction);
  return { digits: negative ? -digits : digits, scale: fraction.length };
}

export function addDecimal(a: string, b: string): string {
  const [x, y] = [toScaled(a), toScaled(b)];
  const scale = Math.max(x.scale, y.scale);
  const sum = x.digits * 10n ** BigInt(scale - x.scale) + y.digits * 10n ** BigInt(scale - y.scale);
  const negative = sum < 0n;
  let digits = (negative ? -sum : sum).toString().padStart(scale + 1, "0");
  let text = scale === 0 ? digits : digits.slice(0, digits.length - scale) + "." + digits.slice(digits.length - scale);
  if (scale > 0) {
    text = text.replace(/\.?0+$/, "");
  }
  digits = text;
  return (negative && digits !== "0" ? "-" : "") + digits;
}

export function multiplyDecimal(a: string, b: string): string {
  const [x, y] = [toScaled(a), toScaled(b)];
  const scale = x.scale + y.scale;
  const product = x.digits * y.digits;
  const negative = product < 0n;
  const digits = (negative ? -product : product).toString().padStart(scale + 1, "0");
  let text = scale === 0 ? digits : digits.slice(0, digits.length - scale) + "." + digits.slice(digits.length - scale);
  if (scale > 0) {
    text = text.replace(/\.?0+$/, "");
  }
  return (negative && text !== "0" ? "-" : "") + text;
}

/** Orders two values: numbers numerically, durations by length, the rest by code point. */
export function compare(a: Value, b: Value): number {
  if (typeof a === "string" && typeof b === "string") {
    if (NUMBER.test(a) && NUMBER.test(b)) {
      return compareDecimal(a, b);
    }
    if (DURATION.test(a) && DURATION.test(b)) {
      return minutes(a) - minutes(b);
    }
    return a < b ? -1 : a > b ? 1 : 0;
  }
  const [x, y] = [key(a), key(b)];
  return x < y ? -1 : x > y ? 1 : 0;
}

export function byText(a: Value, b: Value): number {
  const [x, y] = [show(a), show(b)];
  return x < y ? -1 : x > y ? 1 : 0;
}
