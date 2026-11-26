import type { IndexDb, IndexedContribution, IndexedReceipt } from "@musai/fold";
import {
  ANSWERING_EXIT_CEILING,
  type ClaimRecord,
  type Conditions,
  contributionKeysOf,
  hexOfRecordId,
  isPlainObject,
  type RecordId,
  type RunRecipe,
  type RunRecord,
  recipeOfReadKey,
  recordId,
  slotReadKey,
} from "@musai/records";
import { OperationError } from "./errors.js";

/** The literal an evaluation's recipe names as its command: `["evaluate", <rule>, <slot>]`. */
export const EVALUATE_COMMAND = "evaluate";

export interface DeclarativeParameters {
  readonly recipes: readonly { readonly name?: unknown; readonly recipe: RunRecipe }[];
  readonly expectations: readonly { readonly kind: string; readonly recipe?: unknown; readonly value?: unknown }[];
}

/** The interpreter reads its parameters from the condition named for `rule`, the declarative rule's
 * contribution id; with no core declared there is none, and nothing reads as its parameters. */
function parsedCondition(rule: string | undefined, conditions: Conditions): unknown {
  const parameters = rule === undefined ? undefined : conditions[rule];
  return typeof parameters === "string" ? JSON.parse(parameters) : null;
}

/** The interpreter's parameters where both lists are present, each entry naming a recipe with an
 * RFC 8785 form and each expectation a kind, else `null`. */
export function readDeclarativeParameters(
  rule: string | undefined,
  conditions: Conditions,
): DeclarativeParameters | null {
  let parsed: unknown;
  try {
    parsed = parsedCondition(rule, conditions);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) {
    return null;
  }
  const { recipes, expectations } = parsed;
  const readable =
    Array.isArray(recipes) &&
    recipes.every(
      (entry) => isPlainObject(entry) && isPlainObject(entry.recipe) && recipeIdOf(entry.recipe) !== null,
    ) &&
    Array.isArray(expectations) &&
    expectations.every((entry) => isPlainObject(entry) && typeof entry.kind === "string" && entry.kind.length > 0);
  return readable ? ({ recipes, expectations } as DeclarativeParameters) : null;
}

/** The interpreter's parameters as it reads them, or `null` where no condition names it. */
export function declarativeParametersOf(
  rule: string,
  claim: RecordId,
  conditions: Conditions,
): DeclarativeParameters | null {
  if (!Object.hasOwn(conditions, rule)) {
    return null;
  }
  const parameters = readDeclarativeParameters(rule, conditions);
  if (parameters === null) {
    throw new OperationError({
      reason: "invalid-input",
      about: [claim],
      detail: `refusing ${claim}: its ${rule} condition does not read as the interpreter's parameters`,
    });
  }
  return parameters;
}

/** Which exits answer each recipe an exit-code expectation names, by the recipe's id: the expected
 * one and those that decide no, which default to 1 under 0 and to every clean exit otherwise. */
export function answeringExitsOf(
  parameters: DeclarativeParameters | null,
): ReadonlyMap<RecordId, (exitCode: number) => boolean> {
  const byName = new Map((parameters?.recipes ?? []).map(({ name, recipe }) => [name, recipe] as const));
  const answers = new Map<RecordId, (exitCode: number) => boolean>();
  for (const expectation of parameters?.expectations ?? []) {
    const recipe = byName.get(expectation.recipe);
    const id = recipe === undefined ? null : recipeIdOf(recipe);
    if (expectation.kind !== "exitCodeIs" || typeof expectation.value !== "number" || id === null) {
      continue;
    }
    const value = expectation.value;
    const failsWith = (expectation as { readonly failsWith?: unknown }).failsWith;
    const decidesNo = Array.isArray(failsWith)
      ? (exitCode: number) => failsWith.includes(exitCode)
      : value === 0
        ? (exitCode: number) => exitCode === 1
        : (exitCode: number) => exitCode <= ANSWERING_EXIT_CEILING;
    answers.set(id, (exitCode) => exitCode === value || decidesNo(exitCode));
  }
  return answers;
}

/** The installed rules a claim's conditions name as keys, as of the records `landed` holds where
 * given; naming one makes the claim a check. */
export function rulesNamedBy(
  index: IndexDb,
  conditions: Readonly<Record<string, unknown>>,
  landed?: (id: RecordId) => boolean,
): IndexedContribution[] {
  return contributionKeysOf(conditions)
    .map((key) => index.contributionById(key, landed))
    .filter((found): found is IndexedContribution => found !== undefined && found.entry.kind === "rule");
}

/** Each evaluation of the claim `id`, as it read its slot, by a rule its conditions name. */
function evaluationsOf(
  index: IndexDb,
  id: RecordId,
  { slot, conditions }: Pick<ClaimRecord, "slot" | "conditions">,
  landed: (id: RecordId) => boolean,
): { readonly id: RecordId; readonly run: RunRecord }[] {
  const evaluatedId = hexOfRecordId(id);
  return index
    .readersOf(slotReadKey(slot))
    .filter(({ reader, consumed }) => consumed.sha256 === evaluatedId && landed(reader))
    .flatMap(({ reader }) => {
      const run = index.recordById(reader)?.record;
      if (run?.kind !== "run" || run.runKind !== "evaluation") {
        return [];
      }
      const [command, rule, evaluated] = run.recipe.command;
      const ofThisClaim =
        command === EVALUATE_COMMAND && evaluated === slot && rule !== undefined && Object.hasOwn(conditions, rule);
      return ofThisClaim ? [{ id: reader, run }] : [];
    });
}

/** Each recipe an evaluation of the claim `id` has read, with every evaluation that read it. */
function evaluationsReading(
  index: IndexDb,
  id: RecordId,
  claim: Pick<ClaimRecord, "slot" | "conditions">,
  landed: (id: RecordId) => boolean,
): Map<RecordId, RecordId[]> {
  const recipes = new Map<RecordId, RecordId[]>();
  for (const { id: reader, run } of evaluationsOf(index, id, claim, landed)) {
    for (const read of run.observation.reads) {
      const recipe = recipeOfReadKey(read.key);
      if (recipe !== undefined) {
        recipes.set(recipe, [...(recipes.get(recipe) ?? []), reader]);
      }
    }
  }
  return recipes;
}

/** A recipe's id, or `null` where it has no RFC 8785 form, as `1e999` or a lone surrogate. */
function recipeIdOf(recipe: unknown): RecordId | null {
  try {
    return recordId(recipe);
  } catch {
    return null;
  }
}

/** Each recipe an entry of the interpreter's condition names, and whether every entry named one;
 * a condition that does not parse names none. */
function declaredRecipes(
  rule: string | undefined,
  conditions: Conditions,
): { readonly ids: RecordId[]; readonly whole: boolean } {
  // Read apart from `readDeclarativeParameters` so a cleared fold's withheld set does not move.
  let recipes: unknown;
  try {
    recipes = (parsedCondition(rule, conditions) as { readonly recipes?: unknown } | null)?.recipes ?? [];
  } catch {
    return { ids: [], whole: false };
  }
  const entries: unknown[] = Array.isArray(recipes) ? recipes : [];
  const ids = entries.flatMap((entry) => {
    const id = typeof entry === "object" && entry !== null && "recipe" in entry ? recipeIdOf(entry.recipe) : null;
    return id === null ? [] : [id];
  });
  return { ids, whole: Array.isArray(recipes) && ids.length === entries.length };
}

/** The recipe of each run a claim cites as evidence, landed by the position judged at. */
function citedRecipes(
  index: IndexDb,
  { evidence }: Pick<ClaimRecord, "evidence">,
  landed: (id: RecordId) => boolean,
): RecordId[] {
  return evidence.flatMap(({ run }) => {
    const record = landed(run) ? index.recordById(run)?.record : undefined;
    return record?.kind === "run" ? [recordId(record.recipe)] : [];
  });
}

/** Whether the interpreter's condition names, in a form it reads, every recipe its rule runs. */
function namesEveryRecipe(declared: { readonly ids: readonly RecordId[]; readonly whole: boolean }): boolean {
  return declared.whole && declared.ids.length > 0;
}

/** The runs a check claim rests on and never cites: every receipt of each recipe its rule runs,
 * the interpreter's from its conditions and a module rule's from what its `evaluated` runs read. */
export function checkReceiptsOf(
  index: IndexDb,
  rule: string | undefined,
  id: RecordId,
  claim: Pick<ClaimRecord, "slot" | "conditions" | "evidence">,
  landed: (id: RecordId) => boolean = () => true,
  evaluated: (id: RecordId) => boolean = landed,
): IndexedReceipt[] {
  const declared = declaredRecipes(rule, claim.conditions);
  // A condition that does not read is held to its cited runs' recipes as well, failing closed.
  const cited = declared.whole ? [] : citedRecipes(index, claim, landed);
  const recipes = namesEveryRecipe(declared)
    ? declared.ids
    : [...new Set([...declared.ids, ...cited, ...evaluationsReading(index, id, claim, evaluated).keys()])];
  return recipes.flatMap((recipe) => index.receiptsByRecipe(recipe)).filter((receipt) => landed(receipt.recordId));
}

/** A check claim's own receipts: each of a recipe its conditions name, and of a module rule's one
 * it cites or an evaluation of it consumed, since one on no working tree serves any claim alike. */
export function ownReceiptsOf(
  index: IndexDb,
  rule: string | undefined,
  id: RecordId,
  claim: Pick<ClaimRecord, "slot" | "conditions" | "evidence">,
): IndexedReceipt[] {
  const declared = new Set(declaredRecipes(rule, claim.conditions).ids);
  const consumed = evaluationsOf(index, id, claim, () => true).flatMap(({ run }) =>
    run.observation.reads.flatMap(({ key, consumed: { sha256 } }) =>
      recipeOfReadKey(key) === undefined || sha256 === undefined ? [] : [`sha256:${sha256}`],
    ),
  );
  const own = new Set<string>([...claim.evidence.map(({ run }) => run), ...consumed]);
  return checkReceiptsOf(index, rule, id, claim).filter(
    ({ recipeId, recordId }) => declared.has(recipeId) || own.has(recordId),
  );
}
