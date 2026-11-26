import { mkdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { FoldContributions, FoldRefusal } from "@musai/fold";
import { IndexDb, type IndexedContribution, type IndexedRefusal, type IndexRebuilt } from "@musai/fold";
import {
  type EventPayload,
  foldExtensionsFrom,
  type HostFactory,
  inProcessHost,
  needId,
  type RuleOutput,
  readClaimTypeDeclarations,
  readDimensionDeclarations,
  readFoldDeclarations,
  readQueryDeclarations,
  readRequirementDeclarations,
  readSlotDeclarations,
} from "@musai/modules";
import type { Clock, CoreDeclaration, DimensionRegistry, MusaiRecord, RecordId } from "@musai/records";
import { type ClaimTypes, claimTypesFrom, isPlainObject, KernelError, RecordRefusedError } from "@musai/records";
import {
  type FetchStore,
  type LayerDeclaration,
  layerDeclarationsFromConfig,
  type RequirementRegistry,
  workspaceToolsFromConfig,
} from "@musai/run";
import type { CasRetryHooks, PutItem, StoreBackend, WorkspaceStore } from "@musai/store";
import {
  adoptWorkspace,
  GIT_STORE,
  type GitBlobStore,
  keyWriter,
  machineId,
  projectLayerSlots,
  RecordNotFoundError,
  type Store,
  scopeIndexPath,
  scopeRefName,
  type TrustBranch,
  unkeyedWriter,
} from "@musai/store";
import {
  type AllowedSigner,
  keyPrincipalAt,
  POLICY_FILE,
  type Policy,
  parsePolicy,
  type RoleMatrix,
  readSignerConfig,
} from "@musai/trust";
import { ageLimitMsFromSlot, dispatchEvent, type NeedOutcome } from "./claims/restart.js";
import { type FloorRuling, floorFrom } from "./claims/rulings.js";
import type { SubscriptionTrace } from "./context.js";
import { moduleAdmission } from "./module-admission.js";
import { type CheckoutRepository, repositoryHolding } from "./repository.js";
import { traceFromConfig } from "./trace.js";
import { TrustHistory } from "./trust-history.js";

/** The error answers and refused needs a dispatch of one event left, one trace each. */
function refusalTraces(
  subscribed: readonly IndexedContribution[],
  event: EventPayload,
  outputs: ReadonlyMap<string, RuleOutput>,
  outcomes: ReadonlyMap<string, NeedOutcome>,
): SubscriptionTrace[] {
  return subscribed.flatMap(({ entry }) => {
    const output = outputs.get(entry.id)!;
    const errors =
      output.kind === "error"
        ? [output.error]
        : output.kind === "request"
          ? output.needs.flatMap((need) => {
              const outcome = outcomes.get(needId(need));
              return outcome?.kind === "refused" ? [outcome.error] : [];
            })
          : [];
    return errors.map((error) => ({ subscription: entry.id, version: entry.version, event, error }));
  });
}

async function makeDirectory(dir: string): Promise<void> {
  try {
    await mkdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
  }
}

/** Declarations are read from the fold they extend, so each fold builds the tables it declares. */
function foldContributionsOver(index: IndexDb, blobs: GitBlobStore, moduleHost: HostFactory): FoldContributions {
  return {
    declarations: () => readFoldDeclarations(index, index.engine()).tables,
    extensions: (tables) => foldExtensionsFrom(tables, index, blobs, moduleHost),
  };
}

/** What a workspace reads from its fold as it opens: its refusals and every declaration. */
function declaredBy(index: IndexDb, core: CoreDeclaration | undefined) {
  const declaredTypes = readClaimTypeDeclarations(index);
  const declaredDimensions = readDimensionDeclarations(index);
  // Read after the fold, which is where a row function's refusal takes a table down.
  const declaredTables = readFoldDeclarations(index, index.engine());
  return {
    refusals: index.refusals(),
    // The core's types lead, so `claimTypesFrom` refuses any declaration shadowing one.
    claimTypes: claimTypesFrom([...(core?.claimTypes ?? []), ...declaredTypes.declarations]),
    dimensions: declaredDimensions.dimensions,
    foldRefusals: [
      ...declaredTables.refused,
      ...index.absentFoldTables(declaredTables.tables),
      ...readQueryDeclarations(index).refused,
      ...declaredTypes.refused,
      ...declaredDimensions.refused,
    ],
  };
}

/** This machine's writer: its signing key where its signer names one, with its machine id, so
 * two machines writing one scope never write one ref. */
export async function writerFor(localDir: string): Promise<string> {
  const machine = await machineId(localDir);
  const { keyPath } = await readSignerConfig(localDir);
  const principal = keyPath === undefined ? null : await keyPrincipalAt(keyPath);
  return principal === null ? unkeyedWriter(machine) : keyWriter(principal, machine);
}

/** The backend a caller names, git where it names none. */
export function initStoreOf(context: { readonly store?: StoreBackend }): StoreBackend {
  return context.store ?? GIT_STORE;
}

/** `policy.json`'s text at `commit`, `null` where the trust branch holds none. */
export async function policyTextAt(storage: WorkspaceStore, commit: string): Promise<string | null> {
  const bytes = await storage.findAt(commit, POLICY_FILE);
  return bytes === null ? null : new TextDecoder().decode(bytes);
}

/** The policy at `commit`; an absent file is the default policy. */
async function policyAt(storage: WorkspaceStore, commit: string): Promise<Policy> {
  return parsePolicy(await policyTextAt(storage, commit), commit);
}

/** Every field a workspace reads from the trust branch, as it stands at `trust.commit`. */
async function trustedAt(storage: WorkspaceStore, scope: string, blobs: GitBlobStore, trust: TrustBranch) {
  const history = await TrustHistory.open(storage, scope, trust);
  return {
    fetchStore: { blobs, config: trust.config.values },
    history,
    matrix: history.tip.matrix,
    floor: floorFrom(trust.config),
    policy: await policyAt(storage, trust.commit),
    projectSlots: projectLayerSlots(trust.config),
    layerDeclarations: layerDeclarationsFromConfig(trust.config),
    tools: workspaceToolsFromConfig(trust.config),
    trace: traceFromConfig(trust.config),
    localDir: storage.localDir,
    allowedSigners: history.tip.allowedSigners,
    allowedSignersPath: history.tip.allowedSignersPath,
  };
}

/** Names the `init` verb, never a binary, since every distribution's command line prints it. */
async function adoptOrRefuse(dir: string, gitDir: string): Promise<void> {
  const found = await adoptWorkspace(gitDir);
  if (found === "adopted") {
    return;
  }
  if (found === "absent") {
    throw new KernelError({
      reason: "workspace-incomplete",
      detail: `there is no workspace at ${dir}: ${gitDir} is absent or empty, and \`init ${dir}\` makes one there`,
      about: [dir],
    });
  }
  const foreign = `there is no workspace at ${dir}: ${gitDir} is no bare repository holding main, and nothing there was changed`;
  const movable = (await stat(dir).catch(() => null))?.isDirectory() === true;
  throw new KernelError({
    reason: "workspace-incomplete",
    detail: movable ? `${foreign}; move ${gitDir} aside and \`init ${dir}\` makes one there` : foreign,
    about: [dir],
  });
}

export interface WorkspaceOptions {
  readonly dir: string;
  /** The directory the caller stands in; absent, `dir`. */
  readonly checkout?: string;
  readonly scope: string;
  /** The distribution's store; absent, git's. */
  readonly store?: StoreBackend;
  readonly onRefusal?: (refusal: IndexedRefusal) => void | Promise<void>;
  /** Told when the scope's fold was refolded from nothing because the history left it. */
  readonly onRebuilt?: (rebuilt: IndexRebuilt) => void | Promise<void>;
  readonly now: Clock;
  readonly onSubscriptionTrace?: (trace: SubscriptionTrace) => Promise<void>;
  readonly subscriptionInvoker?: (
    workspace: Workspace,
    subscription: IndexedContribution,
    event: EventPayload,
  ) => Promise<RuleOutput>;
  /** The distribution's core, naming the slots and the declarative rule the kernel reads. */
  readonly core?: CoreDeclaration;
  /** Absent, every host, the first this machine offers taken. */
  readonly moduleHost?: HostFactory;
  /** The harness session the caller acts for, as `<harness>:<id>`, named on every write. */
  readonly session?: string;
}

type WorkspaceFields = Pick<
  Workspace,
  | "storage"
  | "store"
  | "blobs"
  | "fetchStore"
  | "index"
  | "matrix"
  | "floor"
  | "policy"
  | "projectSlots"
  | "layerDeclarations"
  | "tools"
  | "trace"
  | "allowedSignersPath"
  | "localDir"
  | "allowedSigners"
  | "history"
  | "refusals"
  | "foldRefusals"
  | "claimTypes"
  | "dimensions"
  | "now"
  | "foldContributions"
  | "subscriptionInvoker"
  | "onSubscriptionTrace"
  | "core"
  | "moduleHost"
  | "checkout"
  | "repository"
  | "session"
>;

/** An opened workspace, assembled once so no reader derives a path or reads a branch twice. */
export class Workspace {
  /** The records, trust branch, blobs and views, as the distribution's backend holds them. */
  readonly storage: WorkspaceStore;
  readonly store: Store;
  readonly blobs: GitBlobStore;
  /** Where a fetched body over the workspace's blob threshold is held. */
  readonly fetchStore: FetchStore;
  readonly index: IndexDb;
  readonly matrix: RoleMatrix;
  readonly floor: FloorRuling | null;
  /** Read at the matrix's pin, and from the trust branch alone, so no prompt widens it. */
  readonly policy: Policy;
  readonly projectSlots: Readonly<Record<string, unknown>>;
  /** Held here so a runner raising a name's secrecy never re-reads the trust branch itself. */
  readonly layerDeclarations: ReadonlyMap<string, LayerDeclaration>;
  /** Programs the trust branch admits for runs here beside the modules' requirements. */
  readonly tools: readonly string[];
  /** Set on the trust branch: attestations a call lands name its session and model. */
  readonly trace: boolean;
  /** The allowed-signers file materialised at the pinned commit, for `ssh-keygen` to read. */
  readonly allowedSignersPath: string;
  /** Holds what never leaves the machine: bindings and keys. */
  readonly localDir: string;
  readonly allowedSigners: readonly AllowedSigner[];
  /** The trust branch's tip and the commits below it, where an attestation's authority is read. */
  readonly history: TrustHistory;
  readonly refusals: readonly IndexedRefusal[];
  /** Each contributed declaration this workspace lacks and why, including a declared table simply
   * absent from the fold. It never costs the open. */
  readonly foldRefusals: readonly FoldRefusal[];
  readonly claimTypes: ClaimTypes;
  /** A name absent from it is compared under the algebra's default rather than refused. */
  readonly dimensions: DimensionRegistry;
  /** The only source of every record timestamp and commit date this workspace writes. */
  readonly now: Clock;
  readonly foldContributions: FoldContributions;
  /** Supplied by the opener, since invoking a module is I/O; without one nothing is dispatched. */
  readonly subscriptionInvoker?: (
    workspace: Workspace,
    subscription: IndexedContribution,
    event: EventPayload,
  ) => Promise<RuleOutput>;
  /** Where a subscription's error answer or refused need is left; without one it is dropped. */
  readonly onSubscriptionTrace?: (trace: SubscriptionTrace) => Promise<void>;
  /** Absent, no slot or rule of a core is read, and a read that needs one refuses. */
  readonly core?: CoreDeclaration;
  /** Every contribution runs through the first of these available here. */
  readonly moduleHost: HostFactory;
  /** The directory the caller stands in. */
  readonly checkout: string;
  /** Where every working tree a run here names stands, unless `checkouts.json` binds it: the
   * repository or folder holding `checkout`; resolved once per open. */
  readonly repository: () => Promise<CheckoutRepository | null>;
  /** The harness session the caller acts for, as `<harness>:<id>`; absent, none is known. */
  readonly session: string | undefined;
  #closed = false;

  private constructor(fields: WorkspaceFields) {
    this.storage = fields.storage;
    this.store = fields.store;
    this.blobs = fields.blobs;
    this.fetchStore = fields.fetchStore;
    this.index = fields.index;
    this.matrix = fields.matrix;
    this.floor = fields.floor;
    this.policy = fields.policy;
    this.projectSlots = fields.projectSlots;
    this.layerDeclarations = fields.layerDeclarations;
    this.tools = fields.tools;
    this.trace = fields.trace;
    this.allowedSignersPath = fields.allowedSignersPath;
    this.localDir = fields.localDir;
    this.allowedSigners = fields.allowedSigners;
    this.history = fields.history;
    this.refusals = fields.refusals;
    this.foldRefusals = fields.foldRefusals;
    this.claimTypes = fields.claimTypes;
    this.dimensions = fields.dimensions;
    this.now = fields.now;
    this.foldContributions = fields.foldContributions;
    this.subscriptionInvoker = fields.subscriptionInvoker;
    this.onSubscriptionTrace = fields.onSubscriptionTrace;
    this.core = fields.core;
    this.moduleHost = fields.moduleHost;
    this.checkout = fields.checkout;
    this.session = fields.session;
    this.repository = fields.repository;
  }

  /** Answers from the fold as it stands, never refolding on a miss, so a read spawns no process. */
  read(id: RecordId): MusaiRecord {
    const held = this.index.recordById(id);
    if (held !== undefined) {
      return held.record;
    }
    const refusal = this.index.refusalFor(id);
    if (refusal !== undefined) {
      throw new RecordRefusedError(id, refusal.reason);
    }
    throw new RecordNotFoundError(id, this.store.scope);
  }

  /** Writes and folds a batch, then dispatches its events to subscriptions; a subscription that
   * cannot be invoked, or a trace sink that throws, refuses the call after the batch has landed. */
  async put(items: readonly PutItem[], hooks?: CasRetryHooks): Promise<RecordId[]> {
    const before = this.index.watermark();
    const ids = await this.index.exclusively(async () => {
      const landed = await this.store.putMany(items, hooks);
      await this.refold();
      return landed;
    });
    await this.dispatchWritten(before, ids);
    return ids;
  }

  private async refold(): Promise<void> {
    await this.index.fold(this.store, undefined, this.foldContributions);
  }

  /** A new scope at the commit this scope's fold holds, with a copy of that fold, so a fork costs
   * a file copy, never a cold fold; with `write` false it only answers the tip it would take. */
  async fork(scope: string, write = true): Promise<string> {
    // The name becomes a path segment, so it is refused before any path is built from it.
    scopeRefName(scope);
    const at = this.index.watermark();
    if (at === null) {
      throw new KernelError({
        reason: "invalid-input",
        about: [this.store.scope],
        detail: `scope ${this.store.scope} holds no records, so there is nothing to fork`,
      });
    }
    if (!write) {
      await this.storage.assertScopeFree(scope);
      return at;
    }
    const indexPath = scopeIndexPath(this.storage.location, scope);
    // A scope name never begins with a dot, so this file collides with no scope's directory.
    const forking = join(dirname(dirname(indexPath)), `.${scope}.forking.sqlite`);
    await rm(forking, { force: true });
    const tip = this.index.snapshotTo(forking)!;
    try {
      await this.storage.createScope(scope, tip);
    } catch (error) {
      await rm(forking, { force: true });
      throw error;
    }
    // `open` leaves an empty fold under any name it opened, so whatever stands there goes.
    await rm(dirname(indexPath), { recursive: true, force: true });
    await mkdir(dirname(indexPath), { recursive: true });
    await rename(forking, indexPath);
    return tip;
  }

  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.index.close();
  }

  [Symbol.dispose](): void {
    this.close();
  }

  /** What a run here may spawn: what the installed modules declare. */
  requirements(): RequirementRegistry {
    return readRequirementDeclarations(this.index, []);
  }

  /** What a check's run may spawn: the modules' declarations, the workspace's tools and the
   * programs its own recipe declares. */
  checkRequirements(declared: readonly string[]): RequirementRegistry {
    return readRequirementDeclarations(this.index, [...this.tools, ...declared]);
  }

  private async dispatchWritten(before: string | null, written: readonly RecordId[]): Promise<void> {
    const invoke = this.subscriptionInvoker;
    if (invoke === undefined) {
      return;
    }
    const subscriptions = this.index.contributionsOf("subscription");
    if (subscriptions.length === 0) {
      return;
    }
    const own = new Set(written);
    const rows = this.index.eventsAfter(before === null ? undefined : { commit: before }) ?? this.index.eventsAfter()!;
    const dispatches = rows
      .filter((row) => own.has(row.recordId))
      .map((row) => ({
        row,
        subscribed: subscriptions.filter((subscription) => eventNamedBy(subscription.entry.input) === row.kind),
      }))
      .filter(({ subscribed }) => subscribed.length > 0);
    if (dispatches.length === 0) {
      return;
    }
    const requirementRegistry = this.requirements();
    const slotRegistry = readSlotDeclarations(this.index, this.core);
    const ageSlot = this.core?.slots.resolutionAge;
    const ageLimitMs =
      ageSlot !== undefined && slotRegistry.has(ageSlot)
        ? ageLimitMsFromSlot(slotRegistry, { project: this.projectSlots })
        : undefined;
    const evaluationOutcomes = new Map<string, NeedOutcome>();
    const traces: SubscriptionTrace[] = [];
    for (const { row, subscribed } of dispatches) {
      const event: EventPayload = { name: row.kind, payload: { id: row.recordId, about: row.about, at: row.commit } };
      const { outputs, outcomes } = await dispatchEvent({
        event,
        subscriptions: subscribed.map((subscription) => ({
          id: subscription.entry.id,
          handler: (event: EventPayload) => invoke(this, subscription, event),
        })),
        store: this.store,
        index: this.index,
        evaluationOutcomes,
        ageLimitMs,
        localDir: this.localDir,
        treeRoot: (await this.repository())?.top,
        layerDeclarations: this.layerDeclarations,
        requirementRegistry,
        fetchStore: this.fetchStore,
        now: this.now,
      });
      traces.push(...refusalTraces(subscribed, event, outputs, outcomes));
    }
    // Dispatch's own receipts are dispatched to nobody, or a subscription could never terminate.
    await this.refold();
    // After the fold, so a sink that throws leaves the fold holding what the dispatch minted.
    const failures: unknown[] = [];
    for (const trace of traces) {
      try {
        await this.onSubscriptionTrace?.(trace);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) {
      throw failures[0];
    }
  }

  /** Claim types and dimensions are read once at open, so a process that installs a module
   * re-opens to see it. A malformed trust configuration refuses the open. */
  static async open(options: WorkspaceOptions): Promise<Workspace> {
    const storage = initStoreOf(options).open(options.dir);
    const gitDir = storage.location;
    // A scope name becomes a path segment, so it is refused before it can steer where a file lands.
    scopeRefName(options.scope);
    // The fold is where declarations are read from, so its store knows the core's types alone.
    const bootstrap = storage.scope({
      scope: options.scope,
      now: options.now,
      claimTypes: claimTypesFrom(options.core?.claimTypes ?? []),
    });
    const indexPath = scopeIndexPath(gitDir, options.scope);
    // A clone arrives without `local/`; only that miss asks the store what `.musai` is.
    const scopeDir = dirname(indexPath);
    const scopesDir = dirname(scopeDir);
    try {
      await makeDirectory(scopesDir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw error;
      }
      await adoptOrRefuse(options.dir, gitDir);
      await makeDirectory(scopesDir);
    }
    await makeDirectory(scopeDir);
    const index = new IndexDb(indexPath, options.now, options.onRebuilt ?? (() => undefined));
    try {
      const blobs = storage.blobs(options.now);
      const moduleHost = options.moduleHost ?? inProcessHost;
      const foldContributions = foldContributionsOver(index, blobs, moduleHost);
      const trust = await storage.trust();
      // Authority before order: no module runs in the fold or answers before its install is judged.
      await index.fold(bootstrap);
      const trusted = await trustedAt(storage, options.scope, blobs, trust);
      index.admitModules(
        await moduleAdmission(index, { ...trusted, store: bootstrap }, (await options.core?.shipped?.()) ?? []),
      );
      await index.fold(bootstrap, undefined, foldContributions);
      const declared = declaredBy(index, options.core);
      if (options.onRefusal !== undefined) {
        for (const refusal of declared.refusals) {
          await options.onRefusal(refusal);
        }
      }
      const checkout = options.checkout ?? options.dir;
      let standing: Promise<CheckoutRepository | null> | undefined;
      return new Workspace({
        storage,
        blobs,
        index,
        ...trusted,
        store: storage.scope({
          scope: options.scope,
          now: options.now,
          claimTypes: declared.claimTypes,
          config: trust.config,
          writer: () => writerFor(storage.localDir),
          ...(options.session === undefined ? {} : { session: options.session }),
        }),
        ...declared,
        now: options.now,
        foldContributions,
        subscriptionInvoker: options.subscriptionInvoker,
        onSubscriptionTrace: options.onSubscriptionTrace,
        core: options.core,
        moduleHost,
        checkout,
        session: options.session,
        repository: () => {
          standing ??= repositoryHolding(checkout, { localDir: storage.localDir, now: options.now });
          return standing;
        },
      });
    } catch (error) {
      index.close();
      throw error;
    }
  }
}

function eventNamedBy(inputSchema: unknown): string | undefined {
  const properties = isPlainObject(inputSchema) ? inputSchema["properties"] : undefined;
  const name = isPlainObject(properties) ? properties["name"] : undefined;
  const named = isPlainObject(name) ? name["const"] : undefined;
  return typeof named === "string" ? named : undefined;
}
