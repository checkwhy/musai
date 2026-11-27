import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { parse, resolve } from "node:path";
import { type Clock, FOLDER_PREFIX, keyedHash, namesFolder } from "@musai/records";
import { gitOldestRootCommit, keyMaterial, oldestKey, recordPlace, resolveGitDir, resolveWorkTree } from "@musai/store";

/** The place a call's runs stand in: a git working tree, or a folder outside any. */
export interface CheckoutRepository {
  readonly top: string;
  /** `git:` and the oldest root commit, `null` before a first commit or outside any repository. */
  readonly root: string | null;
  /** The folder's own name for `top`, under the workspace key, which it mints on first need. */
  readonly folder: () => Promise<string>;
}

/** What a claim made here names: the root commit, else the folder's own name. */
export function subjectOf(repository: CheckoutRepository): Promise<string> {
  return repository.root === null ? repository.folder() : Promise.resolve(repository.root);
}

/** The names among `named` a claim standing here may carry: the root commit, and the folder's own
 * name, read under the workspace key only where some claim names a folder. */
export async function namesAmong(
  repository: CheckoutRepository,
  named: Iterable<string | undefined>,
): Promise<string[]> {
  const distinct = new Set(named);
  const folder = [...distinct].some((name) => name !== undefined && namesFolder(name))
    ? [await repository.folder()]
    : [];
  return [...(repository.root === null ? [] : [repository.root]), ...folder].filter((name) => distinct.has(name));
}

/** What a caller's workspace lends the place it stands in: its first key. */
export interface WorkspaceHolding {
  readonly localDir: string;
  readonly now: Clock;
}

async function real(path: string): Promise<string> {
  return realpath(path).catch(() => resolve(path));
}

/** Hashed into every folder's name; changing it moves every claim made in a folder. */
const FOLDER_NAME_PURPOSE = "musai/folder/v1";

/** A folder's name keyed by the workspace, so it tells two folders apart and never their paths;
 * this machine notes the path, so a refusal elsewhere can name where the claim was made. */
async function folderName(top: string, workspace: WorkspaceHolding): Promise<string> {
  const key = keyMaterial(await oldestKey(workspace.localDir, { now: workspace.now }));
  const name = `${FOLDER_PREFIX}${keyedHash(key, FOLDER_NAME_PURPOSE, "folder", top)}`;
  await recordPlace(workspace.localDir, name, top);
  return name;
}

/** `directory` itself, as `git init` there would make it a repository's top; `null` for a home
 * directory or a filesystem root, too wide to stand on. */
async function folderTop(directory: string): Promise<string | null> {
  const [top, home] = await Promise.all([real(directory), real(homedir())]);
  return top === home || parse(top).root === top ? null : top;
}

/** The repository or folder holding `directory`, else `null` where it is a home directory or a
 * filesystem root outside any repository. */
export async function repositoryHolding(
  directory: string,
  workspace: WorkspaceHolding,
): Promise<CheckoutRepository | null> {
  const worktree = await resolveWorkTree(directory);
  const gitDir = worktree === null ? null : await resolveGitDir(worktree);
  const top = worktree === null || gitDir === null ? await folderTop(directory) : await real(worktree);
  if (top === null) {
    return null;
  }
  let folder: Promise<string> | undefined;
  // The oldest root commit is the same in every clone, fork and linked worktree.
  const root = gitDir === null ? null : await gitOldestRootCommit({ gitDir, operatorConfig: true });
  return {
    top,
    root: root === null ? null : `git:${root}`,
    folder: () => {
      folder ??= folderName(top, workspace);
      return folder;
    },
  };
}
