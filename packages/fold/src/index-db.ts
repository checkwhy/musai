import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  AttestationRecord,
  ClaimRecord,
  Clock,
  ContributionEntry,
  DigestSet,
  DimensionRegistry,
  ModuleRecord,
  MusaiRecord,
  ReadingRecord,
  RecordKind,
  RuleRecord,
  RulingRecord,
  RunRecord,
  Timestamp,
} from "@musai/records";
import {
  CLOCK_SUBJECT,
  type Conditions,
  DEFENDS_KEY,
  type EventKind,
  hexOfRecordId,
  idFromPath,
  isSidecarPath,
  KernelError,
  kindFromPath,
  type ReadEntry,
  type RecordId,
  RecordRefusedError,
  readStoredRecord,
  recipeOfReadKey,
  type Selector,
  scopeAdmits,
  slotOfReadKey,
} from "@musai/records";
import type { RecordStore } from "@musai/store";
import { applyCommit } from "./apply-commit.js";
import type {
  FoldContributions,
  FoldEngine,
  FoldExtension,
  FoldRefusal,
  FoldRow,
  FoldTable,
} from "./fold-extension.js";
import {
  FOLD_BATCH,
  foldRefusalOf,
  foldRefusalRows,
  foldTableIsCurrent,
  foldTableRows,
  forgetFoldTablesOutside,
  reconcileFoldTables,
  takeFoldTableDown,
} from "./fold-tables.js";
import { latestFirst, latestOf, type Ordered, orderedOf } from "./record-order.js";
import type {
  ContributedRows,
  EventCursor,
  FoldedRecord,
  FoldInterruptEvent,
  IndexedAttestation,
  IndexedClaim,
  IndexedContribution,
  IndexedEvent,
  IndexedEvidenceEdge,
  IndexedModuleInstall,
  IndexedRead,
  IndexedReading,
  IndexedReceipt,
  IndexedRecord,
  IndexedRefusal,
  IndexedRule,
  IndexedRuling,
  IndexedRulingOnSlot,
  IndexedSuccessor,
  QueryDeclaration,
  RefusedRecordPath,
} from "./rows.js";
import { KERNEL_INDEX_TABLES } from "./schema.js";
import { type IndexConnection, type IndexProvider, isNotADatabase, openIndexProvider } from "./sqlite-provider.js";

/** A stored index at another version is rebuilt from the records, never migrated. */
export const INDEX_SCHEMA_VERSION = 33;

/** A plain fold the scope's history left, set aside and folded again to follow the new tip: from
 * the fold set aside at `resumed`, an ancestor of the tip, or from nothing where none is. */
export interface IndexRebuilt {
  readonly folded: string;
  readonly tip: string;
  readonly resumed: string | null;
}

/** How many folds a history left are kept beside the scope's, so a branch switch back is free. */
const SET_ASIDE_FOLDS = 8;

const SET_ASIDE_NAME = /^([0-9a-f]{40}|[0-9a-f]{64})\.sqlite$/;

/** What a receipt read: a performed run's resolved substrates by digest, a computed one's reads. */
function inputsOf(run: RunRecord): string {
  return JSON.stringify("resolved" in run.observation ? run.observation.resolved : run.observation.reads);
}

/** SQLite syncs once per transaction, which costs more than one commit's statements. */
const COMMITS_PER_TRANSACTION = 256;

/** Lands what a failed walk applied, else rolls it back; either way the index is consistent. */
function landAfterFailure(db: IndexConnection): void {
  try {
    db.exec("COMMIT");
  } catch {
    try {
      db.exec("ROLLBACK");
    } catch {
      // No transaction was left open: the engine already rolled it back.
    }
  }
}

const ID_PREFIX = "sha256:";
const RECORD_FILE_HEX = /\/([0-9a-f]{64})\.json$/;

/** A commit's records in the order its writer named, then any it did not name in path order: an
 * id digests the binaries its run resolved, so path order differs between machines. */
function inWrittenOrder<T extends { readonly path: string }>(paths: readonly T[], order: readonly RecordId[]): T[] {
  const rank = new Map(order.map((id, index) => [id.slice(ID_PREFIX.length), index]));
  const rankOf = ({ path }: T) => rank.get(RECORD_FILE_HEX.exec(path)?.[1] ?? "") ?? order.length;
  return [...paths].sort((a, b) => rankOf(a) - rankOf(b) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function groupOf(contributor: IndexedClaim): string | null {
  return (contributor.record as ClaimRecord).exclusiveGroup;
}

function judgedApart(contributors: readonly IndexedClaim[]): boolean {
  const [first, ...rest] = contributors.map(({ record }) => {
    const { conditions, exclusiveGroup } = record as ClaimRecord;
    return { conditions, exclusiveGroup };
  });
  return rest.some((judge) => !isDeepStrictEqual(judge, first));
}

/** A superseded rule record is not live, so a correction is never this conflict. */
export class RuleRecordConflictError extends KernelError {
  constructor(contribution: string, records: readonly RecordId[]) {
    super({
      reason: "declaration-conflict",
      detail:
        `refusing to read the rule record for ${contribution}: ${records.length} current rule records ` +
        `name it (${records.join(", ")}), and nothing decides which of them states its policy`,
      about: [contribution, ...records],
    });
    this.name = "RuleRecordConflictError";
  }
}

/** Two installed modules declaring one contribution id: an id is a content hash, so the lower
 * one names no rightful holder. */
export class ContributionIdConflictError extends KernelError {
  constructor(contribution: string, records: readonly RecordId[]) {
    super({
      reason: "declaration-conflict",
      detail:
        `refusing to resolve ${contribution}: the installed module records ${records.join(", ")} each declare it, ` +
        "and nothing decides which of them answers; reinstall the one that should",
      about: [contribution, ...records],
    });
    this.name = "ContributionIdConflictError";
  }
}

function liveOf<T extends Ordered>(records: readonly T[]): T[] {
  const superseded = new Set(records.flatMap((record) => record.supersedes));
  return records.filter((record) => !superseded.has(record.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** `undefined` where no stamp can be read, which the schema's reset answers. */
function schemaVersionOf(db: IndexConnection): number | undefined {
  try {
    const stamped = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'").get();
    return stamped === undefined
      ? undefined
      : (db.prepare("SELECT version FROM schema_meta WHERE id = 0").get() as { version: number } | undefined)?.version;
  } catch {
    return undefined;
  }
}

/** Every table goes, a contribution's with the kernel's; a contributed table is rebuilt by the
 * fold that reconciles it. */
function resetSchema(db: IndexConnection): void {
  const held = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND substr(name, 1, 7) != 'sqlite_'")
    .all() as Array<{ name: string }>;
  for (const table of new Set([...KERNEL_INDEX_TABLES.keys(), ...held.map(({ name }) => name)])) {
    // Read from the file, not rendered by the kernel, so it is quoted whatever it holds.
    db.exec(`DROP TABLE IF EXISTS "${table.replaceAll('"', '""')}";`);
  }
  for (const statements of KERNEL_INDEX_TABLES.values()) {
    for (const statement of statements) {
      db.exec(statement);
    }
  }
  db.prepare("INSERT INTO schema_meta (id, version) VALUES (0, ?)").run(INDEX_SCHEMA_VERSION);
  db.prepare("INSERT INTO watermark (id, commit_sha) VALUES (0, NULL)").run();
  db.prepare("INSERT INTO walked (id, commit_sha) VALUES (0, NULL)").run();
}

/** The file beside an index whose exclusive transaction one fold of that index holds at a time. */
const FOLD_LOCK_SUFFIX = ".fold-lock";

/** Held per process, not per index: folds of one file inside one process interleave by design. */
const FOLD_LOCKS_HELD = new Map<string, { depth: number }>();

/** A disposable fold over one scope's records, rebuilt from git rather than migrated. */
export class IndexDb {
  private db: IndexConnection;
  private reader: IndexConnection | undefined;
  private readonly provider: IndexProvider;
  private readonly location: string;
  private closed = false;
  private moduleAdmission: (held: IndexedRecord) => boolean = () => true;
  private readonly now: Clock | undefined;
  private readonly onRebuilt: ((rebuilt: IndexRebuilt) => void | Promise<void>) | undefined;

  /** `now` is the instant receipts are read as of, so a run dated after it orders nothing yet;
   * without it, every instant counts. Without `onRebuilt` a history that moved refuses. */
  constructor(location: string = ":memory:", now?: Clock, onRebuilt?: (rebuilt: IndexRebuilt) => void | Promise<void>) {
    this.location = location;
    this.now = now;
    this.onRebuilt = onRebuilt;
    this.provider = openIndexProvider();
    try {
      this.db = this.openAtCurrentSchema();
    } catch (error) {
      if (location === ":memory:" || !isNotADatabase(error)) {
        throw error;
      }
      // A fold is disposable, so a file that is not a SQLite database is removed and folded anew.
      rmSync(location, { force: true });
      this.db = this.openAtCurrentSchema();
    }
  }

  private openAtCurrentSchema(): IndexConnection {
    const db = this.provider.open(this.location);
    try {
      if (schemaVersionOf(db) !== INDEX_SCHEMA_VERSION) {
        resetSchema(db);
        // A page freed before secure_delete held keeps its bytes until a vacuum rewrites the file.
        db.exec("VACUUM");
      }
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }

  close(): void {
    if (this.closed) {
      return;
    }
    try {
      this.reader?.close();
    } finally {
      this.db.close();
      this.closed = true;
    }
  }

  [Symbol.dispose](): void {
    this.close();
  }

  /** `scratch` is this engine but not this file, so a declaration cannot reach the fold. */
  engine(): FoldEngine {
    return {
      name: this.provider.name,
      capabilities: this.provider.capabilities(),
      scratch: () => this.provider.open(":memory:"),
    };
  }

  /** Runs on a read-only connection, so a write fails at the engine; an omitted parameter binds
   * `NULL`. A surface passing a caller's values through validates them against the schema first. */
  runQuery(declaration: QueryDeclaration, parameters: Record<string, unknown>): unknown[] {
    if (this.closed) {
      throw new Error(`the index at ${this.location} is closed, so it answers no query`);
    }
    this.reader ??= this.provider.openReadOnly(this.location);
    const bound = Object.fromEntries(
      Object.keys(declaration.parameters).map((name) => [name, parameters[name] ?? null]),
    );
    return this.reader.prepare(declaration.statement).all(bound);
  }

  /** A consistent copy of this fold at `path`, which must not exist, and the commit the copy has
   * folded: read from the copy, since another handle may fold on while it is taken. */
  snapshotTo(path: string): string | null {
    this.db.prepare("VACUUM INTO ?").run(path);
    const copy = this.provider.openReadOnly(path);
    try {
      const row = copy.prepare("SELECT commit_sha FROM watermark WHERE id = 0").get() as
        | { commit_sha: string | null }
        | undefined;
      return row?.commit_sha ?? null;
    } finally {
      copy.close();
    }
  }

  /** The last commit this index holds rows of, or `null` before the first. */
  watermark(): string | null {
    const row = this.db.prepare("SELECT commit_sha FROM watermark WHERE id = 0").get() as
      | { commit_sha: string | null }
      | undefined;
    return row?.commit_sha ?? null;
  }

  /** The last commit the walk has passed, held or not. */
  private walked(): string | null {
    const row = this.db.prepare("SELECT commit_sha FROM walked WHERE id = 0").get() as
      | { commit_sha: string | null }
      | undefined;
    return row?.commit_sha ?? null;
  }

  holds(id: RecordId): boolean {
    return this.db.prepare("SELECT 1 FROM records WHERE id = ?").get(id) !== undefined;
  }

  /** Whether `id` landed in `commit` or in a commit before it. */
  landedBy(id: RecordId, commit: string): boolean {
    return (
      this.db
        .prepare(
          "SELECT 1 FROM records JOIN commits ON commits.sha = records.commit_sha " +
            "WHERE records.id = ? AND commits.seq <= (SELECT seq FROM commits WHERE sha = ?)",
        )
        .get(id, commit) !== undefined
    );
  }

  /** The commit `id` landed in, or `undefined` where this fold holds no such record. */
  commitOf(id: RecordId): string | undefined {
    const row = this.db.prepare("SELECT commit_sha FROM records WHERE id = ?").get(id) as
      | { commit_sha: string }
      | undefined;
    return row?.commit_sha;
  }

  /** The body `readStoredRecord` produced at fold, the same form the store reads from git. */
  recordById(id: RecordId): IndexedRecord | undefined {
    const row = this.db.prepare("SELECT record_json FROM records WHERE id = ?").get(id) as
      | { record_json: string }
      | undefined;
    if (row === undefined) {
      return undefined;
    }
    return { id, record: JSON.parse(row.record_json) as MusaiRecord };
  }

  /** Every record of `kind`, by id. */
  recordsOfKind(kind: RecordKind): IndexedRecord[] {
    const rows = this.db
      .prepare("SELECT id, record_json FROM records WHERE kind = ? ORDER BY id ASC")
      .all(kind) as Array<{ id: string; record_json: string }>;
    return rows.map((row) => ({ id: row.id as RecordId, record: JSON.parse(row.record_json) as MusaiRecord }));
  }

  /** Every record the fold holds whose id begins with `hex`, by id. */
  recordsWithHexPrefix(hex: string): IndexedRecord[] {
    const rows = this.db
      .prepare("SELECT id, record_json FROM records WHERE id LIKE ? ORDER BY id ASC")
      .all(`sha256:${hex}%`) as Array<{ id: string; record_json: string }>;
    return rows.map((row) => ({ id: row.id as RecordId, record: JSON.parse(row.record_json) as MusaiRecord }));
  }

  /** Every id a refusal names that begins with `hex`, by id. */
  refusedIdsWithHexPrefix(hex: string): RecordId[] {
    const rows = this.db
      .prepare("SELECT DISTINCT id FROM refusals WHERE id LIKE ? ORDER BY id ASC")
      .all(`sha256:${hex}%`) as Array<{ id: string }>;
    return rows.map((row) => row.id as RecordId);
  }

  /** Of two refusals claiming one id, the first in the log answers, then by path. */
  refusalFor(id: RecordId): IndexedRefusal | undefined {
    const row = this.db
      .prepare(
        "SELECT refusals.commit_sha AS commit_sha, refusals.path AS path, refusals.reason AS reason FROM refusals " +
          "JOIN commits ON commits.sha = refusals.commit_sha WHERE refusals.id = ? " +
          "ORDER BY commits.seq ASC, refusals.path ASC LIMIT 1",
      )
      .get(id) as { commit_sha: string; path: string; reason: string } | undefined;
    if (row === undefined) {
      return undefined;
    }
    return { id, commit: row.commit_sha, path: row.path, reason: row.reason };
  }

  /** The commit time of the commit that landed the latest of `ids`, never a clock read. */
  latestCommitTimeOf(ids: readonly RecordId[]): string | null {
    const row = this.db
      .prepare(
        "SELECT commits.committed_at AS committed_at FROM records " +
          "JOIN commits ON commits.sha = records.commit_sha " +
          `WHERE records.id IN (${ids.map(() => "?").join(", ")}) ` +
          "ORDER BY commits.seq DESC, records.position DESC LIMIT 1",
      )
      .get(...ids) as { committed_at: string } | undefined;
    return row?.committed_at ?? null;
  }

  /** Every claim whose slot or record id carries `hex` right after its algorithm. */
  claimsWithHexPrefix(hex: string): { readonly slot: string; readonly id: RecordId }[] {
    const pattern = `sha256:${hex}%`;
    return this.db
      .prepare("SELECT DISTINCT slot, id FROM claims WHERE slot LIKE ? OR id LIKE ? ORDER BY slot, id")
      .all(pattern, pattern) as { slot: string; id: RecordId }[];
  }

  /** Every slot holding a claim of `type`, in slot order. */
  claimSlotsOfType(type: string): string[] {
    const rows = this.db.prepare("SELECT DISTINCT slot FROM claims WHERE type = ? ORDER BY slot").all(type) as {
      slot: string;
    }[];
    return rows.map((row) => row.slot);
  }

  /** The slots holding a claim of `type` whose rendering is exactly `text`. */
  claimSlotsRendering(type: string, text: string): string[] {
    const rows = this.db
      .prepare("SELECT DISTINCT slot FROM claims WHERE type = ? AND rendering = ? ORDER BY slot")
      .all(type, text) as { slot: string }[];
    return rows.map((row) => row.slot);
  }

  /** The lowest id of the slot's live contributors, an order every clone folds alike. */
  claimAtSlot(slot: string): IndexedClaim | undefined {
    return this.contributorsAtSlot(slot)[0];
  }

  /** The slot's live contributors where their conditions or groups differ, else none: a fork
   * names no claim as current, since no order says which one judges the slot. */
  forkAtSlot(slot: string): IndexedClaim[] {
    const contributors = this.contributorsAtSlot(slot);
    return judgedApart(contributors) ? contributors : [];
  }

  /** Every slot whose live contributors are judged differently, in slot order. */
  forkedSlots(): string[] {
    const rows = this.db
      .prepare(
        "SELECT slot FROM claims WHERE id NOT IN (SELECT predecessor FROM succession) " +
          "GROUP BY slot HAVING COUNT(*) > 1 ORDER BY slot ASC",
      )
      .all() as Array<{ slot: string }>;
    return rows.map((row) => row.slot).filter((slot) => judgedApart(this.contributorsAtSlot(slot)));
  }

  /** The live claims of a type holding every named bare-string condition, in slot order. */
  claimsHolding(type: string, conditions: Readonly<Record<string, string>>): IndexedClaim[] {
    const held = Object.entries(conditions);
    const rows = this.db
      .prepare(
        "SELECT slot, id, type, rendering, record_json FROM claims WHERE type = ? " +
          "AND id NOT IN (SELECT predecessor FROM succession)" +
          held
            .map(() => " AND id IN (SELECT claim_id FROM claim_conditions WHERE type = ? AND name = ? AND value = ?)")
            .join("") +
          " ORDER BY slot ASC, id ASC",
      )
      .all(type, ...held.flatMap(([name, value]) => [type, name, value])) as Array<{
      slot: string;
      id: string;
      type: string;
      rendering: string;
      record_json: string;
    }>;
    return rows.map((row) => ({
      slot: row.slot,
      id: row.id as RecordId,
      type: row.type,
      rendering: row.rendering,
      record: JSON.parse(row.record_json) as MusaiRecord,
    }));
  }

  /** Live contributors by id; a superseded claim stays reachable through `successorsOf`. */
  contributorsAtSlot(slot: string): IndexedClaim[] {
    const rows = this.db
      .prepare(
        "SELECT id, type, rendering, record_json FROM claims WHERE slot = ? " +
          "AND id NOT IN (SELECT predecessor FROM succession) ORDER BY id ASC",
      )
      .all(slot) as Array<{ id: string; type: string; rendering: string; record_json: string }>;
    return rows.map((row) => ({
      slot,
      id: row.id as RecordId,
      type: row.type,
      rendering: row.rendering,
      record: JSON.parse(row.record_json) as MusaiRecord,
    }));
  }

  /** Confirmed against each slot's live contributors, since a superseded one keeps its column. */
  claimsInGroup(group: string): IndexedClaim[] {
    const rows = this.db
      .prepare("SELECT DISTINCT slot FROM claims WHERE exclusive_group = ? ORDER BY slot ASC")
      .all(group) as Array<{ slot: string }>;
    const claims: IndexedClaim[] = [];
    for (const row of rows) {
      const claim = this.contributorsAtSlot(row.slot).find((contributor) => groupOf(contributor) === group);
      if (claim !== undefined) {
        claims.push(claim);
      }
    }
    return claims;
  }

  /** A superseded contributor's edges are left out, lest a correction inherit what it withdrew. */
  evidenceEdgesOf(slot: string): IndexedEvidenceEdge[] {
    const rows = this.db
      .prepare(
        "SELECT run_id, selector, selector_module, selector_parser, selector_version, selector_key, item " +
          "FROM evidence_edges WHERE claim_slot = ? AND record_id NOT IN (SELECT predecessor FROM succession) " +
          "ORDER BY run_id ASC, selector ASC",
      )
      .all(slot) as Array<{
      run_id: string;
      selector: string;
      selector_module: string;
      selector_parser: string;
      selector_version: string;
      selector_key: string;
      item: string;
    }>;
    const seen = new Set<string>();
    const edges: IndexedEvidenceEdge[] = [];
    for (const row of rows) {
      const identity = `${row.run_id}\u0000${row.selector}\u0000${row.item}`;
      if (seen.has(identity)) {
        continue;
      }
      seen.add(identity);
      edges.push({
        run: row.run_id as RecordId,
        selector: {
          module: row.selector_module,
          parser: row.selector_parser,
          version: row.selector_version,
          key: row.selector_key,
        } as Selector,
        item: row.item as RecordId,
      });
    }
    return edges;
  }

  /** A condition on `column` admitting only the records installed names resolve to. */
  private resolvedModuleRecords(
    column: string,
    landed: (id: RecordId) => boolean = () => true,
  ): { condition: string; ids: string[] } {
    const ids = this.installedModuleRecords(landed).map((install) => install.id);
    return { condition: `${column} IN (${ids.map(() => "?").join(", ")})`, ids };
  }

  /** Only the record each installed name resolves to: registries refuse an id two rows share. */
  contributionsOf(kind: string): IndexedContribution[] {
    return this.installedContributionsWhere("contribution_kind", kind);
  }

  contributionsWithId(id: string): IndexedContribution[] {
    return this.installedContributionsWhere("contribution_id", id);
  }

  private installedContributionsWhere(
    column: "contribution_kind" | "contribution_id",
    value: string,
  ): IndexedContribution[] {
    const resolved = this.resolvedModuleRecords("module_record");
    const rows = this.db
      .prepare(
        "SELECT module_record, module_name, module_version, entry_json FROM module_contributions " +
          `WHERE ${column} = ? AND ${resolved.condition} ` +
          "ORDER BY contribution_id ASC, contribution_version ASC, module_record ASC",
      )
      .all(value, ...resolved.ids) as Array<{
      module_record: string;
      module_name: string;
      module_version: string;
      entry_json: string;
    }>;
    return rows.map((row) => ({
      moduleRecord: row.module_record as RecordId,
      moduleName: row.module_name,
      moduleVersion: row.module_version,
      entry: JSON.parse(row.entry_json) as ContributionEntry,
    }));
  }

  /** The latest receipt of a recipe, as `receiptsByRecipe` orders them, in one pass. */
  receiptByRecipe(recipeIdValue: RecordId): IndexedReceipt | undefined {
    return latestOf(this.orderedReceipts(recipeIdValue))?.receipt;
  }

  /** Every receipt for a recipe, the latest first: by what the records carry, never by landing,
   * since a bundle's receiver holds no landing order. */
  receiptsByRecipe(recipeIdValue: RecordId): IndexedReceipt[] {
    return latestFirst(this.orderedReceipts(recipeIdValue)).map(({ receipt }) => receipt);
  }

  /** A receipt's start as the order reads it: one later than `now` counts as no instant, so a run
   * dated ahead ranks with the untimed until its time comes rather than over every honest run. */
  private orderedReceipts(recipeIdValue: RecordId): (Ordered & { readonly receipt: IndexedReceipt })[] {
    const asOf = this.now?.();
    const rows = this.db
      .prepare(
        "SELECT receipts.recipe_id AS recipe_id, receipts.record_id AS record_id, " +
          "receipts.started_at AS started_at, receipts.record_json AS record_json FROM receipts " +
          "JOIN records ON records.id = receipts.record_id WHERE receipts.recipe_id = ?",
      )
      .all(recipeIdValue) as { recipe_id: string; record_id: string; started_at: string | null; record_json: string }[];
    return rows.map((row) => {
      const record = JSON.parse(row.record_json) as RunRecord;
      return {
        id: row.record_id,
        supersedes: record.supersedes,
        instant: asOf !== undefined && row.started_at !== null && row.started_at > asOf ? null : row.started_at,
        receipt: {
          recipeId: row.recipe_id as RecordId,
          recordId: row.record_id as RecordId,
          startedAt: row.started_at as Timestamp | null,
          record,
        },
      };
    });
  }

  /** Every run whose read-set names `key`, by id: one lookup on the key's index. */
  readersOf(key: string): IndexedRead[] {
    const rows = this.db
      .prepare(
        "SELECT reads.reader AS reader, reads.consumed_json AS consumed_json FROM reads " +
          "JOIN records ON records.id = reads.reader WHERE reads.key = ? ORDER BY reads.reader ASC",
      )
      .all(key) as { reader: string; consumed_json: string }[];
    return rows.map((row) => ({
      reader: row.reader as RecordId,
      consumed: JSON.parse(row.consumed_json) as DigestSet,
    }));
  }

  /** The reading of `subject` read latest by the runs started by `now` citing it, never the last to
   * land nor dated by another party's record; one no such run dates goes after, then by id. */
  latestReading(subject: string): IndexedReading | undefined {
    const asOf = this.now?.() ?? null;
    // One timestamp form makes `MAX` over the text the latest instant.
    const rows = this.db
      .prepare(
        "SELECT readings.id AS id, readings.record_json AS record_json, " +
          "MAX(CASE WHEN ? IS NULL OR receipts.started_at <= ? THEN receipts.started_at END) AS instant " +
          "FROM readings JOIN records ON records.id = readings.id " +
          "LEFT JOIN reads ON reads.key = readings.id LEFT JOIN receipts ON receipts.record_id = reads.reader " +
          "WHERE readings.subject = ? GROUP BY readings.id",
      )
      .all(asOf, asOf, subject) as { id: string; record_json: string; instant: string | null }[];
    const latest = latestOf(rows.map((row) => ({ id: row.id, supersedes: [], instant: row.instant, row })));
    return latest === undefined
      ? undefined
      : { id: latest.id as RecordId, record: JSON.parse(latest.row.record_json) as ReadingRecord };
  }

  /** The readings no run's read-set cites and no attestation names, by id: a warning, never
   * evidence, since who read it, when and how is the citing run's. */
  uncitedReadings(): RecordId[] {
    const rows = this.db
      .prepare(
        "SELECT readings.id AS id FROM readings WHERE NOT EXISTS (SELECT 1 FROM reads WHERE reads.key = readings.id) " +
          "AND NOT EXISTS (SELECT 1 FROM attestations WHERE attestations.subject = readings.id) ORDER BY readings.id",
      )
      .all() as { id: string }[];
    return rows.map((row) => row.id as RecordId);
  }

  /** Every reading of `subject`, by id. */
  readingsOf(subject: string): IndexedReading[] {
    const rows = this.db
      .prepare("SELECT id, record_json FROM readings WHERE subject = ? ORDER BY id ASC")
      .all(subject) as { id: string; record_json: string }[];
    return rows.map((row) => ({ id: row.id as RecordId, record: JSON.parse(row.record_json) as ReadingRecord }));
  }

  readingById(id: RecordId): IndexedReading | undefined {
    const row = this.db.prepare("SELECT record_json FROM readings WHERE id = ?").get(id) as
      | { record_json: string }
      | undefined;
    return row === undefined ? undefined : { id, record: JSON.parse(row.record_json) as ReadingRecord };
  }

  /** The claims standing at their slots whose conditions defend `receipt`, in slot order. */
  claimsDefending(receipt: RecordId): IndexedClaim[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT slot FROM claims WHERE json_extract(record_json, '$.conditions.${DEFENDS_KEY}') = ? ORDER BY slot`,
      )
      .all(receipt) as { slot: string }[];
    return rows
      .map((row) => this.claimAtSlot(row.slot))
      .filter((claim): claim is IndexedClaim => {
        const conditions = (claim?.record as { conditions?: Record<string, unknown> } | undefined)?.conditions;
        return conditions?.[DEFENDS_KEY] === receipt;
      });
  }

  /** One hop of a change's reach: the readers of `key` whose read is behind. */
  reachOf(key: string): IndexedRead[] {
    const behind = this.behindAt(key);
    return this.readersOf(key).filter((read) => behind(read.reader, read.consumed));
  }

  /** Whether `reader`'s read is behind: what it read moved, or a newer receipt for it landed. */
  readMoved(reader: RecordId, read: ReadEntry): boolean {
    return this.behindAt(read.key)(reader, read.consumed);
  }

  /** A recipe read is behind where a later receipt read the consumed one's inputs, since a restored
   * tree rightly reuses an older receipt; a slot or a record, where it holds another. */
  private behindAt(key: string): (reader: RecordId, consumed: DigestSet) => boolean {
    const recipe = recipeOfReadKey(key);
    if (recipe !== undefined) {
      const receipts = this.receiptsByRecipe(recipe);
      return (_reader, consumed) => {
        const at = receipts.findIndex(({ recordId: id }) => hexOfRecordId(id) === consumed.sha256);
        if (at === -1) {
          return false;
        }
        const inputs = inputsOf(receipts[at]!.record);
        return receipts.slice(0, at).some(({ record }) => inputsOf(record) === inputs);
      };
    }
    const reading = this.readingById(key as RecordId);
    if (reading?.record.subject === CLOCK_SUBJECT) {
      // Every evaluation reads its own instant, so one claim's later instant moves no other's.
      return () => false;
    }
    if (reading !== undefined) {
      const latest = this.latestReading(reading.record.subject)?.id;
      return (_reader, consumed) => `sha256:${consumed.sha256}` !== latest;
    }
    const held = this.heldAt(key)?.sha256;
    return (_reader, consumed) => consumed.sha256 !== held;
  }

  /** What a slot or record key holds now: the slot's claim, or the record's latest successor. */
  private heldAt(key: string): DigestSet | undefined {
    const slot = slotOfReadKey(key);
    const held = slot === undefined ? this.latestSuccessorOf(key as RecordId) : this.claimAtSlot(slot)?.id;
    return held === undefined ? undefined : { sha256: hexOfRecordId(held) };
  }

  /** Followed by the latest successor in the record order; ids are content, so the chain ends. */
  private latestSuccessorOf(id: RecordId): RecordId | undefined {
    if (this.recordById(id) === undefined) {
      return undefined;
    }
    let held = id;
    for (let next = this.latestSuccessor(held); next !== undefined; next = this.latestSuccessor(held)) {
      held = next;
    }
    return held;
  }

  private latestSuccessor(id: RecordId): RecordId | undefined {
    return latestOf(this.orderedSuccessors(id))?.id as RecordId | undefined;
  }

  private orderedSuccessors(id: RecordId): (Ordered & { readonly kind: RecordKind })[] {
    const rows = this.db
      .prepare(
        "SELECT records.id AS id, records.record_json AS record_json, succession.successor_kind AS kind " +
          "FROM succession JOIN records ON records.id = succession.successor WHERE succession.predecessor = ?",
      )
      .all(id) as Array<{ id: string; record_json: string; kind: string }>;
    return rows.map((row) => ({
      ...orderedOf({ id: row.id, record: JSON.parse(row.record_json) as MusaiRecord }),
      kind: row.kind as RecordKind,
    }));
  }

  /** When each run in the scope began, as its observation records it; an untimed run has none. */
  receiptStarts(): string[] {
    const rows = this.db.prepare("SELECT started_at FROM receipts WHERE started_at IS NOT NULL").all() as {
      started_at: string;
    }[];
    return rows.map((row) => row.started_at);
  }

  /** Only a record an installed name resolves to answers; with `landed`, installed as of the
   * records it holds. */
  contributionById(id: string, landed?: (id: RecordId) => boolean): IndexedContribution | undefined {
    const resolved = this.resolvedModuleRecords("module_contributions.module_record", landed);
    const rows = this.db
      .prepare(
        "SELECT module_contributions.module_record AS module_record, module_contributions.module_name AS module_name, " +
          "module_contributions.module_version AS module_version, module_contributions.entry_json AS entry_json " +
          "FROM module_contributions " +
          "WHERE module_contributions.contribution_id = ? " +
          `AND ${resolved.condition} ` +
          "ORDER BY module_contributions.module_record ASC",
      )
      .all(id, ...resolved.ids) as Array<{
      module_record: string;
      module_name: string;
      module_version: string;
      entry_json: string;
    }>;
    const holders = [...new Set(rows.map((row) => row.module_record as RecordId))];
    if (holders.length > 1) {
      throw new ContributionIdConflictError(id, holders);
    }
    const [row] = rows;
    if (row === undefined) {
      return undefined;
    }
    return {
      moduleRecord: row.module_record as RecordId,
      moduleName: row.module_name,
      moduleVersion: row.module_version,
      entry: JSON.parse(row.entry_json) as ContributionEntry,
    };
  }

  /** Which module records count: the workspace's trust decides, so the fold holds only the answer.
   * Absent, every one counts, as where the trust names no one. */
  admitModules(admits: (held: IndexedRecord) => boolean): void {
    this.moduleAdmission = admits;
  }

  /** Each module record the trust does not admit that declares `contribution`, by id. */
  unadmittedDeclaring(contribution: string): { readonly id: RecordId; readonly name: string }[] {
    const rows = this.db
      .prepare(
        "SELECT DISTINCT module_record, module_name FROM module_contributions WHERE contribution_id = ? ORDER BY module_record",
      )
      .all(contribution) as Array<{ module_record: string; module_name: string }>;
    return rows.flatMap(({ module_record, module_name }) => {
      const held = this.recordById(module_record as RecordId);
      return held === undefined || this.moduleAdmission(held) ? [] : [{ id: held.id, name: module_name }];
    });
  }

  admitsModule(held: IndexedRecord): boolean {
    return this.moduleAdmission(held);
  }

  /** Per name, the one admitted record no other admitted record of it supersedes; a name two such
   * records hold is forked, and resolves to none until an install supersedes both. */
  installedModuleRecords(landed: (id: RecordId) => boolean = () => true): IndexedModuleInstall[] {
    return [...this.moduleRecordsByName(landed)]
      .flatMap(([name, records]) => {
        const live = liveOf(records);
        const held = live.length === 1 ? live[0] : live.length === 0 ? latestOf(records) : undefined;
        return held === undefined ? [] : [{ id: held.id, name, version: (held.record as ModuleRecord).version }];
      })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  /** Each name two live admitted records hold, with them, by name then id. */
  forkedModules(): { readonly name: string; readonly records: readonly RecordId[] }[] {
    return [...this.moduleRecordsByName(() => true)]
      .flatMap(([name, records]) => {
        const live = liveOf(records).map(({ id }) => id as RecordId);
        return live.length > 1 ? [{ name, records: live.sort() }] : [];
      })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  /** The admitted records of module `name` no other supersedes: what a new install replaces. */
  liveModuleRecords(name: string): RecordId[] {
    return liveOf(this.moduleRecordsByName(() => true).get(name) ?? []).map(({ id }) => id as RecordId);
  }

  /** Every admitted record of module `name`, by id: what a new install supersedes, so that no
   * earlier build resurfaces where the trust stops admitting a later one. */
  moduleRecordsNamed(name: string): RecordId[] {
    return (this.moduleRecordsByName(() => true).get(name) ?? []).map(({ id }) => id as RecordId).sort();
  }

  /** A record the trust does not admit is no install, whatever it supersedes. */
  private moduleRecordsByName(landed: (id: RecordId) => boolean): Map<string, (Ordered & IndexedRecord)[]> {
    const byName = new Map<string, (Ordered & IndexedRecord)[]>();
    for (const held of this.recordsOfKind("module")) {
      if (!landed(held.id) || !this.moduleAdmission(held)) {
        continue;
      }
      const { name } = held.record as ModuleRecord;
      byName.set(name, [...(byName.get(name) ?? []), orderedOf(held)]);
    }
    return byName;
  }

  /** Every subject an attestation of `purpose` names, by id. */
  subjectsAttested(purpose: string): RecordId[] {
    const rows = this.db
      .prepare("SELECT DISTINCT subject FROM attestations WHERE purpose = ? ORDER BY subject ASC")
      .all(purpose) as { subject: string }[];
    return rows.map((row) => row.subject as RecordId);
  }

  /** Every purpose answers, revocations included; what one counts for is the caller's. */
  attestationsBySubject(subject: RecordId, principal?: string): IndexedAttestation[] {
    const rows = this.db
      .prepare(
        "SELECT id, record_json FROM attestations WHERE subject = ? AND (? IS NULL OR principal = ?) ORDER BY id ASC",
      )
      .all(subject, principal ?? null, principal ?? null) as Array<{ id: string; record_json: string }>;
    return rows.map((row) => ({ id: row.id as RecordId, record: JSON.parse(row.record_json) as AttestationRecord }));
  }

  /** Every attestation naming `id` in its `supersedes`, whatever its subject. */
  attestationsSuperseding(id: RecordId): IndexedAttestation[] {
    const rows = this.db
      .prepare(
        "SELECT attestations.id AS id, attestations.record_json AS record_json FROM succession " +
          "JOIN attestations ON attestations.id = succession.successor WHERE succession.predecessor = ? " +
          "ORDER BY attestations.id ASC",
      )
      .all(id) as Array<{ id: string; record_json: string }>;
    return rows.map((row) => ({ id: row.id as RecordId, record: JSON.parse(row.record_json) as AttestationRecord }));
  }

  /** Every attestation the fold holds whole whose id begins with `hex`, by id. */
  attestationsWithHexPrefix(hex: string): IndexedAttestation[] {
    const rows = this.db
      .prepare("SELECT id, record_json FROM attestations WHERE id LIKE ? ORDER BY id ASC")
      .all(`sha256:${hex}%`) as Array<{ id: string; record_json: string }>;
    return rows.map((row) => ({ id: row.id as RecordId, record: JSON.parse(row.record_json) as AttestationRecord }));
  }

  /** Every ruling on the slot's live claims, each with the records that name it as a predecessor;
   * which succession retires a ruling is the reader's rule, not the fold's. */
  rulingsFor(slot: string, dimensions: DimensionRegistry): IndexedRulingOnSlot[] {
    const found = new Map<string, IndexedRuling>();
    const claimBound = this.db
      .prepare(
        "SELECT rulings.id AS id, rulings.record_json AS record_json FROM rulings " +
          "JOIN claims ON claims.id = rulings.claim_id WHERE claims.slot = ? " +
          "AND claims.id NOT IN (SELECT predecessor FROM succession)",
      )
      .all(slot) as Array<{ id: string; record_json: string }>;
    for (const row of claimBound) {
      found.set(row.id, { id: row.id as RecordId, record: JSON.parse(row.record_json) as RulingRecord });
    }
    for (const contributor of this.contributorsAtSlot(slot)) {
      const claim = contributor.record as ClaimRecord;
      const typeBound = this.db
        .prepare("SELECT id, over_scope_json, record_json FROM rulings WHERE over_type = ?")
        .all(claim.type) as Array<{ id: string; over_scope_json: string; record_json: string }>;
      for (const row of typeBound) {
        if (scopeAdmits(JSON.parse(row.over_scope_json) as Conditions, claim.conditions, dimensions)) {
          found.set(row.id, { id: row.id as RecordId, record: JSON.parse(row.record_json) as RulingRecord });
        }
      }
    }
    return [...found.values()]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((ruling) => ({
        ...ruling,
        successors: this.successorsOf(ruling.id),
      }));
  }

  /** Two live records naming one contribution throw, since an order over hashes is arbitrary. */
  ruleFor(contribution: string): IndexedRule | undefined {
    const rows = this.db
      .prepare(
        "SELECT id, record_json FROM rules WHERE contribution = ? " +
          "AND id NOT IN (SELECT predecessor FROM succession) ORDER BY id ASC",
      )
      .all(contribution) as Array<{ id: string; record_json: string }>;
    if (rows.length > 1) {
      throw new RuleRecordConflictError(
        contribution,
        rows.map((row) => row.id as RecordId),
      );
    }
    const [row] = rows;
    return row === undefined
      ? undefined
      : { id: row.id as RecordId, record: JSON.parse(row.record_json) as RuleRecord };
  }

  /** The earliest first in the record order, the order a fork's first succession is read from. */
  successorsOf(id: RecordId): IndexedSuccessor[] {
    return latestFirst(this.orderedSuccessors(id))
      .reverse()
      .map((row) => ({ successor: row.id as RecordId, kind: row.kind }));
  }

  /** Recorded rather than thrown: one bad path must not stop every later read, nor disappear. */
  refusals(): IndexedRefusal[] {
    const rows = this.db
      .prepare(
        "SELECT refusals.commit_sha AS commit_sha, refusals.path AS path, refusals.id AS id, " +
          "refusals.reason AS reason FROM refusals JOIN commits ON commits.sha = refusals.commit_sha " +
          "ORDER BY commits.seq ASC, refusals.path ASC",
      )
      .all() as Array<{ commit_sha: string; path: string; id: string | null; reason: string }>;
    return rows.map((row) => ({
      id: row.id as RecordId | null,
      commit: row.commit_sha,
      path: row.path,
      reason: row.reason,
    }));
  }

  /** Each stays until its declaration is re-pinned or goes away. */
  foldRefusals(): FoldRefusal[] {
    return [...foldRefusalRows(this.db).values()];
  }

  /** A declaration stands whether or not its table was built, so a reader checks this first. */
  foldTablesHeld(): ReadonlySet<string> {
    return new Set(foldTableRows(this.db).keys());
  }

  /** Unsettled where no refusal explains the absence; derived from the fold, not from this pass. */
  absentFoldTables(declared: readonly FoldTable[]): FoldRefusal[] {
    const held = this.foldTablesHeld();
    const written = foldRefusalRows(this.db);
    const absent: FoldRefusal[] = [];
    for (const table of declared) {
      if (held.has(table.name)) {
        continue;
      }
      absent.push(
        written.get(table.name) ?? {
          name: table.name,
          contributionId: table.contributionId,
          moduleRecord: table.moduleRecord,
          version: table.version,
          reason:
            `the table ${table.name}, contributed at ${table.contributionId}, is not in this fold: ` +
            "its row function did not answer here, and the next open tries again",
          settled: false,
        },
      );
    }
    return absent;
  }

  /** Events past `after` in log order; `undefined` when no held commit matches, rather than
   * silently answering from the start. */
  eventsAfter(after?: EventCursor): IndexedEvent[] | undefined {
    let seq = -1;
    if (after !== undefined) {
      const row = this.db.prepare("SELECT seq FROM commits WHERE sha = ?").get(after.commit) as
        | { seq: number }
        | undefined;
      if (row === undefined) {
        return undefined;
      }
      seq = row.seq;
    }
    // A `NULL` position matches no event of the cursor's own commit.
    const rows = this.db
      .prepare(
        "SELECT events.kind AS kind, events.about AS about, events.record_id AS record_id, " +
          "events.commit_sha AS commit_sha, commits.seq AS seq " +
          "FROM events JOIN commits ON events.commit_sha = commits.sha " +
          "WHERE commits.seq > ? OR (commits.seq = ? AND events.position > ?) " +
          "ORDER BY commits.seq ASC, events.position ASC",
      )
      .all(seq, seq, after?.position ?? null) as Array<{
      kind: string;
      about: string;
      record_id: string;
      commit_sha: string;
      seq: number;
    }>;
    return rows.map((row) => ({
      kind: row.kind as EventKind,
      about: row.about,
      recordId: row.record_id as RecordId,
      commit: row.commit_sha,
      seq: row.seq,
    }));
  }

  /** The watermark advances with each commit's rows. Declarations are read again after the walk,
   * so a table declared by a commit this pass folded is built in the same pass. */
  async fold(
    store: RecordStore,
    onStep?: (event: FoldInterruptEvent) => void,
    contributions?: FoldContributions,
  ): Promise<void> {
    await this.exclusively(() => this.foldAlone(store, onStep, contributions));
  }

  /** Runs `work` under this file's fold lock: a write folding what it landed under it leaves no
   * commit for another process's fold to walk without the module tables. */
  async exclusively<T>(work: () => Promise<T>): Promise<T> {
    if (this.location === ":memory:") {
      return work();
    }
    const lockPath = this.location + FOLD_LOCK_SUFFIX;
    const held = FOLD_LOCKS_HELD.get(lockPath);
    if (held !== undefined) {
      held.depth += 1;
      try {
        return await work();
      } finally {
        held.depth -= 1;
      }
    }
    const lock = this.provider.open(lockPath);
    try {
      lock.exec("BEGIN EXCLUSIVE");
      FOLD_LOCKS_HELD.set(lockPath, { depth: 1 });
      try {
        return await work();
      } finally {
        FOLD_LOCKS_HELD.delete(lockPath);
        lock.exec("ROLLBACK");
      }
    } finally {
      lock.close();
    }
  }

  private async foldAlone(
    store: RecordStore,
    onStep: ((event: FoldInterruptEvent) => void) | undefined,
    contributions: FoldContributions | undefined,
  ): Promise<void> {
    const tip = await store.tip();
    if (!tip) {
      return;
    }

    let cursor = this.walked();
    // A plain fold holds nothing the ledger does not, so it starts from any fold of the tip's past.
    const plain = this.onRebuilt !== undefined;
    const left = plain && cursor !== null && cursor !== tip && !(await store.descends(cursor, tip)) ? cursor : null;
    let resumed: string | null = null;
    if (plain && cursor !== tip) {
      resumed = await this.takeUpNearest(store, cursor, left !== null, tip);
      cursor = this.walked();
    }
    if (await this.walksOn(store, cursor, tip)) {
      // A table about to be rebuilt needs no per-record invocation.
      const current =
        contributions === undefined
          ? []
          : contributions.declarations().filter((table) => foldTableIsCurrent(this.db, table));
      const loaded =
        contributions !== undefined && current.length > 0 ? await contributions.extensions(current) : undefined;
      try {
        forgetFoldTablesOutside(this.db, loaded?.extensions ?? []);
        do {
          await this.walk(store, cursor, tip, loaded?.extensions ?? [], onStep);
          cursor = this.walked();
        } while (await this.walksOn(store, cursor, tip));
      } finally {
        await loaded?.close();
      }
    }

    if (contributions !== undefined) {
      await reconcileFoldTables(this.db, contributions);
    }
    if (left !== null) {
      await this.onRebuilt?.({ folded: left, tip, resumed });
    }
  }

  /** Takes up the set-aside fold nearest `tip` among its ancestors where it is nearer than this
   * one, setting this one aside under its walk; a fold `tip` left without one starts empty. */
  private async takeUpNearest(
    store: RecordStore,
    cursor: string | null,
    left: boolean,
    tip: string,
  ): Promise<string | null> {
    if (this.location === ":memory:") {
      if (left) {
        this.forgetHistory();
      }
      return null;
    }
    const aside = join(dirname(this.location), "set-aside");
    let held: string[];
    try {
      held = readdirSync(aside).flatMap((name) => SET_ASIDE_NAME.exec(name)?.[1] ?? []);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
      held = [];
    }
    let nearest: string | null = left || cursor === null ? null : cursor;
    for (const commit of held) {
      if (
        commit !== cursor &&
        (await store.descends(commit, tip)) &&
        (nearest === null || (await store.descends(nearest, commit)))
      ) {
        nearest = commit;
      }
    }
    if (nearest === cursor && !left) {
      return null;
    }
    this.reader?.close();
    this.reader = undefined;
    this.db.close();
    try {
      mkdirSync(aside, { recursive: true });
      if (cursor === null) {
        rmSync(this.location, { force: true });
      } else {
        renameSync(this.location, join(aside, `${cursor}.sqlite`));
      }
      if (nearest !== null) {
        renameSync(join(aside, `${nearest}.sqlite`), this.location);
      }
    } finally {
      this.db = this.openAtCurrentSchema();
    }
    const kept = readdirSync(aside)
      .filter((name) => SET_ASIDE_NAME.test(name))
      .map((name) => ({ path: join(aside, name), at: statSync(join(aside, name)).mtimeMs }))
      .sort((a, b) => b.at - a.at);
    for (const { path } of kept.slice(SET_ASIDE_FOLDS)) {
      rmSync(path, { force: true });
    }
    return nearest;
  }

  private forgetHistory(): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      resetSchema(this.db);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Whether a walk from `cursor` has anything left to fold: none where another fold walked the
   * file past `tip` along the scope's history. */
  private async walksOn(store: RecordStore, cursor: string | null, tip: string): Promise<boolean> {
    if (cursor === tip) {
      return false;
    }
    if (cursor === null || (await store.descends(cursor, tip))) {
      return true;
    }
    const head = await store.tip();
    if (head !== null && (await store.descends(cursor, head)) && (await store.descends(tip, cursor))) {
      return false;
    }
    throw this.historyMoved(cursor, tip);
  }

  /** Folding on would mix the old history's rows with the new one's. */
  private historyMoved(watermark: string, tip: string): KernelError {
    const remedy =
      this.location === ":memory:"
        ? "fold into a fresh index"
        : "open the workspace again, which refolds it from the new history";
    return new KernelError({
      reason: "record-corrupted",
      detail: `refusing to fold: the scope's tip ${tip} does not descend from the folded commit ${watermark}, so the history moved under the index; ${remedy}`,
      about: [watermark, tip],
    });
  }

  /** A refused table comes down before its commit applies: dropped after, a crash would leave it
   * claiming rows it lacks. */
  private async walk(
    store: RecordStore,
    cursor: string | null,
    tip: string,
    extensions: readonly FoldExtension[],
    onStep?: (event: FoldInterruptEvent) => void,
  ): Promise<void> {
    const refusedTables = new Set<string>();
    let position = cursor;
    let grouped = 0;
    let open = false;
    const land = () => {
      if (open) {
        this.db.exec("COMMIT");
        open = false;
        grouped = 0;
      }
    };
    try {
      for await (const { commit, committedAt, order, changed } of store.changesSince(cursor, tip)) {
        onStep?.({ commit, phase: "before-commit" });
        const recordPaths = inWrittenOrder(
          changed.filter(({ path }) => path.startsWith("records/") && !isSidecarPath(path)),
          order,
        );
        const added: FoldedRecord[] = [];
        const refused: RefusedRecordPath[] = [];
        for (const [position, { path, bytes }] of recordPaths.entries()) {
          let id: RecordId;
          try {
            id = idFromPath(path);
            kindFromPath(path);
          } catch (error) {
            refused.push({
              id: null,
              path,
              reason: error instanceof Error ? error.message : String(error),
            });
            continue;
          }
          if (bytes === null) {
            throw new KernelError({
              reason: "record-corrupted",
              detail: `refusing the history at commit ${commit}: it deletes the record at ${path}, and a record once written is never removed`,
              about: [commit, path],
            });
          }
          try {
            added.push({ id, record: readStoredRecord(bytes, id, kindFromPath(path)), position });
          } catch (error) {
            if (!(error instanceof RecordRefusedError)) {
              throw error;
            }
            refused.push({ id, path, reason: error.because });
          }
        }
        const contributed: ContributedRows[] = [];
        const takenDown: Array<{ table: FoldTable; refusal: FoldRefusal | undefined }> = [];
        // A record already held was answered at its first sighting, the one a backfill sees.
        const unheld = added
          .filter(({ id }) => !this.holds(id))
          .map(({ id, record }) => ({ id, kind: record.kind, record }));
        for (const extension of extensions) {
          if (refusedTables.has(extension.table.name)) {
            continue;
          }
          try {
            for (let at = 0; at < unheld.length; at += FOLD_BATCH) {
              const records = unheld.slice(at, at + FOLD_BATCH);
              const answered = await extension.rows(records);
              records.forEach(({ id }, index) => {
                contributed.push({ table: extension.table, record: id, rows: answered[index] as readonly FoldRow[] });
              });
            }
          } catch (error) {
            refusedTables.add(extension.table.name);
            takenDown.push({ table: extension.table, refusal: foldRefusalOf(extension.table, error) });
          }
        }
        if (takenDown.length > 0) {
          land();
        }
        for (const { table, refusal } of takenDown) {
          takeFoldTableDown(this.db, table.name, refusal);
        }
        if (!open) {
          // Taken whole at the start: a read lock upgraded mid-transaction is refused, not waited.
          this.db.exec("BEGIN IMMEDIATE");
          open = true;
          if (this.walked() !== position) {
            // Another fold walked this file on between two batches; the caller reads where to.
            this.db.exec("ROLLBACK");
            open = false;
            return;
          }
        }
        applyCommit(
          this.db,
          { sha: commit, committedAt },
          added,
          refused,
          contributed.filter(({ table }) => !refusedTables.has(table.name)),
          onStep,
        );
        position = commit;
        grouped += 1;
        if (grouped === COMMITS_PER_TRANSACTION) {
          land();
        }
        if (commit === tip) {
          break;
        }
      }
    } catch (error) {
      if (open) {
        landAfterFailure(this.db);
      }
      throw error;
    }
    land();
  }
}
