import type { Evaluator, Fn } from "./eval.js";
import { TemporalNetwork } from "./network.js";
import type { Statement } from "./program.js";
import { sha256 } from "./sha256.js";
import {
  addDecimal,
  type Interval,
  minutes,
  multiplyDecimal,
  NUMBER,
  plain,
  showMinutes,
  type Value,
} from "./values.js";

/** The kernel's own functions, by their contribution ids. */
export function builtins(): Map<string, Fn> {
  const fns = new Map<string, Fn>();
  fns.set("musai.kernel/contains", ([a, b]) => String(plain(a as Value).includes(plain(b as Value))));
  fns.set("musai.kernel/starts-with", ([a, b]) => String(plain(a as Value).startsWith(plain(b as Value))));
  fns.set("musai.kernel/name-before", ([a, b]) => String(codePointsBefore(plain(a as Value), plain(b as Value))));
  fns.set("musai.kernel/has-segment", ([a, b]) =>
    String(
      plain(a as Value)
        .split("/")
        .includes(plain(b as Value)),
    ),
  );
  const exact =
    (f: (x: string, y: string) => string): Fn =>
    ([a, b]) => {
      const [x, y] = [plain(a as Value), plain(b as Value)];
      return NUMBER.test(x) && NUMBER.test(y) ? f(x, y) : undefined;
    };
  fns.set("musai.kernel/plus", exact(addDecimal));
  fns.set("musai.kernel/times", exact(multiplyDecimal));
  fns.set("musai.kernel/concat", ([a, b]) => plain(a as Value) + plain(b as Value));
  fns.set("musai.kernel/digest", ([t]) => "sha256:" + hex(sha256(plain(t as Value).normalize("NFC"))));
  fns.set("musai.kernel/scope-narrower", () => "false");
  fns.set("musai.kernel/scope-equal", ([a, b]) => String(plain(a as Value) === plain(b as Value)));
  fns.set("musai.kernel/short-by", ([need, have]) => {
    const shortfall = range(need as Value)[0] - range(have as Value)[1];
    return shortfall > 0 && Number.isFinite(shortfall) ? showMinutes(shortfall) : undefined;
  });
  return fns;
}

/** Each thing's place in the order the documents were read: declared or first stated about. */
function writtenOrder(ev: Evaluator): Map<string, number> {
  const place = new Map<string, number>();
  for (const [k, { read }] of ev.program.declaredAt) {
    place.set(k, 2 * read);
  }
  for (const [i, s] of ev.program.statements.entries()) {
    const subject = s.args[0];
    if (!s.derived && typeof subject === "string" && !place.has(subject)) {
      place.set(subject, 2 * i + 1);
    }
  }
  return place;
}

/** Whether a is declared or first stated about before b, in the order the documents were read. */
export function writtenBeforeFunction(ev: Evaluator): Fn {
  let place: Map<string, number> | undefined;
  return ([a, b]) => {
    place ??= writtenOrder(ev);
    const [x, y] = [place.get(plain(a as Value)), place.get(plain(b as Value))];
    return x === undefined || y === undefined ? undefined : String(x < y);
  };
}

/** Whether b is the thing of a's kinds written last before a is. */
export function writtenJustBeforeFunction(ev: Evaluator): Fn {
  let previous: Map<string, string> | undefined;
  return ([a, b]) => {
    if (previous === undefined) {
      previous = new Map();
      const last = new Map<string, string>();
      const order = [...writtenOrder(ev)].sort((p, q) => p[1] - q[1]);
      for (const [subject] of order) {
        const kinds = [...(ev.program.isa.get(subject) ?? [])].sort().join(",");
        const before = last.get(kinds);
        if (before !== undefined) {
          previous.set(subject, before);
        }
        last.set(kinds, subject);
      }
    }
    const [x, y] = [plain(a as Value), plain(b as Value)];
    const before = previous.get(x);
    return before === undefined && !ev.program.isa.has(x) ? undefined : String(before === y);
  };
}

/** The time from one coordinate's end to another's start over their temporal network, citing
 * while reads are logged the statements on the path that bounds it from above. */
export function spanFunction(ev: Evaluator): (a: string, b: string) => Interval {
  interface Table {
    index: Map<string, number>;
    net: TemporalNetwork<Statement>;
  }
  let table: Table | undefined;
  const build = (): Table => {
    const points = new Set<string>();
    const parts = new Map<string, Map<string, Statement[]>>();
    for (const s of ev.program.statements) {
      if (["after", "within", "on", "gap", "lasts"].includes(s.pred) && typeof s.args[0] === "string") {
        points.add(s.args[0]);
        const byPart = parts.get(s.args[0]) ?? new Map<string, Statement[]>();
        byPart.set(s.pred, [...(byPart.get(s.pred) ?? []), s]);
        parts.set(s.args[0], byPart);
        if (s.pred === "after" || s.pred === "within") {
          points.add(plain(s.value));
        }
      }
    }
    for (const dim of ev.program.dims.values()) {
      for (const m of dim.metric && dim.of !== undefined ? ev.domain(dim.of) : []) {
        points.add(plain(m));
      }
    }
    const index = new Map<string, number>();
    // Node 0 is the epoch; each coordinate has a start (2i+1) and an end (2i+2).
    [...points].forEach((m, i) => {
      index.set(m, i);
    });
    const net = new TemporalNetwork<Statement>(2 * points.size + 1);
    // x_v - x_u <= w is the step u -> v of length w, stated by `s`.
    const edge = (u: number, v: number, w: number, s?: Statement): void => {
      net.step(u, v, w, s);
    };
    const S = (c: string): number => 2 * (index.get(c) as number) + 1;
    const E = (c: string): number => 2 * (index.get(c) as number) + 2;
    const spanned = new Set<string>();
    for (const own of parts.values()) {
      for (const w of own.get("within") ?? []) {
        spanned.add(plain(w.value));
      }
    }
    for (const m of points) {
      const own = parts.get(m) ?? new Map<string, Statement[]>();
      edge(E(m), S(m), 0);
      const lasts = own.get("lasts")?.[0];
      if (lasts === undefined && !spanned.has(m)) {
        // A coordinate with no length and nothing within it is a point.
        edge(S(m), E(m), 0);
      }
      if (lasts !== undefined) {
        edge(S(m), E(m), minutes(plain(lasts.value)), lasts);
        edge(E(m), S(m), -minutes(plain(lasts.value)), lasts);
      }
      const on = own.get("on")?.[0];
      if (on !== undefined) {
        const t = minutesOfDate(plain(on.value));
        if (!Number.isNaN(t)) {
          edge(0, S(m), t, on);
          edge(S(m), 0, -t, on);
        }
      }
      const gap = own.get("gap")?.[0];
      for (const after of own.get("after") ?? []) {
        const a = plain(after.value);
        if (gap !== undefined) {
          edge(E(a), S(m), minutes(plain(gap.value)), gap);
          edge(S(m), E(a), -minutes(plain(gap.value)), gap);
        } else {
          edge(S(m), E(a), 0, after);
        }
      }
      for (const within of own.get("within") ?? []) {
        const w = plain(within.value);
        edge(S(m), S(w), 0, within);
        edge(E(w), E(m), 0, within);
      }
    }
    return { index, net };
  };
  return (a, b) => {
    table ??= build();
    const { index, net } = table;
    const [ia, ib] = [index.get(a), index.get(b)];
    if (ia === undefined || ib === undefined) {
      return { t: "iv", lo: 0, hi: Number.POSITIVE_INFINITY };
    }
    const [sa, sb] = [2 * ia + 2, 2 * ib + 1];
    const hi = net.most(sa, sb);
    const lo = -net.most(sb, sa);
    if (ev.citing) {
      for (const s of net.reasons(sa, sb)) {
        ev.cite(s);
      }
    }
    return { t: "iv", lo: Math.max(lo, Number.NEGATIVE_INFINITY), hi };
  };
}

/** A duration or a span as its least and greatest length in minutes. */
function range(v: Value): readonly [number, number] {
  if (typeof v !== "string") {
    return v.t === "iv" ? [v.lo, v.hi] : [Number.NaN, Number.NaN];
  }
  const m = minutes(v);
  return [m, m];
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Minutes from 1970-01-01T00:00Z to a date written `YYYY[-MM[-DD[Thh:mm[zone]]]]`, a date with
 * no zone read as UTC so every machine places it alike. */
export function minutesOfDate(text: string): number {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2}):(\d{2})(Z|([+-])(\d{2}):(\d{2}))?)?)?)?$/.exec(text);
  if (m === null) {
    return Number.NaN;
  }
  const [y, mo, d] = [Number(m[1]), Number(m[2] ?? 1), Number(m[3] ?? 1)];
  // Days from the civil calendar, after Howard Hinnant's days_from_civil.
  const yy = mo <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (mo + (mo > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  const days = era * 146097 + doe - 719468;
  const offset = m[7] === undefined ? 0 : (m[7] === "-" ? -1 : 1) * (Number(m[8]) * 60 + Number(m[9]));
  return days * 1440 + Number(m[4] ?? 0) * 60 + Number(m[5] ?? 0) - offset;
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
