import { TrustFileError } from "@musai/records";
import type { WorkspaceConfig } from "@musai/store";

export const TRACE_CONFIG_KEY = "trace";

/** Whether an attestation a call lands names the harness session and the model that wrote it. */
export function traceFromConfig(config: WorkspaceConfig): boolean {
  const declared = config.values[TRACE_CONFIG_KEY];
  if (declared === undefined) {
    return false;
  }
  if (typeof declared !== "boolean") {
    throw TrustFileError.atKey(
      TRACE_CONFIG_KEY,
      `refusing to read ${TRACE_CONFIG_KEY} at ${config.commit}: expected true or false`,
    );
  }
  return declared;
}
