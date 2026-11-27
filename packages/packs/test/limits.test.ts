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
