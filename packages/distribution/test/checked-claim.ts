import { type OperationContext, runHandler } from "@musai/api-core";
import type { RecordId } from "@musai/records";
import { checkRun } from "../src/ops/check.js";

/** A claim a command that exits cleanly holds, for a test that rules over a run. */
export async function checkedClaim(context: OperationContext, statement: string): Promise<RecordId> {
  const checked = await runHandler(checkRun, { statement, command: ["node", "-e", "process.exit(0)"] }, context);
  return checked.claim as RecordId;
}
