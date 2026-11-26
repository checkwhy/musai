import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Session, type Source, show, solve } from "@musai/stave";
import type { Hole, Model, Query, Truth } from "./model.js";
import { print, printQuery } from "./print.js";
import { Reference } from "./reference.js";

const KERNEL: Source = {
  file: "kernel.stave",
  text: readFileSync(fileURLToPath(new URL("../../../stave/kernel.stave", import.meta.url)), "utf8"),
};

export interface Mismatch {
  readonly query?: Query;
  readonly text: string;
  readonly engine: Truth | string;
  readonly reference: Truth | string;
}

export type Verdict =
  | { readonly kind: "agree"; readonly queries: number }
  | { readonly kind: "refused"; readonly findings: readonly string[] }
  | { readonly kind: "differ"; readonly mismatches: readonly Mismatch[] };

/** Loads the printed case into the evaluator and asks both evaluators every question. */
export function compare(m: Model, only?: readonly Query[]): Verdict {
  const printed = print(m);
  const session = new Session(
    [KERNEL, { file: "t.stave", text: printed.vocabulary }],
    [{ file: "a.stave", text: printed.document }],
    {},
    new Map(),
  );
  const refused = session.types.filter((f) => f.severity !== "lint").map((f) => f.code + " " + f.line + " " + f.text);
  if (refused.length > 0) {
    return { kind: "refused", findings: refused };
  }
  const reference = new Reference(m);
  const mismatches: Mismatch[] = [];
  for (const q of only ?? m.queries) {
    const text = printQuery(q);
    if (q.cols !== undefined) {
      const [engine, ref] = [askRows(session, text, q), refRows(reference, q)];
      if (engine !== ref) {
        mismatches.push({ query: q, text, engine, reference: ref });
      }
      continue;
    }
    let engine: Truth | string;
    try {
      engine = session.truth(text, WORKSPACE_CTX);
    } catch (e) {
      engine = "throws: " + (e as Error).message;
    }
    let ref: Truth | string;
    try {
      ref = reference.truth(q);
    } catch (e) {
      ref = "throws: " + (e as Error).message;
    }
    if (engine !== ref) {
      mismatches.push({ query: q, text, engine, reference: ref });
    }
  }
  if (only === undefined) {
    const rows = (xs: readonly string[]): string[] => [...new Set(xs)].sort();
    const engine = rows(
      session
        .findings({ possible: true })
        .filter((f) => m.findings.some((x) => x.name === f.name))
        .map((f) => (f.possible ? "possible " : "") + show(f.ctx) + ": " + f.name + "(" + f.args.join(", ") + ")"),
    );
    const ref = rows(
      reference
        .findings()
        .map((f) => (f.possible ? "possible " : "") + f.ctx + ": " + f.name + "(" + f.args.join(", ") + ")"),
    );
    for (const row of engine.filter((x) => !ref.includes(x))) {
      mismatches.push({ text: "finding " + row, engine: "reported", reference: "absent" });
    }
    for (const row of ref.filter((x) => !engine.includes(x))) {
      mismatches.push({ text: "finding " + row, engine: "absent", reference: "reported" });
    }
    if (mismatches.length === 0) {
      mismatches.push(...compareSolver(m, session));
    }
  }
  return mismatches.length === 0 ? { kind: "agree", queries: m.queries.length } : { kind: "differ", mismatches };
}

const WORKSPACE_CTX = { t: "ctx", kind: "workspace", args: ["w"] } as const;

/** A question's rows as one text: each that holds, then each left open, in its columns. */
function rowsText(holds: readonly (readonly string[])[], open: readonly (readonly string[])[]): string {
  const lines = (tag: string, rows: readonly (readonly string[])[]): string[] =>
    rows.map((r) => tag + " " + r.join(", ")).sort(byCodePoint);
  return [...lines("holds", holds), ...lines("open", open)].join("\n") || "none";
}

function askRows(session: Session, text: string, q: Query): string {
  try {
    const a = session.ask(text, WORKSPACE_CTX);
    const order = (q.cols ?? []).map((c) => a.columns.indexOf(c.v.slice(1)));
    const pick = (values: readonly string[]): string[] => order.map((i) => values[i] ?? "?");
    return rowsText(
      a.rows.map((r) => pick(r.values)),
      a.open.map((r) => pick(r.values)),
    );
  } catch (e) {
    return "throws: " + (e as Error).message;
  }
}

function refRows(reference: Reference, q: Query): string {
  try {
    const r = reference.rows(q);
    return rowsText(r.holds, r.open);
  } catch (e) {
    return "throws: " + (e as Error).message;
  }
}

/** At most this many assignments are enumerated, so a case stays a fraction of a second. */
const ASSIGNMENTS = 64;

function slot(h: Hole): string {
  return h.p + "(" + h.args.join(", ") + ")";
}

function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The solver's `consistent`, `forced` and `menu`, against the reference over every assignment. */
function compareSolver(m: Model, session: Session): Mismatch[] {
  const holes = m.holes.filter((h) => h.fill === undefined && (h.candidates?.length ?? 0) > 0);
  const total = holes.reduce((n, h) => n * (h.candidates?.length ?? 1), 1);
  if (holes.length === 0 || total > ASSIGNMENTS) {
    return [];
  }
  const forked = session.findings({ possible: true }).some((f) => !m.findings.some((x) => x.name === f.name));
  if (forked) {
    return [];
  }
  holes.sort((a, b) => byCodePoint(slot(a), slot(b)));
  const candidates = (h: Hole): string[] => [...(h.candidates ?? [])].sort(byCodePoint);
  const rows = (fills: ReadonlyMap<Hole, string>): { holds: Set<string>; any: number } => {
    const filled: Model = {
      ...m,
      holes: m.holes.map((h) => (fills.has(h) ? { ...h, fill: fills.get(h) as string } : h)),
    };
    const found = new Reference(filled).findings();
    const holds = new Set(found.filter((f) => !f.possible).map((f) => f.name + "(" + f.args.join(", ") + ")"));
    return { holds, any: found.length };
  };
  const out: Mismatch[] = [];
  const assignments: Map<Hole, string>[] = holes.reduce<Map<Hole, string>[]>(
    (acc, h) => acc.flatMap((a) => candidates(h).map((c) => new Map([...a, [h, c]]))),
    [new Map()],
  );
  const witness = assignments.find((a) => rows(a).any === 0);
  const expected =
    witness === undefined ? "fails" : "holds\nwitness " + [...witness].map(([h, c]) => slot(h) + " = " + c).join(", ");
  const question = "consistent budget " + total;
  const engine = answerText(session, question);
  if (engine !== expected) {
    out.push({ text: "solver " + question, engine, reference: expected });
  }
  const clean = assignments.filter((a) => rows(a).any === 0);
  const forced =
    clean.length === 0
      ? "fails"
      : [
          "holds",
          ...holes.map((h) => {
            const values = [...new Set(clean.map((a) => a.get(h) as string))].sort(byCodePoint);
            return values.length === 1
              ? "fill " + slot(h) + " = " + values[0] + " ; by solver consistent"
              : "free " + slot(h) + ": " + values.join(", ");
          }),
        ].join("\n");
  const forcedEngine = freeSorted(answerText(session, "forced budget " + total));
  if (forcedEngine !== forced) {
    out.push({ text: "solver forced budget " + total, engine: forcedEngine, reference: forced });
  }
  const now = rows(new Map()).holds;
  for (const h of holes) {
    const lines = candidates(h).map((c) => {
      const next = rows(new Map([[h, c]])).holds;
      const adds = [...next].filter((r) => !now.has(r)).sort();
      const clears = [...now].filter((r) => !next.has(r)).sort();
      return (
        "candidate " +
        c +
        (adds.length === 0 ? "" : " adds " + adds.join(", ")) +
        (clears.length === 0 ? "" : " clears " + clears.join(", "))
      );
    });
    const q = "menu " + slot(h) + " budget " + candidates(h).length;
    const got = answerText(session, q);
    const want = ["holds", ...lines].join("\n");
    if (got !== want) {
      out.push({ text: "solver " + q, engine: got, reference: want });
    }
  }
  return out;
}

/** An answer with each `free` line's values in code-point order, which the solver need not keep. */
function freeSorted(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const m = /^(free [^:]+: )(.*)$/.exec(line);
      return m === null ? line : (m[1] as string) + (m[2] as string).split(", ").sort(byCodePoint).join(", ");
    })
    .join("\n");
}

function answerText(session: Session, question: string): string {
  try {
    const a = solve(session, question);
    return [a.answer, ...a.lines].join("\n");
  } catch (e) {
    return "throws: " + (e as Error).message;
  }
}
