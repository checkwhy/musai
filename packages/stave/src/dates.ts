function minutesOfDate(text: string): number {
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

/** The first and last minute a date can name: one minute for a time, the whole year for `1824`. */
export function spanOfDate(text: string): readonly [number, number] {
  const held = spans.get(text);
  if (held !== undefined) {
    return held;
  }
  if (spans.size >= SPANS_HELD) {
    spans.clear();
  }
  const span = spanOf(text);
  spans.set(text, span);
  return span;
}

// An order check compares dates pairwise, so one date is read thousands of times.
const spans = new Map<string, readonly [number, number]>();
const SPANS_HELD = 65_536;

function spanOf(text: string): readonly [number, number] {
  const from = minutesOfDate(text);
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(text);
  if (Number.isNaN(from) || m === null) {
    return [from, from];
  }
  const [y, mo] = [Number(m[1]), Number(m[2] ?? 0)];
  const next =
    m[3] !== undefined
      ? from + 1440
      : m[2] !== undefined
        ? minutesOfDate(mo === 12 ? String(y + 1) + "-01" : String(y) + "-" + String(mo + 1).padStart(2, "0"))
        : minutesOfDate(String(y + 1).padStart(4, "0"));
  return [from, next - 1];
}

/** Whether every minute a date can name comes before every minute another can. */
export function dateBefore(a: string, b: string): boolean {
  const [x, y] = [spanOfDate(a), spanOfDate(b)];
  return Number.isNaN(x[0]) || Number.isNaN(y[0]) ? a < b : x[1] < y[0];
}
