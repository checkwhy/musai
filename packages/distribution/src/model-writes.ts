import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative } from "node:path";
import { OperationError } from "@musai/api-core";
import { printable } from "@musai/run";

/** A model names a path from text it read, so a server it drives writes a file only under the
 * directory the call stands in or the workspace, judged after links resolve. */
export async function refuseOutsideCall(
  path: string,
  roots: readonly (string | undefined)[],
  call: string,
  fromShell: string,
): Promise<void> {
  const parent = await realpath(dirname(path)).catch(() => null);
  const held = await Promise.all(
    roots.flatMap((root) => (root === undefined ? [] : [realpath(root).catch(() => null)])),
  );
  const inside = held.some((root) => {
    const under = root === null || parent === null ? ".." : relative(root, parent);
    return !under.startsWith("..") && !isAbsolute(under);
  });
  if (!inside) {
    throw new OperationError({
      reason: "invalid-input",
      about: [path],
      detail: `refusing to write ${printable(path)}: ${call} writes only under the directory it stands in or the workspace; name a path there, or run ${fromShell} from a shell to write elsewhere`,
    });
  }
}
