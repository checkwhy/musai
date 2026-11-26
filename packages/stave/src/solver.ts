import type { Truth } from "./eval.js";
import { ParseError } from "./expr.js";
import type { FillDecl, HoleDecl, Statement } from "./program.js";
import type { Session } from "./session.js";
import { byText, type Ctx, show, type Value } from "./values.js";

/** A solver question's answer: holds, fails or open, with its witness or reason as lines. */
export interface SolverAnswer {
  readonly answer: Truth;
  readonly lines: readonly string[];
  readonly steps: number;
}

/** A budget ran out: the question answers open. */
class Spent extends Error {}

class Steps {
  used = 0;
  readonly budget: number;
  constructor(budget: number) {
    this.budget = budget;
  }
  take(): void {
    if (this.used >= this.budget) {
      throw new Spent();
    }
    this.used++;
  }
}

/** Asks a solver question (§10.3), as `consistent budget 8` or `menu colour(q) budget 2`. */
export function solve(session: Session, question: string): SolverAnswer {
  const words = parseQuestion(question);
  const steps = new Steps(words.budget);
  const answer = (a: Truth, lines: readonly string[] = []): SolverAnswer => ({ answer: a, lines, steps: steps.used });
  try {
    switch (words.kind) {
      case "consistent":
        return consistent(session, words, steps, answer);
      case "conflict":
        return conflict(session, words, steps, answer);
      case "menu":
        return menu(session, words, steps, answer);
      case "when":
        return when(session, words, steps, answer);
      case "can-learn":
        return canLearn(session, words, steps, answer);
      case "forced":
        return forced(session, words, steps, answer);
    }
  } catch (e) {
    if (e instanceof Spent) {
      return answer("open", words.partial);
    }
    throw e;
  }
}

interface Question {
  readonly kind: "consistent" | "conflict" | "menu" | "when" | "can-learn" | "forced";
  readonly subject: string;
  readonly budget: number;
  readonly ctx?: string;
  readonly finding?: string;
  readonly by?: string;
  readonly dimension?: string;
  readonly witness?: string;
  /** What an answer cut short by its budget still says. */
  partial: string[];
}

const KINDS = ["consistent", "conflict", "menu", "when", "can-learn", "forced"] as const;

function parseQuestion(text: string): Question {
  const m = /^([\w-]+)\s*(.*)$/s.exec(text.trim());
  const kind = m?.[1] as Question["kind"];
  if (m === null || !KINDS.includes(kind)) {
    throw new ParseError("a solver question is one of " + KINDS.join(", ") + ": " + text);
  }
  let rest = m[2] as string;
  const take = (re: RegExp): string | undefined => {
    const found = re.exec(rest);
    if (found === null) {
      return undefined;
    }
    rest = (rest.slice(0, found.index) + rest.slice(found.index + found[0].length)).trim();
    return found[1];
  };
  const witness = take(/\s*\bwitness\s+(.*)$/s);
  const budget = Number(take(/\s*\bbudget\s+(\d+)\b/) ?? "1000");
  const ctx = take(/\s*\bin\s+([\w-]+\(.*?\)\)?)(?=\s|$)/);
  const finding = kind === "conflict" ? take(/\s*\bfor\s+([\w/-]+)/) : undefined;
  const by = kind === "can-learn" ? take(/\s*\bby\s+(\S+)$/) : undefined;
  const dimension = kind === "when" ? take(/\s+in\s+([\w-]+)$/) : undefined;
  return {
    kind,
    subject: rest.trim(),
    budget,
    ...(ctx === undefined ? {} : { ctx }),
    ...(finding === undefined ? {} : { finding }),
    ...(by === undefined ? {} : { by }),
    ...(dimension === undefined ? {} : { dimension }),
    ...(witness === undefined ? {} : { witness }),
    partial: [],
  };
}

type Answer = (a: Truth, lines?: readonly string[]) => SolverAnswer;

function slotText(pred: string, args: readonly Value[]): string {
  return pred + "(" + args.map(show).join(", ") + ")";
}

/** The unfilled holes with candidates, by the canonical text of their slot. */
function openHoles(session: Session, ctx: string | undefined): HoleDecl[] {
  const filled = new Set(session.program.fills.map((f) => show(f.ctx) + "|" + slotText(f.pred, f.args)));
  return session.program.holes
    .filter(
      (h) =>
        (h.candidates?.length ?? 0) > 0 &&
        !filled.has(show(h.ctx) + "|" + slotText(h.pred, h.args)) &&
        (ctx === undefined || show(h.ctx) === ctx),
    )
    .sort((a, b) => (slotText(a.pred, a.args) < slotText(b.pred, b.args) ? -1 : 1));
}

function candidatesOf(h: HoleDecl): Value[] {
  return [...(h.candidates ?? [])].sort(byText);
}

function fillOf(h: HoleDecl, value: Value): FillDecl {
  return { pred: h.pred, args: h.args, value, ctx: h.ctx, conds: h.conds, by: "solver", file: "", line: 0 };
}

/** Runs `read` with the holes filled as given and the document's statements cut to `kept`. */
function under<T>(
  session: Session,
  fills: readonly FillDecl[],
  kept: readonly Statement[] | undefined,
  read: () => T,
): T {
  const program = session.program;
  const statements = [...program.statements];
  const before = program.fills.length;
  program.fills.push(...fills);
  if (kept !== undefined) {
    const keep = new Set(kept);
    program.statements.splice(
      0,
      program.statements.length,
      ...statements.filter((s) => !session.documentStatement(s) || keep.has(s)),
    );
  }
  session.refresh();
  try {
    return read();
  } finally {
    program.fills.splice(before);
    program.statements.splice(0, program.statements.length, ...statements);
    session.refresh();
  }
}

/** Each finding row as `name(args)`, those that hold and those that are possible. */
function rows(session: Session, errorsOnly: boolean): { holds: Set<string>; possible: Set<string> } {
  const holds = new Set<string>();
  const possible = new Set<string>();
  for (const ctx of session.homes) {
    for (const q of session.program.queries.values()) {
      if (q.use !== "finding" || (errorsOnly && (q.severity ?? "error") !== "error")) {
        continue;
      }
      for (const args of session.paramTuples(q)) {
        const found = session.evaluator.rows(q, args, ctx);
        const text = (row: readonly Value[]): string => q.name + "(" + [...args, ...row].map(show).join(", ") + ")";
        for (const row of found.holds) {
          holds.add(text(row));
        }
        for (const row of found.open) {
          possible.add(text(row));
        }
      }
    }
  }
  return { holds, possible };
}

function clean(session: Session): boolean {
  const r = rows(session, true);
  return r.holds.size === 0 && r.possible.size === 0;
}

function parseAssignment(session: Session, holes: readonly HoleDecl[], text: string): FillDecl[] | undefined {
  const out: FillDecl[] = [];
  for (const part of text.split(/,(?![^(]*\))/)) {
    const m = /^\s*(.+?\))\s*=\s*(.+?)\s*$/.exec(part);
    const h = m === null ? undefined : holes.find((x) => slotText(x.pred, x.args) === m[1]);
    if (m === null || h === undefined) {
      return undefined;
    }
    const value = candidatesOf(h).find((c) => show(c) === m[2]) ?? session.parseValue(m[2] as string);
    out.push(fillOf(h, value));
  }
  return out;
}

function assignmentText(fills: readonly FillDecl[]): string {
  return fills.map((f) => slotText(f.pred, f.args) + " = " + show(f.value as Value)).join(", ");
}

/** Every assignment of the holes, the first hole varying slowest. */
function* assignments(holes: readonly HoleDecl[]): Generator<FillDecl[]> {
  if (holes.length === 0) {
    yield [];
    return;
  }
  const [first, ...rest] = holes as [HoleDecl, ...HoleDecl[]];
  for (const c of candidatesOf(first)) {
    for (const tail of assignments(rest)) {
      yield [fillOf(first, c), ...tail];
    }
  }
}

function consistent(session: Session, q: Question, steps: Steps, answer: Answer): SolverAnswer {
  const holes = openHoles(session, q.ctx);
  if (q.witness !== undefined) {
    // An outside witness is checked in one step of its own, outside the budget.
    const fills = parseAssignment(session, holes, q.witness);
    if (fills !== undefined && under(session, fills, undefined, () => clean(session))) {
      return answer("holds", ["witness " + assignmentText(fills)]);
    }
  }
  for (const fills of assignments(holes)) {
    steps.take();
    if (under(session, fills, undefined, () => clean(session))) {
      return answer("holds", fills.length === 0 ? [] : ["witness " + assignmentText(fills)]);
    }
  }
  return answer("fails");
}

/** The value each hole a solver may fill takes in every assignment that leaves no error, written
 * as the fill that lands it; holds once every assignment is tried, open if the budget ends. */
function forced(session: Session, q: Question, steps: Steps, answer: Answer): SolverAnswer {
  const holes = openHoles(session, q.ctx);
  const solverHoles = holes.filter((h) => h.fillers.some((f) => f.kind === "solver"));
  const taken = new Map<HoleDecl, Set<string>>(solverHoles.map((h) => [h, new Set()]));
  let any = false;
  for (const fills of assignments(holes)) {
    steps.take();
    if (under(session, fills, undefined, () => clean(session))) {
      any = true;
      for (const [h, values] of taken) {
        const fill = fills[holes.indexOf(h)] as FillDecl;
        values.add(show(fill.value as Value));
      }
    }
  }
  if (!any) {
    return answer("fails");
  }
  const lines = solverHoles.map((h) => {
    const values = [...(taken.get(h) as Set<string>)];
    const filler = h.fillers.find((f) => f.kind === "solver") as { kind: string; who: string };
    return values.length === 1
      ? "fill " + slotText(h.pred, h.args) + " = " + values[0] + " ; by solver " + filler.who
      : "free " + slotText(h.pred, h.args) + ": " + values.join(", ");
  });
  return answer("holds", lines);
}

function placeText(s: Statement): string {
  return s.file + ":" + s.line;
}

function conflict(session: Session, q: Question, steps: Steps, answer: Answer): SolverAnswer {
  const name = q.finding;
  const shows = (): boolean => {
    const r = rows(session, name === undefined);
    return [...r.holds].some((row) => name === undefined || row.startsWith(name + "("));
  };
  const all = session.program.statements
    .filter((s) => session.documentStatement(s))
    .sort((a, b) => (a.text < b.text ? -1 : a.text > b.text ? 1 : a.file + a.line < b.file + b.line ? -1 : 1));
  if (!under(session, [], all, shows)) {
    return answer("fails");
  }
  let kept = [...all];
  for (const s of all) {
    steps.take();
    const without = kept.filter((x) => x !== s);
    if (under(session, [], without, shows)) {
      kept = without;
    }
  }
  const lines = (set: readonly Statement[], mark: string): string[] => [
    "lines " +
      [...set]
        .sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1))
        .map(placeText)
        .join(", ") +
      " " +
      mark,
  ];
  q.partial = [];
  try {
    for (let size = 0; size < kept.length; size++) {
      for (const subset of combinations(all, size)) {
        steps.take();
        if (under(session, [], subset, shows)) {
          return answer("holds", lines(subset, "minimum"));
        }
      }
    }
  } catch (e) {
    if (e instanceof Spent) {
      return answer("holds", lines(kept, "minimal"));
    }
    throw e;
  }
  return answer("holds", lines(kept, "minimum"));
}

function* combinations<T>(xs: readonly T[], size: number, from = 0): Generator<T[]> {
  if (size === 0) {
    yield [];
    return;
  }
  for (let i = from; i <= xs.length - size; i++) {
    for (const tail of combinations(xs, size - 1, i + 1)) {
      yield [xs[i] as T, ...tail];
    }
  }
}

function menu(session: Session, q: Question, steps: Steps, answer: Answer): SolverAnswer {
  const hole = session.program.holes.find(
    (h) => slotText(h.pred, h.args) === q.subject && (q.ctx === undefined || show(h.ctx) === q.ctx),
  );
  if (hole === undefined) {
    throw new ParseError("no hole at " + q.subject);
  }
  const now = rows(session, false).holds;
  const lines: string[] = [];
  let cut = false;
  for (const c of candidatesOf(hole)) {
    if (cut || steps.used >= steps.budget) {
      cut = true;
      lines.push("candidate " + show(c) + " open");
      continue;
    }
    steps.take();
    const next = under(session, [fillOf(hole, c)], undefined, () => rows(session, false).holds);
    const adds = [...next].filter((r) => !now.has(r)).sort();
    const clears = [...now].filter((r) => !next.has(r)).sort();
    lines.push(
      "candidate " +
        show(c) +
        (adds.length === 0 ? "" : " adds " + adds.join(", ")) +
        (clears.length === 0 ? "" : " clears " + clears.join(", ")),
    );
  }
  return answer(cut ? "open" : "holds", lines);
}

/** A dimension's coordinates, each after every one before it. */
function coordinates(session: Session, dim: string): Value[] {
  const decl = session.program.dims.get(dim);
  const named = new Map<string, Value>();
  if (decl?.of !== undefined) {
    for (const v of session.evaluator.domain(decl.of)) {
      named.set(show(v), v);
    }
  }
  for (const s of session.program.statements) {
    const c = s.conds.get(dim);
    if (c?.k === "point") {
      named.set(show(c.v), c.v);
    }
  }
  const list = [...named.values()].sort(byText);
  const ev = session.evaluator;
  const below = (v: Value): number => list.filter((u) => ev.lt(dim, u, v)).length;
  return list.sort((a, b) => below(a) - below(b) || byText(a, b));
}

function onlyDimension(session: Session, given: string | undefined): string {
  if (given !== undefined) {
    return given;
  }
  const mind = [...session.program.contexts.values()].find((c) => (c.mind ?? "") !== "")?.mind;
  const first = mind ?? [...session.program.dims.keys()][0];
  if (first === undefined) {
    throw new ParseError("the question names no dimension and the vocabularies declare none");
  }
  return first;
}

function when(session: Session, q: Question, steps: Steps, answer: Answer): SolverAnswer {
  const dim = onlyDimension(session, q.dimension);
  const holds: string[] = [];
  const open: string[] = [];
  const report = (): string[] => [
    ...(holds.length === 0 ? [] : ["at " + holds.join(", ")]),
    ...(open.length === 0 ? [] : ["open at " + open.join(", ")]),
  ];
  for (const c of coordinates(session, dim)) {
    q.partial = report();
    steps.take();
    const t = session.truth("(" + q.subject + ") at " + dim + ": " + show(c));
    if (t === "holds") {
      holds.push(show(c));
    } else if (t === "open") {
      open.push(show(c));
    }
  }
  return answer(holds.length > 0 ? "holds" : open.length > 0 ? "open" : "fails", report());
}

function canLearn(session: Session, q: Question, steps: Steps, answer: Answer): SolverAnswer {
  const m = /^(\S+)\s+(.+)$/.exec(q.subject);
  if (m === null) {
    throw new ParseError("can-learn names a party and a statement: " + q.subject);
  }
  const party = m[1] as string;
  const ref = session.parseValue(m[2] as string);
  if (typeof ref === "string" || ref.t !== "ref") {
    throw new ParseError("can-learn names a statement as ref(subject, predicate): " + m[2]);
  }
  const slot = show(ref.s) + "." + ref.p + (ref.v === undefined ? "" : " = " + show(ref.v));
  const channels = session.program.channels;
  const dim = onlyDimension(session, undefined);
  const search = (): string[] | undefined => {
    const times = coordinates(session, dim).filter(
      (c) => q.by === undefined || !session.evaluator.lt(dim, session.parseValue(q.by), c),
    );
    const kind = channels[0]?.params[0]?.type ?? "party";
    const parties = session.evaluator.domain(kind).map(show).sort();
    const knows = new Map<string, string>();
    for (const at of times) {
      for (const p of parties) {
        if (!knows.has(p)) {
          steps.take();
          if (session.truth(p + " knows " + slot + " at " + dim + ": " + show(at)) === "holds") {
            knows.set(p, p + " knows it at " + show(at));
          }
        }
      }
      let moved = true;
      while (moved) {
        moved = false;
        for (const c of channels) {
          for (const a of parties.filter((x) => knows.has(x))) {
            for (const b of parties.filter((x) => !knows.has(x))) {
              steps.take();
              const call = c.name + "(" + a + ", " + b + ") at " + dim + ": " + show(at);
              if (session.truth(call) === "holds") {
                knows.set(b, b + " from " + a + " by " + c.name + " at " + show(at));
                moved = true;
              }
            }
          }
        }
      }
      if (knows.has(party)) {
        return chain(knows, party);
      }
    }
    return undefined;
  };
  const found = search();
  if (found !== undefined) {
    return answer("holds", found);
  }
  for (const fills of assignments(openHoles(session, q.ctx))) {
    if (fills.length === 0) {
      continue;
    }
    const via = under(session, fills, undefined, search);
    if (via !== undefined) {
      return answer("holds", ["witness " + assignmentText(fills), ...via]);
    }
  }
  return answer("fails");
}

function chain(knows: ReadonlyMap<string, string>, party: string): string[] {
  const out: string[] = [];
  let at: string | undefined = party;
  while (at !== undefined) {
    const line = knows.get(at) as string;
    out.unshift(line);
    at = / from (\S+) by /.exec(line)?.[1];
  }
  return out;
}

export type { Ctx };
