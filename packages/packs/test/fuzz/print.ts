import type { Formula, Hole, Model, Pred, Query, Scope, Slot, Stmt, Term } from "./model.js";

export interface Printed {
  readonly vocabulary: string;
  readonly document: string;
  readonly queries: readonly string[];
}

const ITEM_PARAMS = ["a", "b", "c", "d"];

function term(t: Term): string {
  return "v" in t ? t.v : t.c;
}

function call(p: string, args: readonly Term[]): string {
  return p + "(" + args.map(term).join(", ") + ")";
}

function setText(f: Formula & { t: "some" | "every" | "no" }): string {
  if (f.over === "point") {
    return " in point";
  }
  if (f.over !== undefined) {
    return " in [" + f.over.join(", ") + "]";
  }
  return f.typed ? " in item" : "";
}

/** Prints a formula fully bracketed, so the printed text never leans on precedence. */
export function formula(f: Formula): string {
  switch (f.t) {
    case "flag":
    case "filled":
      return call(f.p, f.args);
    case "val":
      return call(f.p, f.args) + " = " + term(f.value);
    case "eq":
      return term(f.a) + " = " + term(f.b);
    case "ne":
      return term(f.a) + " != " + term(f.b);
    case "and":
    case "or":
      return "(" + formula(f.a) + " " + f.t + " " + formula(f.b) + ")";
    case "when":
      return "(when " + formula(f.a) + " then " + formula(f.b) + ")";
    case "not":
      return "not " + formula(f.a);
    case "some":
    case "no":
    case "every":
      return "(" + (f.t === "every" ? "for every" : f.t) + " " + f.v + setText(f) + ": " + formula(f.body) + ")";
    case "exists":
      return formula(f.body);
    case "atv":
      return "(" + formula(f.a) + " at step: " + f.v + ")";
    case "lt":
      return term(f.a) + " < " + term(f.b);
    case "at":
      return "(" + formula(f.a) + " at step: " + f.point + ")";
    case "in":
      return "(in " + f.ctx + ": " + formula(f.a) + ")";
    case "bool":
      return f.value ? "true" : "false";
    case "count":
      return "count {" + f.v + " for " + f.v + " in item where " + formula(f.body) + "} " + f.op + " " + f.n;
    case "is":
      return "((" + formula(f.a) + ") is " + f.value + ")";
    case "num":
      return call(f.p, f.args) + " " + f.op + " " + f.n;
    case "stated":
      return "(stated " + formula(f.a) + ")";
    case "before":
      return "name-before(" + term(f.a) + ", " + term(f.b) + ")";
    case "believes":
    case "knows":
      return "(" + f.k + " " + f.t + " (" + formula(f.a) + "))";
  }
}

const MIND = [
  "predicate sees(k: person, s: item, p: predicate-name, m: point) ; many",
  "predicate hears(k: person, s: item, p: predicate-name, v: value, m: point) ; many",
  "context mind(k: person, c: context) ; held by k ; mind along step",
  "  derive says(this, ?s, ?p, ?v) at step: ?m ; held ?m",
  "    when sees(k, ?s, ?p, ?m) and says(c, ?s, ?p, ?v) at step: ?m",
  "  derive says(this, ?s, ?p, ?v) at step: ?m ; held ?m",
  "    when hears(k, ?s, ?p, ?v, ?m)",
];

function predLine(p: Pred): string {
  const params = ITEM_PARAMS.slice(0, p.arity)
    .map((a) => a + ": item")
    .join(", ");
  const type = p.card === "sum" ? " -> number" : p.valued ? " -> text" : "";
  const parts = ["predicate " + p.name + "(" + params + ")" + type, p.card];
  if (p.over) {
    parts.push("over step");
  }
  if (p.persistence !== undefined) {
    parts.push("persistence " + p.persistence);
  }
  if (p.open) {
    parts.push("assume open");
  }
  return parts.join(" ; ");
}

export function printVocabulary(m: Model): string {
  const lines = ["vocabulary t@1", "uses musai.kernel@1", "kind item ; open"];
  if (m.minds || m.holes.some((h) => h.fill !== undefined) || m.stmts.some((s) => s.voice !== undefined)) {
    lines.push("kind person is party ; open");
  }
  if (m.sheets.length > 0) {
    lines.push("kind sheet-name is party ; open", "  part base: many sheet-name");
    lines.push("context sheet(s: sheet-name) over sheet(base(s)) ; held by s");
  }
  if (m.points.length > 0) {
    lines.push("kind point", "  part after: many point");
    lines.push("dimension step: dag of point ; order by after ; persistence inertial");
  }
  if (m.rank.length > 0) {
    lines.push("rank from: " + m.rank.join(", "));
  }
  if (m.minds) {
    lines.push(...MIND);
  }
  lines.push(...m.preds.map(predLine));
  for (const d of m.derives) {
    const params = ["x", "y", "z"]
      .slice(0, d.arity)
      .map((a) => a + ": item")
      .join(", ");
    for (const b of d.bodies) {
      lines.push("derive " + d.name + "(" + params + ") when " + formula(b));
    }
  }
  for (const f of m.findings) {
    lines.push("finding " + f.name + "() -> (x: item" + (f.at ? ", m: point)" : ")"));
    lines.push("  where " + (f.at ? "(" + formula(f.body) + ") at step: m" : formula(f.body)));
    lines.push('  says "{x}"');
  }
  return lines.join("\n") + "\n";
}

function slotText(s: Slot | Stmt): string {
  return s.p + "(" + s.args.join(", ") + ")";
}

function stmtText(s: Stmt): string {
  return (
    slotText(s) +
    (s.value === undefined ? "" : " = " + s.value) +
    (s.scope === undefined ? "" : " under step: " + scopeText(s.scope)) +
    (s.until === undefined ? "" : " ; until " + s.until) +
    (s.voice === undefined ? "" : " ; voice " + s.voice) +
    (s.from === undefined ? "" : " ; from " + s.from.kind + (s.from.n === undefined ? "" : " " + s.from.n)) +
    (s.note === undefined ? "" : " ; note " + s.note) +
    (s.held === undefined ? "" : " ; held " + s.held)
  );
}

function scopeText(s: Scope): string {
  switch (s.k) {
    case "from":
    case "until":
      return s.k + " " + s.p;
    case "range":
      return s.p + " .. " + s.q;
    case "set":
      return "[" + s.ps.join(", ") + "]";
    case "except":
      return "except " + scopeText(s.s);
    case "any":
      return "any";
  }
}

function holeLines(h: Hole, indent: string): string[] {
  if (h.candidates !== undefined && h.fill === undefined) {
    return [indent + "hole " + slotText(h) + " ; by solver consistent ; candidates [" + h.candidates.join(", ") + "]"];
  }
  if (h.fill === undefined) {
    return [indent + "hole " + slotText(h)];
  }
  return [
    indent + "hole " + slotText(h) + " ; by ruling ann",
    indent + "fill " + slotText(h) + " = " + h.fill + " ; by ruling ann",
  ];
}

export function printDocument(m: Model): string {
  const lines = ["uses t@1"];
  const contexts = [...new Set([...m.stmts, ...m.unsays, ...m.holes, ...m.learns].map((s) => s.ctx))];
  const workspace: string[] = [];
  for (const p of m.points) {
    workspace.push("  " + p.name + " is point");
  }
  for (const p of m.points) {
    for (const a of p.after) {
      workspace.push("  after(" + p.name + ") = " + a);
    }
  }
  for (const s of m.sheets) {
    for (const b of s.bases) {
      workspace.push("  base(" + s.name + ") = " + b);
    }
  }
  if (workspace.length > 0 && !contexts.includes("workspace(w)")) {
    lines.push("in workspace(w)", ...workspace);
  }
  for (const ctx of contexts.sort()) {
    lines.push("in " + ctx);
    if (ctx === "workspace(w)") {
      lines.push(...workspace);
    }
    const own = (xs: readonly (Slot | Stmt)[]): (Slot | Stmt)[] => xs.filter((x) => x.ctx === ctx);
    const plain = (x: Slot | Stmt): boolean => x.at === undefined;
    for (const s of own(m.stmts).filter(plain)) {
      lines.push("  " + stmtText(s as Stmt));
    }
    for (const u of own(m.unsays).filter(plain)) {
      lines.push("  unsay " + slotText(u));
    }
    for (const h of own(m.holes).filter(plain)) {
      lines.push(...holeLines(h as Hole, "  "));
    }
    for (const l of m.learns.filter((x) => x.ctx === ctx)) {
      const v = l.v === undefined ? "" : ", " + l.v;
      lines.push(
        "  " + (l.v === undefined ? "sees" : "hears") + "(" + [l.k, l.s, l.p].join(", ") + v + ", " + l.m + ")",
      );
    }
    const points = [...new Set([...own(m.stmts), ...own(m.unsays), ...own(m.holes)].map((x) => x.at))];
    for (const at of points.filter((p): p is string => p !== undefined).sort()) {
      lines.push("  at step: " + at);
      const here = (x: Slot | Stmt): boolean => x.at === at;
      for (const s of own(m.stmts).filter(here)) {
        lines.push("    " + stmtText(s as Stmt));
      }
      for (const u of own(m.unsays).filter(here)) {
        lines.push("    unsay " + slotText(u));
      }
      for (const h of own(m.holes).filter(here)) {
        lines.push(...holeLines(h as Hole, "    "));
      }
    }
  }
  return lines.join("\n") + "\n";
}

export function printQuery(q: Query): string {
  let text = formula(q.f);
  if (q.at !== undefined) {
    text = "(" + text + ") at step: " + q.at;
  }
  return q.ctx === "workspace(w)" ? text : "in " + q.ctx + ": " + text;
}

export function print(m: Model): Printed {
  return { vocabulary: printVocabulary(m), document: printDocument(m), queries: m.queries.map(printQuery) };
}
