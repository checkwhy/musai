import { compare, type Mismatch } from "./differ.js";
import { type Features, featuresOf, generate } from "./generate.js";
import type { Model } from "./model.js";
import { print } from "./print.js";
import { shrink } from "./shrink.js";

export interface Disagreement {
  readonly seed: number;
  readonly model: Model;
  readonly mismatches: readonly Mismatch[];
  /** The shrunk case as `language/conformance/` writes one, expecting the reference's answers. */
  readonly text: string;
}

export interface Report {
  readonly cases: number;
  readonly agreed: number;
  readonly refused: readonly { seed: number; findings: readonly string[] }[];
  readonly disagreements: readonly Disagreement[];
}

export interface Run {
  readonly from: number;
  readonly count: number;
  /** Stops early once this many milliseconds have passed, so a nightly run has a fixed cost. */
  readonly millis?: number;
  readonly features?: Features;
  /** Shrinks at most this many disagreements; the rest are counted. */
  readonly keep?: number;
}

/** Draws cases from consecutive seeds, asks both evaluators, and shrinks each disagreement. */
export function fuzz(run: Run): Report {
  const start = Date.now();
  const refused: { seed: number; findings: readonly string[] }[] = [];
  const disagreements: Disagreement[] = [];
  const shapes = new Set<string>();
  let cases = 0;
  let agreed = 0;
  for (let seed = run.from; seed < run.from + run.count; seed++) {
    if (run.millis !== undefined && Date.now() - start > run.millis) {
      break;
    }
    cases++;
    const m = generate(seed, run.features ?? featuresOf(seed));
    const v = compare(m);
    if (v.kind === "agree") {
      agreed++;
      continue;
    }
    if (v.kind === "refused") {
      refused.push({ seed, findings: v.findings });
      continue;
    }
    if (disagreements.length >= (run.keep ?? 20)) {
      continue;
    }
    const first = v.mismatches[0];
    const focus: Model =
      first?.query === undefined ? { ...m, queries: [] } : { ...m, queries: [first.query], findings: [] };
    const small = shrink(focus);
    const again = compare(small);
    const mismatches = again.kind === "differ" ? again.mismatches : v.mismatches;
    const text = caseText(seed, small, mismatches);
    const shape = text.slice(text.indexOf("\n"));
    if (!shapes.has(shape)) {
      shapes.add(shape);
      disagreements.push({ seed, model: small, mismatches, text });
    }
  }
  return { cases, agreed, refused, disagreements };
}

/** A conformance case expecting the reference's answers, for a person to judge against SPEC.md. */
export function caseText(seed: number, m: Model, mismatches: readonly Mismatch[]): string {
  const p = print(m);
  const expect = mismatches.map((x) => {
    if (x.query !== undefined) {
      return x.text + " is " + x.reference + "    # evaluator: " + x.engine;
    }
    if (x.text.startsWith("solver ")) {
      const [answer, ...lines] = x.reference.split("\n");
      const engine = x.engine.replace(/\n/g, "; ");
      return [x.text + " is " + answer + "    # evaluator: " + engine, ...lines.map((l) => "  " + l)].join("\n");
    }
    const row = x.text.replace(/^finding /, "").replace(/^possible /, "");
    const possible = x.text.startsWith("finding possible ");
    const at = row.replace(/^[^:]*: /, "");
    const want = x.reference === "reported" ? "" : "no ";
    return want + (possible ? "possible " : "") + "finding " + at + "    # in " + row.split(":")[0];
  });
  return [
    "=== case fuzz-" + seed + " partial",
    "--- vocabulary t.stave",
    p.vocabulary.trimEnd(),
    "--- document a.stave",
    p.document.trimEnd(),
    "--- expect",
    ...expect,
    "",
  ].join("\n");
}
