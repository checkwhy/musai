import { join } from "node:path";
import type { Clock } from "@musai/records";
import { adoptBlobs, BLOBS_REF, GitBlobStore } from "./blob-store.js";
import {
  type MainFileContent,
  readTrustBranch,
  readTrustBranchAt,
  readTrustTip,
  readWorkspaceConfig,
  type TrustBranch,
  type WorkspaceConfig,
  writeMainFiles,
} from "./config.js";
import {
  type GitContext,
  gitCatFile,
  gitFetchObjects,
  gitFetchRefs,
  gitIsAncestor,
  gitLooseObjectCount,
  gitLsTree,
  gitPushRefs,
  gitRemoteRefs,
  gitRevParse,
  isAbsentPathError,
  type LsTreeEntry,
  type RefExchange,
} from "./git.js";
import { initWorkspace, LOCAL_DIR, MUSAI_DIR, type WorkspaceInit } from "./init.js";
import { oneLevelRecordCount, type Relayout, relayoutScope } from "./relayout.js";
import {
  assertScopeAt,
  assertScopeFree,
  claimScopes,
  createScope,
  dropScope,
  listScopes,
  type ScopeTip,
} from "./scopes.js";
import {
  listWriterTips,
  Store,
  type StoreOptions,
  WRITER_REF_PREFIX,
  type WriterTip,
  writerOfRef,
  writerRefName,
} from "./store.js";
import { machineOfWriter } from "./writers.js";

/** One workspace's records, trust branch and blobs, behind which no caller needs git. */
export interface WorkspaceStore {
  /** The directory the store keeps itself in, which no record names. */
  readonly location: string;
  /** Holds what never leaves the machine: the fold, the keys, the bindings. */
  readonly localDir: string;
  scope(options: Omit<StoreOptions, "ctx">): Store;
  scopes(): Promise<ScopeTip[]>;
  writers(): Promise<WriterTip[]>;
  /** Fetches every ref `url` holds of a writer on another machine, never forcing one, and takes
   * its blobs into this store's. */
  fetchOthers(url: string, machine: string, dryRun: boolean, now: Clock): Promise<RefExchange[]>;
  /** Pushes the blobs and every ref of a writer on `machine` to `url`, never forcing one. */
  pushOwn(url: string, machine: string, dryRun: boolean): Promise<RefExchange[]>;
  claimScopes(writer: string): Promise<ScopeTip[]>;
  assertScopeFree(scope: string): Promise<void>;
  createScope(scope: string, at: string): Promise<void>;
  assertScopeAt(scope: string, expectedTip: string): Promise<void>;
  dropScope(scope: string, expectedTip: string): Promise<void>;
  trust(): Promise<TrustBranch>;
  /** The trust branch as it stood at `commit` where that is the tip or below it; `"off-branch"`
   * for a commit this repository holds elsewhere, `null` for one it does not hold. */
  trustAt(commit: string): Promise<TrustBranch | "off-branch" | null>;
  trustTip(): Promise<string>;
  config(): Promise<WorkspaceConfig>;
  writeTrust(files: Readonly<Record<string, MainFileContent>>, now: Clock): Promise<string>;
  readAt(commit: string, path: string): Promise<Uint8Array>;
  /** A file's bytes at `commit`, or `null` where the commit holds nothing at `path`. */
  findAt(commit: string, path: string): Promise<Uint8Array | null>;
  filesAt(commit: string): Promise<LsTreeEntry[]>;
  blobs(now: Clock): GitBlobStore;
  looseObjectCount(): Promise<number>;
  oneLevelRecordCount(scope: string): Promise<number>;
  relayout(scope: string, options: { readonly write: boolean; readonly writer: string }): Promise<Relayout>;
}

/** What a distribution supplies the kernel to open a workspace's store with. */
export interface StoreBackend {
  /** The backend's name, which tells one store driver from another. */
  readonly name: string;
  open(dir: string): WorkspaceStore;
  init(dir: string, options: { now: Clock }): Promise<WorkspaceInit>;
}

class GitWorkspaceStore implements WorkspaceStore {
  readonly location: string;
  readonly localDir: string;
  readonly #ctx: GitContext;
  /** A remote is reached as the operator reaches it, with their credentials and transport. */
  readonly #remote: GitContext;

  constructor(gitDir: string) {
    this.location = gitDir;
    this.localDir = join(gitDir, LOCAL_DIR);
    this.#ctx = { gitDir };
    this.#remote = { gitDir, operatorConfig: true };
  }

  scope(options: Omit<StoreOptions, "ctx">): Store {
    return new Store({ ...options, ctx: this.#ctx });
  }

  scopes(): Promise<ScopeTip[]> {
    return listScopes(this.#ctx);
  }

  writers(): Promise<WriterTip[]> {
    return listWriterTips(this.#ctx);
  }

  /** The blobs come first, so no record arrives here ahead of the bundle it cites. */
  async fetchOthers(url: string, machine: string, dryRun: boolean, now: Clock): Promise<RefExchange[]> {
    const remote = await gitRemoteRefs(this.#remote, url, [`${WRITER_REF_PREFIX}*`, BLOBS_REF]);
    const blobs = remote.find(({ ref }) => ref === BLOBS_REF);
    const theirs = remote.filter(({ ref }) => {
      const named = writerOfRef(ref);
      return named !== null && machineOfWriter(named.writer) !== machine;
    });
    return [
      ...(blobs === undefined ? [] : [await this.fetchBlobs(url, blobs.sha, dryRun, now)]),
      ...(await gitFetchRefs(this.#remote, url, theirs, dryRun)),
    ];
  }

  private async fetchBlobs(url: string, theirs: string, dryRun: boolean, now: Clock): Promise<RefExchange> {
    if (!dryRun) {
      await gitFetchObjects(this.#remote, url, BLOBS_REF);
      return { ref: BLOBS_REF, status: await adoptBlobs(this.#ctx, theirs, now), tip: theirs };
    }
    const tip = await gitRevParse(this.#ctx, BLOBS_REF);
    if (tip === null) {
      return { ref: BLOBS_REF, status: "new", tip: theirs };
    }
    const held =
      tip === theirs ||
      ((await gitRevParse(this.#ctx, `${theirs}^{commit}`)) !== null && (await gitIsAncestor(this.#ctx, theirs, tip)));
    return { ref: BLOBS_REF, status: held ? "current" : "moved", tip: theirs };
  }

  /** The blobs go with the writers' refs, so a peer fetching a record finds its bundle there. */
  async pushOwn(url: string, machine: string, dryRun: boolean): Promise<RefExchange[]> {
    const blobs = await gitRevParse(this.#ctx, BLOBS_REF);
    const mine = (await listWriterTips(this.#ctx))
      .filter(({ writer }) => machineOfWriter(writer) === machine)
      .map(({ writer, scope, tip }) => ({ ref: writerRefName(writer, scope), sha: tip }));
    const pushed = [...(blobs === null ? [] : [{ ref: BLOBS_REF, sha: blobs }]), ...mine];
    return gitPushRefs(this.#remote, url, pushed, dryRun);
  }

  claimScopes(writer: string): Promise<ScopeTip[]> {
    return claimScopes(this.#ctx, writer);
  }

  assertScopeFree(scope: string): Promise<void> {
    return assertScopeFree(this.#ctx, scope);
  }

  createScope(scope: string, at: string): Promise<void> {
    return createScope(this.#ctx, scope, at);
  }

  assertScopeAt(scope: string, expectedTip: string): Promise<void> {
    return assertScopeAt(this.#ctx, scope, expectedTip);
  }

  dropScope(scope: string, expectedTip: string): Promise<void> {
    return dropScope(this.#ctx, scope, expectedTip);
  }

  trust(): Promise<TrustBranch> {
    return readTrustBranch(this.#ctx);
  }

  async trustAt(commit: string): Promise<TrustBranch | "off-branch" | null> {
    if (await gitIsAncestor(this.#ctx, commit, await readTrustTip(this.#ctx))) {
      return readTrustBranchAt(this.#ctx, commit);
    }
    return (await gitRevParse(this.#ctx, `${commit}^{commit}`)) === null ? null : "off-branch";
  }

  trustTip(): Promise<string> {
    return readTrustTip(this.#ctx);
  }

  config(): Promise<WorkspaceConfig> {
    return readWorkspaceConfig(this.#ctx);
  }

  writeTrust(files: Readonly<Record<string, MainFileContent>>, now: Clock): Promise<string> {
    return writeMainFiles(this.#ctx, files, now);
  }

  readAt(commit: string, path: string): Promise<Uint8Array> {
    return gitCatFile(this.#ctx, `${commit}:${path}`);
  }

  async findAt(commit: string, path: string): Promise<Uint8Array | null> {
    try {
      return await this.readAt(commit, path);
    } catch (error) {
      if (isAbsentPathError(error)) {
        return null;
      }
      throw error;
    }
  }

  filesAt(commit: string): Promise<LsTreeEntry[]> {
    return gitLsTree(this.#ctx, commit);
  }

  blobs(now: Clock): GitBlobStore {
    return new GitBlobStore({ ctx: this.#ctx, now });
  }

  looseObjectCount(): Promise<number> {
    return gitLooseObjectCount(this.#ctx);
  }

  oneLevelRecordCount(scope: string): Promise<number> {
    return oneLevelRecordCount(this.#ctx, scope);
  }

  relayout(scope: string, options: { readonly write: boolean; readonly writer: string }): Promise<Relayout> {
    return relayoutScope(this.#ctx, scope, options);
  }
}

/** Git, the store's one backend: a bare repository at `<dir>/.musai`. */
export const GIT_STORE: StoreBackend = {
  name: "git",
  open: (dir) => new GitWorkspaceStore(join(dir, MUSAI_DIR)),
  init: (dir, options) => initWorkspace(dir, options),
};
