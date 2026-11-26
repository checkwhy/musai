import { Session } from "@musai/stave";
import { bench, describe } from "vitest";
import { packs } from "../src/index.js";

const graphs = `vocabulary t@1
uses musai.kernel@1
kind item ; open
predicate edge(a: item, b: item) ; many
derive reach(a: item, b: item) when edge(a, b)
derive reach(a: item, b: item) when edge(a, ?m) and reach(?m, b)
derive win(x: item) when some y in item: edge(x, y) and not win(y)
`;

const spans = `vocabulary t@1
uses musai.kernel@1
kind subject ; open
kind moment ; open
predicate next(m: moment) -> moment
predicate cond(s: subject, m: moment) ; many
derive stretch(s: subject, a: moment, b: moment) when cond(s, a) and a = b
derive stretch(s: subject, a: moment, b: moment)
  when some p: stretch(s, a, p) and next(p) = b and cond(s, b)
`;

function session(vocabulary: string, lines: readonly string[]): Session {
  const doc = "uses t@1\nin workspace(w)\n" + lines.map((l) => "  " + l + "\n").join("");
  return new Session([packs.kernel, { file: "t.stave", text: vocabulary }], [{ file: "a.stave", text: doc }], {});
}

const chain = (n: number): string[] => Array.from({ length: n }, (_, i) => `edge(n${i}, n${i + 1})`);

function moments(n: number, subjects: number): string[] {
  const lines = Array.from({ length: n }, (_, i) => `next(m${i}) = m${i + 1}`);
  for (let s = 0; s < subjects; s++) {
    for (let i = 0; i <= n; i++) {
      if ((i + s) % 5 !== 0) {
        lines.push(`cond(k${s}, m${i})`);
      }
    }
  }
  return lines;
}

describe("a recursive rule asked with free arguments", () => {
  for (const n of [25, 50, 100]) {
    bench(`the reach of a chain of ${n}`, () => {
      session(graphs, chain(n)).truth("count { (a, b) for a, b where reach(a, b) } > 0");
    });
  }
  bench("the winners of a chain of 100, through negation", () => {
    session(graphs, chain(100)).truth("count { x for x where win(x) } > 0");
  });
  for (const n of [16, 64]) {
    bench(`the stretches of 4 subjects over ${n} moments`, () => {
      session(spans, moments(n, 4)).truth("count { (s, a, b) for s, a, b where stretch(s, a, b) } > 0");
    });
  }
});
