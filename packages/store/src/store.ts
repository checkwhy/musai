import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Clock, RecordKind } from "@musai/records";
import {
  blobThreshold,
  byCodeUnit,
  type ClaimTypes,
  canonicalBytes,
  exceedsBlobThreshold,
  idFromPath,
  isSidecarPath,
  KernelError,
  kindFromPath,
  type MusaiRecord,
  NO_CLAIM_TYPES,
  RECORD_KINDS,
  type RecordId,
  rawId,
  readArrivingRecord,
  readStoredRecord,
  recordId,
  recordPath,
  referencesOf,
  sidecarPath,
  validateRecord,
} from "@musai/records";
import { readWorkspaceConfig, type WorkspaceConfig } from "./config.js";
import {
  type CommitPaths,
  type GitContext,
  gitCatFile,
  gitCatFileBatch,
  gitCommitTree,
  gitForEachRef,
  gitHashObjectBatch,
  gitIsAncestor,
  gitLogChanges,
  gitLogMinting,
  gitLooseObjectCount,
  gitLsTree,
  gitPackWithoutPruning,
  gitRevParse,
  gitSpliceTree,
  gitUpdateRefCas,
  isAbsentPathError,
  ORDER_TRAILER,
  SESSION_TRAILER,
  unansweredBatchSpec,
} from "./git.js";
import { LOCAL_DIR } from "./init.js";
import { recordMintedRuns } from "./minted-runs.js";
import type {
  ChangedPath,
  CommitChanges,
  HeldWrites,
  PlacedItem,
  PutItem,
  RecordStore,
  RecordWriter,
} from "./record-store.js";
import { type CasRetryHooks, withCasRetry } from "./retry.js";
import { salted } from "./salt.js";
import { type ScopeFile, scopeDifference } from "./scope-difference.js";

const SCOPE_SEPARATOR_CHARACTERS = "-_.";

const SCOPE_CHARACTER_PATTERN = /^[A-Za-z0-9._-]+$/;

export class InvalidScopeError extends KernelError {
  constructor(scope: string, rule: string) {
    super({
      reason: "invalid-input",
      detail: `refusing scope ${JSON.stringify(scope)} as a ref name: ${rule}`,
      about: [scope],
    });
    this.name = "InvalidScopeError";
  }
}

/** Refuses rather than sanitises, since a rewritten name would write into another ref. */
function assertValidSegment(name: string, what: "scope" | "writer"): void {
  if (name.length === 0) {
    throw new InvalidScopeError(name, `a ${what} name must not be empty`);
  }
  if (!SCOPE_CHARACTER_PATTERN.test(name)) {
    throw new InvalidScopeError(
      name,
      `a ${what} name may hold only unaccented letters, digits, and the separators '-', '_' and '.'`,
    );
  }
  if (SCOPE_SEPARATOR_CHARACTERS.includes(name[0]!) || SCOPE_SEPARATOR_CHARACTERS.includes(name[name.length - 1]!)) {
    throw new InvalidScopeError(name, `a ${what} name must not begin or end with a separator`);
  }
  if (name.includes("..")) {
    throw new InvalidScopeError(name, `a ${what} name must not contain a doubled dot`);
  }
}

/** Every writer's records in a scope, unioned: local, derived, never shared between machines. */
export function scopeRefName(scope: string): string {
  assertValidSegment(scope, "scope");
  return `refs/heads/scope/${scope}`;
}

/** Each writer's own refs, the only ones machines exchange, so no two writers swap one ref. */
export const WRITER_REF_PREFIX = "refs/musai/";

/** Written by `writer` alone, so a push of it is always a fast-forward. */
export function writerRefName(writer: string, scope: string): string {
  assertValidSegment(writer, "writer");
  assertValidSegment(scope, "scope");
  return `${WRITER_REF_PREFIX}${writer}/${scope}`;
}

export interface WriterTip {
  readonly writer: string;
  readonly scope: string;
  readonly tip: string;
}

/** The writer and scope a ref names, or `null` for a ref in no writer's shape. */
export function writerOfRef(ref: string): { readonly writer: string; readonly scope: string } | null {
  if (!ref.startsWith(WRITER_REF_PREFIX)) {
    return null;
  }
  const [writer, scope, ...rest] = ref.slice(WRITER_REF_PREFIX.length).split("/");
  if (writer === undefined || scope === undefined || rest.length > 0) {
    return null;
  }
  try {
    writerRefName(writer, scope);
  } catch {
    return null;
  }
  return { writer, scope };
}

/** Every writer's ref, by writer then scope; a ref under the prefix in no such shape is skipped. */
export async function listWriterTips(ctx: GitContext): Promise<WriterTip[]> {
  return writerTipsOf(await gitForEachRef(ctx, WRITER_REF_PREFIX));
}

/** The writers' tips among listed refs, of one scope where it is named. */
function writerTipsOf(refs: readonly { ref: string; sha: string }[], scope?: string): WriterTip[] {
  return refs
    .flatMap(({ ref, sha }) => {
      const named = writerOfRef(ref);
      return named === null || (scope !== undefined && named.scope !== scope) ? [] : [{ ...named, tip: sha }];
    })
    .sort((a, b) => byCodeUnit(a.writer, b.writer) || byCodeUnit(a.scope, b.scope));
}

/** The writers whose refs hold `scope`, by writer. */
export async function writersOf(ctx: GitContext, scope: string): Promise<WriterTip[]> {
  return (await listWriterTips(ctx)).filter((writer) => writer.scope === scope);
}

export interface MergeOptions {
  /** The records to carry; every record the source holds and the target lacks where absent. */
  readonly ids?: readonly RecordId[];
  /** Records written in the merge's own commit, such as the ruling that attests it. */
  readonly with?: readonly PutItem[];
}

export interface MergeResult {
  /** `null` where the target already held everything the merge would carry. */
  readonly commit: string | null;
  readonly merged: readonly RecordId[];
  readonly put: readonly RecordId[];
}

export interface StoreOptions {
  ctx: GitContext;
  scope: string;
  now: Clock;
  /** A store handed none refuses every claim. */
  claimTypes?: ClaimTypes;
  /** Loose objects past which a write packs the store; git's own `gc.auto` default. */
  packThreshold?: number;
  /** A cleared reader's fold: a read by an id it does not hold, and this store did not write,
   * answers as if none were written. */
  holds?: (id: RecordId) => boolean;
  /** The configuration its opener read; a store handed none reads it at its first write. */
  config?: WorkspaceConfig;
  /** Whose ref a write lands on beside the scope's union, asked at the first write; a store handed
   * none writes the union alone. */
  writer?: () => Promise<string>;
  /** The harness session a write is made for, as `<harness>:<id>`, named on its commits. */
  session?: string;
}

/** Git's `gc.auto` default: `init` turns git's collection off, so the store packs itself. */
export const PACK_THRESHOLD = 6700;

/** The writer is left out, so two machines writing one record at one instant make one commit. */
function buildCommitMessage(
  items: readonly { readonly kind: RecordKind }[],
  ids: RecordId[],
  session: string | undefined,
): string {
  const kinds = [...new Set(items.map((item) => item.kind))].join(", ");
  const subject = `write ${items.length} record${items.length === 1 ? "" : "s"} (${kinds})`;
  const trailers = ["Musai-Event: record.put"];
  const claimIds = ids.filter((_, index) => items[index]!.kind === "claim");
  if (claimIds.length > 0) {
    trailers.push(`Musai-Claim: ${claimIds.join(", ")}`);
  }
  if (session !== undefined) {
    trailers.push(`${SESSION_TRAILER}: ${session}`);
  }
  trailers.push(`${ORDER_TRAILER}: ${ids.join(", ")}`);
  return `${subject}\n\n${trailers.join("\n")}\n`;
}

/** The ids, ordered as the commits holding them wrote them; one with no order trailer reads in path
 * order, and an id none of them names keeps its place after the rest. */
function inWriteOrder(ids: readonly RecordId[], commits: readonly CommitPaths[]): RecordId[] {
  const rank = new Map<RecordId, number>();
  for (const { order, changes } of commits) {
    const written =
      order.length > 0
        ? order
        : changes
            .filter(({ path, blob }) => blob !== null && path.startsWith("records/") && !isSidecarPath(path))
            .map(({ path }) => path)
            .sort()
            .map(idFromPath);
    for (const id of written) {
      if (!rank.has(id)) {
        rank.set(id, rank.size);
      }
    }
  }
  const last = rank.size;
  return [...ids].sort((a, b) => (rank.get(a) ?? last) - (rank.get(b) ?? last));
}

/** Typed so a surface can tell a caller's stale or mistaken id from the kernel failing. */
export class RecordNotFoundError extends KernelError {
  readonly id: RecordId;

  constructor(id: RecordId, scope: string, because?: string) {
    super({
      reason: "no-such-record",
      detail:
        because === undefined ? `no record ${id} in scope ${scope}` : `no record ${id} in scope ${scope}: ${because}`,
      about: [id],
    });
    this.name = "RecordNotFoundError";
    this.id = id;
  }
}

function refuseStraySignature(item: { readonly kind: RecordKind; readonly signature?: string }): void {
  if (item.signature !== undefined && item.kind !== "attestation") {
    throw new KernelError({
      reason: "invalid-input",
      detail: `refusing to write a signature beside a ${item.kind} record: only an attestation is signed`,
      about: [item.kind],
    });
  }
}

export class Store implements RecordStore, RecordWriter {
  private readonly ctx: GitContext;
  readonly scope: string;
  private readonly now: Clock;
  private readonly claimTypes: ClaimTypes;
  private readonly packThreshold: number;
  private readonly holds: (id: RecordId) => boolean;
  /** Read back before any fold holds them, as an evaluation reads the receipts it mints. */
  private readonly written = new Set<RecordId>();
  private configPromise: Promise<WorkspaceConfig> | null;
  /** The loose objects this store last counted, plus every object it could have written since;
   * `null` until it counts. */
  private looseBound: number | null = null;
  private readonly writerOf: (() => Promise<string>) | undefined;
  private readonly session: string | undefined;
  private writerPromise: Promise<string> | null = null;
  /** Writer tips the union already reaches, so a read past the first asks git nothing new. */
  private readonly reached = new Set<string>();
  /** Each commit this store swapped in, by the tip it landed on, `""` naming an empty scope. */
  private readonly landedOn = new Map<string, string>();
  /** This store's writer ref as the last tip listed it, once the union reached it. */
  private writerListed: { readonly ref: string; readonly tip: string | null } | undefined;

  constructor(options: StoreOptions) {
    this.ctx = options.ctx;
    this.scope = options.scope;
    this.now = options.now;
    this.claimTypes = options.claimTypes ?? NO_CLAIM_TYPES;
    this.packThreshold = options.packThreshold ?? PACK_THRESHOLD;
    this.holds = options.holds ?? (() => true);
    this.configPromise = options.config === undefined ? null : Promise.resolve(options.config);
    this.writerOf = options.writer;
    this.session = options.session;
  }

  /** The workspace's git directory, whose `local/` holds this machine's keys. */
  get gitDir(): string {
    return this.ctx.gitDir;
  }

  private get refName(): string {
    return scopeRefName(this.scope);
  }

  /** Read once per store, so a batch costs one configuration read rather than one per record. */
  private workspaceConfig(): Promise<WorkspaceConfig> {
    if (this.configPromise === null) {
      this.configPromise = readWorkspaceConfig(this.ctx);
    }
    return this.configPromise;
  }

  /** The record salted under the workspace key. */
  salted(record: MusaiRecord): Promise<MusaiRecord> {
    return salted(join(this.ctx.gitDir, LOCAL_DIR), record, { now: this.now });
  }

  /** The harness session each record of the scope was minted for, as the commit writing it says. */
  async minting(): Promise<ReadonlyMap<RecordId, string>> {
    const tip = await this.tip();
    return tip === null ? new Map() : gitLogMinting(this.ctx, tip);
  }

  /** The union's tip, once it holds every writer's: a writer it does not yet reach is merged in. */
  async tip(): Promise<string | null> {
    for (;;) {
      const refs = await gitForEachRef(this.ctx, this.refName, WRITER_REF_PREFIX);
      const union = refs.find(({ ref }) => ref === this.refName)?.sha ?? null;
      const behind = await this.writersBeyond(union, writerTipsOf(refs, this.scope));
      if (behind.length === 0) {
        await this.listWriter(refs);
        return union;
      }
      const merged = await this.unionWith(union, behind);
      if (await gitUpdateRefCas(this.ctx, this.refName, merged, union)) {
        return merged;
      }
    }
  }

  /** Keeps this store's writer ref as listed, so a write landing past the union moves it in one
   * compare-and-swap instead of reading it again. */
  private async listWriter(refs: readonly { ref: string; sha: string }[]): Promise<void> {
    const named = this.writerPromise === null ? null : await this.writerPromise;
    const ref = named === null ? null : writerRefName(named, this.scope);
    this.writerListed = ref === null ? undefined : { ref, tip: refs.find((each) => each.ref === ref)?.sha ?? null };
  }

  /** The writers of this scope whose tip `union` does not reach. */
  private async writersBeyond(union: string | null, writers: readonly WriterTip[]): Promise<WriterTip[]> {
    const beyond: WriterTip[] = [];
    for (const writer of writers) {
      if (writer.tip === union || this.reached.has(writer.tip)) {
        continue;
      }
      if (union !== null && (await gitIsAncestor(this.ctx, writer.tip, union))) {
        this.reached.add(writer.tip);
        continue;
      }
      beyond.push(writer);
    }
    return beyond;
  }

  /** A fast-forward where one history holds the other, else a commit whose parents are both and
   * whose tree is their union, which a path that is an id makes free of conflict. */
  private async unionWith(tip: string | null, writers: readonly WriterTip[]): Promise<string> {
    let union = tip;
    for (const { writer, tip: theirs } of writers) {
      if (union === null || (await gitIsAncestor(this.ctx, union, theirs))) {
        union = theirs;
        continue;
      }
      if (await gitIsAncestor(this.ctx, theirs, union)) {
        continue;
      }
      const files = await scopeDifference(this.ctx, theirs, union);
      const { sha } = await gitSpliceTree(this.ctx, union, files);
      const message =
        `merge writer ${writer}'s records into scope ${this.scope}\n\n` +
        `Musai-Event: record.union\nMusai-Source: ${writer} ${theirs}\n`;
      union = await gitCommitTree(this.ctx, sha, [union, theirs], message, this.now);
    }
    // The caller hands at least one writer, so the union names a commit.
    return union as string;
  }

  /** This store's writer, named once, so every write of one store lands on one writer's ref. */
  private writer(): Promise<string> | null {
    if (this.writerOf === undefined) {
      return null;
    }
    this.writerPromise ??= this.writerOf().then((writer) => {
      writerRefName(writer, this.scope);
      return writer;
    });
    return this.writerPromise;
  }

  /** Moves the writer's ref to `commit` unless it already holds it; a ref another process of the
   * same writer moved past `commit` stays where it is, so a ref only ever moves forward. */
  private async advanceWriter(commit: string): Promise<void> {
    const named = this.writer();
    if (named === null) {
      return;
    }
    const ref = writerRefName(await named, this.scope);
    const listed = this.writerListed;
    this.writerListed = undefined;
    // A commit landed past a union that reached the listed tip descends it.
    if (listed?.ref === ref && listed.tip !== commit && (await gitUpdateRefCas(this.ctx, ref, commit, listed.tip))) {
      this.reached.add(commit);
      return;
    }
    for (;;) {
      const held = await gitRevParse(this.ctx, ref);
      if (held === commit || (held !== null && (await gitIsAncestor(this.ctx, commit, held)))) {
        return;
      }
      if (await gitUpdateRefCas(this.ctx, ref, commit, held)) {
        this.reached.add(commit);
        return;
      }
    }
  }

  async descends(from: string, to: string): Promise<boolean> {
    return gitIsAncestor(this.ctx, from, to);
  }

  async holdsCommit(commit: string): Promise<boolean> {
    return (await gitRevParse(this.ctx, `${commit}^{commit}`)) !== null;
  }

  async put(kind: RecordKind, value: unknown): Promise<RecordId> {
    const ids = await this.putMany([{ kind, value }]);
    return ids[0]!;
  }

  /** One object write, one tree, one commit and one compare-and-swap for the whole batch. */
  async putMany(items: readonly PutItem[], hooks: CasRetryHooks = {}): Promise<RecordId[]> {
    return this.writeBatch(items, (tmpDir) => this.stage(items, tmpDir), hooks, true);
  }

  /** Writes held back from the scope, each minted and readable at once, until `land` writes them
   * in one commit. */
  held(): HeldWrites {
    const items = new Map<RecordId, PutItem>();
    return {
      scope: this.scope,
      put: async (kind, value) => {
        const {
          records: [record],
        } = await this.validated([{ kind, value }]);
        const id = recordId(record!);
        items.set(id, { kind, value: record });
        return id;
      },
      read: async (id, kind) => {
        const item = items.get(id);
        return item?.kind === kind ? (item.value as MusaiRecord) : this.read(id, kind);
      },
      land: async (more) => (await this.putMany([...items.values(), ...more])).slice(items.size),
    };
  }

  /** Records arriving whole keep their bytes, so each keeps the version and id it was minted at. */
  async placeMany(items: readonly PlacedItem[], hooks: CasRetryHooks = {}): Promise<RecordId[]> {
    return this.writeBatch(items, (tmpDir) => this.placed(items, tmpDir), hooks, false);
  }

  private async writeBatch(
    items: readonly { readonly kind: RecordKind }[],
    staged: (tmpDir: string) => Promise<{ readonly ids: RecordId[]; readonly files: ScopeFile[] }>,
    hooks: CasRetryHooks,
    minted: boolean,
  ): Promise<RecordId[]> {
    if (items.length === 0) {
      return [];
    }

    // Validates the scope before any object is written.
    void this.refName;

    const tmpDir = await mkdtemp(join(tmpdir(), "musai-put-"));
    try {
      const { ids, files } = await staged(tmpDir);
      const message = buildCommitMessage(items, ids, minted ? this.session : undefined);
      await this.writer();
      await this.tip();
      const landed = await this.swapRef(async (tip) => {
        const commitSha = await this.splice(tip, files, message);
        return { commitSha, value: commitSha };
      }, hooks);
      await this.advanceWriter(landed);
      for (const id of ids) {
        this.written.add(id);
      }
      if (minted) {
        await this.recordRuns(items, ids);
      }
      await this.packPastThreshold();
      return ids;
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }

  private recordRuns(items: readonly { readonly kind: RecordKind }[], ids: readonly RecordId[]): Promise<void> {
    const runs = items.flatMap((item, at) => (item.kind === "run" ? [ids[at]!] : []));
    return recordMintedRuns(join(this.ctx.gitDir, LOCAL_DIR), runs);
  }

  /** Every record and file `source` holds and this scope lacks, or the chosen records with the
   * attestations over them, in one commit whose only parent is this scope's tip. */
  async mergeFrom(source: string, options: MergeOptions = {}, hooks: CasRetryHooks = {}): Promise<MergeResult> {
    const sourceTip = await this.unionTipOf(source);
    await this.writer();
    await this.tip();
    const tmpDir = await mkdtemp(join(tmpdir(), "musai-merge-"));
    try {
      const staged = options.with === undefined ? { ids: [], files: [] } : await this.stage(options.with, tmpDir);
      if (sourceTip === null && staged.files.length === 0) {
        return { commit: null, merged: [], put: [] };
      }
      const result = await this.swapRef(async (tip) => {
        const landing = await this.landing(source, sourceTip, tip, options.ids, staged.ids);
        const merged = landing.filter((file) => !isSidecarPath(file.path)).map((file) => idFromPath(file.path));
        const files = [...landing, ...staged.files];
        const order = [...(await this.sourceOrder(merged, sourceTip, tip)), ...staged.ids];
        const message =
          `merge ${merged.length} record${merged.length === 1 ? "" : "s"} from scope ${source}\n\n` +
          `Musai-Event: record.merge\nMusai-Source: ${source} ${sourceTip ?? "empty"}\n` +
          (order.length > 0 ? `${ORDER_TRAILER}: ${order.join(", ")}\n` : "");
        const commitSha = files.length === 0 && tip !== null ? tip : await this.splice(tip, files, message);
        return { commitSha, value: { commit: commitSha === tip ? null : commitSha, merged, put: staged.ids } };
      }, hooks);
      if (result.commit !== null) {
        await this.advanceWriter(result.commit);
      }
      await this.recordRuns(options.with ?? [], staged.ids);
      await this.packPastThreshold();
      return result;
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }

  /** The records `mergeFrom` would carry from `source` at this scope's tip, writing nothing. */
  async mergePreview(source: string, ids?: readonly RecordId[]): Promise<RecordId[]> {
    const sourceTip = await this.unionTipOf(source);
    const landing = await this.landing(source, sourceTip, await this.tip(), ids, []);
    return landing.filter((file) => !isSidecarPath(file.path)).map((file) => idFromPath(file.path));
  }

  /** Another scope's union as it stands once its writers are merged in. */
  private unionTipOf(scope: string): Promise<string | null> {
    return new Store({ ctx: this.ctx, scope, now: this.now }).tip();
  }

  /** The merged ids in the order the source's commits past `tip` wrote them. */
  private async sourceOrder(merged: readonly RecordId[], sourceTip: string | null, tip: string | null) {
    return sourceTip === null ? [...merged] : inWriteOrder(merged, await gitLogChanges(this.ctx, tip, sourceTip));
  }

  private async landing(
    source: string,
    sourceTip: string | null,
    tip: string | null,
    ids: readonly RecordId[] | undefined,
    put: readonly RecordId[],
  ): Promise<ScopeFile[]> {
    const difference = sourceTip === null ? [] : await scopeDifference(this.ctx, sourceTip, tip);
    return ids === undefined ? difference : this.chosen(source, difference, ids, tip, put);
  }

  /** The chosen records the difference holds, and the source's attestations over them; an id
   * neither scope holds, and a citation the target would not hold after the merge, are refused. */
  private async chosen(
    source: string,
    difference: readonly ScopeFile[],
    ids: readonly RecordId[],
    tip: string | null,
    put: readonly RecordId[],
  ): Promise<ScopeFile[]> {
    const byPath = new Map(difference.map((file) => [file.path, file]));
    const records = new Map(
      difference.filter((file) => !isSidecarPath(file.path)).map((file) => [idFromPath(file.path), file]),
    );
    const wanted = new Set(ids);
    const landing: ScopeFile[] = [];
    for (const id of ids) {
      const file = records.get(id);
      if (file !== undefined) {
        landing.push(file);
      } else if (!(await this.holdsAt(tip, id, RECORD_KINDS))) {
        throw new RecordNotFoundError(id, source);
      }
    }
    for (const [id, file] of records) {
      if (wanted.has(id) || kindFromPath(file.path) !== "attestation") {
        continue;
      }
      const attestation = JSON.parse((await gitCatFile(this.ctx, file.sha)).toString("utf8")) as { subject: string };
      if (wanted.has(attestation.subject as RecordId)) {
        landing.push(file, ...[byPath.get(sidecarPath(id))].filter((sidecar) => sidecar !== undefined));
      }
    }
    const landingRecords = landing.filter((file) => !isSidecarPath(file.path));
    const landed = new Set<RecordId>([...landingRecords.map((file) => idFromPath(file.path)), ...put]);
    for (const file of landingRecords) {
      const record = JSON.parse((await gitCatFile(this.ctx, file.sha)).toString("utf8")) as Parameters<
        typeof referencesOf
      >[0];
      for (const citation of referencesOf(record).citations) {
        if (!landed.has(citation.id) && !(await this.holdsAt(tip, citation.id, citation.kinds))) {
          throw new KernelError({
            reason: "invalid-input",
            about: [citation.id],
            detail: `${idFromPath(file.path)} cites ${citation.id} at ${citation.path}, which neither scope ${this.scope} holds nor this merge carries; choose it too`,
          });
        }
      }
    }
    return landing;
  }

  private async holdsAt(tip: string | null, id: RecordId, kinds: readonly RecordKind[]): Promise<boolean> {
    if (tip === null) {
      return false;
    }
    for (const kind of kinds) {
      if ((await gitRevParse(this.ctx, `${tip}:${recordPath(kind, id)}`)) !== null) {
        return true;
      }
    }
    return false;
  }

  /** Validates and hashes a batch, writing its objects; which tree they land in is the caller's. */
  private async stage(
    items: readonly PutItem[],
    tmpDir: string,
  ): Promise<{ readonly ids: RecordId[]; readonly files: ScopeFile[] }> {
    const { records: validatedRecords, bytesList } = await this.validated(items);
    // Ids are minted over the validated form, since those are the bytes a later read digests.
    const ids = validatedRecords.map((record) => recordId(record));
    return this.objects(items, ids, bytesList, tmpDir);
  }

  /** Each record as the store writes it: validated, salted where asked, within the threshold. */
  private async validated(
    items: readonly PutItem[],
  ): Promise<{ readonly records: MusaiRecord[]; readonly bytesList: Uint8Array[] }> {
    const validatedRecords: MusaiRecord[] = [];
    for (const item of items) {
      const validation = validateRecord(item.value, { unregisteredClaimTypes: "refuse", claimTypes: this.claimTypes });
      if (!validation.ok) {
        throw new KernelError({
          reason: "invalid-input",
          detail: `refusing to write an invalid ${item.kind} record: ${validation.error}`,
          about: [item.kind],
        });
      }
      refuseStraySignature(item);
      validatedRecords.push(item.salt === true ? await this.salted(validation.record) : validation.record);
    }

    const config = await this.workspaceConfig();
    const bytesList = validatedRecords.map((record) => canonicalBytes(record));
    for (let index = 0; index < items.length; index++) {
      const byteLength = bytesList[index]!.byteLength;
      if (exceedsBlobThreshold(byteLength, config.values)) {
        const threshold = blobThreshold(config.values);
        throw new KernelError({
          reason: "invalid-input",
          detail: `refusing to write a ${items[index]!.kind} record of ${byteLength} bytes: exceeds the workspace's configured threshold of ${threshold} bytes; store the payload beside the repository as a blob and reference it by id instead`,
          about: [items[index]!.kind],
        });
      }
    }
    return { records: validatedRecords, bytesList };
  }

  /** Reads each record as the fold would and keeps its bytes, for the caller to land in a tree. */
  private async placed(
    items: readonly PlacedItem[],
    tmpDir: string,
  ): Promise<{ readonly ids: RecordId[]; readonly files: ScopeFile[] }> {
    const ids = items.map((item) => {
      refuseStraySignature(item);
      const id = rawId(item.bytes);
      readArrivingRecord(item.bytes, id, item.kind);
      return id;
    });
    return this.objects(
      items,
      ids,
      items.map((item) => item.bytes),
      tmpDir,
    );
  }

  private async objects(
    items: readonly { readonly kind: RecordKind; readonly signature?: string }[],
    ids: readonly RecordId[],
    bytesList: readonly Uint8Array[],
    tmpDir: string,
  ): Promise<{ readonly ids: RecordId[]; readonly files: ScopeFile[] }> {
    const paths = items.map((item, index) => recordPath(item.kind, ids[index]!));
    const signatures = items.flatMap((item, index) =>
      item.signature === undefined ? [] : [{ path: sidecarPath(ids[index]!), text: item.signature }],
    );

    const filePaths = await writtenAll(
      bytesList.map((bytes, index) => ({ path: join(tmpDir, `${index}`), content: bytes })),
    );
    const signaturePaths = await writtenAll(
      signatures.map((signature, index) => ({ path: join(tmpDir, `signature-${index}`), content: signature.text })),
    );

    const blobShas = await gitHashObjectBatch(this.ctx, [...filePaths, ...signaturePaths]);
    return {
      ids: [...ids],
      files: [
        ...paths.map((path, index) => ({ path, sha: blobShas[index]! })),
        ...signatures.map((signature, index) => ({ path: signature.path, sha: blobShas[items.length + index]! })),
      ],
    };
  }

  /** The tip itself where every path already holds this content, so no commit is minted. */
  private async splice(tip: string | null, files: readonly ScopeFile[], message: string): Promise<string> {
    // A path the tip already holds is replaced rather than sat beside.
    const spliced = await gitSpliceTree(this.ctx, tip, [...files]);
    // Each file is a blob and a tree per directory on its path, and the commit one more object.
    if (this.looseBound !== null) {
      this.looseBound += files.reduce((objects, file) => objects + file.path.split("/").length, 2);
    }
    if (tip !== null && !spliced.changed && (await gitRevParse(this.ctx, `${tip}^{tree}`)) === spliced.sha) {
      return tip;
    }
    return gitCommitTree(this.ctx, spliced.sha, tip ? [tip] : [], message, this.now);
  }

  /** Counts again only once this store's own writes could have reached the threshold; what
   * another process writes, that process counts at its own write. */
  private async packPastThreshold(): Promise<void> {
    if (this.looseBound !== null && this.looseBound < this.packThreshold) {
      return;
    }
    const loose = await gitLooseObjectCount(this.ctx);
    if (loose >= this.packThreshold) {
      await gitPackWithoutPruning(this.ctx);
      this.looseBound = null;
    } else {
      this.looseBound = loose;
    }
  }

  private reads(id: RecordId): boolean {
    return this.holds(id) || this.written.has(id);
  }

  /** Reads through the write path's contract, so a record the store would not write is refused. */
  async read(id: RecordId, kind: RecordKind): Promise<MusaiRecord> {
    return readStoredRecord(await this.readBytes(id, kind), id, kind);
  }

  /** The bytes as git holds them, never normalised: a signature covers exactly these. */
  async readBytes(id: RecordId, kind: RecordKind): Promise<Uint8Array> {
    if (!this.reads(id)) {
      throw new RecordNotFoundError(id, this.scope);
    }
    try {
      return await gitCatFile(this.ctx, `${this.refName}:${recordPath(kind, id)}`);
    } catch (error) {
      if (isAbsentPathError(error)) {
        throw new RecordNotFoundError(id, this.scope);
      }
      if ((await this.tip()) === null) {
        throw new RecordNotFoundError(id, this.scope, "the scope holds no records yet");
      }
      throw error;
    }
  }

  /** `null` only when absent: an unreadable signature must never pass for one never made. */
  async readSidecar(attestationId: RecordId): Promise<string | null> {
    if (!this.reads(attestationId)) {
      throw new RecordNotFoundError(attestationId, this.scope);
    }
    try {
      return (await gitCatFile(this.ctx, `${this.refName}:${sidecarPath(attestationId)}`)).toString("utf8");
    } catch (error) {
      if (isAbsentPathError(error) || (await this.tip()) === null) {
        return null;
      }
      throw error;
    }
  }

  async list(kind: RecordKind): Promise<RecordId[]> {
    const tip = await this.tip();
    if (!tip) {
      return [];
    }
    const entries = await gitLsTree(this.ctx, tip);
    const prefix = `records/${kind}/`;
    return entries
      .filter((entry) => entry.path.startsWith(prefix) && !isSidecarPath(entry.path))
      .map((entry) => idFromPath(entry.path))
      .filter((id) => this.reads(id));
  }

  private pastOwnLandings(tip: string | null): string | null {
    let at = tip;
    for (let next = this.landedOn.get(at ?? ""); next !== undefined; next = this.landedOn.get(at ?? "")) {
      at = next;
    }
    return at;
  }

  /** A planned tip holds across this store's own landings on it, since a plan never races the
   * writes made on its behalf, such as the receipts of the sources it read. */
  async swapRef<T>(
    build: (tip: string | null) => Promise<{ commitSha: string; value: T }>,
    hooks: CasRetryHooks = {},
  ): Promise<T> {
    let landing: { readonly on: string | null; readonly commit: string } | undefined;
    const value = await withCasRetry(
      {
        ctx: this.ctx,
        ref: this.refName,
        ...hooks,
        ...(hooks.planned === undefined ? {} : { planned: { tip: this.pastOwnLandings(hooks.planned.tip) } }),
      },
      async (tip) => {
        const built = await build(tip);
        landing = { on: tip, commit: built.commitSha };
        return built;
      },
    );
    if (landing !== undefined && landing.commit !== landing.on) {
      this.landedOn.set(landing.on ?? "", landing.commit);
    }
    return value;
  }

  /** Two processes for the whole walk: `git log` names each changed blob and one `cat-file
   * --batch` answers them by object id, so the walk pays per record rather than per tree level. */
  async *changesSince(cursor: string | null, tip: string): AsyncIterable<CommitChanges> {
    const log = await gitLogChanges(this.ctx, cursor, tip);
    const answers = gitCatFileBatch(
      this.ctx,
      log.flatMap(({ changes }) => changes.flatMap(({ blob }) => (blob === null ? [] : [blob]))),
    );
    try {
      for (const { commit, committedAt, order, changes } of log) {
        const changed: ChangedPath[] = [];
        for (const { path, blob } of changes) {
          if (blob === null) {
            changed.push({ path, bytes: null });
            continue;
          }
          // The batch answers once per blob, so it never ends before the last one.
          const answer = await answers.next();
          if (answer.done) {
            throw unansweredBatchSpec(blob, "it ended first");
          }
          if (answer.value === null) {
            throw unansweredBatchSpec(
              blob,
              `the repository holds no such object, though the log names it at ${path} in ${commit}`,
            );
          }
          changed.push({ path, bytes: answer.value });
        }
        yield { commit, committedAt, order, changed };
      }
    } finally {
      await answers.return();
    }
  }
}

// A batch can hold more records than a process may keep files open, so writes go in chunks.
const WRITES_AT_ONCE = 256;

async function writtenAll(
  files: readonly { readonly path: string; readonly content: Uint8Array | string }[],
): Promise<string[]> {
  for (let at = 0; at < files.length; at += WRITES_AT_ONCE) {
    await Promise.all(files.slice(at, at + WRITES_AT_ONCE).map((file) => writeFile(file.path, file.content)));
  }
  return files.map((file) => file.path);
}
