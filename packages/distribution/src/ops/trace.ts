import {
  admitPlan,
  inputSubjectsOf,
  MINTED_ARRAY_SCHEMA,
  type OperationDescriptor,
  OperationError,
  openWorkspace,
  perform,
  planPrincipal,
  readsOutside,
  realisePlan,
  repositoryOf,
  type Workspace,
  type WriteResult,
} from "@musai/api-core";
import type { OperationPlan } from "@musai/modules";
import {
  type ClaimRecord,
  canonicalBytes,
  type ReadingRecord,
  type RecordId,
  type RunRecipe,
  versionString,
} from "@musai/records";
import { crossedSymlinks, namesTree, performRecipe, TRACER, tracedReading, traceSubject } from "@musai/run";
import { type GitContext, gitLsTree } from "@musai/store";
import { labelledClaim } from "../claim.js";
import { CHECK_CLAIM_TYPE, checkProgramsOf, shortIdOf } from "../claim-ref.js";
import { DECLARATIVE_RULE, MUSAI_CORE } from "../core.js";
import { symlinksOf } from "../observed.js";
import { checkoutGit } from "./check.js";

export interface ClaimTraceInput {
  readonly claims: readonly string[];
}

export interface TracedClaim {
  readonly claim: RecordId;
  readonly short: string;
  readonly reading: RecordId;
  /** Each file of the tree the claim's recipes found and directory they listed, sorted. */
  readonly read: readonly string[];
  /** What it read that none of the inputs it declares covers. */
  readonly outside: readonly string[];
}

export interface ClaimTraceOutput extends WriteResult {
  readonly traced: readonly TracedClaim[];
}

function refused(detail: string, about: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [about], detail });
}

/** Each recipe the claim's latest receipts ran, once. */
function recipesOf(labelled: Awaited<ReturnType<typeof labelledClaim>>): RunRecipe[] {
  const recipes = new Map<string, RunRecipe>();
  for (const run of labelled.concluded?.runs ?? []) {
    const { recipe } = labelled.runs.get(run)!;
    recipes.set(new TextDecoder().decode(canonicalBytes(recipe)), recipe);
  }
  return [...recipes.values()];
}

/** Each file the tree holds, and each directory holding one spelled as a trace spells a listing. */
function measuredPaths(files: readonly string[]): ReadonlySet<string> {
  const measured = new Set<string>(["./", ...files]);
  for (const file of files) {
    for (let slash = file.indexOf("/"); slash !== -1; slash = file.indexOf("/", slash + 1)) {
      measured.add(file.slice(0, slash + 1));
    }
  }
  return measured;
}

interface Traced {
  readonly claim: RecordId;
  readonly short: string;
  readonly reading: ReadingRecord;
  readonly read: readonly string[];
  readonly outside: readonly string[];
}

/** Performs each recipe under strace once and keeps what it found that git measures as the tree,
 * so a file or a directory the tree leaves out, ignored or outside it, is never evidence. */
async function traced(opened: Workspace, git: GitContext, named: string, runTimeoutMs?: number): Promise<Traced> {
  const labelled = await labelledClaim(opened, named, "recorded");
  const short = shortIdOf(labelled.indexed.slot);
  const recipes = recipesOf(labelled);
  if (recipes.length === 0) {
    throw refused(
      `refusing to trace ${short}: no receipt concludes its check here, so there is no recipe to watch; check it first`,
      named,
    );
  }
  const record = labelled.indexed.record as ClaimRecord;
  const requirementRegistry =
    record.type === CHECK_CLAIM_TYPE && labelled.concluded!.rule.entry.id === DECLARATIVE_RULE
      ? opened.checkRequirements(checkProgramsOf(record.conditions))
      : opened.requirements();
  const trees = new Set<string>();
  const read = new Set<string>();
  for (const recipe of recipes) {
    const { observation, traced: paths } = await performRecipe(recipe, {
      trace: "isolated",
      localDir: opened.localDir,
      treeRoot: (await opened.repository())?.top,
      layerDeclarations: opened.layerDeclarations,
      requirementRegistry,
      now: opened.now,
      timeoutMs: runTimeoutMs,
    });
    const tree = observation.resolved[recipe.substrates.findIndex(namesTree)]!.digest!.gitTree!;
    const listed = await gitLsTree(git, tree);
    const measured = measuredPaths(listed.map(({ path }) => path));
    const links = await symlinksOf(git, listed);
    trees.add(tree);
    for (const path of paths!.found) {
      if (measured.has(path)) {
        read.add(path);
      }
    }
    for (const path of paths!.named.flatMap((named) => crossedSymlinks(named, links))) {
      read.add(path);
    }
  }
  const [tree, ...others] = trees;
  if (others.length > 0) {
    throw refused(`refusing to trace ${short}: the tree moved between its recipes' runs; trace it again`, named);
  }
  const value = { tree: tree!, read: [...read] };
  const reading = tracedReading(traceSubject(labelled.indexed.id, MUSAI_CORE.module), value);
  const declared = recipes.flatMap((recipe) => inputSubjectsOf(recipe.substrates));
  const sorted = reading.value as { read: string[] };
  return {
    claim: labelled.indexed.id,
    short,
    reading,
    read: sorted.read,
    outside: readsOutside(declared, sorted.read),
  };
}

function renderClaimTraceText(output: ClaimTraceOutput): string {
  return output.traced
    .flatMap(({ short, read, outside }) => [
      `${short} read ${read.length === 0 ? "nothing in the tree" : read.join(", ")}`,
      ...(outside.length === 0 ? [] : [`  outside its declared inputs: ${outside.join(", ")}`]),
    ])
    .join("\n");
}

const DECLARATION = {
  id: "claim.trace",
  version: versionString("1"),
  effect: "performs",
  authority: null,
} as const;

/** `claim.trace@1`: performs each named claim's recipes once under strace and mints a traced
 * reading of the files of the tree they read; the run mints no receipt, so it is never evidence. */
export const claimTrace: OperationDescriptor<ClaimTraceInput, ClaimTraceOutput> = {
  ...DECLARATION,
  input: {
    type: "object",
    additionalProperties: false,
    required: ["claims"],
    properties: {
      claims: { type: "array", minItems: 1, items: { type: "string", minLength: 1 } },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["minted", "traced"],
    properties: {
      minted: MINTED_ARRAY_SCHEMA,
      traced: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["claim", "short", "reading", "read", "outside"],
          properties: {
            claim: { type: "string" },
            short: { type: "string" },
            reading: { type: "string" },
            read: { type: "array", items: { type: "string" } },
            outside: { type: "array", items: { type: "string" } },
          },
        },
      },
    },
  },
  plans: false,
  reasons: [
    "invalid-input",
    "no-such-record",
    "workspace-incomplete",
    "head-moved",
    "undeclared-binary",
    "tool-unavailable",
    "declaration-conflict",
  ],
  documentation: `Performs each named claim's recipes once under ${TRACER} and mints a traced reading of what they read in the tree.`,
  cli: {
    verb: "trace",
    positional: [],
    rest: "claims",
    flags: [],
    describe: "learn what claims read in the tree by running them once under strace; the run is never evidence",
  },
  renderText: renderClaimTraceText,
  exitCode: () => 0,
  async handler(input, context) {
    const opened = await openWorkspace(context);
    const { top } = await repositoryOf(opened, "refusing to trace");
    const git = await checkoutGit(opened, top);
    const learned: Traced[] = [];
    for (const named of new Set(input.claims)) {
      learned.push(await traced(opened, git, named, context.runTimeoutMs));
    }
    const plan: OperationPlan = {
      put: learned.map(({ reading }) => ({ kind: "reading", value: reading })),
      attest: learned.map((_, index) => ({ subject: { put: index }, purpose: "made" })),
      needs: [],
    };
    const principal = await planPrincipal(plan, DECLARATION, opened, context, undefined);
    admitPlan(plan, { ...DECLARATION, contributed: false }, opened, principal);
    const realised = await realisePlan(plan, opened, context, `${DECLARATION.id}@${DECLARATION.version}`, principal);
    const applied = await perform(realised, [], opened);
    return {
      minted: applied.minted,
      traced: learned.map(({ claim, short, read, outside }, index) => ({
        claim,
        short,
        reading: applied.minted.filter(({ kind }) => kind === "reading")[index]!.id,
        read,
        outside,
      })),
    };
  },
};
