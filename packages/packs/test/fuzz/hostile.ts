import { LimitExceeded, type Limits, Session } from "@musai/stave";
import { packs } from "../../src/index.js";
import { Rng } from "./generate.js";

/** A pack written to exhaust the evaluator, which must answer or stop at a limit, never crash. */
export interface HostileCase {
  readonly seed: number;
  readonly vocabulary: string;
  readonly document: string;
  readonly question: string;
}

/** Tight enough that a case ends in milliseconds, so a run tries thousands. */
export const HOSTILE_LIMITS: Limits = { steps: 200_000, stepsPerStatement: 0, facts: 20_000, valueLength: 10_000 };

const SHAPES = ["product", "rows", "doubling", "chain", "reach"] as const;

function vars(n: number): string[] {
  return Array.from({ length: n }, (unused, i) => "v" + i);
}

/** Draws one hostile case: a product of quantifiers, a query's rows, a value doubled through
 * derives, derives stacked on a product, or reachability over a dense graph. */
export function hostileCase(seed: number): HostileCase {
  const rng = new Rng(seed);
  const shape = rng.pick(SHAPES);
  // Pairs over the larger counts pass the facts limit; the products pass it at any count.
  const seeds = shape === "chain" || shape === "reach" ? rng.int(20, 220) : rng.int(5, 40);
  const facts = Array.from({ length: seeds }, (unused, i) => `  seed(s${i})`);
  const head = "vocabulary h@1\nuses musai.kernel@1\nkind item ; open\npredicate seed(a: item) ; many\n";
  const doc = (more: readonly string[] = []) => ["uses h@1", "in workspace(w)", ...facts, ...more, ""].join("\n");
  const width = rng.int(2, 7);
  const vs = vars(width);
  const body = vs.map((v) => `seed(${v})`).join(" and ");
  switch (shape) {
    case "product":
      return {
        seed,
        vocabulary: head,
        document: doc(),
        question: vs.map((v) => `some ${v}: `).join("") + body + " and v0 = never",
      };
    case "rows":
      return {
        seed,
        vocabulary: head,
        document: doc(),
        question: `count { (${vs.join(", ")}) for ${vs.join(", ")} where ${body} } = 1`,
      };
    case "doubling": {
      const depth = rng.int(5, 30);
      const derives = [`derive d0(t: text) when t = "ab"`];
      for (let i = 1; i <= depth; i += 1) {
        derives.push(`derive d${i}(t: text) when d${i - 1}(?u) and t = concat(?u, ?u)`);
      }
      return { seed, vocabulary: head + derives.join("\n") + "\n", document: doc(), question: `some t: d${depth}(t)` };
    }
    case "chain": {
      const depth = rng.int(1, 4);
      const derives = [`derive p0(a: item, b: item) when seed(a) and seed(b)`];
      for (let i = 1; i <= depth; i += 1) {
        derives.push(`derive p${i}(a: item, b: item) when p${i - 1}(a, ?m) and p${i - 1}(?m, b)`);
      }
      return { seed, vocabulary: head + derives.join("\n") + "\n", document: doc(), question: `p${depth}(s0, s1)` };
    }
    case "reach": {
      const edges: string[] = [];
      for (let i = 0; i < seeds; i += 1) {
        for (let j = 0; j < seeds; j += 1) {
          if (rng.chance(0.03)) {
            edges.push(`  edge(s${i}, s${j})`);
          }
        }
      }
      const vocabulary =
        head +
        "predicate edge(a: item, b: item) ; many\n" +
        "derive reach(a: item, b: item) when edge(a, b)\n" +
        "derive reach(a: item, b: item) when reach(a, ?m) and edge(?m, b)\n";
      return {
        seed,
        vocabulary,
        document: doc(edges),
        question: `count { (a, b) for a, b where reach(a, b) } = 1`,
      };
    }
  }
}

/** What a hostile case did: answered, stopped at a limit, or anything else, which is a fault. */
export type HostileOutcome =
  | { readonly kind: "answered" | "limited"; readonly millis: number }
  | { readonly kind: "fault"; readonly millis: number; readonly error: string };

export function runHostile(c: HostileCase, limits: Limits, clock: () => number): HostileOutcome {
  const started = clock();
  try {
    const session = new Session(
      [packs.kernel, { file: "h.stave", text: c.vocabulary }],
      [{ file: "a.stave", text: c.document }],
      { limits },
    );
    session.truth(c.question);
    return { kind: "answered", millis: clock() - started };
  } catch (error) {
    if (error instanceof LimitExceeded) {
      return { kind: "limited", millis: clock() - started };
    }
    return { kind: "fault", millis: clock() - started, error: error instanceof Error ? error.message : String(error) };
  }
}
