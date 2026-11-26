import { realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

/** A path as the file system spells it, through every link in the part of it that exists, since
 * a temporary folder (macOS's among them) may sit behind a link git resolves. */
export async function located(path: string): Promise<string> {
  const absolute = resolve(path);
  try {
    return await realpath(absolute);
  } catch {
    const parent = dirname(absolute);
    return parent === absolute ? absolute : join(await located(parent), basename(absolute));
  }
}

/** A path inside the root, relative to it; `null` outside, which no reading names. */
export async function inside(root: string, path: string): Promise<string | null> {
  const within = relative(root, await located(path));
  return within.startsWith("..") || isAbsolute(within) ? null : within === "" ? "." : within;
}
