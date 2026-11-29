import { DEFAULT_LIMITS } from "@musai/stave";
import { expect, it } from "vitest";
import { HOSTILE_LIMITS, hostileCase, runHostile } from "./fuzz/hostile.js";

const clock = () => performance.now();

it("stops every shape of hostile pack at a limit, in a few seconds at most, and never crashes", () => {
  const outcomes = Array.from({ length: 60 }, (unused, seed) => runHostile(hostileCase(seed), HOSTILE_LIMITS, clock));

  expect(outcomes.filter(({ kind }) => kind === "fault")).toEqual([]);
  expect(outcomes.some(({ kind }) => kind === "limited")).toBe(true);
  expect(Math.max(...outcomes.map(({ millis }) => millis))).toBeLessThan(3_000);
}, 120_000);

it("answers a small pack within the default limits as it would with none", () => {
  const small = { ...hostileCase(3), question: "seed(s0)" };
  expect(runHostile(small, DEFAULT_LIMITS, clock).kind).toBe("answered");
});

it("gives a program steps for each statement it reads, so a long world is not cut off", () => {
  const seeds = Array.from({ length: 2_000 }, (unused, i) => `  seed(s${i})`);
  const long = {
    seed: 0,
    vocabulary: "vocabulary h@1\nuses musai.kernel@1\nkind item ; open\npredicate seed(a: item) ; many\n",
    document: ["uses h@1", "in workspace(w)", ...seeds, ""].join("\n"),
    question: "count { a for a where seed(a) } = 1",
  };
  const base = { steps: 1_000, facts: 1_000_000, valueLength: 10_000 };
  expect(runHostile(long, { ...base, stepsPerStatement: 0 }, clock).kind).toBe("limited");
  expect(runHostile(long, { ...base, stepsPerStatement: 50 }, clock).kind).toBe("answered");
});

it("answers over a partial order with more unordered pairs than a call can take as arguments", () => {
  const chain = (name: string, date: string) => [
    `  ${name}0 is point`,
    `  on(${name}0) = ${date}`,
    ...Array.from({ length: 399 }, (unused, i) => `  ${name}${i + 1} is point\n  after(${name}${i + 1}) = ${name}${i}`),
  ];
  const wide = {
    seed: 0,
    vocabulary: [
      "vocabulary h@1",
      "uses musai.kernel@1",
      "kind point",
      "  part after: many point",
      "  part on: one date",
      "dimension step: dag of point ; order by after, on ; persistence inertial",
      "",
    ].join("\n"),
    document: [
      "uses h@1",
      "in workspace(w)",
      ...chain("p", "2020-01-01T00:00"),
      ...chain("q", "2020-02-01T00:00"),
      "",
    ].join("\n"),
    question: "unordered(p399, q399)",
  };
  expect(runHostile(wide, DEFAULT_LIMITS, clock)).toMatchObject({ kind: "answered" });
}, 120_000);
