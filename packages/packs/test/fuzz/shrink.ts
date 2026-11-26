import { compare } from "./differ.js";
import { type Formula, type Model, mindOf, type Query, type Term, WORKSPACE } from "./model.js";

/** Whether every name a case uses is declared in it, so a cut never leaves a dangling name. */
export function wellFormed(m: Model): boolean {
  const points = new Set(m.points.map((p) => p.name));
  const contexts = new Set([WORKSPACE, ...m.sheets.map((s) => "sheet(" + s.name + ")")]);
  const preds = new Map(m.preds.map((p) => [p.name, p]));
  const names = new Set([...preds.keys(), ...m.derives.map((d) => d.name)]);
  const formula = (f: Formula): boolean => {
    switch (f.t) {
      case "flag":
      case "val":
      case "filled":
      case "num":
        return names.has(f.p);
      case "and":
      case "or":
      case "when":
        return formula(f.a) && formula(f.b);
      case "not":
        return formula(f.a);
      case "at":
        return points.has(f.point) && formula(f.a);
      case "in":
        return contexts.has(f.ctx) && formula(f.a);
      case "some":
      case "every":
      case "no":
      case "count":
      case "exists":
        return formula(f.body);
      case "is":
      case "atv":
        return formula(f.a);
      case "believes":
      case "knows":
        return m.minds && formula(f.a);
      case "stated":
        return preds.has(f.a.p) && formula(f.a);
      default:
        return true;
    }
  };
  const minds = new Set(m.minds ? [...contexts].flatMap((c) => ["ann", "bob"].map((k) => mindOf(k, c))) : []);
  const believes = (f: Formula): boolean => f.t === "believes" || f.t === "knows";
  const placed = (s: { ctx: string; p: string; at?: string; scope?: unknown }): boolean => {
    const p = preds.get(s.p);
    const where =
      s.scope !== undefined ? p?.over === true : s.at === undefined ? !p?.over : p?.over && points.has(s.at);
    return p !== undefined && (contexts.has(s.ctx) || minds.has(s.ctx)) && where === true;
  };
  const learnable = (p: string): boolean => {
    const x = preds.get(p);
    return x !== undefined && x.valued && x.arity === 1 && x.card !== "sum";
  };
  return (
    m.points.every((p) => p.after.every((a) => points.has(a))) &&
    m.sheets.every((s) => s.bases.every((b) => m.sheets.some((x) => x.name === b))) &&
    m.preds.every((p) => !p.over || points.size > 0) &&
    [...m.stmts, ...m.unsays, ...m.holes].every(placed) &&
    m.stmts.every(
      (s) => (s.held === undefined) === !minds.has(s.ctx) && (s.held === undefined || points.has(s.held)),
    ) &&
    m.learns.every((l) => m.minds && contexts.has(l.ctx) && learnable(l.p) && points.has(l.m)) &&
    m.queries.every((q) => !believes(q.f) || q.at !== undefined) &&
    m.derives.every((d) => d.bodies.every(formula)) &&
    m.findings.every((f) => formula(f.body) && (!f.at || points.size > 0)) &&
    m.queries.every((q) => contexts.has(q.ctx) && formula(q.f) && (q.at === undefined || points.has(q.at)))
  );
}

/** The variables a formula's top-level conjunction binds by a positive test. */
function bound(f: Formula): Set<string> {
  if (f.t === "and") {
    return new Set([...bound(f.a), ...bound(f.b)]);
  }
  if (f.t === "flag" || f.t === "val") {
    return new Set(f.args.flatMap((a) => ("v" in a ? [a.v] : [])));
  }
  if (f.t === "atv") {
    return new Set([f.v, ...bound(f.a)]);
  }
  return new Set();
}

/** Whether every untyped binder in a formula is bound by its body. */
function binders(f: Formula): boolean {
  switch (f.t) {
    case "and":
    case "or":
    case "when":
      return binders(f.a) && binders(f.b);
    case "not":
    case "at":
    case "in":
    case "is":
    case "believes":
    case "knows":
    case "stated":
      return binders(f.a);
    case "some":
    case "every":
    case "no":
      return (f.typed || bound(f.body).has(f.v)) && binders(f.body);
    case "exists":
      return bound(f.body).has(f.v) && binders(f.body);
    case "atv":
      return binders(f.a);
    case "count":
      return binders(f.body);
    default:
      return true;
  }
}

/** Whether every variable a formula reads is bound around it. */
function closed(f: Formula, vars: ReadonlySet<string>): boolean {
  const ok = (t: Term): boolean => !("v" in t) || vars.has(t.v);
  switch (f.t) {
    case "flag":
    case "filled":
    case "num":
      return f.args.every(ok);
    case "val":
      return f.args.every(ok) && ok(f.value);
    case "eq":
    case "ne":
    case "lt":
      return ok(f.a) && ok(f.b);
    case "and":
    case "or":
    case "when":
      return closed(f.a, vars) && closed(f.b, vars);
    case "not":
    case "at":
    case "in":
    case "is":
    case "believes":
    case "knows":
    case "stated":
      return closed(f.a, vars);
    case "before":
      return ok(f.a) && ok(f.b);
    case "atv":
      return vars.has(f.v) && closed(f.a, vars);
    case "some":
    case "every":
    case "no":
    case "exists":
    case "count":
      return closed(f.body, new Set([...vars, f.v]));
    case "bool":
      return true;
  }
}

/** Whether every head variable and result column is bound by a positive test (§4.2). */
function safe(m: Model): boolean {
  const all = [...m.derives.flatMap((d) => d.bodies), ...m.findings.map((f) => f.body), ...m.queries.map((q) => q.f)];
  return (
    all.every(binders) &&
    m.derives.every((d) => d.bodies.every((b) => closed(b, new Set(["x", "y", "z"].slice(0, d.arity))))) &&
    m.findings.every((f) => closed(f.body, new Set(["x"]))) &&
    m.queries.every((q) => closed(q.f, new Set(q.cols?.map((c) => c.v)))) &&
    m.queries.every((q) => (q.cols ?? []).every((c) => bound(q.f).has(c.v))) &&
    m.derives.every((d) => d.bodies.every((b) => ["x", "y", "z"].slice(0, d.arity).every((v) => bound(b).has(v)))) &&
    m.findings.every((f) => bound(f.body).has("x"))
  );
}

/** Whether a smaller case still makes the two evaluators disagree on its one question. */
function still(m: Model): boolean {
  if (!wellFormed(m) || !safe(m)) {
    return false;
  }
  try {
    const v = compare(m);
    return v.kind === "differ";
  } catch {
    return false;
  }
}

function without<T>(xs: readonly T[], i: number): T[] {
  return [...xs.slice(0, i), ...xs.slice(i + 1)];
}

function replaced<T>(xs: readonly T[], i: number, x: T): T[] {
  return [...xs.slice(0, i), x, ...xs.slice(i + 1)];
}

/** Each formula one step smaller: a child in place of its parent, or a constant. */
function smaller(f: Formula): Formula[] {
  const out: Formula[] = [];
  switch (f.t) {
    case "and":
    case "or":
    case "when":
      out.push(f.a, f.b);
      out.push(...smaller(f.a).map((a) => ({ ...f, a })), ...smaller(f.b).map((b) => ({ ...f, b })));
      break;
    case "not":
    case "at":
    case "in":
      out.push(f.a, ...smaller(f.a).map((a) => ({ ...f, a })));
      break;
    case "some":
    case "every":
    case "no":
    case "exists":
      out.push(f.body, ...smaller(f.body).map((body) => ({ ...f, body })));
      break;
    case "atv":
      out.push(...smaller(f.a).map((a) => ({ ...f, a })));
      break;
    case "count":
      out.push(...smaller(f.body).map((body) => ({ ...f, body })));
      break;
    case "is":
      out.push(f.a, ...smaller(f.a).map((a) => ({ ...f, a })));
      break;
    case "believes":
    case "knows":
      out.push(...smaller(f.a).map((a) => ({ ...f, a })));
      if (f.t === "knows") {
        out.push({ ...f, t: "believes" });
      }
      break;
    default:
      break;
  }
  if (f.t !== "bool") {
    out.push({ t: "bool", value: true }, { t: "bool", value: false });
  }
  return out;
}

/** Each case one step smaller than `m`, the cheapest cuts first. */
function* steps(m: Model): Generator<Model> {
  for (let i = 0; i < m.queries.length; i++) {
    yield { ...m, queries: without(m.queries, i) };
  }
  for (let i = 0; i < m.findings.length; i++) {
    yield { ...m, findings: without(m.findings, i) };
  }
  for (let i = 0; i < m.derives.length; i++) {
    yield { ...m, derives: without(m.derives, i) };
  }
  if (m.derives.length > 1) {
    yield { ...m, derives: [] };
  }
  if (m.rank.length > 0) {
    yield { ...m, rank: [] };
  }
  for (let i = 0; i < m.preds.length; i++) {
    yield { ...m, preds: without(m.preds, i) };
  }
  for (let i = 0; i < m.stmts.length; i++) {
    yield { ...m, stmts: without(m.stmts, i) };
  }
  for (let i = 0; i < m.unsays.length; i++) {
    yield { ...m, unsays: without(m.unsays, i) };
  }
  for (let i = 0; i < m.holes.length; i++) {
    yield { ...m, holes: without(m.holes, i) };
  }
  for (let i = 0; i < m.learns.length; i++) {
    yield { ...m, learns: without(m.learns, i) };
  }
  if (m.minds) {
    yield { ...m, minds: false };
  }
  for (let i = 0; i < m.sheets.length; i++) {
    const s = m.sheets[i];
    if (s !== undefined) {
      for (let j = 0; j < s.bases.length; j++) {
        yield { ...m, sheets: replaced(m.sheets, i, { ...s, bases: without(s.bases, j) }) };
      }
    }
  }
  for (let i = m.sheets.length - 1; i >= 0; i--) {
    yield { ...m, sheets: without(m.sheets, i) };
  }
  for (let i = 0; i < m.points.length; i++) {
    const p = m.points[i];
    if (p !== undefined) {
      for (let j = 0; j < p.after.length; j++) {
        yield { ...m, points: replaced(m.points, i, { ...p, after: without(p.after, j) }) };
      }
    }
  }
  for (let i = m.points.length - 1; i >= 0; i--) {
    yield { ...m, points: without(m.points, i) };
  }
  for (let i = 0; i < m.derives.length; i++) {
    const d = m.derives[i];
    if (d === undefined) {
      continue;
    }
    for (let j = 0; j < d.bodies.length; j++) {
      if (d.bodies.length > 1) {
        yield { ...m, derives: replaced(m.derives, i, { ...d, bodies: without(d.bodies, j) }) };
      }
      for (const b of smaller(d.bodies[j] as Formula)) {
        yield { ...m, derives: replaced(m.derives, i, { ...d, bodies: replaced(d.bodies, j, b) }) };
      }
    }
  }
  for (let i = 0; i < m.findings.length; i++) {
    const f = m.findings[i];
    if (f !== undefined) {
      for (const body of smaller(f.body)) {
        yield { ...m, findings: replaced(m.findings, i, { ...f, body }) };
      }
    }
  }
  for (let i = 0; i < m.stmts.length; i++) {
    const st = m.stmts[i];
    if (st !== undefined && (st.voice !== undefined || st.until !== undefined || st.from !== undefined)) {
      const { voice: _v, until: _u, from: _f, ...rest } = st;
      yield { ...m, stmts: replaced(m.stmts, i, rest) };
    }
  }
  for (let i = 0; i < m.queries.length; i++) {
    const q = m.queries[i] as Query;
    for (const f of smaller(q.f)) {
      yield { ...m, queries: replaced(m.queries, i, { ...q, f }) };
    }
  }
  for (let i = 0; i < m.preds.length; i++) {
    const p = m.preds[i];
    if (p === undefined) {
      continue;
    }
    if (p.open) {
      yield { ...m, preds: replaced(m.preds, i, { ...p, open: false }) };
    }
    if (p.persistence !== undefined) {
      const { persistence: _, ...rest } = p;
      yield { ...m, preds: replaced(m.preds, i, rest) };
    }
  }
}

/** Cuts a disagreeing case down until no single step keeps the disagreement. */
export function shrink(m: Model, budget = 4000): Model {
  let best = m;
  let tries = 0;
  let moved = true;
  while (moved && tries < budget) {
    moved = false;
    for (const next of steps(best)) {
      tries++;
      if (still(next)) {
        best = next;
        moved = true;
        break;
      }
      if (tries >= budget) {
        break;
      }
    }
  }
  return best;
}
