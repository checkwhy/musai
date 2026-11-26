import { canonicalBytes } from "../canonical/canonicalize.js";
import { parseJsonText } from "../canonical/i-json.js";
import { isPlainObject } from "../canonical/plain-object.js";
import { READS_ANNOTATION, REVERTED_ANNOTATION, readsProblem, revertedProblem } from "./reads.js";
import { REFERENCE_TABLE, valuesAt } from "./references.js";

/** The condition naming the repository a claim stands in, which `slotFor` adds to every slot. */
export const REPOSITORY_CONDITION = "repository";

/** How a `repository` condition names a folder with no commit, before its keyed name. */
export const FOLDER_PREFIX = "folder:";

/** Whether a `repository` condition names a folder rather than a repository's root commit. */
export function namesFolder(repository: string): boolean {
  return repository.startsWith(FOLDER_PREFIX);
}

/** A recipe names a working tree by name alone; its digest belongs to the observation, so the
 * recipe, and a claim over it, stays one across edits. */
export const TREE_SUBSTRATE_URI = "musai:tree";

/** The condition keys naming a contribution, installed here or not: a contribution's id is
 * namespaced by its module, where a dimension is a bare key. */
export function contributionKeysOf(conditions: Readonly<Record<string, unknown>>): string[] {
  return Object.keys(conditions).filter((key) => key.includes("/"));
}

/** The repository a claim stands in, or `undefined` for a claim about nothing in a repository. */
export function repositoryNamedBy(conditions: Readonly<Record<string, unknown>>): string | undefined {
  const repository = conditions[REPOSITORY_CONDITION];
  return typeof repository === "string" ? repository : undefined;
}

function isTree(substrate: unknown): substrate is Record<string, unknown> {
  return isPlainObject(substrate) && substrate["uri"] === TREE_SUBSTRATE_URI;
}

/** The substrates, each working tree among them annotated as standing in `repository`. */
function substratesIn<S>(substrates: readonly S[], repository: string): S[] {
  return substrates.map((substrate) => {
    if (!isTree(substrate)) {
      return substrate;
    }
    const annotations = isPlainObject(substrate["annotations"]) ? substrate["annotations"] : {};
    return { ...substrate, annotations: { ...annotations, [REPOSITORY_CONDITION]: repository } } as S;
  });
}

/** The recipe a claim standing in `repository` runs, since reuse and a claim's receipts match runs
 * by recipe and two repositories' must differ. */
export function recipeStandingIn<R extends { readonly substrates: readonly unknown[] }>(
  recipe: R,
  repository: string,
): R {
  return { ...recipe, substrates: substratesIn(recipe.substrates, repository) };
}

interface RecipesInParameters {
  readonly key: string;
  readonly parameters: unknown;
  readonly recipes: readonly Record<string, unknown>[];
}

/** Each rule's parameters that are I-JSON text, with the recipes in them standing on a working
 * tree, read where the receipts relation reads them. */
function recipesOnTrees(conditions: Readonly<Record<string, unknown>>): RecipesInParameters[] {
  return contributionKeysOf(conditions).flatMap((key) => {
    const text = conditions[key];
    const parsed = typeof text === "string" ? parseJsonText(text) : undefined;
    if (parsed === undefined || parsed.problem !== null) {
      return [];
    }
    const recipes = valuesAt(parsed.value, REFERENCE_TABLE.receipts.claim.recipes).filter(
      (recipe): recipe is Record<string, unknown> =>
        isPlainObject(recipe) && Array.isArray(recipe["substrates"]) && recipe["substrates"].some(isTree),
    );
    return recipes.length === 0 ? [] : [{ key, parameters: parsed.value, recipes }];
  });
}

/** Whether the runs a rule requests stand on the caller's working tree: always, never, or where a
 * recipe in the claim's conditions does, as the declarative interpreter's do. */
export const RUNS_ON_TREE = ["always", "never", "when-its-recipes-do"] as const;

export type RunsOnTree = (typeof RUNS_ON_TREE)[number];

export function isRunsOnTree(value: unknown): value is RunsOnTree {
  return typeof value === "string" && (RUNS_ON_TREE as readonly string[]).includes(value);
}

/** Whether a recipe in the conditions stands on a working tree, which names its repository. */
export function standsOnTree(conditions: Readonly<Record<string, unknown>>): boolean {
  return recipesOnTrees(conditions).length > 0;
}

/** Whether a rule declaring `runsOnTree` runs on the caller's working tree judging a claim with
 * these conditions. */
export function ruleRunsOnTree(
  runsOnTree: RunsOnTree | undefined,
  conditions: Readonly<Record<string, unknown>>,
): boolean {
  return runsOnTree === "always" || (runsOnTree === "when-its-recipes-do" && standsOnTree(conditions));
}

/** Whether a recipe stands on a working tree. */
export function recipeStandsOnTree(recipe: { readonly substrates: readonly unknown[] }): boolean {
  return recipe.substrates.some(isTree);
}

/** The conditions standing in `repository`, every tree their recipes stand on annotated with it,
 * since reuse and a claim's receipts match runs by recipe and two repositories' must differ. */
export function standingIn<V>(conditions: Readonly<Record<string, V>>, repository: string): Record<string, V | string> {
  const annotated = recipesOnTrees(conditions).map(({ key, parameters, recipes }) => {
    for (const recipe of recipes) {
      recipe["substrates"] = substratesIn(recipe["substrates"] as unknown[], repository);
    }
    return [key, new TextDecoder().decode(canonicalBytes(parameters))] as const;
  });
  return { ...conditions, ...Object.fromEntries(annotated), [REPOSITORY_CONDITION]: repository };
}

/** Why a rule's parameters are JSON text that is not I-JSON, which a reader holding to RFC 7493
 * refuses where `JSON.parse` keeps it, or `null`. */
export function parametersNotIJson(conditions: Readonly<Record<string, unknown>>): string | null {
  for (const key of contributionKeysOf(conditions)) {
    const text = conditions[key];
    const problem = typeof text === "string" ? parseJsonText(text)?.problem : undefined;
    if (problem !== undefined && problem !== null) {
      return `claim.conditions.${key} is JSON text that is not I-JSON (RFC 7493): it ${problem}`;
    }
  }
  return null;
}

/** Why a tree a recipe in the conditions stands on names another repository than they do, none
 * where they name one, or one where they name none; else `null`. */
export function strayRepository(conditions: Readonly<Record<string, unknown>>): string | null {
  const repository = repositoryNamedBy(conditions);
  for (const { key, recipes } of recipesOnTrees(conditions)) {
    for (const tree of recipes.flatMap((recipe) => (recipe["substrates"] as unknown[]).filter(isTree))) {
      const named = isPlainObject(tree["annotations"]) ? tree["annotations"][REPOSITORY_CONDITION] : undefined;
      if (named !== repository) {
        const standing = repository === undefined ? "stands in none" : `stands in ${JSON.stringify(repository)}`;
        const on =
          named === undefined ? "a tree naming no repository" : `a tree in the repository ${JSON.stringify(named)}`;
        return `claim.conditions.${key} runs a recipe on ${on}, and the claim ${standing}`;
      }
    }
  }
  return null;
}

/** Why a tree a recipe in the conditions stands on names the paths it reads in other than their
 * one form, or `null`. */
export function malformedReads(conditions: Readonly<Record<string, unknown>>): string | null {
  for (const { key, recipes } of recipesOnTrees(conditions)) {
    for (const tree of recipes.flatMap((recipe) => (recipe["substrates"] as unknown[]).filter(isTree))) {
      const annotations = isPlainObject(tree["annotations"]) ? tree["annotations"] : {};
      for (const [name, problemOf] of [
        [READS_ANNOTATION, readsProblem],
        [REVERTED_ANNOTATION, revertedProblem],
      ] as const) {
        const problem = Object.hasOwn(annotations, name) ? problemOf(annotations[name]) : null;
        if (problem !== null) {
          return `claim.conditions.${key} runs a recipe on a tree whose ${name} annotation ${problem}`;
        }
      }
    }
  }
  return null;
}
