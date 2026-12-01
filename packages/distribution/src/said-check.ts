import { execFile } from "node:child_process";
import { relative, sep } from "node:path";
import { promisify } from "node:util";
import {
  type OperationContext,
  privateHolding,
  privatePathsAt,
  repositoryOf,
  runHandler,
  type Workspace,
} from "@musai/api-core";
import { isKernelError } from "@musai/records";
import { bindUnbound, commandLine } from "@musai/run";
import { type CheckRunOutput, checkRun, SentenceClaimedError } from "./ops/check.js";
import { commandOf, DEFAULT_HELPERS, githubRepository, type RefLookup, type SaidSentence } from "./sentences.js";

/** Git, in the folder a report was made in, for what a sentence's command names. */
export function refLookup(cwd: string): RefLookup {
  const git = async (args: readonly string[]) => {
    try {
      return (await promisify(execFile)("git", [...args], { cwd })).stdout.trim();
    } catch {
      return undefined;
    }
  };
  return {
    head: () => git(["rev-parse", "HEAD"]),
    commit: (abbreviated) => git(["rev-parse", "--verify", "--quiet", `${abbreviated}^{commit}`]),
    branch: () => git(["symbolic-ref", "--quiet", "--short", "HEAD"]),
    upstream: () => git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]),
    exists: async (ref) => (await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])) !== undefined,
    github: async () => {
      const url = await git(["remote", "get-url", "origin"]);
      return url === undefined ? undefined : githubRepository(url);
    },
  };
}

/** The branch names a folder's repository holds, locally and on origin: what a reader may pick. */
export async function branchesAt(cwd: string): Promise<string[]> {
  try {
    const { stdout } = await promisify(execFile)(
      "git",
      ["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes/origin"],
      { cwd },
    );
    const names = stdout
      .split("\n")
      .map((ref) => ref.trim().replace(/^origin\//, ""))
      .filter((ref) => ref !== "" && ref !== "HEAD" && ref !== "origin");
    return [...new Set(names)];
  } catch {
    return [];
  }
}

/** Binds each secret a kind hands its run to its stock credential helper where nothing binds it,
 * and says so once. */
export async function boundByDefault(inputs: readonly string[], localDir: string): Promise<string[]> {
  const told: string[] = [];
  for (const spec of inputs) {
    const name = spec.startsWith("secret:") ? spec.slice("secret:".length) : undefined;
    const helper = name === undefined ? undefined : DEFAULT_HELPERS[name];
    if (helper !== undefined && (await bindUnbound(localDir, name!, helper))) {
      told.push(`musai bound ${name} to \`${commandLine(helper)}\` in .musai/local/bindings.json.`);
    }
  }
  return told;
}

/** Runs a said sentence's command as its own claim, or, where the sentence is already one checked
 * by another command, as the sentence at this commit; a denying sentence holds where it exits 1. */
export async function checkedSaid(
  said: SaidSentence,
  command: readonly string[],
  lookup: RefLookup,
  context: OperationContext,
): Promise<CheckRunOutput> {
  const inputs = said.kind.inputs ?? [];
  const expected = said.kind.expect === undefined ? undefined : await commandOf(said, lookup, [said.kind.expect]);
  const expect = expected !== undefined && "command" in expected ? expected.command[0] : said.kind.expect;
  const check = (statement: string) =>
    runHandler(
      checkRun,
      {
        statement,
        command: [...command],
        ...(inputs.length === 0 ? {} : { input: [...inputs] }),
        ...(expect === undefined ? {} : { expect }),
        ...(said.stance === "denied" ? { denies: true } : {}),
      },
      context,
    );
  try {
    return await check(said.sentence);
  } catch (error) {
    if (!(error instanceof SentenceClaimedError)) {
      throw error;
    }
    return check(`${said.sentence} (at ${((await lookup.head()) ?? "").slice(0, 12)})`);
  }
}

/** What checking a said sentence found: the claim's label, or why it could not be checked here. */
export type SaidVerdict =
  | {
      readonly label: "holds" | "fails" | "open";
      readonly short: string;
      readonly by: string[];
      readonly detail?: string;
    }
  | { readonly unchecked: string };

/** Fills a said sentence's command from what it names and runs it as a claim. */
export async function verdictOf(
  said: SaidSentence,
  lookup: RefLookup,
  context: OperationContext,
): Promise<SaidVerdict> {
  const filled = await commandOf(said, lookup);
  if ("unfilled" in filled) {
    return { unchecked: filled.unfilled };
  }
  try {
    const checked = await checkedSaid(said, filled.command, lookup, context);
    return {
      label: checked.label,
      short: checked.short,
      by: filled.command,
      ...(checked.label === "open" ? { detail: checked.detail ?? checked.reason ?? "it could not run here" } : {}),
    };
  } catch (error) {
    if (!isKernelError(error)) {
      throw error;
    }
    return { unchecked: error.detail };
  }
}

/** Whether a file lies under a path the place declares private, which no model is handed. */
export async function isPrivateFile(opened: Workspace, absolute: string): Promise<boolean> {
  const repository = await opened.repository();
  if (repository === null) {
    return false;
  }
  const below = relative(repository.top, absolute);
  if (below.startsWith("..")) {
    return false;
  }
  const { subject } = await repositoryOf(opened, "refusing to read a private file");
  return privateHolding(await privatePathsAt(opened, subject), below.split(sep).join("/")) !== undefined;
}
