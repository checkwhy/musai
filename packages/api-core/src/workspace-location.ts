import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { MUSAI_DIR, workspaceAbsent } from "@musai/store";
import type { OperationContext } from "./context.js";
import type { Distribution } from "./distribution.js";
import { runHandler } from "./handler.js";

/** Names the operator's workspace in place of the home directory. */
export const WORKSPACE_VARIABLE = "MUSAI_WORKSPACE";

/** Whether `dir` holds a workspace's store; an empty `.musai/` is none, as `init` reads it. */
export async function holdsWorkspace(dir: string): Promise<boolean> {
  const gitDir = join(dir, MUSAI_DIR);
  const found = await stat(gitDir).catch(() => null);
  return found?.isDirectory() === true && !(await workspaceAbsent(gitDir));
}

/** The nearest directory at or above `from` holding a workspace, as a command typed there finds. */
export async function nearestWorkspace(from: string): Promise<string | undefined> {
  for (let dir = from; ; dir = dirname(dir)) {
    if (await holdsWorkspace(dir)) {
      return dir;
    }
    if (dirname(dir) === dir) {
      return undefined;
    }
  }
}

/** `--workspace`, else `MUSAI_WORKSPACE`, else the nearest workspace at or above `caller`, as a
 * repository keeping its own is found, else the operator's home directory. */
export async function locateWorkspace(flag: string | undefined, caller: string): Promise<string> {
  if (flag !== undefined) {
    return flag;
  }
  const variable = process.env[WORKSPACE_VARIABLE];
  if (variable !== undefined && variable !== "") {
    return variable;
  }
  return (await nearestWorkspace(caller)) ?? homedir();
}

/** What named the workspace in force, where something did rather than a search: a call's own
 * `workspace` never makes a second one beside it, since nothing would read it. */
export function workspaceNaming(flag: string | undefined): "--workspace" | "MUSAI_WORKSPACE" | undefined {
  if (flag !== undefined) {
    return "--workspace";
  }
  const variable = process.env[WORKSPACE_VARIABLE];
  return variable !== undefined && variable !== "" ? WORKSPACE_VARIABLE : undefined;
}

/** Makes the workspace an operation finds absent at `dir`, as `init` with no key would, so a first
 * `check` needs no `init`, wherever the workspace was named; answers the line saying so. */
export async function startWorkspaceFor(
  distribution: Distribution,
  key: string,
  input: Readonly<Record<string, unknown>>,
  dir: string,
  context: OperationContext,
): Promise<string | undefined> {
  const maker = [...distribution.registry.values()].find((descriptor) => descriptor.makesWorkspace === true);
  if (
    maker === undefined ||
    distribution.startsWorkspace?.get(key)?.(input) !== true ||
    context.mode === "plan" ||
    (await holdsWorkspace(dir))
  ) {
    return undefined;
  }
  await runHandler(maker, {}, { ...context, mode: "perform" });
  return `made the workspace ${join(dir, MUSAI_DIR)}, as \`init\` would with no key; every folder's claims go there, a git repository or not, each apart`;
}
