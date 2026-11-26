import { parse } from "node:path";
import type { IndexDb } from "@musai/fold";
import { REPOSITORY_CONDITION, ruleRunsOnTree, standingIn, standsOnTree } from "@musai/records";
import { rulesNamedBy } from "./check-receipts.js";
import { OperationError } from "./errors.js";
import { subjectOf } from "./repository.js";
import type { Workspace } from "./workspace.js";

/** Which of the two folders no claim stands on `directory` is. */
export function tooWide(directory: string): string {
  return parse(directory).root === directory ? "a filesystem root" : "the home directory";
}

/** The repository or folder the caller stands in; standing on a home directory or a filesystem
 * root refuses the call `refusing` names, saying where to stand. */
export async function repositoryOf(
  view: Pick<Workspace, "repository" | "checkout">,
  refusing: string,
): Promise<{ readonly top: string; readonly subject: string }> {
  const repository = await view.repository();
  if (repository === null) {
    throw new OperationError({
      reason: "invalid-input",
      about: [view.checkout],
      detail: `${refusing}: ${view.checkout} is ${tooWide(view.checkout)} outside any git repository, too wide a folder for a claim to stand on; run it from the project's own folder, a git repository or not`,
    });
  }
  return { top: repository.top, subject: await subjectOf(repository) };
}

/** Whether a claim runs on the caller's working tree: a recipe in its conditions stands on one, or
 * an installed rule they name declares that its runs do. */
function runsOnTree(index: IndexDb, conditions: Readonly<Record<string, unknown>>): boolean {
  return (
    standsOnTree(conditions) ||
    rulesNamedBy(index, conditions).some(({ entry }) => ruleRunsOnTree(entry.runsOnTree, conditions))
  );
}

/** A drafted claim's conditions standing in the caller's repository where the claim runs on its
 * working tree, whoever drafted them; ones naming a repository are the validator's to hold. */
export async function standingDraft<V>(
  conditions: Readonly<Record<string, V>>,
  view: Pick<Workspace, "repository" | "checkout" | "index">,
  refusing: string,
): Promise<Readonly<Record<string, V | string>>> {
  if (Object.hasOwn(conditions, REPOSITORY_CONDITION) || !runsOnTree(view.index, conditions)) {
    return conditions;
  }
  return standingIn(conditions, (await repositoryOf(view, refusing)).subject);
}
