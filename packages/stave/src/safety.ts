import { BUILTIN_PREDICATES } from "./check.js";
import type { Binder, Expr, Term } from "./expr.js";
import type { Finding } from "./lex.js";
import type { Program } from "./program.js";

/** The findings that keep every evaluation finite: safe variables, recursion that invents no
 * value, and stratified aggregates. */
export function safetyCheck(program: Program): Finding[] {
  const out: Finding[] = [];
  for (const q of program.queries.values()) {
    const bound = boundBy(q.where, new Set(q.params.map((p) => p.name)), program);
    const columns = q.result === "*" ? [] : q.result.map((r) => r.name);
    for (const c of columns.filter((c) => !bound.has(c))) {
      out.push(at(q.file, q.line, "type/unsafe", "result " + c + " of " + q.name + " is bound by no positive test"));
    }
  }
  for (const c of program.contexts.values()) {
    for (const d of c.derives) {
      const bound = boundBy(d.body, new Set(["this", ...c.params.map((p) => p.name)]), program);
      const head = [...d.args, ...d.coords.map(([, t]) => t), ...(d.held === undefined ? [] : [d.held])];
      const loose = [...new Set(head.flatMap((t) => [...varsOf(t)]))].filter((v) => !bound.has(v));
      for (const v of loose) {
        out.push(at(d.file, d.line, "type/unsafe", v + " of a derive in " + c.name + " is bound by no positive test"));
      }
    }
  }
  const bodies = [
    ...[...program.queries.values()].map((q) => ({ body: q.where, file: q.file, line: q.line })),
    ...[...program.derives.values()].flat(),
    ...[...program.contexts.values()].flatMap((c) => c.derives),
  ];
  for (const { body, file, line } of bodies) {
    for (const b of kindless(body, program)) {
      out.push(
        at(
          file,
          line,
          "type/unsafe",
          b.v +
            " ranges over " +
            b.type +
            ", which is no kind: bind it by a positive test, as `for " +
            b.v +
            " where …`",
        ),
      );
    }
  }
  const graph = new Map<string, Set<string>>();
  for (const [name, clauses] of program.derives) {
    const calls = new Set<string>();
    for (const d of clauses) {
      walk(d.body, (t) => {
        if (t.k === "call" && program.derives.has(t.f)) {
          calls.add(t.f);
        }
      });
    }
    graph.set(name, calls);
  }
  const reaches = (from: string, to: string): boolean => {
    const seen = new Set<string>();
    const stack = [...(graph.get(from) ?? [])];
    while (stack.length > 0) {
      const n = stack.pop() as string;
      if (n === to) {
        return true;
      }
      if (!seen.has(n)) {
        seen.add(n);
        stack.push(...(graph.get(n) ?? []));
      }
    }
    return false;
  };
  for (const [name, clauses] of program.derives) {
    for (const d of clauses) {
      const bound = boundBy(d.body, new Set(d.params.filter((p) => p.untyped !== true).map((p) => p.name)), program);
      for (const p of d.params.filter((p) => !bound.has(p.name))) {
        out.push(
          at(d.file, d.line, "type/unsafe", "parameter " + p.name + " of " + name + " is bound by no positive test"),
        );
      }
      const recursive = callsSelf(d.body, name, reaches);
      let inventing = false;
      let unstratified = false;
      walk(d.body, (t) => {
        if (t.k === "call" && program.fns.has(t.f) && recursive) {
          inventing = true;
        }
        if (t.k === "agg") {
          walk({ k: "test", t: t.set }, (u) => {
            if (u.k === "call" && program.derives.has(u.f) && (u.f === name || reaches(u.f, name))) {
              unstratified = true;
            }
          });
        }
      });
      if (inventing) {
        out.push(at(d.file, d.line, "type/unbounded-recursion", name + " depends on itself through a function"));
      }
      if (unstratified) {
        out.push(at(d.file, d.line, "type/unstratified-aggregate", name + " aggregates over its own result"));
      }
    }
  }
  return out;
}

function callsSelf(body: Expr, name: string, reaches: (a: string, b: string) => boolean): boolean {
  let found = false;
  walk(body, (t) => {
    if (t.k === "call" && (t.f === name || reaches(t.f, name))) {
      found = true;
    }
  });
  return found;
}

/** The binders typed with a name that is no kind, which range over nothing. */
function kindless(body: Expr, program: Program): Binder[] {
  const out: Binder[] = [];
  const check = (binders: readonly Binder[]): void => {
    out.push(...binders.filter((b) => b.type !== undefined && !program.kinds.has(b.type)));
  };
  walk(
    body,
    (t) => {
      if (t.k === "setterm") {
        check(t.binders);
      }
    },
    check,
  );
  return out;
}

function at(file: string, line: number, code: string, text: string): Finding {
  return { code, file, line, text, severity: "error" };
}

/** The variables an expression binds by a positive test over a finite set. */
/** The columns of a question no positive test binds, and the predicates and functions it names
 * that nothing in scope declares. */
export function questionFaults(
  where: Expr,
  columns: readonly string[],
  program: Program,
  functions: ReadonlySet<string>,
): { readonly unbound: readonly string[]; readonly unknown: readonly string[] } {
  const bound = boundBy(where, new Set(), program);
  const named = new Set<string>();
  walk(where, (t) => {
    if (t.k === "path") {
      named.add(t.p);
    } else if (t.k === "call") {
      named.add(t.f);
    }
  });
  const declared = (n: string): boolean =>
    program.preds.has(n) ||
    program.derives.has(n) ||
    program.queries.has(n) ||
    program.fns.has(n) ||
    program.contexts.has(n) ||
    BUILTIN_PREDICATES.has(n) ||
    functions.has(n);
  return { unbound: columns.filter((c) => !bound.has(c)), unknown: [...named].filter((n) => !declared(n)).sort() };
}

/** The stated predicates an expression reads, through every derive and query it names. */
export function predicatesRead(where: Expr, program: Program): string[] {
  const out = new Set<string>();
  const followed = new Set<string>();
  const follow = (e: Expr): void => {
    walk(e, (t) => {
      const name = t.k === "path" ? t.p : t.k === "call" ? t.f : undefined;
      if (name === undefined || followed.has(name)) {
        return;
      }
      followed.add(name);
      if (program.preds.has(name)) {
        out.add(name);
      }
      for (const d of program.derives.get(name) ?? []) {
        follow(d.body);
      }
      const q = program.queries.get(name);
      if (q !== undefined) {
        follow(q.where);
      }
    });
  };
  follow(where);
  return [...out].sort();
}

/** The stated predicates an expression reads inside a `knows` or `believes`: what is asked of
 * them is who holds them, so a reader of the sources reads who learns them too. */
export function predicatesKnown(where: Expr, program: Program): string[] {
  const out = new Set<string>();
  const visit = (e: Expr): void => {
    switch (e.k) {
      case "and":
      case "or":
        visit(e.a);
        visit(e.b);
        return;
      case "not":
      case "in":
      case "held":
      case "stated":
      case "is":
      case "at":
        visit(e.e);
        return;
      case "when":
        visit(e.c);
        visit(e.t);
        return;
      case "quant":
        if (e.where !== undefined) {
          visit(e.where);
        }
        visit(e.body);
        return;
      case "believes":
      case "knows":
        for (const name of predicatesRead(e.e, program)) {
          out.add(name);
        }
        return;
      default:
        return;
    }
  };
  visit(where);
  return [...out].sort();
}

function boundBy(e: Expr, safe: ReadonlySet<string>, program: Program): Set<string> {
  const out = new Set(safe);
  const add = (vars: Iterable<string>): void => {
    for (const v of vars) {
      out.add(v);
    }
  };
  switch (e.k) {
    case "and":
      add(boundBy(e.a, out, program));
      add(boundBy(e.b, out, program));
      break;
    case "or": {
      const [a, b] = [boundBy(e.a, out, program), boundBy(e.b, out, program)];
      add([...a].filter((v) => b.has(v)));
      break;
    }
    case "when":
      add(boundBy(e.c, out, program));
      add(boundBy(e.t, out, program));
      break;
    case "quant":
      if (e.q === "some") {
        const inner = new Set(out);
        for (const b of e.binders.filter((b) => b.set !== undefined || b.type !== undefined)) {
          inner.add(b.v);
        }
        const body = boundBy(e.where === undefined ? e.body : { k: "and", a: e.where, b: e.body }, inner, program);
        add([...body].filter((v) => !e.binders.some((b) => b.v === v)));
      }
      break;
    case "in":
    case "held":
    case "stated":
    case "is":
      add(boundBy(e.e, out, program));
      break;
    case "at":
      add(boundBy(e.e, out, program));
      for (const [, t] of e.coords) {
        if (t.k === "var") {
          out.add(t.name);
        }
      }
      break;
    case "believes":
    case "knows":
      add(varsOf(e.who));
      add(boundBy(e.e, out, program));
      break;
    case "iskind":
      add(varsOf(e.t));
      break;
    case "has":
      add(varsOf(e.a));
      add(varsOf(e.b));
      break;
    case "test":
      add(varsOf(e.t));
      break;
    case "cmp": {
      if (e.op === "=") {
        const [a, b] = [reads(e.a, program), reads(e.b, program)];
        if (a) {
          add(varsOf(e.a));
          add(varsOf(e.b));
        } else if (b) {
          add(varsOf(e.a));
          add(varsOf(e.b));
        } else if (e.a.k === "var" && [...varsOf(e.b)].every((v) => out.has(v))) {
          out.add(e.a.name);
        } else if (e.b.k === "var" && [...varsOf(e.a)].every((v) => out.has(v))) {
          out.add(e.b.name);
        }
      } else if (["<", "<=", ">", ">=", "before", "after", "within"].includes(e.op)) {
        // Order along a dimension ranges over the coordinates it orders.
        add(varsOf(e.a));
        add(varsOf(e.b));
      }
      break;
    }
    case "not":
    case "const":
      break;
  }
  return out;
}

/** Whether a term reads a slot or a derived atom, and so ranges over what is stated. */
function reads(t: Term, program: Program): boolean {
  return (
    t.k === "path" ||
    (t.k === "call" && (program.preds.has(t.f) || program.derives.has(t.f) || program.queries.has(t.f)))
  );
}

/** The variables a term reads from outside it: a set's own binders range inside it. */
function varsOf(t: Term): Set<string> {
  const out = new Set<string>();
  const inner = new Set<string>();
  walkTerm(
    t,
    (u) => {
      if (u.k === "var") {
        out.add(u.name);
      } else if (u.k === "setterm") {
        for (const b of u.binders) {
          inner.add(b.v);
        }
      }
    },
    (binders) => {
      for (const b of binders) {
        inner.add(b.v);
      }
    },
  );
  return new Set([...out].filter((v) => !inner.has(v)));
}

function walk(e: Expr, f: (t: Term) => void, bind?: (binders: readonly Binder[]) => void): void {
  switch (e.k) {
    case "and":
    case "or":
      walk(e.a, f, bind);
      walk(e.b, f, bind);
      return;
    case "not":
    case "in":
    case "held":
    case "stated":
    case "is":
    case "at":
      walk(e.e, f, bind);
      return;
    case "when":
      walk(e.c, f, bind);
      walk(e.t, f, bind);
      return;
    case "quant":
      bind?.(e.binders);
      if (e.where !== undefined) {
        walk(e.where, f, bind);
      }
      walk(e.body, f, bind);
      return;
    case "believes":
    case "knows":
      walkTerm(e.who, f, bind);
      walk(e.e, f, bind);
      return;
    case "iskind":
      walkTerm(e.t, f, bind);
      return;
    case "cmp":
    case "has":
      walkTerm(e.a, f, bind);
      walkTerm(e.b, f, bind);
      return;
    case "test":
      walkTerm(e.t, f, bind);
      return;
    case "const":
      return;
  }
}

function walkTerm(t: Term, f: (t: Term) => void, bind?: (binders: readonly Binder[]) => void): void {
  f(t);
  switch (t.k) {
    case "path":
      walkTerm(t.t, f, bind);
      return;
    case "call":
      t.args.forEach((a) => {
        walkTerm(a, f, bind);
      });
      return;
    case "agg":
      walkTerm(t.set, f, bind);
      return;
    case "setterm":
      walkTerm(t.t, f, bind);
      if (t.where !== undefined) {
        walk(t.where, f, bind);
      }
      return;
    case "list":
    case "tuple":
      t.items.forEach((a) => {
        walkTerm(a, f, bind);
      });
      return;
    case "join":
      t.members.forEach((a) => {
        walkTerm(a, f, bind);
      });
      return;
    default:
      return;
  }
}
