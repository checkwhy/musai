import { access, realpath } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { RunRecipe } from "@musai/records";
import { execa } from "execa";
import { hygienicEnvironment, onHost, withScratch } from "./hygiene.js";
import { LOG, LOG_SETTLE_MS, quoted, SANDBOX_EXEC } from "./sandbox.js";
import { DEADLINE_KILL_GRACE_MS, endTreeOnExit, exitCodeFor, settleByDeadline } from "./spawn.js";

/** A path a run may read under the folder: a directory is allowed whole. */
export interface AllowedRead {
  readonly path: string;
  readonly directory: boolean;
}

/** Whether runs here can be held to their named reads by `sandbox-exec`. */
export async function seatbeltHere(): Promise<boolean> {
  if (process.platform !== "darwin") {
    return false;
  }
  return Promise.all([access(SANDBOX_EXEC), access(LOG)]).then(
    () => true,
    () => false,
  );
}

/** Pure: a profile denying file data under `top` save `allowed` and each directory holding one,
 * whose listing importers read; the last rule matching a read decides it. */
export function seatbeltProfile(top: string, allowed: readonly AllowedRead[]): string {
  const listings = new Set<string>([top]);
  for (const { path } of allowed) {
    for (let at = dirname(path); at.startsWith(`${top}/`); at = dirname(at)) {
      listings.add(at);
    }
  }
  const rules = [
    ...[...listings].sort().map((path) => `(literal ${quoted(path)})`),
    ...allowed.map(({ path, directory }) => `(${directory ? "subpath" : "literal"} ${quoted(path)})`),
  ];
  return [
    "(version 1)",
    "(allow default)",
    `(deny file-read-data (subpath ${quoted(top)}))`,
    `(allow file-read-data ${rules.join(" ")})`,
  ].join("\n");
}

const DENIAL = /\bSandbox: .+?\(\d+\) deny\(\d+\) file-read-data (.+)$/;

/** Pure: each path under `top` a compact `log stream` line says the sandbox denied a read of,
 * relative to `top` and code-unit sorted. */
export function deniedReadsIn(log: string, top: string): string[] {
  const denied = new Set<string>();
  for (const line of log.split("\n")) {
    const path = DENIAL.exec(line)?.[1];
    if (path?.startsWith(`${top}/`)) {
      denied.add(path.slice(top.length + 1));
    }
  }
  return [...denied].sort();
}

/** What a run held to its named reads did: each path under the folder it was denied, and how it
 * ended. Never evidence: no receipt is minted from it. */
export interface Enforced {
  readonly denied: readonly string[];
  readonly exitCode: number | null;
}

/** Runs a recipe once in the folder at `top` under `sandbox-exec`, every read under it denied
 * save `allowed`, and names each denial the unified log reports. */
export async function enforceReads(
  recipe: Pick<RunRecipe, "command" | "workingDirectory" | "environment" | "declared">,
  options: { readonly top: string; readonly allowed: readonly AllowedRead[]; readonly timeoutMs?: number },
): Promise<Enforced> {
  const top = await realpath(options.top);
  const allowed = await Promise.all(
    options.allowed.map(async (read) => ({ ...read, path: await realpath(resolve(top, read.path)) })),
  );
  const stream = execa(
    LOG,
    ["stream", "--style", "compact", "--info", "--debug", "--predicate", 'eventMessage CONTAINS "file-read-data"'],
    { reject: false, buffer: true, cleanup: true },
  );
  await new Promise<void>((ready) => {
    stream.stdout?.once("data", () => ready());
    stream.then(() => ready());
  });
  const ended = await withScratch(async (scratch) => {
    const subprocess = execa(SANDBOX_EXEC, ["-p", seatbeltProfile(top, allowed), ...recipe.command], {
      reject: false,
      killDescendants: true,
      forceKillAfterDelay: DEADLINE_KILL_GRACE_MS,
      cleanup: false,
      cwd: resolve(top, recipe.workingDirectory),
      env: { ...hygienicEnvironment(recipe, onHost(scratch), {}), PATH: process.env["PATH"] ?? "" },
      extendEnv: false,
    });
    const unwatch = subprocess.pid === undefined ? undefined : endTreeOnExit(subprocess.pid);
    const { result, timedOut } = await settleByDeadline(subprocess, options.timeoutMs).finally(() => unwatch?.());
    return timedOut ? null : exitCodeFor(result);
  });
  await new Promise((settled) => setTimeout(settled, LOG_SETTLE_MS));
  stream.kill("SIGTERM");
  const { stdout } = await stream;
  return { denied: deniedReadsIn(String(stdout), top), exitCode: ended };
}
