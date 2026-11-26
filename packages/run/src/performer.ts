import type { RunPerformer } from "@musai/records";
import { RUNNER_VERSION } from "@musai/records";

/** Musai's runner as a receipt names it. The package version is `0.0.0` and never enters a
 * record. */
export const RUNNER_PERFORMER: RunPerformer = { kind: "runner", version: RUNNER_VERSION };
