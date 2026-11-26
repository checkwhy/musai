import { isDeepStrictEqual } from "node:util";
import {
  type OperationDescriptor,
  OperationError,
  openWorkspace,
  readDeclarativeParameters,
  repositoryOf,
  type Workspace,
} from "@musai/api-core";
import {
  type ClaimTemplate,
  claimForItem,
  claimTemplateFor,
  ITEM_CONDITION,
  type ItemClaim,
  inputsForItem,
  queryFor,
  readClaimTemplates,
  readQueryDeclarations,
  VANISHED_CONDITION,
} from "@musai/modules";
import {
  type ClaimRecord,
  type Clock,
  CURRENT_SCHEMA_VERSIONS,
  canonicalBytes,
  contributionKeysOf,
  type RecordId,
  type RunRecipe,
  type RunRecord,
  repositoryNamedBy,
  slotFor,
  standingIn,
  TREE_SUBSTRATE_URI,
  versionString,
} from "@musai/records";
import { CALLER_TREE_NAME, inputSubject, namesTree, performRecipe, probeSubstrate, RUNNER_PERFORMER } from "@musai/run";
import { admittedClaimType } from "../claim-admission.js";
import { DECLARATIVE_RULE, MUSAI_CORE } from "../core.js";
import { refuseRetiringAnothers } from "../retiring.js";
import { COVERAGE_OUTPUT_SCHEMA, type Coverage, coverageNow, renderCoverageText, templateClaims } from "./coverage.js";

export interface TemplateApplyInput {
  readonly template: string;
}

interface AppliedItem {
  readonly item: string;
  readonly claim: RecordId;
  readonly slot: string;
}

export interface TemplateApplyOutput {
  /** The run that listed the tree, where the template expands over a glob. */
  readonly expansion: RecordId | null;
  readonly minted: readonly AppliedItem[];
  readonly vanished: readonly AppliedItem[];
  readonly unchanged: number;
  readonly coverage: Coverage;
}

/** Prints the paths the glob matches under the run's tree, `/`-separated, in code-unit order. */
const EXPAND_SCRIPT = [
  'const { globSync } = require("node:fs");',
  'const { sep } = require("node:path");',
  "const paths = globSync(process.argv[1]).map((path) => path.split(sep).join('/')).sort();",
  "process.stdout.write(JSON.stringify(paths));",
].join(" ");

function refused(detail: string, about: readonly string[]): OperationError {
  return new OperationError({ reason: "invalid-input", about, detail });
}

function expansionRecipe(glob: string): RunRecipe {
  return {
    command: ["node", "-e", EXPAND_SCRIPT, glob],
    workingDirectory: ".",
    environment: {},
    declared: [],
    substrates: [{ name: CALLER_TREE_NAME, uri: TREE_SUBSTRATE_URI }],
    isolation: "hygiene",
  };
}

function listedPaths(output: unknown): readonly string[] | undefined {
  if (typeof output !== "string") {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(output);
    return Array.isArray(parsed) && parsed.every((path) => typeof path === "string") ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Lists the tree by a run the runner performs, so the item set is a receipt a stranger re-runs. */
async function globbed(
  opened: Workspace,
  template: ClaimTemplate,
  glob: string,
  now: Clock,
): Promise<{ readonly items: readonly string[]; readonly expansion: RecordId }> {
  const { recipe, observation } = await performRecipe(expansionRecipe(glob), {
    localDir: opened.localDir,
    treeRoot: (await opened.repository())?.top,
    now,
    requirementRegistry: opened.requirements(),
  });
  const items = observation.exitCode === 0 ? listedPaths(observation.output) : undefined;
  if (items === undefined) {
    throw refused(
      `refusing to apply ${template.id}: listing the tree by ${glob} exited ${observation.exitCode} without a list of paths`,
      [template.id, glob],
    );
  }
  const run: RunRecord = {
    kind: "run",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "run",
    performer: RUNNER_PERFORMER,
    determinism: "nondeterministic",
    recipe,
    observation,
    supersedes: [],
  };
  const [expansion] = await opened.put([{ kind: "run", value: run }]);
  return { items, expansion: expansion! };
}

/** A query's rows name their items in a string column `item`. */
function queried(opened: Workspace, template: ClaimTemplate, query: string): readonly string[] {
  const rows = opened.index.runQuery(queryFor(query, readQueryDeclarations(opened.index)), {});
  const items = rows.map((row) => (row as Record<string, unknown>)["item"]);
  if (!items.every((item): item is string => typeof item === "string" && item.length > 0)) {
    throw refused(
      `refusing to apply ${template.id}: the query ${query} answers a row without a non-empty string column item`,
      [template.id, query],
    );
  }
  return [...new Set(items)].sort();
}

/** Names each of the item's inputs on every run the declarative rule asks for, as `check --input`
 * does, so the run cites a reading of each; a module's own rule names them on what it requests. */
function withInputs(template: ClaimTemplate, item: string, claim: ItemClaim): ItemClaim {
  const inputs = inputsForItem(template, item);
  if (inputs.length === 0) {
    return claim;
  }
  for (const spec of inputs) {
    try {
      inputSubject(spec, MUSAI_CORE.module);
    } catch (error) {
      throw refused(`refusing to apply ${template.id}: ${(error as Error).message}`, [template.id, spec]);
    }
  }
  const parameters = readDeclarativeParameters(DECLARATIVE_RULE, claim.conditions);
  if (parameters === null) {
    throw refused(
      `refusing to apply ${template.id}: it declares inputs, and its claim names no ${DECLARATIVE_RULE} runs to read them on; a module's own rule names its inputs on the runs it requests`,
      [template.id],
    );
  }
  const recipes = parameters.recipes.map((entry) => {
    const tree = entry.recipe.substrates.find(namesTree);
    if (tree?.name === undefined) {
      throw refused(
        `refusing to apply ${template.id}: a run its claim asks for stands on no working tree to read its inputs in`,
        [template.id],
      );
    }
    const substrates = [
      ...entry.recipe.substrates,
      ...inputs.map((spec) => probeSubstrate(spec, tree.name!, MUSAI_CORE.module)),
    ];
    return { ...entry, recipe: { ...entry.recipe, substrates } };
  });
  const declared = new TextDecoder().decode(canonicalBytes({ ...parameters, recipes }));
  return { ...claim, conditions: { ...claim.conditions, [DECLARATIVE_RULE]: declared } };
}

/** The claim standing in the repository the expansion ran in, so it is measured nowhere else and
 * the same template applied in another repository is another claim. */
function withRepository(claim: ItemClaim, repository: string): ItemClaim {
  return { ...claim, conditions: standingIn(claim.conditions, repository) };
}

/** What a template drafts of a claim, so a change to any of it mints a successor. */
function drafting({ type, about, conditions, canonical, rendering }: ClaimRecord): unknown {
  return { type, about, conditions, canonical, rendering };
}

/** The successor retiring a claim whose item left the set; nothing judges it. */
function retiredClaim(claim: ClaimRecord, superseded: RecordId, witness: RecordId): ClaimRecord {
  const judges = new Set(contributionKeysOf(claim.conditions));
  const conditions = Object.fromEntries(Object.entries(claim.conditions).filter(([key]) => !judges.has(key)));
  return {
    ...claim,
    supersedes: [superseded],
    conditions: { ...conditions, [VANISHED_CONDITION]: witness },
    evidence: [],
  };
}

/** `template.apply@1`: mints one claim per item a template expands over and retires those whose
 * item left the set, checking none. */
export const templateApply: OperationDescriptor<TemplateApplyInput, TemplateApplyOutput> = {
  id: "template.apply",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["template"],
    properties: { template: { type: "string", minLength: 1 } },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["expansion", "minted", "vanished", "unchanged", "coverage"],
    properties: {
      expansion: { type: ["string", "null"] },
      minted: { type: "array" },
      vanished: { type: "array" },
      unchanged: { type: "integer" },
      coverage: COVERAGE_OUTPUT_SCHEMA,
    },
  },
  effect: "performs",
  authority: null,
  plans: false,
  reasons: ["invalid-input", "no-such-record", "not-authorised", "declaration-conflict", "tool-unavailable"],
  documentation:
    "Mints one claim per item an installed claim template expands over and retires those whose item is gone.",
  cli: {
    group: "template",
    verb: "apply",
    positional: ["template"],
    flags: [],
    describe: "mint a claim for every item a template expands over, retiring those whose item is gone",
  },
  renderText: (output) =>
    [
      `minted ${output.minted.length} · vanished ${output.vanished.length} · unchanged ${output.unchanged}`,
      renderCoverageText(output.coverage),
    ].join("\n"),
  exitCode: () => 0,
  async handler(input, context) {
    const opened = await openWorkspace(context);
    const template = claimTemplateFor(input.template, readClaimTemplates(opened.index));
    const { subject: repository } = await repositoryOf(opened, `refusing to apply ${template.id}`);

    const { over } = template;
    const expanded =
      "glob" in over
        ? await globbed(opened, template, over.glob, context.now)
        : { items: "query" in over ? queried(opened, template, over.query) : [...over.list], expansion: null };
    const witness = expanded.expansion ?? template.moduleRecord;

    const drafted: { readonly item: string; readonly record: ClaimRecord }[] = [];
    const itemAtSlot = new Map<string, string>();
    for (const item of expanded.items) {
      const claim = withRepository(withInputs(template, item, claimForItem(template, item)), repository);
      const declaration = admittedClaimType(claim, template.id, opened.claimTypes);
      const slot = slotFor(declaration, claim.conditions);
      const twin = itemAtSlot.get(slot);
      if (twin !== undefined) {
        throw refused(
          `refusing to apply ${template.id}: the items ${twin} and ${item} draft claims at one slot, since ${claim.type} is identified by ${declaration.identityDimensions.join(", ")} and neither names the item`,
          [template.id, twin, item],
        );
      }
      itemAtSlot.set(slot, item);
      drafted.push({
        item,
        record: {
          kind: "claim",
          supersedes: opened.index.contributorsAtSlot(slot).map(({ id }) => id),
          schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
          type: claim.type,
          about: [...claim.about],
          slot,
          conditions: claim.conditions,
          canonical: claim.canonical,
          rendering: claim.rendering,
          evidence: [],
          exclusiveGroup: null,
        },
      });
    }

    const live = templateClaims(opened, template).filter(
      ({ record }) => repositoryNamedBy(record.conditions) === repository,
    );
    const fresh = drafted.filter(
      ({ record }) =>
        !live.some(
          ({ slot, record: held }) => slot === record.slot && isDeepStrictEqual(drafting(held), drafting(record)),
        ),
    );
    const gone = live.filter(({ slot }) => !itemAtSlot.has(slot));
    const retired = gone.map(({ id, record }) => ({
      item: record.conditions[ITEM_CONDITION] as string,
      record: retiredClaim(record, id, witness),
    }));
    const written = [...fresh, ...retired];
    await refuseRetiringAnothers(
      opened,
      written.flatMap(({ record }) => record.supersedes),
      context.principalName,
    );
    const ids =
      written.length === 0 ? [] : await opened.put(written.map(({ record }) => ({ kind: "claim", value: record })));
    const applied = written.map(({ item, record }, at) => ({ item, claim: ids[at]!, slot: record.slot }));

    return {
      expansion: expanded.expansion,
      minted: applied.slice(0, fresh.length),
      vanished: applied.slice(fresh.length),
      unchanged: drafted.length - fresh.length,
      coverage: await coverageNow(opened, template, "recorded"),
    };
  },
};

export interface TemplateCheckInput {
  readonly template: string;
}

/** `template.check@1`: checks every claim of a template as `status` does, rerunning only those
 * whose receipts no longer hold. */
export const templateCheck: OperationDescriptor<TemplateCheckInput, Coverage> = {
  id: "template.check",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["template"],
    properties: { template: { type: "string", minLength: 1 } },
  },
  output: COVERAGE_OUTPUT_SCHEMA,
  effect: "performs",
  authority: null,
  plans: false,
  reasons: ["invalid-input", "no-such-record", "tool-unavailable", "over-budget"],
  documentation: "Checks every claim an installed claim template minted, as status checks one.",
  cli: {
    group: "template",
    verb: "check",
    positional: ["template"],
    flags: [],
    describe: "check every claim a template minted, rerunning those whose receipts no longer hold",
  },
  renderText: renderCoverageText,
  exitCode: () => 0,
  async handler(input, context) {
    const opened = await openWorkspace(context);
    const template = claimTemplateFor(input.template, readClaimTemplates(opened.index));
    return coverageNow(opened, template, "perform", context.runTimeoutMs);
  },
};
