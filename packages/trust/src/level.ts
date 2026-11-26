import { ANY_SCOPE, KernelError } from "@musai/records";
import { may, type RoleMatrix } from "./authority.js";

/** Refuses to change a configuration value unless the matrix grants `configure-floor` anywhere. */
export function assertMayConfigure(matrix: RoleMatrix, principal: string | undefined, key: string): void {
  if (principal === undefined || !may(matrix, principal, "configure-floor", ANY_SCOPE)) {
    throw new KernelError({
      reason: "not-authorised",
      about: [key],
      detail: `refusing to set ${key} in the workspace's configuration: ${principal ?? "no principal"} holds no configure-floor grant; an owner sets it, or edits config.json on the trust branch`,
    });
  }
}
