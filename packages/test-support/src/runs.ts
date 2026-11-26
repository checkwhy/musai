import {
  CURRENT_SCHEMA_VERSIONS,
  type PerformedRunRecord,
  RUNNER_VERSION,
  type RunPerformer,
  timestamp,
} from "@musai/records";
import { SCENARIO_INSTANT } from "./clock.js";

const RUNNER: RunPerformer = { kind: "runner", version: RUNNER_VERSION };

/** A command run, the kernel's own kind, valid with no claim type, case or installed module. */
export function fixtureRunRecord(output: string): PerformedRunRecord {
  const at = timestamp(SCENARIO_INSTANT);
  return {
    kind: "run",
    supersedes: [],
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "run",
    determinism: "nondeterministic",
    performer: RUNNER,
    recipe: { command: [], workingDirectory: "/", environment: {}, declared: [], substrates: [], isolation: "hygiene" },
    observation: {
      resolved: [],
      isolationHeld: "hygiene",
      binaries: [],
      bindings: [],
      output,
      outputLossy: false,
      exitCode: 0,
      scrubbed: [],
      startedAt: at,
      finishedAt: at,
      reads: [],
      cost: {},
    },
  };
}
