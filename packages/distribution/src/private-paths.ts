import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { OperationError } from "@musai/api-core";
import { readCovers } from "@musai/records";

/** Refuses a run whose reads would take in a private path the folder at `top` holds: one naming
 * it or a directory around it, or the whole tree where none are named. */
export async function refusePrivateReads(
  top: string,
  privatePaths: readonly string[],
  reads: readonly string[] | undefined,
): Promise<void> {
  for (const rule of privatePaths) {
    const taken =
      reads === undefined ? "." : reads.find((read) => readCovers([read], rule) || readCovers([rule], read));
    if (taken === undefined || (await lstat(join(top, rule)).catch(() => null)) === null) {
      continue;
    }
    const by =
      taken === "."
        ? "it would stand on the whole folder"
        : taken === rule
          ? `reads names ${taken}`
          : `reads names ${taken}, which holds it`;
    throw new OperationError({
      reason: "invalid-input",
      about: [rule],
      detail: `refusing to check: ${by}, and ${rule} is private here, never read into a claim or carried in a script; name the paths the command reads outside it`,
    });
  }
}
