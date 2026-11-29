import { mkdir } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import type { Clock, RecordId } from "@musai/records";
import { isRecordId, KernelError } from "@musai/records";
import { execa } from "execa";

/** Every plumbing call names its repository here, never through the working directory. */
export interface GitContext {
  gitDir: string;
  /** Reads the operator's own configuration, so a bound checkout's measurement agrees with what
   * their `git status` calls clean. */
  operatorConfig?: boolean;
  /** Where the call's new objects go, the repository's own read through `alternates`. */
  objects?: { readonly directory: string; readonly alternates: readonly string[] };
}

/** Git's own variables for `ctx.objects`, which `runEnv` strips from what the shell hands in. */
function objectsEnv(ctx: GitContext): Record<string, string> {
  if (ctx.objects === undefined) {
    return {};
  }
  return {
    GIT_OBJECT_DIRECTORY: resolve(ctx.objects.directory),
    GIT_ALTERNATE_OBJECT_DIRECTORIES: ctx.objects.alternates.map((path) => resolve(path)).join(delimiter),
  };
}

export interface TreeEntry {
  mode: "100644" | "040000";
  type: "blob" | "tree";
  sha: string;
  path: string;
}

export interface LsTreeEntry {
  mode: string;
  type: string;
  sha: string;
  path: string;
}

const MUSAI_COMMIT_IDENTITY = {
  name: "Musai Kernel",
  email: "kernel@musai.invalid",
};

/** As `git rev-parse --local-env-vars` lists them; any could point a call at another repository. */
const REPOSITORY_CHANNELS: ReadonlySet<string> = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR",
]);

/** Variables that let the shell, not the call's arguments, shape what a call makes or answers. */
const REPOSITORY_SHAPERS: ReadonlySet<string> = new Set([
  "GIT_DEFAULT_REF_FORMAT",
  "GIT_TEMPLATE_DIR",
  "GIT_ATTR_SOURCE",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_LITERAL_PATHSPECS",
  "GIT_GLOB_PATHSPECS",
  "GIT_NOGLOB_PATHSPECS",
  "GIT_ICASE_PATHSPECS",
  "GIT_REDIRECT_STDIN",
  "GIT_REDIRECT_STDOUT",
  "GIT_REDIRECT_STDERR",
]);

/** The process environment less every channel and shaper. Pinned, it reads no operator or system
 * file: per-user ones point at uncreated paths, as no device name exists on every platform. */
function runEnv(
  configAnchor: string,
  operatorConfig = false,
  extra: Record<string, string> = {},
): Record<string, string> {
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && !REPOSITORY_CHANNELS.has(entry[0]) && !REPOSITORY_SHAPERS.has(entry[0]),
    ),
  );
  // Absence and a held lock are told apart by git's words, which a translation would change.
  const located = { ...inherited, LC_ALL: "C" };
  if (operatorConfig) {
    return { ...located, ...extra };
  }
  return {
    ...located,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(configAnchor, "unwritten-global-config"),
    XDG_CONFIG_HOME: join(configAnchor, "unwritten-xdg-config"),
    ...extra,
  };
}

async function runGit(
  ctx: GitContext,
  args: string[],
  options: { input?: string; env?: Record<string, string>; exact?: boolean; cwd?: string } = {},
): Promise<string> {
  // Resolved first: git runs from inside it, where a relative name would point one level deeper.
  const gitDir = resolve(ctx.gitDir);
  const result = await execa("git", ["--git-dir", gitDir, ...args], {
    cwd: options.cwd ?? gitDir,
    env: runEnv(gitDir, ctx.operatorConfig === true, { ...objectsEnv(ctx), ...options.env }),
    extendEnv: false,
    input: options.input,
    // Content is returned byte for byte; a listing may lose its final newline.
    stripFinalNewline: options.exact !== true,
  });
  return result.stdout;
}

/** `ctx` writing every new object into `objects` and reading the repository's own through an
 * alternate, so working on a checkout writes nothing inside it. */
export async function objectsOutside(ctx: GitContext, objects: string): Promise<GitContext> {
  await mkdir(objects, { recursive: true });
  return { ...ctx, objects: { directory: objects, alternates: [await objectsOf(ctx.gitDir)] } };
}

/** Each git directory's object store, asked once per process: where it lies never moves. */
const objectStores = new Map<string, string>();

async function objectsOf(gitDir: string): Promise<string> {
  const known = objectStores.get(gitDir);
  if (known !== undefined) {
    return known;
  }
  // A linked worktree's own git directory holds no objects; git names where its repository's are.
  const own = resolve(gitDir, await runGit({ gitDir }, ["rev-parse", "--git-path", "objects"]));
  objectStores.set(gitDir, own);
  return own;
}

/** Resolved through git, so a nested checkout or a linked worktree's pointer file answers too. A
 * relative `named` is read against `workingDirectory`. */
export async function resolveGitDir(workingDirectory: string, named?: string): Promise<string | null> {
  try {
    const result = await execa(
      "git",
      [...(named === undefined ? [] : ["--git-dir", named]), "rev-parse", "--absolute-git-dir"],
      {
        cwd: workingDirectory,
        env: runEnv(workingDirectory),
        extendEnv: false,
      },
    );
    return result.stdout.trim();
  } catch {
    return null;
  }
}

/** The top level of the working tree holding `directory`, read as the operator's own git reads it;
 * `null` outside any working tree. */
export async function resolveWorkTree(directory: string): Promise<string | null> {
  try {
    const result = await execa("git", ["rev-parse", "--show-toplevel"], {
      cwd: directory,
      env: runEnv(directory, true),
      extendEnv: false,
    });
    return result.stdout.trim();
  } catch {
    return null;
  }
}

/** The first of `HEAD`'s parentless commits in git's oldest-first walk, the same in every clone
 * and fork; `null` before the first commit. */
export async function gitOldestRootCommit(ctx: GitContext): Promise<string | null> {
  try {
    const roots = await runGit(ctx, ["rev-list", "--max-parents=0", "--reverse", "HEAD"]);
    return roots.split("\n")[0]!.trim() || null;
  } catch {
    return null;
  }
}

export async function gitHashObjectBatch(ctx: GitContext, filePaths: string[]): Promise<string[]> {
  if (filePaths.length === 0) {
    return [];
  }
  const stdout = await runGit(ctx, ["hash-object", "-w", "--stdin-paths"], {
    input: `${filePaths.join("\n")}\n`,
  });
  return stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function treeLines(entries: readonly TreeEntry[]): string {
  return entries.map((entry) => `${entry.mode} ${entry.type} ${entry.sha}\t${entry.path}`).join("\n");
}

export async function gitMkTree(ctx: GitContext, entries: TreeEntry[]): Promise<string> {
  const stdin = treeLines(entries);
  const stdout = await runGit(ctx, ["mktree"], { input: stdin.length > 0 ? `${stdin}\n` : "" });
  return stdout.trim();
}

/** One `mktree --batch` for a run of trees: git answers each tree as it reads it, so a tree may
 * name one written before it. Every tree needs an entry, since a blank line ends a tree. */
async function withMkTreeBatch<T>(
  ctx: GitContext,
  build: (mktree: (entries: readonly TreeEntry[]) => Promise<string>) => Promise<T>,
): Promise<T> {
  const gitDir = resolve(ctx.gitDir);
  const subprocess = execa("git", ["--git-dir", gitDir, "mktree", "--batch"], {
    cwd: gitDir,
    env: runEnv(gitDir, ctx.operatorConfig === true, objectsEnv(ctx)),
    extendEnv: false,
    stdin: "pipe",
    buffer: { stdout: false },
  });
  const ids = subprocess.iterable()[Symbol.asyncIterator]();
  try {
    const built = await build(async (entries) => {
      subprocess.stdin.write(`${treeLines(entries)}\n\n`);
      const id = await ids.next();
      if (id.done === true) {
        throw new KernelError({
          reason: "tool-unavailable",
          detail: "git mktree --batch ended before it answered every tree",
          about: [ctx.gitDir],
        });
      }
      return id.value;
    });
    subprocess.stdin.end();
    await subprocess;
    return built;
  } finally {
    // Ends the child of a build that stopped early; a no-op once it has exited.
    subprocess.kill();
    await subprocess.catch(() => undefined);
  }
}

/** A declared identity, never the configuration's, so one instant mints one commit. */
export async function gitCommitTree(
  ctx: GitContext,
  treeSha: string,
  parents: string[],
  message: string,
  now: Clock,
): Promise<string> {
  const args = ["commit-tree", treeSha];
  for (const parent of parents) {
    args.push("-p", parent);
  }
  const instant = now();
  // On stdin, since a batch's trailer outgrows argv; completed to a line, as `-m` completes it.
  const stdout = await runGit(ctx, args, {
    input: message.endsWith("\n") ? message : `${message}\n`,
    env: {
      GIT_AUTHOR_NAME: MUSAI_COMMIT_IDENTITY.name,
      GIT_AUTHOR_EMAIL: MUSAI_COMMIT_IDENTITY.email,
      GIT_AUTHOR_DATE: instant,
      GIT_COMMITTER_NAME: MUSAI_COMMIT_IDENTITY.name,
      GIT_COMMITTER_EMAIL: MUSAI_COMMIT_IDENTITY.email,
      GIT_COMMITTER_DATE: instant,
    },
  });
  return stdout.trim();
}

/** A commit object written as given, so its author, dates and message survive a rewrite. */
export async function gitWriteCommitObject(ctx: GitContext, raw: string): Promise<string> {
  return (await runGit(ctx, ["hash-object", "-t", "commit", "-w", "--stdin"], { input: raw })).trim();
}

/** Git's refusals for a ref another writer moved, created or locked. Only a lock's `File exists`
 * counts, since any other lock failure is a fault a retry cannot clear. */
const CONTENDED_REF_REJECTION =
  /cannot lock ref '[^']*': (?:is at [0-9a-f]+ but expected [0-9a-f]+|reference already exists|Unable to create '[^']*\.lock': File exists)/;

/** Matched on the message, since every `cat-file` failure exits alike and only this is absence. */
const ABSENT_PATH_REJECTION = /^fatal: [Pp]ath '.+' does not exist in '.+'$/m;

export function isAbsentPathError(error: unknown): boolean {
  const stderr = subprocessStderr(error);
  return stderr !== undefined && ABSENT_PATH_REJECTION.test(stderr);
}

function subprocessStderr(error: unknown): string | undefined {
  if (error && typeof error === "object" && "stderr" in error) {
    const stderr = (error as { stderr: unknown }).stderr;
    return typeof stderr === "string" ? stderr : undefined;
  }
  return undefined;
}

/** Bytes that would split or end a field of the `-z` instruction, checked whatever callers do. */
const REF_INSTRUCTION_FORBIDDEN_PATTERN = /[\0\n]/;

function assertRefIsInstructionSafe(ref: string): void {
  if (REF_INSTRUCTION_FORBIDDEN_PATTERN.test(ref)) {
    throw new RangeError(
      `refusing to build a ref-update instruction for ${JSON.stringify(ref)}: it carries a byte that would separate or terminate one of the instruction's own fields`,
    );
  }
}

/** Answers false only for contention git reports; anything else is rethrown, so a bounded retry
 * never mistakes a permanent fault for contention. */
export async function gitUpdateRefCas(
  ctx: GitContext,
  ref: string,
  newSha: string,
  oldSha: string | null,
): Promise<boolean> {
  assertRefIsInstructionSafe(ref);
  const oldValue = oldSha ?? "0000000000000000000000000000000000000000";
  const instruction = `update ${ref}\0${newSha}\0${oldValue}\0`;
  try {
    await runGit(ctx, ["update-ref", "--stdin", "-z"], { input: instruction });
    return true;
  } catch (error) {
    const stderr = subprocessStderr(error);
    if (stderr && CONTENDED_REF_REJECTION.test(stderr)) {
      return false;
    }
    throw error;
  }
}

/** Deletes `ref` only where it still names `oldSha`; false where git reports contention. */
export async function gitDeleteRefCas(ctx: GitContext, ref: string, oldSha: string): Promise<boolean> {
  assertRefIsInstructionSafe(ref);
  try {
    await runGit(ctx, ["update-ref", "--stdin", "-z"], { input: `delete ${ref}\0${oldSha}\0` });
    return true;
  } catch (error) {
    const stderr = subprocessStderr(error);
    if (stderr && CONTENDED_REF_REJECTION.test(stderr)) {
      return false;
    }
    throw error;
  }
}

/** Every ref under `prefix` with the commit it names, in git's ref order. */
export async function gitForEachRef(
  ctx: GitContext,
  ...prefixes: readonly string[]
): Promise<{ ref: string; sha: string }[]> {
  const listing = await runGit(ctx, ["for-each-ref", "--format=%(objectname) %(refname)", ...prefixes]);
  return listing
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const [sha, ref] = line.split(" ") as [string, string];
      return { ref, sha };
    });
}

/** An object's content byte for byte, by object id or `<tree-ish>:<path>`. */
export async function gitCatFile(ctx: GitContext, objectSpec: string): Promise<Buffer> {
  const stdout = await runGit(ctx, ["cat-file", "-p", objectSpec], { exact: true });
  return Buffer.from(stdout, "utf8");
}

/** Id, type and content length; the newline after the content is not part of it. */
const BATCH_OBJECT_HEADER = /^[0-9a-f]{40} [a-z]+ (\d+)$/;

/** Follows the spec, exactly as sent, when it resolves to no object. */
const BATCH_MISSING_SUFFIX = " missing";

/** A batch that answered a spec with neither an object nor a missing one, or with nothing. */
export function unansweredBatchSpec(spec: string, because: string): KernelError {
  return new KernelError({
    reason: "tool-unavailable",
    detail: `git cat-file --batch did not answer ${spec}: ${because}`,
    about: [spec],
  });
}

/** Slices each answer by the length its header declares, never by line, since content may hold
 * newlines. */
class BatchAnswerReader {
  private readonly specs: readonly string[];
  private pending: Buffer = Buffer.alloc(0);
  /** `null` while the header is awaited. */
  private declared: number | null = null;
  /** Also the index of the spec the next answer is for. */
  private answered = 0;

  constructor(specs: readonly string[]) {
    this.specs = specs;
  }

  /** `null` for a spec git holds nothing at. */
  *push(chunk: Buffer): Generator<Uint8Array | null, void, undefined> {
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    while (this.answered < this.specs.length) {
      if (this.declared === null) {
        const lineEnd = this.pending.indexOf(0x0a);
        if (lineEnd === -1) {
          return;
        }
        const line = this.pending.subarray(0, lineEnd).toString("utf8");
        this.pending = this.pending.subarray(lineEnd + 1);
        const header = BATCH_OBJECT_HEADER.exec(line);
        if (header === null) {
          const spec = this.specs[this.answered]!;
          if (line !== `${spec}${BATCH_MISSING_SUFFIX}`) {
            throw unansweredBatchSpec(
              spec,
              `it printed ${JSON.stringify(line)}, which names neither an object nor a missing one`,
            );
          }
          this.answered += 1;
          yield null;
          continue;
        }
        this.declared = Number(header[1]);
      }
      if (this.pending.length < this.declared + 1) {
        return;
      }
      // Copied, so an answer handed on does not pin the chunk it arrived in.
      const bytes = new Uint8Array(this.pending.subarray(0, this.declared));
      this.pending = this.pending.subarray(this.declared + 1);
      this.declared = null;
      this.answered += 1;
      yield bytes;
    }
  }

  /** Refuses output that ended while a spec still waited on its answer. */
  finish(): void {
    if (this.answered < this.specs.length) {
      throw unansweredBatchSpec(this.specs[this.answered]!, "its output ended first");
    }
  }
}

/** Each spec's bytes in order, `null` for one naming no object. Output is streamed, never
 * collected, so a long history neither fills memory nor deadlocks on the pipe. */
export async function* gitCatFileBatch(
  ctx: GitContext,
  specs: readonly string[],
): AsyncGenerator<Uint8Array | null, void, undefined> {
  if (specs.length === 0) {
    return;
  }
  // Spawned directly, since `runGit`'s string result is not byte-preserving.
  const gitDir = resolve(ctx.gitDir);
  const subprocess = execa("git", ["--git-dir", gitDir, "cat-file", "--batch"], {
    cwd: gitDir,
    env: runEnv(gitDir, false, objectsEnv(ctx)),
    extendEnv: false,
    input: `${specs.join("\n")}\n`,
    encoding: "buffer",
    // Standard error is kept for the message a failure carries.
    buffer: { stdout: false },
  });
  try {
    const reader = new BatchAnswerReader(specs);
    // Iterated before any await, so the stream stays under this reader's back-pressure.
    for await (const chunk of subprocess.stdout) {
      yield* reader.push(chunk);
    }
    await subprocess;
    reader.finish();
  } finally {
    // Ends the child of a reader that stopped early; a no-op once it has exited.
    subprocess.kill();
    await subprocess.catch(() => undefined);
  }
}

/** NUL-terminated, so a path reads as its own bytes rather than as git quotes it. */
export async function gitLsTree(ctx: GitContext, treeish: string): Promise<LsTreeEntry[]> {
  const stdout = await runGit(ctx, ["ls-tree", "-r", "-z", "--full-tree", treeish]);
  return stdout
    .split("\0")
    .filter((line) => line.length > 0)
    .map((line) => {
      const tab = line.indexOf("\t");
      const [mode, type, sha] = line.slice(0, tab).split(" ");
      return { mode: mode!, type: type!, sha: sha!, path: line.slice(tab + 1) };
    });
}

/** The object format is pinned to sha1 at `init`. */
const TREE_ENTRY_ID_BYTES = 20;

/** Refuses any entry but a regular file or a directory, since splicing beside it would carry
 * forward a tree this store never made. */
function parseTreeObject(bytes: Uint8Array, dir: string, base: string): TreeEntry[] {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries: TreeEntry[] = [];
  let offset = 0;
  while (offset < buffer.length) {
    const space = buffer.indexOf(0x20, offset);
    const nul = buffer.indexOf(0x00, space + 1);
    const idEnd = nul + 1 + TREE_ENTRY_ID_BYTES;
    if (space === -1 || nul === -1 || idEnd > buffer.length) {
      throw new KernelError({
        reason: "record-corrupted",
        detail: `refusing the tree at ${dir === "" ? "the root" : dir} of ${base}: its bytes are not a tree object`,
        about: [base, dir],
      });
    }
    const mode = buffer.toString("utf8", offset, space);
    const name = buffer.toString("utf8", space + 1, nul);
    const sha = buffer.toString("hex", nul + 1, idEnd);
    offset = idEnd;
    if (mode === "40000") {
      entries.push({ mode: "040000", type: "tree", sha, path: name });
    } else if (mode === "100644") {
      entries.push({ mode: "100644", type: "blob", sha, path: name });
    } else {
      throw new KernelError({
        reason: "record-corrupted",
        detail: `refusing the tree at ${dir === "" ? "the root" : dir} of ${base}: it holds ${name} with mode ${mode}, which this store never writes`,
        about: [base, dir === "" ? name : `${dir}/${name}`],
      });
    }
  }
  return entries;
}

/** `dir` is `""` at the root. */
function splitTreePath(path: string): { dir: string; name: string } {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? { dir: "", name: path } : { dir: path.slice(0, slash), name: path.slice(slash + 1) };
}

export interface SplicedTree {
  readonly sha: string;
  /** `false` only where every file already sat at its path with its content. */
  readonly changed: boolean;
}

/** `base`'s tree with each file placed at its path, touching only the directories on those paths.
 * It equals `gitBuildTree` over the whole base listing. */
export async function gitSpliceTree(
  ctx: GitContext,
  base: string | null,
  files: readonly { path: string; sha: string }[],
): Promise<SplicedTree> {
  const dirs = new Map<string, Map<string, TreeEntry>>([["", new Map()]]);
  for (const file of files) {
    let { dir } = splitTreePath(file.path);
    for (;;) {
      if (!dirs.has(dir)) {
        dirs.set(dir, new Map());
      }
      if (dir === "") {
        break;
      }
      dir = splitTreePath(dir).dir;
    }
  }
  const touched = [...dirs.keys()];

  if (base !== null) {
    const answers = gitCatFileBatch(
      ctx,
      touched.map((dir) => (dir === "" ? `${base}^{tree}` : `${base}:${dir}`)),
    );
    let index = 0;
    for await (const answer of answers) {
      const dir = touched[index++]!;
      if (answer !== null) {
        const held = dirs.get(dir)!;
        for (const entry of parseTreeObject(answer, dir, base)) {
          held.set(entry.path, entry);
        }
      }
    }
  }

  const before = new Map<string, TreeEntry | undefined>();
  for (const file of files) {
    const { dir, name } = splitTreePath(file.path);
    const held = dirs.get(dir)!;
    if (!before.has(file.path)) {
      before.set(file.path, held.get(name));
    }
    held.set(name, { mode: "100644", type: "blob", sha: file.sha, path: name });
  }
  const changed = [...before].some(([path, entry]) => {
    const { dir, name } = splitTreePath(path);
    return entry?.type !== "blob" || entry.sha !== dirs.get(dir)!.get(name)!.sha;
  });

  // Deepest first, so each directory's tree is written before its parent names it.
  const depthOf = (dir: string) => (dir === "" ? 0 : dir.split("/").length);
  const nested = touched.filter((dir) => dir !== "").sort((a, b) => depthOf(b) - depthOf(a));
  if (nested.length === 0 && dirs.get("")!.size === 0) {
    return { sha: await gitMkTree(ctx, []), changed };
  }
  const sha = await withMkTreeBatch(ctx, async (mktree) => {
    for (const dir of nested) {
      const { dir: parent, name } = splitTreePath(dir);
      const tree = await mktree([...dirs.get(dir)!.values()]);
      dirs.get(parent)!.set(name, { mode: "040000", type: "tree", sha: tree, path: name });
    }
    return mktree([...dirs.get("")!.values()]);
  });
  return { sha, changed };
}

/** The paths `only` names, all of the work tree by default, but `excluded`, taken literally, and
 * what `patterns`, written as git exclude pathspecs, leave out. */
function excludingPathspecs(
  excluded: readonly string[],
  patterns: readonly string[],
  only: readonly string[] = ["."],
): string[] {
  const specs = [...excluded.map((path) => `:(exclude,literal)${path}`), ...patterns];
  return specs.length === 0 && only.length === 1 && only[0] === "." ? [] : ["--", ...only, ...specs];
}

/** Which of `paths` git ignores and the index does not track: `add` leaves them out already, and
 * refuses a pathspec naming one. */
async function ignoredUntracked(
  ctx: GitContext,
  root: string,
  paths: readonly string[],
  env: Record<string, string>,
): Promise<ReadonlySet<string>> {
  if (paths.length === 0) {
    return new Set();
  }
  const input = paths.map((path) => `${path}\0`).join("");
  try {
    const listed = await runGit(ctx, ["--work-tree", root, "check-ignore", "-z", "--stdin"], { env, cwd: root, input });
    return new Set(listed.split("\0").filter((path) => path.length > 0));
  } catch (error) {
    // check-ignore exits 1 where it ignores none of them.
    if ((error as { exitCode?: number }).exitCode === 1) {
      return new Set();
    }
    throw error;
  }
}

/** The tree git would commit from `workTree` less each `excluded` path, in a scratch index. A
 * `seed` commit supplies only modes the disk cannot express, as `core.fileMode=false` does. */
export async function gitWorkingTreeTree(
  ctx: GitContext,
  workTree: string,
  indexFile: string,
  seed?: string,
  excluded: readonly string[] = [],
  patterns: readonly string[] = [],
  only: readonly string[] = ["."],
): Promise<string> {
  // Absolute, since git runs from the work tree and would read a relative one from there again.
  const root = resolve(workTree);
  // Run from the work tree, so `add -A` covers all of it.
  const options = { env: { GIT_INDEX_FILE: indexFile }, cwd: root };
  if (seed !== undefined) {
    await runGit(ctx, ["read-tree", seed], options);
  }
  if (excluded.length > 0) {
    await runGit(
      ctx,
      ["--work-tree", root, "rm", "-r", "--cached", "--quiet", "--ignore-unmatch", "--", ...excluded],
      options,
    );
  }
  if (only.length > 0) {
    const ignored = await ignoredUntracked(ctx, root, excluded, options.env);
    const named = excluded.filter((path) => !ignored.has(path));
    await runGit(ctx, ["--work-tree", root, "add", "-A", ...excludingPathspecs(named, patterns, only)], options);
  }
  const stdout = await runGit(ctx, ["write-tree"], options);
  return stdout.trim();
}

/** The tree holding only the entries of `tree` that `keep` keeps, written through an index of its
 * own at `indexFile`. */
export async function gitNarrowTree(
  ctx: GitContext,
  tree: string,
  keep: (path: string) => boolean,
  indexFile: string,
): Promise<string> {
  const listing = await runGit(ctx, ["ls-tree", "-r", "-z", "--full-tree", tree], { exact: true });
  const kept = listing
    .split("\0")
    .filter((line) => line.length > 0 && keep(line.slice(line.indexOf("\t") + 1)))
    .map((line) => `${line}\0`)
    .join("");
  const options = { env: { GIT_INDEX_FILE: indexFile } };
  await runGit(ctx, ["read-tree", "--empty"], options);
  if (kept.length > 0) {
    await runGit(ctx, ["update-index", "-z", "--index-info"], { ...options, input: kept });
  }
  return (await runGit(ctx, ["write-tree"], options)).trim();
}

/** `tree` with every entry under `paths` as `commit` holds it, absent where `commit` holds none,
 * written through an index of its own at `indexFile`. */
export async function gitRevertedTree(
  ctx: GitContext,
  tree: string,
  commit: string,
  paths: readonly string[],
  indexFile: string,
): Promise<string> {
  const under = (line: string) => {
    const path = line.slice(line.indexOf("\t") + 1);
    return paths.some((outer) => path === outer || path.startsWith(`${outer}/`));
  };
  const entries = async (treeish: string, keep: (line: string) => boolean) =>
    (await runGit(ctx, ["ls-tree", "-r", "-z", "--full-tree", treeish], { exact: true }))
      .split("\0")
      .filter((line) => line.length > 0 && keep(line))
      .map((line) => `${line}\0`);
  const kept = [...(await entries(tree, (line) => !under(line))), ...(await entries(`${commit}^{tree}`, under))].join(
    "",
  );
  const options = { env: { GIT_INDEX_FILE: indexFile } };
  await runGit(ctx, ["read-tree", "--empty"], options);
  if (kept.length > 0) {
    await runGit(ctx, ["update-index", "-z", "--index-info"], { ...options, input: kept });
  }
  return (await runGit(ctx, ["write-tree"], options)).trim();
}

/** The kinds of object a tree reaches, a gitlink's commit aside, which no tree carries. */
const TREE_OBJECT_TYPES = new Set(["tree", "blob"]);

/** Every object `tree` reaches, itself included, each in git's uncompressed loose form,
 * `<type> <size>\0<content>`, whose SHA-1 is its id. */
export async function gitTreeObjects(ctx: GitContext, tree: string): Promise<Map<string, Uint8Array>> {
  const listing = await runGit(ctx, ["ls-tree", "-r", "-t", "-z", "--full-tree", tree]);
  const reached = [
    { type: "tree", sha: tree },
    ...listing
      .split("\0")
      .filter((line) => line.length > 0)
      .map((line) => {
        const [, type, sha] = line.slice(0, line.indexOf("\t")).split(" ");
        return { type: type!, sha: sha! };
      })
      .filter(({ type }) => TREE_OBJECT_TYPES.has(type)),
  ];
  const unique = [...new Map(reached.map((object) => [object.sha, object])).values()];
  const objects = new Map<string, Uint8Array>();
  let at = 0;
  for await (const content of gitCatFileBatch(
    ctx,
    unique.map(({ sha }) => sha),
  )) {
    const { type, sha } = unique[at++]!;
    if (content === null) {
      throw unansweredBatchSpec(sha, "the object is not held here");
    }
    objects.set(sha, Buffer.concat([Buffer.from(`${type} ${content.length}\0`), content]));
  }
  return objects;
}

/** Writes `tree`'s files into `directory`, modes and links as git keeps them, through an index of
 * its own at `indexFile`. */
export async function gitCheckoutTree(
  ctx: GitContext,
  tree: string,
  directory: string,
  indexFile: string,
): Promise<void> {
  const options = { env: { GIT_INDEX_FILE: indexFile }, cwd: resolve(directory) };
  await runGit(ctx, ["read-tree", tree], options);
  await runGit(ctx, ["--work-tree", resolve(directory), "checkout-index", "--all", "--force"], options);
}

/** Each file under `workTree` that the repository neither tracks nor ignores, relative to it. */
export async function gitUntrackedFiles(
  ctx: GitContext,
  workTree: string,
  excluded: readonly string[] = [],
  options: {
    readonly patterns?: readonly string[];
    readonly only?: readonly string[];
    readonly indexFile?: string;
  } = {},
): Promise<string[]> {
  const root = resolve(workTree);
  const pathspecs = excludingPathspecs(excluded, options.patterns ?? [], options.only);
  const args = ["--work-tree", root, "ls-files", "--others", "--exclude-standard", "-z", ...pathspecs];
  const stdout = await runGit(ctx, args, {
    cwd: root,
    exact: true,
    ...(options.indexFile === undefined ? {} : { env: { GIT_INDEX_FILE: options.indexFile } }),
  });
  return stdout.split("\0").filter((path) => path.length > 0);
}

export interface TreeChange {
  readonly status: string;
  readonly path: string;
  /** The blob at `to`, all zeros where `to` holds none. */
  readonly sha: string;
}

/** Every file whose entry differs from `from` to `to`, with git's one-letter status. */
export async function gitDiffTreeRaw(ctx: GitContext, from: string, to: string): Promise<TreeChange[]> {
  const fields = (await runGit(ctx, ["diff-tree", "-r", "-z", "--raw", "--no-renames", from, to])).split("\0");
  const changes: TreeChange[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [, , , sha, status] = fields[index]!.split(" ") as [string, string, string, string, string];
    changes.push({ status, path: fields[index + 1]!, sha });
  }
  return changes;
}

/** The paths, files only, whose entries differ between two trees. */
export async function gitDiffTreePaths(ctx: GitContext, from: string, to: string): Promise<string[]> {
  const stdout = await runGit(ctx, ["diff-tree", "-r", "-z", "--name-only", from, to]);
  return stdout.split("\0").filter((path) => path.length > 0);
}

export async function gitRevParse(ctx: GitContext, ref: string): Promise<string | null> {
  try {
    const stdout = await runGit(ctx, ["rev-parse", "--verify", ref]);
    return stdout.trim();
  } catch {
    return null;
  }
}

/** `merge-base --is-ancestor` answers 1 for "no" and anything else for a failure; an ancestor the
 * repository no longer holds, as after a rewrite was pruned, is no ancestor. */
/** Ancestry between two commit ids, by repository: commits never change, so neither does it. */
const ancestry = new Map<string, boolean>();

const COMMIT_ID = /^[0-9a-f]{40}$/;

/** Answered once per process for two commit ids; a ref or an expression is asked every time. */
export async function gitIsAncestor(ctx: GitContext, ancestor: string, descendant: string): Promise<boolean> {
  const fixed = COMMIT_ID.test(ancestor) && COMMIT_ID.test(descendant);
  const key = `${ctx.gitDir}\u0000${ancestor}\u0000${descendant}`;
  const known = fixed ? ancestry.get(key) : undefined;
  if (known !== undefined) {
    return known;
  }
  const answer = await askIsAncestor(ctx, ancestor, descendant);
  if (fixed && answer) {
    ancestry.set(key, answer);
  }
  return answer;
}

async function askIsAncestor(ctx: GitContext, ancestor: string, descendant: string): Promise<boolean> {
  try {
    await runGit(ctx, ["merge-base", "--is-ancestor", ancestor, descendant]);
    return true;
  } catch (error) {
    if ((error as { exitCode?: number }).exitCode === 1) {
      return false;
    }
    if ((await gitRevParse(ctx, `${ancestor}^{commit}`)) === null) {
      return false;
    }
    throw error;
  }
}

/** Loose objects alone: `count-objects` reads no pack, so the count costs one spawn. */
export async function gitLooseObjectCount(ctx: GitContext): Promise<number> {
  return Number.parseInt(await runGit(ctx, ["count-objects"]), 10);
}

/** Packs what refs reach and prunes nothing, so an object a concurrent write has not yet pointed a
 * ref at survives; `false` where another collection holds git's own lock. */
export async function gitPackWithoutPruning(ctx: GitContext): Promise<boolean> {
  try {
    await runGit(ctx, ["gc", "--no-prune", "--quiet"]);
    return true;
  } catch (error) {
    if (/gc is already running/.test((error as { stderr?: string }).stderr ?? "")) {
      return false;
    }
    throw error;
  }
}

/** `false` where git finds no repository to answer for. */
export async function gitIsBareRepository(ctx: GitContext): Promise<boolean> {
  try {
    const stdout = await runGit(ctx, ["rev-parse", "--is-bare-repository"]);
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

/** Pinned to sha1, since the store's plumbing and the events cursor carry forty-hex object ids. */
export async function gitInitBare(gitDir: string): Promise<void> {
  await execa("git", ["init", "--quiet", "--bare", "--object-format=sha1", "--initial-branch", "main", gitDir], {
    env: runEnv(gitDir),
    extendEnv: false,
  });
}

/** The repository's own file alone answers; any failure but the key's absence propagates. */
export async function gitConfigLocalGet(ctx: GitContext, key: string): Promise<string | null> {
  try {
    const stdout = await runGit(ctx, ["config", "--local", "--get", key]);
    return stdout.trim();
  } catch (error) {
    if ((error as { exitCode?: number }).exitCode === 1) {
      return null;
    }
    throw error;
  }
}

/** Every refused write exits 255 alike, so git's C-locale message is what marks a held lock. */
const CONFIG_LOCK_HELD = /^error: could not lock config file .+: File exists$/m;

/** `null` when the write landed. */
export async function gitConfigLocalSet(
  ctx: GitContext,
  key: string,
  value: string,
): Promise<{ readonly lockHeld: boolean; readonly account: string } | null> {
  try {
    await runGit(ctx, ["config", "--local", key, value]);
    return null;
  } catch (error) {
    const account = subprocessStderr(error)?.trim() ?? String(error);
    return { lockHeld: CONFIG_LOCK_HELD.test(account), account };
  }
}

/** The trailer naming a commit's record ids in the order its writer wrote them. */
export const ORDER_TRAILER = "Musai-Order";

/** `blob` is `null` for a path the commit deleted. */
export interface CommitPaths {
  commit: string;
  committedAt: string;
  /** Empty for a commit whose message names no order. */
  order: RecordId[];
  changes: { path: string; blob: string | null }[];
}

/** No raw diff line has this shape, which lets one listing carry both. */
const LOG_COMMIT_HEADER = /^([0-9a-f]{40}) (\d+)\t(.*)$/;

const ORDERED_ID = /sha256:[0-9a-f]{64}/g;

/** From the epoch seconds, since git's own ISO rendering of UTC differs between its versions. */
function instantOf(epochSeconds: string): string {
  return new Date(Number(epochSeconds) * 1000).toISOString();
}

function orderedIds(trailer: string): RecordId[] {
  return Array.from(trailer.matchAll(ORDERED_ID), ([id]) => id).filter((id): id is RecordId => isRecordId(id));
}

/** With `--no-renames`, no status carries a score. */
const LOG_RAW_CHANGE = /^:\d{6} \d{6} [0-9a-f]{40} ([0-9a-f]{40}) ([A-Z])\t(.+)$/;

/** One process for the whole range, oldest first. `--no-renames` makes a rename a deletion and an
 * addition, and an unexpected line is refused rather than read as a path. */
export async function gitLogChanges(ctx: GitContext, from: string | null, to: string): Promise<CommitPaths[]> {
  const range = from ? `${from}..${to}` : to;
  const stdout = await runGit(ctx, [
    "log",
    "--no-show-signature",
    // A writer's commits before another's merge of them, whatever either machine's clock said.
    "--topo-order",
    "--reverse",
    "--raw",
    "--no-abbrev",
    "--no-renames",
    `--format=%H %ct%x09%(trailers:key=${ORDER_TRAILER},valueonly,unfold)`,
    "--root",
    range,
  ]);
  const commits: CommitPaths[] = [];
  for (const line of stdout.split("\n")) {
    if (line.length === 0) {
      continue;
    }
    const header = LOG_COMMIT_HEADER.exec(line);
    if (header) {
      commits.push({
        commit: header[1]!,
        committedAt: instantOf(header[2]!),
        order: orderedIds(header[3]!),
        changes: [],
      });
      continue;
    }
    const change = LOG_RAW_CHANGE.exec(line);
    if (change === null) {
      throw new KernelError({
        reason: "tool-unavailable",
        detail: `git log printed ${JSON.stringify(line)}, which is neither a commit nor a raw diff line`,
        about: [range],
      });
    }
    commits[commits.length - 1]!.changes.push({ path: change[3]!, blob: change[2] === "D" ? null : change[1]! });
  }
  return commits;
}

/** The trailer naming the harness session a commit's records were minted for: a label the log
 * carries, signed by no one. */
export const SESSION_TRAILER = "Musai-Session";

/** Each record a commit reachable from `ref` orders, with the session its first commit names; one
 * whose first commit names none is left out. */
export async function gitLogMinting(ctx: GitContext, ref: string): Promise<Map<RecordId, string>> {
  const field = (key: string) => `%(trailers:key=${key},valueonly,unfold)`;
  const stdout = await runGit(ctx, [
    "log",
    "--no-show-signature",
    "--topo-order",
    "--reverse",
    `--format=%x1e${field(ORDER_TRAILER)}%x1f${field(SESSION_TRAILER)}`,
    ref,
  ]);
  const seen = new Set<RecordId>();
  const minted = new Map<RecordId, string>();
  for (const entry of stdout.split("\x1e").slice(1)) {
    const [order = "", session = ""] = entry.split("\x1f").map((value) => value.trim());
    for (const id of orderedIds(order)) {
      if (!seen.has(id) && session !== "") {
        minted.set(id, session);
      }
      seen.add(id);
    }
  }
  return minted;
}

export type EnclosingIgnoreStatus = "ignored" | "not-ignored" | "no-repository";

/** Whether an enclosing working tree's add-everything would stage `path`, asked under the
 * operator's configuration and across filesystems, as that add-everything runs. */
export async function gitCheckIgnored(path: string, from: string = dirname(path)): Promise<EnclosingIgnoreStatus> {
  try {
    await execa("git", ["check-ignore", "--quiet", path], {
      cwd: from,
      env: runEnv(from, true, { GIT_DISCOVERY_ACROSS_FILESYSTEM: "1" }),
      extendEnv: false,
    });
    return "ignored";
  } catch (error) {
    const exitCode = (error as { exitCode?: number }).exitCode;
    return exitCode === 1 ? "not-ignored" : "no-repository";
  }
}

/** What one ref did in an exchange with a remote; a refused ref is never forced. */
export interface RefExchange {
  readonly ref: string;
  readonly status: "new" | "moved" | "current" | "refused";
  /** The commit the ref names after the exchange, or would name, or the one it was refused. */
  readonly tip: string;
}

function unreachable(url: string, error: unknown): KernelError {
  return new KernelError({
    reason: "tool-unavailable",
    about: [url],
    detail: `git could not reach ${url}: ${subprocessStderr(error)?.trim() || String(error)}`,
  });
}

/** Every ref the remote holds matching one of `patterns`, with its commit. */
export async function gitRemoteRefs(
  ctx: GitContext,
  url: string,
  patterns: readonly string[],
): Promise<{ ref: string; sha: string }[]> {
  try {
    return (await runGit(ctx, ["ls-remote", "--refs", url, ...patterns]))
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => {
        const [sha, ref] = line.split("\t") as [string, string];
        return { ref, sha };
      });
  } catch (error) {
    throw unreachable(url, error);
  }
}

/** Git's answer whatever its exit, for a command whose porcelain names what it refused. */
async function runGitAnswering(ctx: GitContext, args: string[]) {
  const gitDir = resolve(ctx.gitDir);
  return execa("git", ["--git-dir", gitDir, ...args], {
    cwd: gitDir,
    env: runEnv(gitDir, ctx.operatorConfig === true, objectsEnv(ctx)),
    extendEnv: false,
    reject: false,
  });
}

/** The fetch porcelain's flags; a ref already current prints no line. */
const FETCH_LINE = /^(.) ([0-9a-f]{40}) ([0-9a-f]{40}) (.+)$/;

/** Fetches each ref into the same name, never forced, so a remote that rewound one is refused. */
export async function gitFetchRefs(
  ctx: GitContext,
  url: string,
  refs: readonly { ref: string; sha: string }[],
  dryRun: boolean,
): Promise<RefExchange[]> {
  if (refs.length === 0) {
    return [];
  }
  const args = ["fetch", "--porcelain", "--no-tags", ...(dryRun ? ["--dry-run"] : []), url];
  const result = await runGitAnswering(ctx, [...args, ...refs.map(({ ref }) => `${ref}:${ref}`)]);
  const lines = new Map(
    result.stdout
      .split("\n")
      .map((line) => FETCH_LINE.exec(line))
      .filter((match) => match !== null)
      .map((match) => [match[4]!, { flag: match[1]!, to: match[3]! }]),
  );
  if (result.exitCode !== 0 && ![...lines.values()].some(({ flag }) => flag === "!")) {
    throw unreachable(url, result);
  }
  return refs.map(({ ref, sha }) => {
    const line = lines.get(ref);
    if (line === undefined) {
      return { ref, status: "current", tip: sha };
    }
    const status = line.flag === "!" ? "refused" : line.flag === "*" ? "new" : "moved";
    return { ref, status, tip: line.to };
  });
}

/** Brings a remote ref's objects here under no name of ours, for a caller that merges them in. */
export async function gitFetchObjects(ctx: GitContext, url: string, ref: string): Promise<void> {
  try {
    await runGit(ctx, ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", url, ref]);
  } catch (error) {
    throw unreachable(url, error);
  }
}

/** The push porcelain's flag, source and destination. */
const PUSH_LINE = /^(.)\t[^:]*:(\S+)\t/;

/** Pushes each local ref to the same name, never forced, so a remote that moved one is refused. */
export async function gitPushRefs(
  ctx: GitContext,
  url: string,
  refs: readonly { ref: string; sha: string }[],
  dryRun: boolean,
): Promise<RefExchange[]> {
  if (refs.length === 0) {
    return [];
  }
  const args = ["push", "--porcelain", "--no-verify", ...(dryRun ? ["--dry-run"] : []), url];
  const result = await runGitAnswering(ctx, [...args, ...refs.map(({ ref }) => `${ref}:${ref}`)]);
  const lines = new Map(
    result.stdout
      .split("\n")
      .map((line) => PUSH_LINE.exec(line))
      .filter((match) => match !== null)
      .map((match) => [match[2]!, match[1]!]),
  );
  if (lines.size === 0) {
    throw unreachable(url, result);
  }
  return refs.map(({ ref, sha }) => {
    const flag = lines.get(ref);
    const status = flag === "!" ? "refused" : flag === "*" ? "new" : flag === "=" ? "current" : "moved";
    return { ref, status, tip: sha };
  });
}
