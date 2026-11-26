import { mkdir, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import type { ResourceDescriptor } from "@musai/records";
import { type GitContext, gitLsTree } from "@musai/store";
import type { CheckoutBinding } from "./bindings.js";
import { boundContext } from "./substrate.js";

/** Under the run's scratch, so it goes with it; its files read as nothing through any mount. */
export const HERMETIC_SKELETON_DIR = "skeleton";

/** The image entry's annotation naming where each bind landed, never its source. */
export const MOUNT_TABLE_ANNOTATION = "mounts";

/** The user a hermetic run runs as, so a file mode refuses it what root would read past. */
export const HERMETIC_USER = "1000:1000";

/** One read-only bind a hermetic run's container holds: a host path and where it lands. */
export interface HermeticMount {
  readonly source: string;
  readonly destination: string;
}

/** Writes the tree's names and types under `into`, every file empty and unreadable: a presence
 * check answers as on the full tree, and a content read outside the declared set fails EACCES. */
async function writeSkeleton(ctx: GitContext, tree: string, into: string): Promise<void> {
  const entries = await gitLsTree(ctx, tree);
  const directories = new Set<string>();
  for (const { path, type } of entries) {
    const parent = posix.dirname(path);
    if (parent !== ".") {
      directories.add(parent);
    }
    if (type === "commit") {
      directories.add(path);
    }
  }
  for (const directory of [...directories].sort()) {
    await mkdir(join(into, directory), { recursive: true });
  }
  for (const { path, type } of entries) {
    if (type !== "commit") {
      await writeFile(join(into, path), "", { mode: 0o000 });
    }
  }
}

/** The skeleton at the tree's mount point, then each declared path bound over it. */
function hermeticMounts(
  skeleton: string,
  checkout: string,
  declared: readonly string[],
  mountRoot: string,
): HermeticMount[] {
  return [
    { source: skeleton, destination: mountRoot },
    ...[...new Set(declared)].sort().map((path) => ({
      source: join(checkout, path),
      destination: path === "." ? mountRoot : `${mountRoot}/${path}`,
    })),
  ];
}

/** The engine arguments a mount table takes, every bind read-only. */
export function mountArgs(mounts: readonly HermeticMount[]): string[] {
  return mounts.flatMap(({ source, destination }) => ["-v", `${source}:${destination}:ro`]);
}

/** Writes the tree's skeleton and answers the mount table a hermetic run stands on. */
export async function hermeticTree(
  checkout: CheckoutBinding,
  tree: string,
  skeleton: string,
  declared: readonly string[],
  mountRoot: string,
): Promise<HermeticMount[]> {
  await writeSkeleton(await boundContext(checkout), tree, skeleton);
  return hermeticMounts(skeleton, checkout.directory, declared, mountRoot);
}

/** The resolved list with the image's entry naming the run's mount table by destination. */
export function withMountTable(
  resolved: readonly ResourceDescriptor[],
  imageIndex: number,
  mounts: readonly HermeticMount[],
): ResourceDescriptor[] {
  return resolved.map((entry, index) =>
    index === imageIndex
      ? {
          ...entry,
          annotations: {
            ...entry.annotations,
            [MOUNT_TABLE_ANNOTATION]: JSON.stringify(mounts.map(({ destination }) => destination)),
          },
        }
      : entry,
  );
}
