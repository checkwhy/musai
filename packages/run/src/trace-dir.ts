import { chmod, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { tracesByPid } from "./trace.js";

/** A directory for strace's output that no run is handed, named at random under a parent no one
 * lists without first changing its mode, so a command cannot simply find it and write a trace. */
export async function withTraceDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const parent = await mkdtemp(join(tmpdir(), "musai-trace-"));
  const dir = await mkdtemp(join(parent, "t"));
  const unlisted = process.platform !== "win32";
  if (unlisted) {
    await chmod(parent, 0o300);
  }
  try {
    return await fn(dir);
  } finally {
    if (unlisted) {
      await chmod(parent, 0o700);
    }
    await rm(parent, { recursive: true, force: true });
  }
}

/** Each trace strace wrote into `dir`, by pid. */
export async function tracesIn(dir: string): Promise<Map<number, string>> {
  const names = await readdir(dir);
  const read = await Promise.all(names.map(async (name) => [name, await readFile(join(dir, name), "utf8")] as const));
  return tracesByPid(new Map(read));
}
