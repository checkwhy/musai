import { Session } from "@musai/stave";
import { expect, it } from "vitest";
import { packs } from "../src/index.js";

const vocabulary = `vocabulary t@1
uses musai.kernel@1
kind item ; open
predicate edge(a: item, b: item) ; many
derive reach(a: item, b: item) when edge(a, b)
derive reach(a: item, b: item) when edge(a, ?m) and reach(?m, b)
derive win(x: item) when some y in item: edge(x, y) and not win(y)
`;

function graph(edges: readonly (readonly [string, string])[]): Session {
  const doc = "uses t@1\nin workspace(w)\n" + edges.map(([a, b]) => `  edge(${a}, ${b})\n`).join("");
  return new Session([packs.kernel, { file: "t.stave", text: vocabulary }], [{ file: "a.stave", text: doc }], {});
}

function chain(n: number): Session {
  return graph(Array.from({ length: n }, (_, i) => ["n" + i, "n" + (i + 1)] as const));
}

function stepsOf(session: Session, expr: string): { truth: string; steps: number } {
  const before = session.evaluator.steps;
  const truth = session.truth(expr);
  return { truth, steps: session.evaluator.steps - before };
}

it("solves a recursive rule asked with free arguments in a few steps per tuple it derives", () => {
  for (const n of [20, 40]) {
    const tuples = (n * (n + 1)) / 2;
    const { truth, steps } = stepsOf(chain(n), `count { (a, b) for a, b where reach(a, b) } = ${tuples}`);
    expect(truth).toBe("holds");
    expect(steps).toBeLessThan(10 * tuples);
  }
});

it("answers a recursive rule asked free as it answers each ground ask", () => {
  const edges = [
    ["a", "b"],
    ["b", "a"],
    ["b", "c"],
    ["c", "d"],
    ["e", "f"],
    ["f", "e"],
    ["f", "g"],
    ["g", "f"],
  ] as const;
  const names = ["a", "b", "c", "d", "e", "f", "g"];
  const free = graph(edges);
  const winners = names.filter((x) => free.truth(`some y: win(y) and y = ${x}`) === "holds");
  const openly = names.filter((x) => free.truth(`some y: win(y) and y = ${x}`) === "open");
  const ground = names.map((x) => [x, graph(edges).truth(`win(${x})`)]);
  expect(ground.filter(([, t]) => t === "holds").map(([x]) => x)).toEqual(winners);
  expect(ground.filter(([, t]) => t === "open").map(([x]) => x)).toEqual(openly);
  expect(winners).toEqual(["c"]);
});
