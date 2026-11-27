import { mkdirSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { fuzz } from "./fuzz.js";
import { HOSTILE_LIMITS, hostileCase, runHostile } from "./hostile.js";

const from = Number(process.env.STAVE_FUZZ_FROM ?? Math.floor(Date.now() / 86_400_000) * 100_000);
const count = Number(process.env.STAVE_FUZZ_CASES ?? 1_000_000);
const millis = Number(process.env.STAVE_FUZZ_SECONDS ?? 600) * 1000;

it("the evaluator answers every generated case as the reference evaluator does", () => {
  const report = fuzz({ from, count, millis });
  const out = process.env.STAVE_FUZZ_OUT;
  if (out !== undefined && report.disagreements.length > 0) {
    mkdirSync(out, { recursive: true });
    for (const d of report.disagreements) {
      writeFileSync(out + "/fuzz-" + d.seed + ".case", d.text);
    }
  }
  console.log(
    "seeds " +
      from +
      ".." +
      (from + report.cases - 1) +
      ": " +
      report.agreed +
      " agreed, " +
      report.disagreements.length +
      " disagreeing shapes, " +
      report.refused.length +
      " refused",
  );
  expect(report.refused).toEqual([]);
  expect(report.disagreements.map((d) => d.text)).toEqual([]);
}, 3_600_000);

it("every hostile pack answers or stops at a limit within seconds, and none crashes the evaluator", () => {
  const deadline = Date.now() + millis / 4;
  const faults: string[] = [];
  let slowest = 0;
  let cases = 0;
  for (let seed = from; Date.now() < deadline && cases < count; seed += 1, cases += 1) {
    const outcome = runHostile(hostileCase(seed), HOSTILE_LIMITS, () => performance.now());
    slowest = Math.max(slowest, outcome.millis);
    if (outcome.kind === "fault") {
      faults.push(seed + ": " + outcome.error);
    }
  }
  console.log("hostile seeds " + from + ".." + (from + cases - 1) + ": slowest " + Math.round(slowest) + " ms");
  expect(faults).toEqual([]);
  expect(slowest).toBeLessThan(5_000);
}, 3_600_000);
