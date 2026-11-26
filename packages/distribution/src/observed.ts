import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { observationOffFromEnvironment, type Workspace } from "@musai/api-core";
import { minimalReads, type RunRecipe } from "@musai/records";
import {
  crossedSymlinks,
  type FoundProgram,
  type Observer,
  observeRecipe,
  observerHere,
  type TracedPaths,
  type TraceMode,
  traceModeOf,
} from "@musai/run";
import { type GitContext, gitCatFile, gitLsTree, type LsTreeEntry } from "@musai/store";

/** The mode git records a symbolic link under. */
const SYMLINK_MODE = "120000";

/** Each symlink the tree tracks, with the target git holds for it. */
export async function symlinksOf(
  git: GitContext,
  listed: readonly LsTreeEntry[],
): Promise<ReadonlyMap<string, string>> {
  const links = new Map<string, string>();
  for (const { mode, sha, path } of listed) {
    if (mode === SYMLINK_MODE) {
      links.set(path, (await gitCatFile(git, sha)).toString("utf8"));
    }
  }
  return links;
}

/** What watches a run: strace on Linux, the reporting sandbox on macOS. */
export type Watcher = "strace" | "sandbox-exec";

/** What a watched run read and ran, as a check's reads and tools. */
export interface Watched {
  readonly by: Watcher;
  /** The paths the claim would stand on, none among them where it read no file here, or
   * `undefined` where it stands on the whole folder, run in place, as unwatched. */
  readonly reads: readonly string[] | undefined;
  /** The directories it listed and then visited every entry of, or opened an entry it listed in,
   * which it reads whole. */
  readonly walked: readonly string[];
  /** The directories it listed without either, whose other files it never opened. */
  readonly passedOver: readonly string[];
  /** The files it read here that the folder's tree does not carry, and the top directories
   * holding them, where there were any: a copy of the tree could not hold them. */
  readonly untracked?: { readonly files: number; readonly under: readonly string[] };
  readonly programs: readonly FoundProgram[];
  readonly absent: readonly string[];
  /** Whether it exited 0 before its deadline; one that did not proposes no reads. */
  readonly held: boolean;
  /** The files of the tree it read whether or not it held, where a copy could hold them all. */
  readonly opened?: readonly string[];
  /** Set where the command ran within reach of its tracer, so it could have forged the trace. */
  readonly unguarded?: true;
  /** The files of the tree a run in place, denied every read outside the reads, was denied, which
   * the watch's log lost; set where there were any, and the watch then proposes no reads. */
  readonly lost?: readonly string[];
}

export type Observation = Watched | { readonly unavailable: string };

/** Each entry directly in `directory` ("" for the root), a subdirectory spelled with its `/`. */
function entriesOf(directory: string, files: readonly string[]): Set<string> {
  const prefix = directory === "" ? "" : `${directory}/`;
  const entries = new Set<string>();
  for (const file of files) {
    if (file.startsWith(prefix)) {
      const rest = file.slice(prefix.length);
      const slash = rest.indexOf("/");
      entries.add(slash === -1 ? `${prefix}${rest}` : `${prefix}${rest.slice(0, slash + 1)}`);
    }
  }
  return entries;
}

/** Pure: the reads a watched run's finds propose; a listed directory is read whole where it visited
 * every entry, or opened one after listing it, save the root, which importers list. */
export function proposedReads(
  found: readonly string[],
  followed: readonly string[],
  files: readonly string[],
  crossed: readonly string[],
): { readonly reads: string[]; readonly walked: string[]; readonly passedOver: string[] } {
  const held = new Set(files);
  const seen = new Set(found);
  const read = [...found.filter((path) => held.has(path)), ...crossed];
  // A directory is visited by listing or inspecting it, never by opening a file deep inside.
  const visited = (entry: string) => seen.has(entry) || (entry.endsWith("/") && seen.has(entry.slice(0, -1)));
  const walked: string[] = [];
  const passedOver: string[] = [];
  for (const listing of found.filter((path) => path.endsWith("/"))) {
    const directory = listing === "./" ? "" : listing.slice(0, -1);
    const entries = entriesOf(directory, files);
    if (entries.size === 0) {
      continue;
    }
    const whole = [...entries].every(visited) || (directory !== "" && followed.includes(listing));
    (whole ? walked : passedOver).push(directory === "" ? "." : directory);
  }
  const reads = walked.includes(".") ? ["."] : minimalReads([...read, ...walked]);
  return { reads, walked: walked.sort(), passedOver: passedOver.sort() };
}

/** The files among `found` the tree does not carry and the run did not make: present on disk as a
 * file or link, as a dependency, a build's output or `.git` is. */
async function untrackedReads(
  top: string,
  found: readonly string[],
  files: ReadonlySet<string>,
  created: ReadonlySet<string>,
): Promise<string[]> {
  const untracked: string[] = [];
  for (const path of found) {
    if (path.endsWith("/") || files.has(path) || created.has(path)) {
      continue;
    }
    const entry = await lstat(join(top, path)).catch(() => null);
    if (entry !== null && !entry.isDirectory()) {
      untracked.push(path);
    }
  }
  return untracked;
}

/** What watches a check's run here, or why nothing does. */
export async function observerFor(): Promise<Observer> {
  if (observationOffFromEnvironment()) {
    return { unavailable: "MUSAI_OBSERVE is off" };
  }
  return observerHere();
}

/** Whether a check here would watch its run, as `observeCheck` decides before it runs anything. */
export async function watchable(): Promise<boolean> {
  return "by" in (await observerFor());
}

/** The reads and programs a traced run of the whole tree at the commit `tree` proposes. */
export async function watchedFrom(
  git: GitContext,
  top: string,
  run: {
    readonly tree: string;
    readonly paths: TracedPaths;
    readonly programs: { readonly found: readonly FoundProgram[]; readonly absent: readonly string[] };
    readonly exitCode: number | null;
    readonly mode: TraceMode;
  },
): Promise<Watched> {
  const listed = await gitLsTree(git, run.tree);
  const files = listed.map(({ path }) => path);
  const links = await symlinksOf(git, listed);
  const crossed = run.paths.named.flatMap((named) => crossedSymlinks(named, links));
  const { reads, walked, passedOver } = proposedReads(run.paths.found, run.paths.followed, files, crossed);
  const untracked = await untrackedReads(top, run.paths.found, new Set(files), new Set(run.paths.created));
  const held = run.exitCode === 0;
  const under = [...new Set(untracked.map((path) => path.split("/")[0]!))].sort();
  return {
    by: run.mode === "sandboxed" ? "sandbox-exec" : "strace",
    reads: !held || untracked.length > 0 || reads.includes(".") ? undefined : reads,
    ...(untracked.length > 0 || reads.includes(".") ? {} : { opened: reads }),
    walked,
    passedOver,
    ...(untracked.length === 0 ? {} : { untracked: { files: untracked.length, under } }),
    programs: run.programs.found,
    absent: run.programs.absent,
    held,
    ...(run.mode === "unguarded" ? { unguarded: true as const } : {}),
  };
}

/** Watches one run of `recipe` in the folder at `top`, as it would run unwatched, and turns what it
 * read and ran into reads and tools; never evidence, and nothing is recorded. */
export async function observeCheck(
  opened: Workspace,
  git: GitContext,
  top: string,
  recipe: RunRecipe,
  timeoutMs: number | undefined,
): Promise<Observation> {
  const observer = await observerFor();
  if ("unavailable" in observer) {
    return observer;
  }
  const observed = await observeRecipe(recipe, {
    observer,
    localDir: opened.localDir,
    treeRoot: top,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  if (observed.paths.stray.length > 0) {
    return { unavailable: "its trace held files no process strace started wrote, which is no evidence" };
  }
  return watchedFrom(git, top, { ...observed, mode: traceModeOf(observer) });
}
