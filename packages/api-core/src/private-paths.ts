import { posix } from "node:path";
import { isPlainObject, minimalReads, readCovers, readPathProblem, TrustFileError } from "@musai/records";
import type { Workspace } from "./workspace.js";

/** The configuration key holding, for each place a claim stands in, the paths never read into a
 * claim or carried in a bundle. */
export const PRIVATE_PATHS_CONFIG_KEY = "privatePaths";

/** A path in its one spelling, relative to where the call stands, or why it is none; `.` stays. */
export function spelledPath(path: string): { readonly spelled: string } | { readonly problem: string } {
  const portable = path.replaceAll("\\", "/").replace(/\/+$/, "");
  const spelled = portable === "" ? portable : posix.normalize(portable).replace(/^\.\//, "");
  const problem = spelled === "." ? null : readPathProblem(spelled);
  return problem === null ? { spelled } : { problem };
}

/** Each place's private paths as the configuration names them; absent, none. */
export function privatePathsFromConfig(config: {
  readonly values: Readonly<Record<string, unknown>>;
}): Readonly<Record<string, readonly string[]>> {
  const held = config.values[PRIVATE_PATHS_CONFIG_KEY];
  if (held === undefined) {
    return {};
  }
  const wellFormed =
    isPlainObject(held) &&
    Object.values(held).every(
      (paths) =>
        Array.isArray(paths) &&
        paths.every((path) => typeof path === "string" && path !== "." && readPathProblem(path) === null),
    );
  if (!wellFormed) {
    throw TrustFileError.atKey(
      PRIVATE_PATHS_CONFIG_KEY,
      `refusing to read ${PRIVATE_PATHS_CONFIG_KEY} from the workspace's configuration: it must map each place to a list of relative paths, spelled with / and no . or .. segment`,
    );
  }
  return held as Record<string, readonly string[]>;
}

/** The private paths of the place a claim stands in, in their one form. */
export async function privatePathsAt(opened: Workspace, place: string): Promise<readonly string[]> {
  return minimalReads(privatePathsFromConfig((await opened.storage.trust()).config)[place] ?? []);
}

/** The private path holding `path`, or `undefined`. */
export function privateHolding(privatePaths: readonly string[], path: string): string | undefined {
  return privatePaths.find((rule) => readCovers([rule], path));
}
