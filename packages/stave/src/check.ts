import type { Edit, Finding } from "./lex.js";
import { nearest } from "./near.js";
import type { Program, Statement } from "./program.js";
import { DATE, DURATION, NUMBER, plain, type Value } from "./values.js";

export const BUILTIN_PREDICATES: ReadonlySet<string> = new Set([
  "says",
  "next-stated",
  "unordered",
  "joined",
  "meets",
  "misdated",
  "contested",
  "disputed",
  "overruled",
  "is",
]);

/** Level one: each statement checked against its vocabularies. Returns the findings and the ids
 * of statements a finding other than a lint leaves out of evaluation. */
export function typeCheck(
  program: Program,
  sources: ReadonlyMap<string, string>,
): { findings: Finding[]; excluded: Set<number> } {
  const findings: Finding[] = [];
  const excluded = new Set<number>();
  const declared = new Set([...program.preds.keys(), ...program.derives.keys(), ...BUILTIN_PREDICATES]);
  const known = [...program.preds.keys()].filter((p) => !program.preds.get(p)?.part);
  const things = new Set(program.isa.keys());
  const undeclaredSeen = new Set<string>();
  for (const [name, decls] of program.derives) {
    const pred = program.preds.get(name);
    const d = decls[0];
    if (pred !== undefined && d !== undefined && pred.params.length !== d.params.length) {
      findings.push({
        code: "type/redeclared",
        file: pred.file,
        line: pred.line,
        text:
          "predicate " +
          name +
          " takes " +
          pred.params.length +
          " parameters where the derive at " +
          d.file +
          ":" +
          d.line +
          " takes " +
          d.params.length +
          "; rename one of them",
        severity: "error",
      });
    }
  }
  for (const s of program.statements) {
    if (s.file === "") {
      continue;
    }
    const decl = program.preds.get(s.pred);
    if (decl === undefined) {
      if (program.derives.has(s.pred)) {
        findings.push(at(s, "type/stated-derived", "predicate " + s.pred + " is derived and cannot be stated"));
        excluded.add(s.id);
        continue;
      }
      excluded.add(s.id);
      if (undeclaredSeen.has(s.file + ":" + s.line + ":" + s.pred)) {
        continue;
      }
      undeclaredSeen.add(s.file + ":" + s.line + ":" + s.pred);
      const edits = undeclaredEdit(s, known, sources, program);
      const like = edits.length === 1 ? "; did you mean " + (edits[0] as Edit).replacement + "?" : "";
      findings.push({
        ...at(s, "type/undeclared-predicate", "predicate " + s.pred + " is declared by no vocabulary in scope" + like),
        edits,
      });
      continue;
    }
    if (decl.params.length !== s.args.length && !(decl.part && s.args.length === 1)) {
      findings.push(at(s, "type/wrong-arity", "predicate " + s.pred + " takes " + decl.params.length + " argument(s)"));
      excluded.add(s.id);
      continue;
    }
    if (
      typeof s.value === "string" &&
      !things.has(s.value) &&
      program.kinds.has(decl.valueType) &&
      !fits(s.value, decl.valueType, program, things)
    ) {
      const members = [...program.isa].filter(([, k]) => k.has(decl.valueType)).map(([n]) => n);
      findings.push({
        ...at(s, "type/undeclared-thing", s.value + " is no " + decl.valueType + " any line declares"),
        edits: valueEdit(s, s.value, nearest(s.value, members), sources),
      });
      excluded.add(s.id);
      continue;
    }
    if (!fits(s.value, decl.valueType, program, things)) {
      findings.push(
        at(
          s,
          "type/wrong-kind",
          "predicate " + s.pred + " takes a " + decl.valueType + ", and " + plain(s.value) + " is not one",
        ),
      );
      excluded.add(s.id);
      continue;
    }
    for (const [d, c] of s.conds) {
      const dim = program.dims.get(d);
      if (dim?.of !== undefined && c.k === "point" && program.kinds.get(dim.of)?.open !== true) {
        const base = plain(c.v).replace(/\/[0-9]+$/, "");
        if (!(program.isa.get(base)?.has(dim.of) ?? false)) {
          const line = c.line ?? enclosingLine(s, base, sources);
          if (!undeclaredSeen.has(s.file + ":" + line + ":@" + base)) {
            undeclaredSeen.add(s.file + ":" + line + ":@" + base);
            findings.push({
              ...at(s, "type/undeclared-coordinate", base + " is no " + dim.of + " any line declares"),
              line,
            });
          }
          excluded.add(s.id);
        }
      }
    }
    if (decl.persistence === "once" && s.value === "false") {
      const earlier = program.statements.some(
        (o) => o.pred === s.pred && o.value !== "false" && plain(o.args[0] as Value) === plain(s.args[0] as Value),
      );
      if (earlier) {
        findings.push(at(s, "type/once-undone", "predicate " + s.pred + " once set is never undone"));
        excluded.add(s.id);
      }
    }
  }
  return { findings, excluded };
}

/** The block line above a statement that names a coordinate it inherits, else its own line. */
function enclosingLine(s: Statement, name: string, sources: ReadonlyMap<string, string>): number {
  const lines = (sources.get(s.file) ?? "").split("\n");
  const own = lines[s.line - 1] ?? "";
  if (own.split(/[^\p{L}\p{N}_'-]+/u).includes(name)) {
    return s.line;
  }
  let indent = /^ */.exec(own)?.[0].length ?? 0;
  for (let i = s.line - 2; i >= 0 && indent > 0; i--) {
    const l = lines[i] as string;
    if (l.trim() === "") {
      continue;
    }
    const lead = /^ */.exec(l)?.[0].length ?? 0;
    if (lead < indent) {
      if (l.split(/[^\p{L}\p{N}_'-]+/u).includes(name)) {
        return i + 1;
      }
      indent = lead;
    }
  }
  return s.line;
}

function at(s: Statement, code: string, text: string): Finding {
  return { code, file: s.file, line: s.line, text, severity: "error" };
}

function fits(v: Value, type: string, program: Program, things: Set<string>): boolean {
  if (typeof v !== "string") {
    return true;
  }
  switch (type) {
    case "number":
      return NUMBER.test(v);
    case "date":
      return DATE.test(v) || /^[0-9]{4}$/.test(v);
    case "duration":
      return DURATION.test(v);
    case "bool":
      return v === "true" || v === "false";
    default: {
      const kind = program.kinds.get(type);
      if (kind === undefined || kind.open || type === "thing" || type === "source-kind") {
        return true;
      }
      return things.has(v);
    }
  }
}

function undeclaredEdit(
  s: Statement,
  known: readonly string[],
  sources: ReadonlyMap<string, string>,
  program: Program,
): Edit[] {
  const text = sources.get(s.file);
  if (text === undefined) {
    return [];
  }
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const near = nearest(s.pred, known);
  const line = lines[s.line - 1] ?? "";
  if (near !== undefined) {
    const m = new RegExp("[.\\s]" + escapeRegExp(s.pred) + "(?=[\\s(=\\[+;-]|$)").exec(line);
    if (m !== null) {
      const from = m.index + 2;
      return [{ file: s.file, line: s.line, from, to: from + s.pred.length, replacement: near }];
    }
    return [];
  }
  let last = 0;
  lines.forEach((l, i) => {
    if (/^\s*predicate\s/.test(l)) {
      last = i + 1;
    }
  });
  return [{ file: s.file, line: last + 1, from: 1, to: 1, replacement: "predicate " + s.pred + " changes\n" }];
}

function valueEdit(
  s: Statement,
  value: string,
  near: string | undefined,
  sources: ReadonlyMap<string, string>,
): Edit[] {
  const line = (sources.get(s.file) ?? "").replace(/\r\n?/g, "\n").split("\n")[s.line - 1] ?? "";
  const m = new RegExp("=\\s*(" + escapeRegExp(value) + ")(?=[\\s;]|$)").exec(line);
  if (near === undefined || m === null) {
    return [];
  }
  const from = m.index + m[0].length - value.length + 1;
  return [{ file: s.file, line: s.line, from, to: from + value.length, replacement: near }];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
