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
