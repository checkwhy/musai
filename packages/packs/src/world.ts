import {
  type Ctx,
  type Domain,
  type Evaluator,
  type Fn,
  type Interval,
  minutes,
  plain,
  type Source,
  type Statement,
  showMinutes,
  type Value,
} from "@musai/stave";

function items(v: Value | undefined): Value[] {
  if (v === undefined) {
    return [];
  }
  return typeof v !== "string" && v.t === "tuple" ? [...v.items] : [v];
}

function functions(): Map<string, Fn> {
  const fns = new Map<string, Fn>();
  fns.set("musai.world/relation-of", ([members]) =>
    items(members)
      .map(plain)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .join("+"),
  );
  fns.set("musai.world/clue-text", ([k, f]) => plain(k as Value) + ": " + plain(f as Value));
  fns.set("musai.world/listed", ([texts]) =>
    items(texts)
      .map(plain)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .join(", "),
  );
  fns.set("musai.world/context-of", ([w], ev) => {
    const based = ev.program.statements.some(
      (s) => s.pred === "base" && plain(s.args[0] as Value) === plain(w as Value),
    );
    return { t: "ctx", kind: based ? "fork" : "canon", args: [w as Value] };
  });
  fns.set("musai.world/whole-years", ([a, b]) => {
    const [x, y] = [plain(a as Value), plain(b as Value)];
    const [ya, ma = "01", da = "01"] = x.split("-");
    const [yb, mb = "01", db = "01"] = y.split("-");
    let years = Number(yb) - Number(ya);
    if (mb + db < ma + da) {
      years--;
    }
    return String(years);
  });
  fns.set("musai.world/date-of", ([m], ev) => {
    return datesOf(ev).get(plain(m as Value));
  });
  fns.set("musai.world/minutes-between", ([a, b], ev) => {
    const span = ev.spanOf(plain(a as Value), plain(b as Value));
    return typeof span !== "string" && span.lo === span.hi && Number.isFinite(span.lo) ? String(span.lo) : undefined;
  });
  fns.set("musai.world/route", ([l, a, b], ev) => shortestRoute(ev, l as Value, plain(a as Value), plain(b as Value)));
  return fns;
}

interface Route {
  readonly a: string;
  readonly b: string;
  readonly w: number;
  readonly s: Statement;
}

interface Tree {
  readonly dist: Map<string, number>;
  readonly via: Map<string, { from: string; s: Statement }>;
}

const trees = new WeakMap<Evaluator, Map<string, Tree>>();

function routesOf(statements: readonly Statement[], law: string): Route[] {
  const edges: Route[] = [];
  for (const s of statements) {
    if (s.pred !== "law-route" || plain(s.args[0] as Value) !== law) {
      continue;
    }
    const r = s.value;
    if (typeof r === "string" || r.t !== "ctx") {
      continue;
    }
    const [a, b, t, way] = r.args.map((x) => plain(x));
    const w = minutes(t as string);
    edges.push({ a: a as string, b: b as string, w, s });
    if (way !== "->") {
      edges.push({ a: b as string, b: a as string, w, s });
    }
  }
  return edges;
}

/** Every place's shortest way from one by Bellman-Ford over the law's routes, per evaluator. */
function treeFrom(ev: Evaluator, law: string, from: string): Tree {
  let kept = trees.get(ev);
  if (kept === undefined) {
    kept = new Map();
    trees.set(ev, kept);
  }
  const k = law + "\u0001" + from;
  const found = kept.get(k);
  if (found !== undefined) {
    return found;
  }
  const edges = routesOf(ev.program.statements, law);
  const dist = new Map<string, number>([[from, 0]]);
  const via = new Map<string, { from: string; s: Statement }>();
  for (let i = 0; i < edges.length + 1; i++) {
    let changed = false;
    for (const e of edges) {
      const d = dist.get(e.a);
      if (d !== undefined && d + e.w < (dist.get(e.b) ?? Number.POSITIVE_INFINITY)) {
        dist.set(e.b, d + e.w);
        via.set(e.b, { from: e.a, s: e.s });
        changed = true;
      }
    }
    if (!changed) {
      break;
    }
  }
  const tree = { dist, via };
  kept.set(k, tree);
  return tree;
}

/** The shortest way between two places a travel law's routes allow, citing the routes on it. */
function shortestRoute(ev: Evaluator, law: Value, from: string, to: string): Value {
  const { dist, via } = treeFrom(ev, plain(law), from);
  const d = dist.get(to);
  for (let at = to, step = via.get(at); step !== undefined && at !== from; at = step.from, step = via.get(at)) {
    ev.cite(step.s);
  }
  return d === undefined
    ? ({ t: "iv", lo: Number.POSITIVE_INFINITY, hi: Number.POSITIVE_INFINITY } as Interval)
    : showMinutes(d);
}

const dates = new WeakMap<Evaluator, Map<string, Value>>();

/** Each moment's date, as the first statement placing it on one says, kept per evaluator. */
function datesOf(ev: Evaluator): Map<string, Value> {
  let found = dates.get(ev);
  if (found === undefined) {
    found = new Map();
    for (const s of ev.program.statements) {
      const m = s.args[0];
      if (s.pred === "on" && m !== undefined && !found.has(plain(m))) {
        found.set(plain(m), s.value);
      }
    }
    dates.set(ev, found);
  }
  return found;
}

function worldOf(d: Source): string | undefined {
  for (const line of d.text.split("\n")) {
    const m = /^world\s+([^\s;#]+)/.exec(line);
    if (m !== null) {
      return m[1];
    }
  }
  return undefined;
}

/** A world's document states into its canon, and a note beside one into that world's canon. */
function home(doc: Source, all: readonly Source[]): Ctx | undefined {
  const own = worldOf(doc);
  if (own !== undefined) {
    return { t: "ctx", kind: "canon", args: [own] };
  }
  if (doc.file.endsWith(".canon") || doc.file.endsWith(".md")) {
    for (const d of all) {
      const w = worldOf(d);
      if (w !== undefined) {
        return { t: "ctx", kind: "canon", args: [w] };
      }
    }
  }
  return undefined;
}

/** How the world pack's documents are read: canon files and the canon fences of notes. */
export const worldDomain: Domain = {
  home,
  functions: functions(),
  ground: ["musai.world/relation-of", "musai.world/clue-text"],
  fences: ["canon"],
  implied: { vocabulary: "musai.world", files: /\.(canon|md)$/, header: /^world\s/ },
};
