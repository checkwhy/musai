import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { MUSAI_DIR } from "@musai/store";
import { OperationError } from "./errors.js";
import { privateHolding, privatePathsAt, spelledPath } from "./private-paths.js";
import { repositoryOf } from "./standing.js";
import type { Workspace } from "./workspace.js";

/** A file or folder a contribution asks the kernel to read, and which endings a folder keeps. */
export interface AskedRead {
  readonly path: string;
  readonly suffixes?: readonly string[];
}

/** A file as the kernel hands it to a contribution: its path from the top, and its text. */
export interface ReadFile {
  readonly path: string;
  readonly text: string;
}

/** The most a contribution's reads may take in one call, so a folder named by mistake refuses. */
export const ASKED_READ_LIMIT_BYTES = 8 * 1024 * 1024;

/** Where `path` leads inside the folder at `top`, or why it leads nowhere a read may go. */
export async function pathInFolder(
  top: string,
  privatePaths: readonly string[],
  path: string,
): Promise<{ readonly real: string; readonly file: boolean } | { readonly problem: string }> {
  const held = privateHolding(privatePaths, path);
  if (held !== undefined) {
    return { problem: `${held} is private here, never read into a claim or carried in a bundle` };
  }
  if (path === MUSAI_DIR || path.startsWith(`${MUSAI_DIR}/`)) {
    return { problem: "the workspace's own records back no sentence about the folder" };
  }
  const joined = join(top, path);
  const stat = await lstat(joined).catch(() => null);
  if (stat === null) {
    return { problem: "no such file here" };
  }
  if (!stat.isFile() && !stat.isDirectory()) {
    return { problem: "it is not a regular file" };
  }
  const real = await realpath(joined);
  const inside = relative(await realpath(top), real);
  if (inside.startsWith(`..${sep}`) || inside === "..") {
    return { problem: "it leads outside the folder the claim stands in" };
  }
  return { real, file: stat.isFile() };
}

function refused(path: string, detail: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [path], detail: `refusing to read ${path}: ${detail}` });
}

/** Every file under a folder whose name ends in one of `suffixes`, by path from the top, sorted;
 * names starting with a dot and private paths are passed by. */
async function filesUnder(
  top: string,
  privatePaths: readonly string[],
  folder: string,
  suffixes: readonly string[],
): Promise<string[]> {
  const found: string[] = [];
  const entries = (await readdir(join(top, folder), { withFileTypes: true })).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  for (const entry of entries) {
    const path = folder === "" ? entry.name : `${folder}/${entry.name}`;
    if (entry.name.startsWith(".") || privateHolding(privatePaths, path) !== undefined) {
      continue;
    }
    if (entry.isDirectory()) {
      found.push(...(await filesUnder(top, privatePaths, path, suffixes)));
    } else if (entry.isFile() && suffixes.some((suffix) => entry.name.endsWith(suffix))) {
      found.push(path);
    }
  }
  return found;
}

/** Reads what a contribution asked for, each path as the caller spelled it from where they stand;
 * a folder gives every file under it with one of the asked endings. */
export async function readAskedFiles(opened: Workspace, asked: readonly AskedRead[]): Promise<ReadFile[]> {
  const { top, subject } = await repositoryOf(opened, "refusing to read");
  const privatePaths = await privatePathsAt(opened, subject);
  const paths: string[] = [];
  for (const read of asked) {
    const fromTop = relative(top, join(opened.checkout, read.path)).split(sep).join("/");
    const spelled = spelledPath(fromTop === "" ? "." : fromTop);
    if ("problem" in spelled) {
      throw refused(read.path, spelled.problem);
    }
    const path = spelled.spelled === "." ? "" : spelled.spelled;
    const found = await pathInFolder(top, privatePaths, path === "" ? "." : path);
    if ("problem" in found) {
      throw refused(read.path, found.problem);
    }
    paths.push(...(found.file ? [path] : await filesUnder(top, privatePaths, path, read.suffixes ?? [""])));
  }
  let bytes = 0;
  const files: ReadFile[] = [];
  for (const path of [...new Set(paths)]) {
    const raw = await readFile(join(top, path));
    bytes += raw.byteLength;
    if (bytes > ASKED_READ_LIMIT_BYTES) {
      throw refused(path, `the files asked for pass ${ASKED_READ_LIMIT_BYTES / 1024 / 1024} MiB; name fewer`);
    }
    try {
      files.push({ path, text: new TextDecoder("utf-8", { fatal: true }).decode(raw) });
    } catch {
      throw refused(path, "it is not UTF-8 text");
    }
  }
  return files;
}
