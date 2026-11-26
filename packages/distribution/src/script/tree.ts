import { OperationError, privateHolding, privatePathsAt, type Workspace } from "@musai/api-core";
import {
  boundContext,
  credentialInBytes,
  folderContext,
  linkLeaves,
  measuredObjects,
  printable,
  SNIFF_MAX_BYTES,
  secretShaped,
} from "@musai/run";
import { type GitContext, gitLsTree, gitTreeObjects, type LsTreeEntry } from "@musai/store";

/** The measured objects, read through the repository the caller stands in where it does, since a
 * folder that became one measures into both. */
export async function treesContext(opened: Workspace): Promise<GitContext> {
  const objects = measuredObjects(opened.localDir);
  const top = (await opened.repository())?.top;
  return top === undefined ? folderContext(objects) : boundContext({ directory: top, objects });
}

/** The content of an object in git's loose form, past its `<type> <size>` header. */
function contentOf(loose: Uint8Array): Uint8Array {
  return loose.subarray(loose.indexOf(0) + 1);
}

function refusedTree(tree: string, about: readonly string[], why: string): OperationError {
  return new OperationError({
    reason: "invalid-input",
    about: [tree, ...about],
    detail: `refusing to write the script: the folder tree ${tree} a receipt read ${why}, and the script carries every file of it; move it out of the folder or name it in a .gitignore there, check the claim again and script that`,
  });
}

/** Refuses a tree holding a file named or filled like a secret, or a link out of the folder,
 * naming each file and kind and never the value. */
function screenCarried(tree: string, entries: readonly LsTreeEntry[], held: ReadonlyMap<string, Uint8Array>): void {
  const named = entries.map(({ path }) => path).filter(secretShaped);
  if (named.length > 0) {
    throw refusedTree(tree, named, `holds ${named.map(printable).join(", ")}, named like secrets`);
  }
  const filled = entries.flatMap(({ path, sha, mode }) => {
    const content = contentOf(held.get(sha)!);
    const kind =
      mode === "120000"
        ? null
        : content.length > SNIFF_MAX_BYTES
          ? `more than the ${SNIFF_MAX_BYTES / 1024 / 1024} MiB a file is read to screen it`
          : credentialInBytes(content);
    return kind === null ? [] : [{ path, kind }];
  });
  if (filled.length > 0) {
    const what = filled
      .map(
        ({ path, kind }) =>
          `${printable(path)}, which holds ${kind.startsWith("more") ? kind : `what looks like ${kind}`}`,
      )
      .join("; ");
    throw refusedTree(
      tree,
      filled.map(({ path }) => path),
      `holds ${what}`,
    );
  }
  const links = entries.filter(
    ({ path, sha, mode }) => mode === "120000" && linkLeaves(path, new TextDecoder().decode(contentOf(held.get(sha)!))),
  );
  if (links.length > 0) {
    const paths = links.map(({ path }) => path);
    throw refusedTree(tree, paths, `holds ${paths.map(printable).join(", ")}, symlinks whose target leaves the folder`);
  }
}

/** Refuses a tree holding a path its folder keeps private, naming the path and the rule. */
function refusePrivate(tree: string, entries: readonly LsTreeEntry[], privatePaths: readonly string[]): void {
  const held = entries.flatMap(({ path }) => {
    const rule = privateHolding(privatePaths, path);
    return rule === undefined ? [] : [{ path, rule }];
  });
  const first = held[0];
  if (first !== undefined) {
    throw new OperationError({
      reason: "invalid-input",
      about: [tree, ...held.map(({ path }) => path)],
      detail: `refusing to write the script: the folder tree ${tree} a receipt read holds ${held.map(({ path }) => printable(path)).join(", ")}, and ${first.rule} is private there, never carried in a script; check the claim again so it reads nothing there, and script that`,
    });
  }
}

/** A tree held here as screened for a script: its objects and its files, refusing one no longer
 * held or one holding what `screenCarried` or the folder's private paths refuse. */
export async function screenedTree(
  opened: Workspace,
  ctx: GitContext,
  tree: string,
  place: string,
): Promise<{ readonly held: ReadonlyMap<string, Uint8Array>; readonly files: readonly TreeFile[] }> {
  let held: Map<string, Uint8Array>;
  let entries: LsTreeEntry[];
  try {
    held = await gitTreeObjects(ctx, tree);
    entries = (await gitLsTree(ctx, tree)).filter(({ type }) => type === "blob");
  } catch {
    throw new OperationError({
      reason: "no-such-record",
      about: [tree],
      detail: `refusing to write the script: the folder tree ${tree} a receipt read is not held here, so a receiver could not rerun it; check the claim again and script that`,
    });
  }
  screenCarried(tree, entries, held);
  refusePrivate(tree, entries, await privatePathsAt(opened, place));
  const files = entries.map(({ path, mode, sha }) => ({ path, mode, bytes: contentOf(held.get(sha)!) }));
  return { held, files };
}

/** A file of a tree as git holds it: its path, mode and content. */
export interface TreeFile {
  readonly path: string;
  readonly mode: string;
  readonly bytes: Uint8Array;
}
