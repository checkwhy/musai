import { dirname } from "node:path";
import type { IndexDb, IndexedReceipt } from "@musai/fold";
import type {
  HostFactory,
  InvocationLimits,
  Invoker,
  RuleInput,
  RuleInvocation,
  RuleOutput,
  RuleRecord,
  RuleRefusal,
} from "@musai/modules";
import {
  ENVELOPE_PROTOCOL,
  type EnvelopeError,
  type EnvelopeRequest,
  type EventPayload,
  inProcessHost,
  invokeThroughHost,
  type Need,
  needId,
  pointFor,
  type ReadLog,
  recordRead,
} from "@musai/modules";
import type {
  DigestSet,
  FetchRecipe,
  PerformedRunRecord,
  ReadEntry,
  Reason,
  RecordId,
  ResourceDescriptor,
  RunRecipe,
  RunRecord,
  SlotRegistry,
} from "@musai/records";
import {
  type Clock,
  CURRENT_SCHEMA_VERSIONS,
  DEFAULT_RUN_DEADLINE_SECONDS,
  instantOf,
  isKernelError,
  KernelError,
  performedRun,
  RecordRefusedError,
  recipeStandingIn,
  repositoryNamedBy,
  resolveCoreSlot,
  type SlotLayers,
  textOf,
} from "@musai/records";
import type { FetchStore } from "@musai/run";
import {
  authorisedProgram,
  BinaryNotFoundError,
  BindingError,
  bindDeclaredNames,
  type CheckoutBindings,
  checkoutBindingsFor,
  commandLine,
  commitTree,
  insideCheckout,
  type LayerDeclaration,
  movedSecretReads,
  namesCommit,
  namesProbe,
  namesRoot,
  namesTree,
  performRecipe,
  type RequirementRegistry,
  type ResolutionTable,
  type ResolvedBinary,
  RUNNER_PERFORMER,
  RunRefusedError,
  readBindings,
  readingsOfResolved,
  readsCheckoutOnly,
  resolveBinaries,
  resolveReference,
  resolveSubstrates,
  secretReadId,
} from "@musai/run";
import { mintedRuns, RecordNotFoundError, type RecordWriter, readKeyFile } from "@musai/store";
import { citedReadingMoves } from "./freshness.js";
import { dropsTree } from "./narrowing.js";
import { currentRecord, handedReads } from "./read-set.js";

/** Unbounded for a caller with no slot registry to consult. */
export function ageLimitMsFromSlot(registry: SlotRegistry | undefined, layers: SlotLayers | undefined): number {
  if (registry === undefined) {
    return Number.POSITIVE_INFINITY;
  }
  return resolveCoreSlot("resolutionAge", registry, layers ?? {}).value as number;
}

function concurrencyFromSlot(registry: SlotRegistry | undefined, layers: SlotLayers | undefined): number | undefined {
  if (registry === undefined) {
    return undefined;
  }
  return resolveCoreSlot("needConcurrency", registry, layers ?? {}).value as number;
}

export type RuleRequest = Extract<RuleOutput, { kind: "request" }>;
export type RuleVerdict = Extract<RuleOutput, { kind: "verdict" }>;

/** One evaluation's memory of a need; an answered invoke is cached too, since a contribution is a
 * pure function of its input. */
export type NeedOutcome =
  | { readonly kind: "satisfied"; readonly recordId: RecordId }
  | { readonly kind: "answered"; readonly output: unknown; readonly moduleRecord: RecordId }
  | { readonly kind: "refused"; readonly error: EnvelopeError; readonly reason: Reason };

/** A need this kernel or evaluation cannot perform, folded forward under its own closed code. */
export class UnsupportedNeedError extends KernelError {
  constructor(message: string) {
    super({ reason: "unsupported-format", detail: message });
    this.name = "UnsupportedNeedError";
  }
}

/** An invoke the workspace cannot answer: a malformed request, not a missing kind of need. */
export class InvokeRefusedError extends KernelError {
  constructor(message: string) {
    super({ reason: "invalid-input", detail: message });
    this.name = "InvokeRefusedError";
  }
}

/** A run its caller's deadline ended, which ends the call and records no receipt of it. */
class RunTimedOutError extends KernelError {
  constructor(command: readonly string[], timeoutMs: number) {
    super({
      reason: "over-budget",
      about: [command[0]!],
      detail: `the run of ${commandLine(command)} outlived its ${timeoutMs} ms deadline and was ended, with no receipt recorded`,
    });
    this.name = "RunTimedOutError";
  }
}

function refusalFrom(need: Need, error: unknown): EnvelopeError {
  return {
    code: error instanceof UnsupportedNeedError ? "unsupported-need" : "need-refused",
    data: { need },
    message: error instanceof Error ? error.message : String(error),
  };
}

/** A non-`KernelError` is a defect, reported as `invalid-output`, the one reason of class `bug`. */
function reasonFor(error: unknown): Reason {
  return isKernelError(error) ? error.reason : "invalid-output";
}

function digestSetsEqual(a: DigestSet | undefined, b: DigestSet | undefined): boolean {
  const aEntries = Object.entries(a ?? {}).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const bEntries = Object.entries(b ?? {}).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  if (aEntries.length !== bEntries.length) {
    return false;
  }
  return aEntries.every(([key, value], index) => bEntries[index]?.[0] === key && bEntries[index]?.[1] === value);
}

/** Puts each reading a performed run cites that `index` lacks, before the run itself: a receipt
 * cites its readings by id, so every path that performs one calls this. */
export async function putCitedReadings(
  store: Pick<RecordWriter, "put">,
  index: Pick<IndexDb, "recordById">,
  run: Pick<PerformedRunRecord, "recipe" | "observation">,
): Promise<void> {
  for (const { id, reading } of readingsOfResolved(run.recipe.substrates, run.observation.resolved)) {
    if (index.recordById(id) === undefined) {
      await store.put("reading", reading);
    }
  }
}

/** Replaces lookup-then-spawn, so a fixture suite drives the production loop unchanged. */
export type RunNeedHook = (recipe: RunRecipe, recipeId: RecordId) => Promise<RecordId>;

/** The fetch-shaped `RunNeedHook`, so a fixture suite proves a fetch rule off the network. */
export type FetchNeedHook = (recipe: FetchRecipe, recipeId: RecordId) => Promise<RecordId>;

interface PerformNeedContext {
  readonly index: IndexDb;
  readonly store: RecordWriter;
  /** Records earlier needs in this evaluation were satisfied by, folded or not. */
  readonly evaluationRecords: ReadonlySet<RecordId>;
  readonly ageLimitMs: number;
  readonly localDir?: string;
  /** Where a working tree a recipe names stands when `checkouts.json` binds it nowhere, the
   * caller's repository; absent, the one holding the workspace. */
  readonly treeRoot?: string;
  readonly layerDeclarations?: ReadonlyMap<string, LayerDeclaration>;
  readonly now: Clock;
  readonly performRun?: RunNeedHook;
  readonly performFetchNeed?: FetchNeedHook;
  readonly fetchStore?: FetchStore;
  readonly slotRegistry?: SlotRegistry;
  readonly requirementRegistry?: RequirementRegistry;
  readonly slotLayers?: SlotLayers;
  readonly resolutionTable?: ResolutionTable;
  readonly modulePath?: (moduleName: string) => string;
  readonly moduleHost: HostFactory;
  readonly invocationLimits?: InvocationLimits;
  readonly runTimeoutMs?: number;
  readonly adoptedInputs?: ReadonlySet<string>;
  /** Receipts the caller already performed, by the id of the recipe each ran, taken whatever
   * they answered, so the command is not run again. */
  readonly heldRuns?: ReadonlyMap<RecordId, RecordId>;
  /** Which exits answer each recipe, by its id, as the rule judging it reads them; a recipe absent
   * here is answered by 0 and 1 alone. A receipt that answered is reused. */
  readonly answeringExits?: ReadonlyMap<RecordId, (exitCode: number) => boolean>;
}

async function boundSecretsUnmoved(
  receipt: IndexedReceipt,
  recipe: RunRecipe,
  ctx: PerformNeedContext,
): Promise<boolean> {
  const bindings = performedRun(receipt.recordId, receipt.record).observation.bindings;
  const reads = new Set(
    bindings
      .filter((binding) => binding.secret && binding.keyId !== null && binding.keyedHash !== null)
      .map((binding) => secretReadId(binding.name, binding.keyId!, binding.keyedHash!)),
  );
  if (reads.size === 0 || ctx.localDir === undefined) {
    return true;
  }
  const bindingsSource = recipe.declared.length > 0 ? await readBindings(ctx.localDir) : {};
  const { resolved } = await bindDeclaredNames(recipe.declared, bindingsSource, ctx.layerDeclarations ?? new Map());
  const currentByName = new Map(resolved.map((entry) => [entry.name, entry.value]));
  const file = await readKeyFile(ctx.localDir);
  return movedSecretReads(file, reads, (name) => currentByName.get(name)).size === 0;
}

/** A working tree counts as pinned here because `receiptSatisfies` then measures it against the
 * digest the receipt recorded. */
async function receiptIsPinned(receipt: IndexedReceipt, recipe: RunRecipe, now: Measured): Promise<boolean> {
  // An input outside the tree is read again, so a reading that did not move pins it as a tree does.
  const everySubstratePinned =
    recipe.substrates.length > 0 &&
    recipe.substrates.every(
      (descriptor) =>
        (namesRoot(descriptor) && descriptor.name !== undefined) ||
        (namesProbe(descriptor) && !readsCheckoutOnly(descriptor)),
    );
  if (!everySubstratePinned || !insideCheckout(recipe.workingDirectory) || recipe.declared.length > 0) {
    return false;
  }
  // Programs the run was handed beyond its recipe's are testimony, not what a receipt pins.
  const named = new Set([recipe.command[0], ...(recipe.tooling ?? [])]);
  const recorded = performedRun(receipt.recordId, receipt.record).observation.binaries.filter((binary) =>
    named.has(binary.name),
  );
  try {
    const current = await now.binaries(recorded.map((binary) => binary.name));
    return current.every((binary, index) => binary.digest === recorded[index]!.digest);
  } catch (error) {
    if (error instanceof BinaryNotFoundError) {
      return false;
    }
    throw error;
  }
}

/** A named commit answers with the tree its bound repository holds, never a disk measurement, and
 * a working tree with its measurement; `null` when one cannot be answered. */
async function reuseDigests(
  recipe: RunRecipe,
  localDir: string | undefined,
  treeRoot: string | undefined,
): Promise<(DigestSet | undefined)[] | null> {
  let checkouts: CheckoutBindings;
  try {
    checkouts = await checkoutBindingsFor(recipe.substrates, localDir, treeRoot);
  } catch (error) {
    if (error instanceof BindingError) {
      return null;
    }
    throw error;
  }
  const digests: (DigestSet | undefined)[] = [];
  for (const descriptor of recipe.substrates) {
    if (!namesCommit(descriptor)) {
      let resolved: ResourceDescriptor | undefined;
      try {
        [resolved] = await resolveSubstrates(
          [descriptor],
          checkouts,
          localDir === undefined ? [] : [dirname(localDir)],
        );
      } catch (error) {
        if (error instanceof RunRefusedError) {
          return null;
        }
        throw error;
      }
      digests.push(resolved!.digest);
      continue;
    }
    const tree = await commitTree(checkouts, descriptor);
    if (tree === null) {
      return null;
    }
    digests.push({ gitCommit: descriptor.digest!.gitCommit!, gitTree: tree });
  }
  return digests;
}

/** What a recipe's substrates and programs answer now, each measured once however many receipts
 * are weighed against it. */
interface Measured {
  readonly digests: () => Promise<(DigestSet | undefined)[] | null>;
  readonly binaries: (names: readonly string[]) => Promise<readonly ResolvedBinary[]>;
}

function measuredOnce(recipe: RunRecipe, localDir: string | undefined, treeRoot: string | undefined): Measured {
  let digests: Promise<(DigestSet | undefined)[] | null> | undefined;
  const binaries = new Map<string, Promise<readonly ResolvedBinary[]>>();
  return {
    digests: () => (digests ??= reuseDigests(recipe, localDir, treeRoot)),
    binaries: (names) => {
      const key = names.join("\0");
      const resolved = binaries.get(key) ?? resolveBinaries(names);
      binaries.set(key, resolved);
      return resolved;
    },
  };
}

/** A commit that cannot be answered leaves the receipt unused, never refused: the spawn decides. */
async function receiptSatisfies(
  receipt: IndexedReceipt,
  recipe: RunRecipe,
  askedId: RecordId,
  ctx: PerformNeedContext,
  now: Measured,
): Promise<boolean> {
  if (!answered(performedRun(receipt.recordId, receipt.record).observation, ctx.answeringExits?.get(askedId))) {
    return false;
  }
  // An untimed receipt has no age, so only a pin lets it answer.
  const aged = receipt.startedAt === null || instantOf(ctx.now()) - instantOf(receipt.startedAt) > ctx.ageLimitMs;
  if (aged && !(await receiptIsPinned(receipt, recipe, now))) {
    return false;
  }
  const fresh = await now.digests();
  const stored = performedRun(receipt.recordId, receipt.record).observation.resolved;
  if (fresh === null || fresh.length !== stored.length) {
    return false;
  }
  const treeDropped = dropsTree(recipe.substrates, ctx.adoptedInputs);
  const agrees = (digest: DigestSet | undefined, index: number) =>
    (treeDropped && namesTree(recipe.substrates[index]!)) || digestSetsEqual(digest, stored[index]?.digest);
  if (!fresh.every(agrees)) {
    return false;
  }
  if (citedReadingMoves(ctx.index, performedRun(receipt.recordId, receipt.record), ctx.now()).length > 0) {
    return false;
  }
  return boundSecretsUnmoved(receipt, recipe, ctx);
}

/** A run its deadline or a signal ended, or whose exit its rule does not read as an answer, decided
 * nothing, so it is run again. */
function answered(
  observation: { readonly exitCode: number; readonly timedOut?: true },
  answers: ((exitCode: number) => boolean) | undefined,
): boolean {
  const answering = answers ?? ((exitCode: number) => exitCode === 0 || exitCode === 1);
  return observation.timedOut !== true && answering(observation.exitCode);
}

/** The latest receipt this machine minted that still answers wins, so a tree returned to an
 * earlier state reuses it; a fetched receipt is testimony, and its command runs again here. */
async function reusableReceipt(
  asked: RunRecipe,
  askedId: RecordId,
  ctx: PerformNeedContext,
): Promise<RecordId | undefined> {
  if (ctx.localDir === undefined) {
    return undefined;
  }
  const here = await mintedRuns(ctx.localDir);
  const now = measuredOnce(asked, ctx.localDir, ctx.treeRoot);
  for (const receipt of ctx.index.receiptsByRecipe(askedId)) {
    if (here.has(receipt.recordId) && (await receiptSatisfies(receipt, asked, askedId, ctx, now))) {
      return receipt.recordId;
    }
  }
  return undefined;
}

/** Binaries are authorised before a receipt is reused, since a pinned one has no age; an invoke
 * records nothing, so mutual invokes form no chain. */
async function performNeed(
  need: Need,
  id: RecordId,
  ctx: PerformNeedContext,
): Promise<Extract<NeedOutcome, { kind: "satisfied" | "answered" }>> {
  if (need.kind === "record") {
    if (ctx.evaluationRecords.has(need.id) || ctx.index.recordById(need.id) !== undefined) {
      return { kind: "satisfied", recordId: need.id };
    }
    const refusal = ctx.index.refusalFor(need.id);
    if (refusal !== undefined) {
      throw new RecordRefusedError(need.id, refusal.reason);
    }
    throw new RecordNotFoundError(need.id, ctx.store.scope);
  }
  if (need.kind === "fetch") {
    if (ctx.performFetchNeed !== undefined) {
      return { kind: "satisfied", recordId: await ctx.performFetchNeed(need.recipe, id) };
    }
    // Resolving a fetch's locator is its retrieval, so the resolution receipt is the citation.
    const declared: ResourceDescriptor = { uri: need.recipe.locator };
    const resolved = await resolveReference({ declared }, ctx.resolutionTable ?? new Map(), {
      index: ctx.index,
      store: ctx.store,
      fetch: need.recipe,
      ageLimitMs: ctx.ageLimitMs,
      localDir: ctx.localDir,
      layerDeclarations: ctx.layerDeclarations,
      fetchStore: ctx.fetchStore,
      now: ctx.now,
    });
    if (resolved.resolutionReceipt === null) {
      throw new UnsupportedNeedError(
        `refusing to satisfy a fetch need for ${need.recipe.locator}: its locator resolved with no resolution receipt to cite`,
      );
    }
    return { kind: "satisfied", recordId: resolved.resolutionReceipt };
  }
  if (need.kind === "invoke") {
    if (ctx.modulePath === undefined) {
      throw new UnsupportedNeedError(
        `refusing to invoke ${need.contribution}: this evaluation resolves no installed module to invoke a contribution through`,
      );
    }
    const contribution = ctx.index.contributionById(need.contribution);
    if (contribution === undefined) {
      throw new InvokeRefusedError(
        `refusing to invoke ${need.contribution}: the workspace holds no contribution of that id`,
      );
    }
    const point = pointFor(contribution.entry.kind, ctx.index);
    if (point === undefined) {
      throw new InvokeRefusedError(
        `refusing to invoke ${need.contribution}: the workspace holds no point named ${contribution.entry.kind}`,
      );
    }
    const request: EnvelopeRequest = {
      protocol: ENVELOPE_PROTOCOL,
      contribution: contribution.entry.kind,
      id: need.contribution,
      version: contribution.entry.version,
      input: need.input,
    };
    const response = await invokeThroughHost(
      ctx.moduleHost,
      ctx.modulePath(contribution.moduleName),
      request,
      { entry: contribution.entry, point },
      ctx.invocationLimits,
    );
    if (!response.ok) {
      throw new InvokeRefusedError(
        `refusing to invoke ${need.contribution}: it refused with ${response.error.code}: ${response.error.message}`,
      );
    }
    return { kind: "answered", output: response.output, moduleRecord: contribution.moduleRecord };
  }
  if (need.kind !== "run") {
    throw new UnsupportedNeedError(
      `a need of kind ${JSON.stringify((need as { kind: unknown }).kind)} is outside the four this kernel supports: run, fetch, record, invoke`,
    );
  }
  if (ctx.requirementRegistry !== undefined) {
    authorisedProgram(need.recipe, ctx.requirementRegistry);
  }
  const asked = need.recipe;
  const askedId = needId({ kind: "run", recipe: asked });
  if (ctx.performRun !== undefined) {
    return { kind: "satisfied", recordId: await ctx.performRun(asked, askedId) };
  }
  const reused = ctx.heldRuns?.get(askedId) ?? (await reusableReceipt(asked, askedId, ctx));
  if (reused !== undefined) {
    return { kind: "satisfied", recordId: reused };
  }
  const { recipe, observation, timedOut } = await performRecipe(asked, {
    now: ctx.now,
    localDir: ctx.localDir,
    treeRoot: ctx.treeRoot,
    layerDeclarations: ctx.layerDeclarations,
    slotRegistry: ctx.slotRegistry,
    slotLayers: ctx.slotLayers,
    requirementRegistry: ctx.requirementRegistry,
    timeoutMs: ctx.runTimeoutMs,
  });
  if (timedOut) {
    throw new RunTimedOutError(need.recipe.command, ctx.runTimeoutMs!);
  }
  const receiptValue: RunRecord = {
    kind: "run",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "run",
    performer: RUNNER_PERFORMER,
    determinism: "nondeterministic",
    recipe,
    observation,
    supersedes: [],
  };
  await putCitedReadings(ctx.store, ctx.index, receiptValue);
  return { kind: "satisfied", recordId: await ctx.store.put("run", receiptValue) };
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number | undefined,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  if (concurrency === undefined || concurrency >= items.length) {
    return Promise.all(items.map(fn));
  }
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) {
        return;
      }
      results[index] = await fn(items[index]!);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  return results;
}

export interface SatisfyNeedsOptions {
  /** Duplicates by id are performed once and every requester reads the same outcome. */
  readonly needs: readonly Need[];
  readonly index: IndexDb;
  readonly store: RecordWriter;
  /** Shared and mutated across every round, rule and subscription of one evaluation. */
  readonly evaluationOutcomes: Map<string, NeedOutcome>;
  /** How old an unpinned satisfying receipt may be before it is redone. */
  readonly ageLimitMs: number;
  /** Unbounded when omitted, since needs in one round are independent. */
  readonly concurrency?: number;
  readonly localDir?: string;
  /** Where a working tree a recipe names stands when `checkouts.json` binds it nowhere, the
   * caller's repository; absent, the one holding the workspace. */
  readonly treeRoot?: string;
  readonly layerDeclarations?: ReadonlyMap<string, LayerDeclaration>;
  readonly now: Clock;
  readonly performRun?: RunNeedHook;
  readonly performFetchNeed?: FetchNeedHook;
  /** Where a fetched body over the blob threshold is written. */
  readonly fetchStore?: FetchStore;
  /** A performed run resolves its cannot-hold policy from this registry's isolation-policy slot. */
  readonly slotRegistry?: SlotRegistry;
  /** A run naming a binary this does not cover is refused before it is spawned or reused. */
  readonly requirementRegistry?: RequirementRegistry;
  readonly slotLayers?: SlotLayers;
  /** Shared with every caller resolving a moving reference, so one locator is retrieved once. */
  readonly resolutionTable?: ResolutionTable;
  /** Unset, an invoke need is refused by name. */
  readonly modulePath?: (moduleName: string) => string;
  /** Unset, the first host this machine offers. */
  readonly moduleHost?: HostFactory;
  /** Absent, a host takes the invocation-limits slot's declared default. */
  readonly invocationLimits?: InvocationLimits;
  /** How long each run may take; one outliving it ends the call. Unset, a run is unbounded. */
  readonly runTimeoutMs?: number;
  /** The input subjects a person adopted as all the claim reads, so reuse leaves out the tree. */
  readonly adoptedInputs?: ReadonlySet<string>;
  /** Receipts the caller already performed, by the id of the recipe each ran, taken whatever
   * they answered, so the command is not run again. */
  readonly heldRuns?: ReadonlyMap<RecordId, RecordId>;
  /** Which exits answer each recipe, by its id, as the rule judging it reads them; a recipe absent
   * here is answered by 0 and 1 alone. A receipt that answered is reused. */
  readonly answeringExits?: ReadonlyMap<RecordId, (exitCode: number) => boolean>;
}

/** A record need reads the table as it was at the call's start, so no sibling's timing matters. */
export async function satisfyNeeds(options: SatisfyNeedsOptions): Promise<ReadonlyMap<string, NeedOutcome>> {
  const now = options.now;
  const evaluationRecords = new Set<RecordId>();
  for (const outcome of options.evaluationOutcomes.values()) {
    if (outcome.kind === "satisfied") {
      evaluationRecords.add(outcome.recordId);
    }
  }
  const ctx: PerformNeedContext = {
    index: options.index,
    store: options.store,
    evaluationRecords,
    ageLimitMs: options.ageLimitMs,
    localDir: options.localDir,
    treeRoot: options.treeRoot,
    layerDeclarations: options.layerDeclarations,
    now,
    performRun: options.performRun,
    performFetchNeed: options.performFetchNeed,
    fetchStore: options.fetchStore,
    slotRegistry: options.slotRegistry,
    requirementRegistry: options.requirementRegistry,
    slotLayers: options.slotLayers,
    resolutionTable: options.resolutionTable,
    modulePath: options.modulePath,
    moduleHost: options.moduleHost ?? inProcessHost,
    invocationLimits: options.invocationLimits,
    runTimeoutMs: options.runTimeoutMs,
    adoptedInputs: options.adoptedInputs,
    heldRuns: options.heldRuns,
    answeringExits: options.answeringExits,
  };

  const uniqueNeeds = new Map<string, Need>();
  for (const need of options.needs) {
    const id = needId(need);
    if (!uniqueNeeds.has(id)) {
      uniqueNeeds.set(id, need);
    }
  }

  const toPerform = [...uniqueNeeds.entries()].filter(([id]) => !options.evaluationOutcomes.has(id));

  // The first need in round order that was refused is the call's refusal, whatever settled first.
  const refused: { first?: { readonly order: number; readonly error: KernelError } } = {};
  const heldRefusal = () => refused.first;
  const ordered = toPerform.map(([id, need], order) => ({ id, need, order }));
  await mapWithConcurrency(ordered, options.concurrency, async ({ id, need, order }) => {
    if (heldRefusal() !== undefined) {
      return;
    }
    try {
      options.evaluationOutcomes.set(id, await performNeed(need, id as RecordId, ctx));
    } catch (error) {
      // A run the deadline ends refuses the call, never the rule.
      if (error instanceof RunTimedOutError) {
        if (heldRefusal() === undefined || order < heldRefusal()!.order) {
          refused.first = { order, error };
        }
        return;
      }
      options.evaluationOutcomes.set(id, {
        kind: "refused",
        error: refusalFrom(need, error),
        reason: reasonFor(error),
      });
    }
  });

  if (refused.first !== undefined) {
    throw refused.first.error;
  }

  const roundOutcomes = new Map<string, NeedOutcome>();
  for (const id of uniqueNeeds.keys()) {
    roundOutcomes.set(id, options.evaluationOutcomes.get(id)!);
  }
  return roundOutcomes;
}

/** An invoke's id appears in `needs`, never in `satisfied`: an invoke mints no record. */
export interface RestartRound {
  readonly needs: readonly RecordId[];
  readonly satisfied: readonly RecordId[];
}

export interface RestartLoopOptions {
  readonly invoker: Invoker;
  /** The first invocation's input, ordinarily carrying no evidence yet. */
  readonly input: RuleInput;
  readonly store: RecordWriter;
  readonly index: IndexDb;
  /** Unnamed, it comes from the resolution-age slot, or is unbounded with no `slotRegistry`. */
  readonly ageLimitMs?: number;
  /** Unnamed, it comes from the need-concurrency slot, or is unbounded with no `slotRegistry`. */
  readonly concurrency?: number;
  /** Shared across one evaluation's rules and subscriptions, so a shared need performs once. */
  readonly evaluationOutcomes?: Map<string, NeedOutcome>;
  readonly localDir?: string;
  /** Where a working tree a recipe names stands when `checkouts.json` binds it nowhere, the
   * caller's repository; absent, the one holding the workspace. */
  readonly treeRoot?: string;
  readonly layerDeclarations?: ReadonlyMap<string, LayerDeclaration>;
  readonly now: Clock;
  readonly performRun?: RunNeedHook;
  readonly performFetchNeed?: FetchNeedHook;
  /** Where a fetched body over the blob threshold is written. */
  readonly fetchStore?: FetchStore;
  /** Absent, every seam resolved from a slot takes that slot's declared default. */
  readonly slotRegistry?: SlotRegistry;
  /** A run naming a binary this does not cover is refused before it is spawned or reused. */
  readonly requirementRegistry?: RequirementRegistry;
  readonly slotLayers?: SlotLayers;
  readonly resolutionTable?: ResolutionTable;
  /** Unset, an invoke need is refused by name. */
  readonly modulePath?: (moduleName: string) => string;
  /** Unset, the first host this machine offers. */
  readonly moduleHost?: HostFactory;
  /** Bounds invoked contributions only; the driven rule is bounded by its own invoker. */
  readonly invocationLimits?: InvocationLimits;
  readonly runTimeoutMs?: number;
  /** The record at the slot the input names, so the read-set reads the claim itself. */
  readonly claim?: RecordId;
  readonly adoptedInputs?: ReadonlySet<string>;
  readonly heldRuns?: ReadonlyMap<RecordId, RecordId>;
  /** Which exits answer each recipe, by its id, as the rule judging it reads them; a recipe absent
   * here is answered by 0 and 1 alone. A receipt that answered is reused. */
  readonly answeringExits?: ReadonlyMap<RecordId, (exitCode: number) => boolean>;
}

export interface RestartLoopResult {
  readonly verdict: RuleVerdict;
  readonly invocations: number;
  /** Each id once, under the first run or fetch need that answered it, else under `record`. */
  readonly receipts: readonly { readonly id: RecordId; readonly need: Need["kind"] }[];
  /** Each run or fetch receipt the loop read to hand the rule as evidence. */
  readonly runs: ReadonlyMap<RecordId, PerformedRunRecord>;
  readonly readLog: ReadLog;
  /** What the kernel handed the rule, keyed as a read-set is. */
  readonly readSet: readonly ReadEntry[];
  readonly rounds: readonly RestartRound[];
}

const STALLED_REASON = "the rule requested only needs it had already been given, so the loop stopped rather than spin";

/** A rule's needs for a claim standing in `repository`, each working tree a run stands on
 * annotated with it, so one rule's runs in two repositories are two recipes. */
function needsStandingIn(needs: readonly Need[], repository: string | undefined): readonly Need[] {
  if (repository === undefined) {
    return needs;
  }
  return needs.map((need) =>
    need.kind === "run" ? { ...need, recipe: recipeStandingIn(need.recipe, repository) } : need,
  );
}

/** Restarts the rule until a verdict or a stall: a round asking only what this rule itself was
 * already given, whatever the shared table knew. */
export async function runRestartLoop(options: RestartLoopOptions): Promise<RestartLoopResult> {
  const now = options.now;
  const ageLimitMs = options.ageLimitMs ?? ageLimitMsFromSlot(options.slotRegistry, options.slotLayers);
  const concurrency = options.concurrency ?? concurrencyFromSlot(options.slotRegistry, options.slotLayers);
  const evaluationOutcomes = options.evaluationOutcomes ?? new Map<string, NeedOutcome>();
  const resolutionTable = options.resolutionTable ?? new Map();
  const givenToThisRule = new Set<string>();
  const repository = repositoryNamedBy(options.input.conditions);
  let input = options.input;
  let invocations = 0;
  const receipts: { readonly id: RecordId; readonly need: Need["kind"] }[] = [];
  const runs = new Map<RecordId, PerformedRunRecord>();
  const reads = new Set<string>();
  const rounds: RestartRound[] = [];
  const recipes = new Map<RecordId, RecordId>();
  const concluded = (verdict: RuleVerdict): RestartLoopResult => ({
    verdict,
    invocations,
    receipts,
    runs,
    readLog: recordRead(input.claimId, reads),
    readSet: handedReads(
      input,
      receipts.filter((entry) => entry.need === "record").map((entry) => entry.id),
      recipes,
      options.index,
      options.claim,
    ),
    rounds,
  });

  for (;;) {
    invocations++;
    const { output, readLog } = await options.invoker.invoke(input);
    for (const read of readLog.reads) {
      reads.add(read);
    }

    if (output.kind === "verdict") {
      return concluded(output);
    }
    if (output.kind === "error") {
      const verdict: RuleVerdict = {
        kind: "verdict",
        label: "open",
        reason: `${output.error.code}: ${output.error.message}`,
      };
      return concluded(verdict);
    }

    const needs = needsStandingIn(output.needs, repository);
    const alreadyGiven = needs.length > 0 && needs.every((need) => givenToThisRule.has(needId(need)));
    if (needs.length === 0 || alreadyGiven) {
      const stalled: RuleVerdict = { kind: "verdict", label: "open", reason: STALLED_REASON };
      return concluded(stalled);
    }

    const roundOutcomes = await satisfyNeeds({
      needs,
      index: options.index,
      store: options.store,
      evaluationOutcomes,
      ageLimitMs,
      concurrency,
      localDir: options.localDir,
      treeRoot: options.treeRoot,
      layerDeclarations: options.layerDeclarations,
      slotRegistry: options.slotRegistry,
      requirementRegistry: options.requirementRegistry,
      slotLayers: options.slotLayers,
      now,
      performRun: options.performRun,
      performFetchNeed: options.performFetchNeed,
      fetchStore: options.fetchStore,
      resolutionTable,
      modulePath: options.modulePath,
      moduleHost: options.moduleHost,
      invocationLimits: options.invocationLimits,
      runTimeoutMs: options.runTimeoutMs,
      adoptedInputs: options.adoptedInputs,
      heldRuns: options.heldRuns,
      answeringExits: options.answeringExits,
    });

    const roundSatisfied: RecordId[] = [];
    const evidence = [...input.evidence];
    const refusals: RuleRefusal[] = [];
    const answers: RuleInvocation[] = [...(input.invocations ?? [])];
    const records: RuleRecord[] = [...(input.records ?? [])];
    for (const need of needs) {
      const id = needId(need);
      givenToThisRule.add(id);
      const outcome = roundOutcomes.get(id)!;
      if (outcome.kind === "refused") {
        refusals.push({ need, error: outcome.error });
        continue;
      }
      if (outcome.kind === "answered") {
        // Listed once: a later round reads an invoke's answer back rather than calling again.
        if (!answers.some((answer) => needId(answer.need) === id)) {
          answers.push({ need, moduleRecord: outcome.moduleRecord, output: outcome.output });
        }
        continue;
      }
      roundSatisfied.push(outcome.recordId);
      if (need.kind === "record" && !records.some((entry) => entry.id === outcome.recordId)) {
        // The store, not the fold, for a receipt this evaluation minted and has not yet folded.
        const held = currentRecord(options.index, outcome.recordId);
        records.push({ id: outcome.recordId, record: held ?? (await options.store.read(outcome.recordId, "run")) });
      }
      const listed = receipts.findIndex((entry) => entry.id === outcome.recordId);
      if (listed === -1) {
        receipts.push({ id: outcome.recordId, need: need.kind });
      } else if (need.kind !== "record" && receipts[listed]!.need === "record") {
        // A run or fetch need's answer is always a run; a record need's is whatever it names.
        receipts[listed] = { id: outcome.recordId, need: need.kind };
      }
      if (need.kind === "run") {
        recipes.set(outcome.recordId, needId({ kind: "run", recipe: need.recipe }));
      } else if (need.kind === "fetch") {
        recipes.set(outcome.recordId, id);
      }
      if (
        (need.kind === "run" || need.kind === "fetch") &&
        !evidence.some((entry) => entry.runId === outcome.recordId)
      ) {
        // The store, not the fold: the receipt may be minted this round and not yet folded.
        const receiptValue = performedRun(
          outcome.recordId,
          (await options.store.read(outcome.recordId, "run")) as RunRecord,
        );
        runs.set(outcome.recordId, receiptValue);
        evidence.push({
          runId: outcome.recordId,
          exitCode: receiptValue.observation.exitCode,
          output: textOf(receiptValue.observation.output, `the output of run ${outcome.recordId}`),
          ...(receiptValue.observation.timedOut === true
            ? {
                timedOut: true as const,
                deadlineSeconds: receiptValue.recipe.deadlineSeconds ?? DEFAULT_RUN_DEADLINE_SECONDS,
              }
            : {}),
        });
      }
    }

    rounds.push({ needs: needs.map((need) => needId(need)), satisfied: roundSatisfied });
    input = { ...input, evidence, refusals, invocations: answers, ...(records.length === 0 ? {} : { records }) };
  }
}

export interface SubscriptionEntry {
  readonly id: string;
  readonly handler: (event: EventPayload) => RuleOutput | Promise<RuleOutput>;
}

export interface DispatchEventOptions {
  readonly event: EventPayload;
  readonly subscriptions: readonly SubscriptionEntry[];
  readonly store: RecordWriter;
  readonly index: IndexDb;
  /** Shared across one evaluation's events and rules, so a need any of them names performs once. */
  readonly evaluationOutcomes?: Map<string, NeedOutcome>;
  readonly ageLimitMs?: number;
  readonly concurrency?: number;
  readonly localDir?: string;
  /** Where a working tree a recipe names stands when `checkouts.json` binds it nowhere, the
   * caller's repository; absent, the one holding the workspace. */
  readonly treeRoot?: string;
  readonly layerDeclarations?: ReadonlyMap<string, LayerDeclaration>;
  /** A run naming a binary this does not cover is refused before it is spawned or reused. */
  readonly requirementRegistry?: RequirementRegistry;
  readonly fetchStore?: FetchStore;
  readonly now: Clock;
}

export interface DispatchEventResult {
  /** Each subscription's first-round output, by contribution id. */
  readonly outputs: ReadonlyMap<string, RuleOutput>;
  readonly outcomes: ReadonlyMap<string, NeedOutcome>;
}

/** Satisfies every subscription's needs in one pass through the shared table, so one recipe runs
 * once however many subscriptions name it. */
export async function dispatchEvent(options: DispatchEventOptions): Promise<DispatchEventResult> {
  const outputs = new Map<string, RuleOutput>();
  const allNeeds: Need[] = [];
  for (const subscription of options.subscriptions) {
    const output = await subscription.handler(options.event);
    outputs.set(subscription.id, output);
    if (output.kind === "request") {
      allNeeds.push(...output.needs);
    }
  }
  if (allNeeds.length === 0) {
    return { outputs, outcomes: new Map() };
  }
  const outcomes = await satisfyNeeds({
    needs: allNeeds,
    index: options.index,
    store: options.store,
    evaluationOutcomes: options.evaluationOutcomes ?? new Map<string, NeedOutcome>(),
    ageLimitMs: options.ageLimitMs ?? Number.POSITIVE_INFINITY,
    concurrency: options.concurrency,
    localDir: options.localDir,
    treeRoot: options.treeRoot,
    layerDeclarations: options.layerDeclarations,
    requirementRegistry: options.requirementRegistry,
    fetchStore: options.fetchStore,
    now: options.now,
  });
  return { outputs, outcomes };
}
