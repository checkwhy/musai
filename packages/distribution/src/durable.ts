import { glob } from "node:fs/promises";
import { matchesGlob } from "node:path";
import { TrustFileError } from "@musai/records";
import type { WorkspaceConfig } from "@musai/store";

export const DURABLE_CONFIG_KEY = "durable";

/** The texts a later session reads as what is true here: instructions, memory, handoffs. */
export const DEFAULT_DURABLE: readonly string[] = [
  "CLAUDE.md",
  "CLAUDE.local.md",
  "AGENTS.md",
  ".claude/*.md",
  ".claude/*/*.md",
  ".claude/*/*/*.md",
  "memory/**/*.md",
  "notes/handoff.md",
  ".remember/*.md",
];

/** A harness's memory folder for a project, kept outside the repository it speaks of. */
const HARNESS_MEMORY = "**/.claude/projects/*/memory/*.md";

/** The paths below a repository's top, as globs, whose sentences are bound when an agent writes
 * one; `[]` binds none. */
export function durableFromConfig(config: WorkspaceConfig): readonly string[] {
  const declared = config.values[DURABLE_CONFIG_KEY];
  if (declared === undefined) {
    return DEFAULT_DURABLE;
  }
  if (!Array.isArray(declared) || !declared.every((each) => typeof each === "string" && each !== "")) {
    throw TrustFileError.atKey(
      DURABLE_CONFIG_KEY,
      `refusing to read ${DURABLE_CONFIG_KEY} at ${config.commit}: expected a list of path globs below the repository's top`,
    );
  }
  return declared as string[];
}

/** Whether `path`, below the top in `/`-separated words or absolute outside it, is durable. */
export function isDurable(path: string, globs: readonly string[], outside: boolean): boolean {
  return outside
    ? globs.length > 0 && matchesGlob(path, HARNESS_MEMORY)
    : globs.some((each) => matchesGlob(path, each));
}

/** The durable texts below `top`, a worktree's or a dependency's copy left out. */
export async function durableFiles(top: string, globs: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  for await (const path of glob(globs as string[], {
    cwd: top,
    exclude: (path) => /(?:^|[\\/])(?:node_modules|worktrees|\.git)$/.test(path),
  })) {
    found.push(path.split("\\").join("/"));
  }
  return found.sort();
}
