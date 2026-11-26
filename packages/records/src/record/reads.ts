import { canonicalBytes } from "../canonical/canonicalize.js";
import { isPlainObject } from "../canonical/plain-object.js";

/** The tree annotation naming the only paths a recipe's working tree holds, as RFC 8785 JSON text
 * of an array, since an annotation's value is a string. */
export const READS_ANNOTATION = "reads";

/** Why `path` is no path a tree can be narrowed to, or `null`: one spelling per path, relative,
 * with `/` between segments, so every machine and both verifiers read it alike. */
export function readPathProblem(path: string): string | null {
  if (path.length === 0) {
    return "is empty";
  }
  if (path.includes("\\") || path.includes("\0")) {
    return "holds a backslash or a NUL, and a read path separates its segments with /";
  }
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) {
    return "is absolute, and a read path is relative to the tree's top";
  }
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return "holds an empty, . or .. segment, and a read path is spelled one way, inside the tree";
  }
  return null;
}

function covers(outer: string, inner: string): boolean {
  return inner === outer || inner.startsWith(`${outer}/`);
}

function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The paths in their one form: sorted by UTF-16 code unit, each once, none under another. */
export function minimalReads(paths: readonly string[]): string[] {
  const sorted = [...new Set(paths)].sort(byCodeUnit);
  return sorted.filter((path) => !sorted.some((other) => other !== path && covers(other, path)));
}

/** The annotation's text for these paths, in their one form. */
export function readsText(paths: readonly string[]): string {
  return new TextDecoder().decode(canonicalBytes(minimalReads(paths)));
}

/** Why an annotation's text names no paths in their one form, or `null`. */
export function readsProblem(text: unknown): string | null {
  if (typeof text !== "string") {
    return "is no string";
  }
  let paths: unknown;
  try {
    paths = JSON.parse(text);
  } catch {
    return "is no JSON text";
  }
  if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string")) {
    return "is no array of paths";
  }
  for (const path of paths as string[]) {
    const problem = readPathProblem(path);
    if (problem !== null) {
      return `names ${JSON.stringify(path)}, which ${problem}`;
    }
  }
  if (readsText(paths as string[]) !== text) {
    return "is not its paths' one form: RFC 8785 text, sorted by code unit, each once, none under another";
  }
  return null;
}

/** The paths a tree substrate is narrowed to, or `undefined` for one standing on its whole tree. */
export function readsOf(substrate: unknown): readonly string[] | undefined {
  const annotations =
    isPlainObject(substrate) && isPlainObject(substrate["annotations"]) ? substrate["annotations"] : {};
  const text = annotations[READS_ANNOTATION];
  return typeof text === "string" && readsProblem(text) === null ? (JSON.parse(text) as string[]) : undefined;
}

/** Whether a file at `path` in a tree is one of `reads` or lies under one. */
export function readCovers(reads: readonly string[], path: string): boolean {
  return reads.some((read) => covers(read, path));
}

/** The tree annotation naming paths a recipe's tree holds as they were at a commit, the rest as
 * measured, so a run shows what the command answers without a change; RFC 8785 JSON text. */
export const REVERTED_ANNOTATION = "reverted";

/** Paths held as they were at `at`, a full commit id. */
export interface Reverted {
  readonly at: string;
  readonly paths: readonly string[];
}

const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The annotation's text for these paths at `at`, the paths in their one form. */
export function revertedText(reverted: Reverted): string {
  return new TextDecoder().decode(canonicalBytes({ at: reverted.at, paths: minimalReads(reverted.paths) }));
}

/** Why an annotation's text names no commit and paths in their one form, or `null`. */
export function revertedProblem(text: unknown): string | null {
  if (typeof text !== "string") {
    return "is no string";
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return "is no JSON text";
  }
  if (!isPlainObject(value) || typeof value["at"] !== "string" || !Array.isArray(value["paths"])) {
    return "is no object naming a commit at and its paths";
  }
  if (!COMMIT_ID.test(value["at"])) {
    return "names no full commit id at";
  }
  const paths = value["paths"] as unknown[];
  if (paths.length === 0 || !paths.every((path) => typeof path === "string")) {
    return "names no paths";
  }
  for (const path of paths as string[]) {
    const problem = readPathProblem(path);
    if (problem !== null) {
      return `names ${JSON.stringify(path)}, which ${problem}`;
    }
  }
  if (revertedText({ at: value["at"], paths: paths as string[] }) !== text) {
    return "is not its one form: RFC 8785 text, its paths sorted by code unit, each once, none under another";
  }
  return null;
}

/** The paths a tree substrate holds as at a commit, or `undefined` for one holding none. */
export function revertedOf(substrate: unknown): Reverted | undefined {
  const annotations =
    isPlainObject(substrate) && isPlainObject(substrate["annotations"]) ? substrate["annotations"] : {};
  const text = annotations[REVERTED_ANNOTATION];
  return typeof text === "string" && revertedProblem(text) === null ? (JSON.parse(text) as Reverted) : undefined;
}
