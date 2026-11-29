import { constants } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import platformPath, { dirname, join, type PlatformPath, posix, resolve } from "node:path";
import type { DigestSet, ReadEntry, ReadingRecord, RecordId, ResourceDescriptor, RunRecipe } from "@musai/records";
import {
  hexOfRecordId,
  linksLeavingTree,
  READS_ANNOTATION,
  rawId,
  readCovers,
  readEntryFor,
  readsOf,
  readsText,
  recordId,
  revertedOf,
  TREE_SUBSTRATE_URI,
} from "@musai/records";
import {
  type GitContext,
  gitCatFileBatch,
  gitCheckoutTree,
  gitLsTree,
  gitNarrowTree,
  gitRevertedTree,
  gitRevParse,
  gitUntrackedFiles,
  gitWorkingTreeTree,
  MUSAI_DIR,
  objectsOutside,
  resolveGitDir,
} from "@musai/store";
import { type CheckoutBinding, type CheckoutBindings, readCheckoutBindings, type StandingRoot } from "./bindings.js";
import { isMusaiBundle } from "./bundle-sniff.js";
import {
  addPathspecs,
  folderContext,
  type LeftOut,
  NO_COMMIT_EXCLUDES,
  readPathspecs,
  screenNoCommitTree,
  workspacesAmong,
} from "./folder.js";
import { RunRefusedError } from "./hygiene.js";
import { localImage } from "./image-engine.js";
import {
  type HeldValue,
  namesProbe,
  probeCheckout,
  probeReadingOf,
  probeSubject,
  probeValueText,
  readsImage,
  resolveProbe,
  subjectText,
} from "./probe.js";

const TREE_SUBSTRATE_NAME = "source";

/** Under a run's scratch, the copy of a narrowed tree the run stands in. */
const READS_COPY_DIR = "reads";

/** Under a run's scratch, the copy of a checkout holding some paths as at a commit. */
const REVERTED_COPY_DIR = "reverted";

function hasDigest(descriptor: ResourceDescriptor): boolean {
  return descriptor.digest !== undefined && Object.keys(descriptor.digest).length > 0;
}

function assertResolvable(descriptor: ResourceDescriptor): void {
  if (descriptor.uri === undefined && !hasDigest(descriptor)) {
    throw new RunRefusedError(`substrate ${JSON.stringify(descriptor)} names neither a locator nor a digest`);
  }
}

export async function fileSubstrate(path: string): Promise<ResourceDescriptor> {
  const bytes = await readFile(path);
  const digest: DigestSet = { sha256: hexOfRecordId(rawId(bytes)) };
  return { uri: `file://${path}`, digest };
}

/** The tree git would commit from a checkout, since a dirty flag cannot tell two dirty states
 * apart. `seed` supplies only modes the disk cannot hold; a locator would cost portability. */
export async function treeSubstrate(
  ctx: GitContext,
  checkoutPath: string,
  seed?: string,
  excluded: readonly string[] = [],
  patterns: readonly string[] = [],
): Promise<ResourceDescriptor> {
  const scratchDir = await mkdtemp(join(tmpdir(), "musai-substrate-"));
  try {
    const treeSha = await gitWorkingTreeTree(ctx, checkoutPath, join(scratchDir, "index"), seed, excluded, patterns);
    const digest: DigestSet = { gitTree: treeSha };
    return { name: TREE_SUBSTRATE_NAME, digest };
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

/** The store objects measured with no workspace to hold them go to: one per operator, so two users
 * on one machine never share a store neither may write. */
export function scratchObjects(): string {
  return join(tmpdir(), `musai-objects-${process.getuid?.() ?? "operator"}`);
}

/** The store a workspace keeps the objects of the trees it measures in, in its local directory. */
export function measuredObjects(localDir: string): string {
  return join(localDir, "objects");
}

/** The context every git call on a bound checkout runs under: its repository's, or a folder's
 * outside any. */
export async function boundContext(binding: CheckoutBinding): Promise<GitContext> {
  const gitDir = await resolveGitDir(binding.directory);
  const objects = binding.objects ?? scratchObjects();
  return gitDir === null ? folderContext(objects) : objectsOutside({ gitDir, operatorConfig: true }, objects);
}

/** Whether a descriptor names a commit, and so a checkout this machine must bind. */
export function namesCommit(descriptor: ResourceDescriptor): boolean {
  return descriptor.digest?.gitCommit !== undefined;
}

export function namesTree(descriptor: ResourceDescriptor): boolean {
  return descriptor.uri === TREE_SUBSTRATE_URI;
}

/** A checkout a relative working directory resolves against: a named commit or a working tree. */
export function namesRoot(descriptor: ResourceDescriptor): boolean {
  return namesCommit(descriptor) || namesTree(descriptor);
}

/** Judges the spelling alone, the one thing a recipe carries to every machine; a symlink out is
 * refused at spawn by its real path. */
export function insideCheckout(workingDirectory: string): boolean {
  const portable = workingDirectory.replaceAll("\\", "/");
  if (posix.isAbsolute(portable) || /^[A-Za-z]:/.test(portable)) {
    return false;
  }
  const normalised = posix.normalize(portable);
  return normalised !== ".." && !normalised.startsWith("../");
}

/** Read only when a substrate names a checkout, a working tree `checkouts.json` leaves unbound
 * standing at `treeRoot`, the repository the caller stands in, and unbound where there is none. */
export async function checkoutBindingsFor(
  substrates: readonly ResourceDescriptor[],
  localDir: string | undefined,
  treeRoot: string | undefined,
): Promise<CheckoutBindings> {
  if (!substrates.some(namesRoot)) {
    return {};
  }
  const objects = localDir === undefined ? {} : { objects: measuredObjects(localDir) };
  const read = localDir === undefined ? {} : await readCheckoutBindings(localDir);
  const bound = Object.fromEntries(Object.entries(read).map(([name, binding]) => [name, { ...binding, ...objects }]));
  const unbound = substrates.filter(
    (descriptor) => namesTree(descriptor) && descriptor.name !== undefined && !Object.hasOwn(bound, descriptor.name),
  );
  if (unbound.length === 0 || treeRoot === undefined) {
    return bound;
  }
  const rooted = { directory: treeRoot, ...objects };
  return { ...bound, ...Object.fromEntries(unbound.map((descriptor) => [descriptor.name!, rooted])) };
}

/** Every directory a run here can stand on: each checkout bound, then `treeRoot`, the working tree
 * an unbound one stands in, where the caller stands in one. */
export async function standingRoots(localDir: string, treeRoot: string | undefined): Promise<readonly StandingRoot[]> {
  const bound = Object.entries(await readCheckoutBindings(localDir)).map(([checkout, { directory }]) => ({
    checkout,
    directory,
  }));
  return treeRoot === undefined ? bound : [...bound, { checkout: null, directory: treeRoot }];
}

export function boundDirectory(checkouts: CheckoutBindings, descriptor: ResourceDescriptor): string | undefined {
  return boundCheckout(checkouts, descriptor)?.directory;
}

function boundCheckout(checkouts: CheckoutBindings, descriptor: ResourceDescriptor): CheckoutBinding | undefined {
  return descriptor.name !== undefined && Object.hasOwn(checkouts, descriptor.name)
    ? checkouts[descriptor.name]!
    : undefined;
}

/** Reads objects, never the working tree, so it answers the same wherever the checkout moved. */
export async function commitTree(checkouts: CheckoutBindings, descriptor: ResourceDescriptor): Promise<string | null> {
  const binding = boundCheckout(checkouts, descriptor);
  const commit = descriptor.digest?.gitCommit;
  if (binding === undefined || commit === undefined) {
    return null;
  }
  return treeOfCommit(await boundContext(binding), commit);
}

function treeOfCommit(ctx: GitContext, commit: string): Promise<string | null> {
  return gitRevParse(ctx, `${commit}^{commit}^{tree}`);
}

/** Measured under the operator's git configuration, so a checkout `git status` calls clean
 * measures as its commit. No refusal names the directory, which a git failure's message holds. */
async function measureCheckout(
  checkouts: CheckoutBindings,
  descriptor: ResourceDescriptor,
): Promise<ResourceDescriptor> {
  const commit = descriptor.digest!.gitCommit!;
  if (descriptor.name === undefined) {
    throw new RunRefusedError(
      `refusing to run: substrate commit ${commit} has no name, so it names no checkout to measure`,
    );
  }
  const name = descriptor.name;
  const binding = boundCheckout(checkouts, descriptor);
  if (binding === undefined) {
    throw new RunRefusedError(
      `refusing to run: substrate ${name} names commit ${commit}, and no directory is bound for it; add it to checkouts.json in the workspace's local directory`,
    );
  }
  const { directory } = binding;
  const ctx = await boundContext(binding);
  const expected = await treeOfCommit(ctx, commit);
  if (expected === null) {
    throw new RunRefusedError(
      `refusing to run: the checkout bound for substrate ${name} does not hold commit ${commit}`,
    );
  }
  let measured: string;
  try {
    measured = (await treeSubstrate(ctx, directory, commit)).digest!.gitTree!;
  } catch {
    throw new RunRefusedError(`refusing to run: the checkout bound for substrate ${name} could not be measured`);
  }
  if (measured !== expected) {
    throw new RunRefusedError(
      `refusing to run: the checkout bound for substrate ${name} is not at commit ${commit}: its tree is ${measured}, and the commit's tree is ${expected}`,
    );
  }
  return { name, digest: { gitCommit: commit, gitTree: measured } };
}

/** `inner` relative to `outer` with `/` separators, `""` where they are one, `null` outside it. */
export async function pathWithin(outer: string, inner: string): Promise<string | null> {
  // Compared as real paths: a symlink on either side would leave the inner path looking outside.
  const real = (path: string) => realpath(path).catch(() => resolve(path));
  return relativeWithin(await real(outer), await real(inner));
}

/** `pathWithin` over paths taken as they stand, under one platform's rules. */
export function relativeWithin(outer: string, inner: string, paths: PlatformPath = platformPath): string | null {
  const inside = paths.relative(outer, inner);
  const leaves = inside === ".." || inside.startsWith(`..${paths.sep}`) || paths.isAbsolute(inside);
  return leaves ? null : inside.replaceAll("\\", "/");
}

/** Each directory a run's records are written into, relative to `tree`, where it sits inside. */
async function recordDirsInside(tree: string, recordDirs: readonly string[]): Promise<string[]> {
  const inside = await Promise.all(recordDirs.map((dir) => pathWithin(tree, dir)));
  return inside.filter((path): path is string => path !== null && path.length > 0);
}

/** Each musai bundle among `untracked`: it carries receipts about the tree, so one written into
 * the tree would move what those receipts read. */
async function untrackedBundles(directory: string, untracked: readonly string[]): Promise<string[]> {
  const bundles: string[] = [];
  for (const path of untracked) {
    if (await isMusaiBundle(join(directory, path))) {
      bundles.push(path);
    }
  }
  return bundles;
}

/** What a tree leaves out, what its measure excludes, and the pathspecs it adds: record
 * directories, workspaces and bundles move with every receipt, and a no-commit tree is screened. */
async function screenTree(
  ctx: GitContext,
  directory: string,
  recordDirs: readonly string[],
  reads: readonly string[] | undefined,
): Promise<{ readonly leftOut: LeftOut[]; readonly excluded: string[]; readonly only: string[] }> {
  const records = await recordDirsInside(directory, recordDirs);
  const untracked = await gitUntrackedFiles(ctx, directory, records, { only: readPathspecs(reads) });
  const workspaces = await workspacesAmong(directory, untracked);
  const unscreened = [...records, ...workspaces];
  const excluded = [
    ...unscreened,
    ...(await untrackedBundles(
      directory,
      untracked.filter((path) => !workspaces.some((workspace) => path.startsWith(`${workspace}/`))),
    )),
  ];
  const housed = workspaces.map((path): LeftOut => ({ path, why: "workspace" }));
  if ((await gitRevParse(ctx, "HEAD")) !== null) {
    return { leftOut: housed, excluded, only: ["."] };
  }
  const scratchDir = await mkdtemp(join(tmpdir(), "musai-screen-"));
  try {
    const { leftOut, files } = await screenNoCommitTree(ctx, directory, unscreened, join(scratchDir, "index"), reads);
    const links = leftOut.filter(({ why }) => why === "link-leaves-folder").map(({ path }) => path);
    const present =
      reads === undefined ? ["."] : reads.filter((read) => files.some((file) => readCovers([read], file)));
    return { leftOut: [...housed, ...leftOut], excluded: [...excluded, ...links], only: addPathspecs(present) };
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

/** What the tree measured at `directory`, narrowed to `reads` where it names them, leaves out,
 * for its user to be told; a repository's own ignore rules are its to choose and go untold. */
export async function leftOutOf(
  binding: CheckoutBinding,
  recordDirs: readonly string[],
  reads?: readonly string[],
): Promise<LeftOut[]> {
  return (await screenTree(await boundContext(binding), binding.directory, recordDirs, reads)).leftOut;
}

/** Measured as a commit-bound checkout is, less what `screenTree` excludes, then narrowed to the
 * paths the substrate names where it names them; a tree with no commit is bounded first. */
async function measureTree(
  checkouts: CheckoutBindings,
  descriptor: ResourceDescriptor,
  recordDirs: readonly string[],
): Promise<ResourceDescriptor> {
  return (await measureScreened(checkouts, descriptor, recordDirs)).measured;
}

/** The measured tree and what its screen left out, from one screen. */
async function measureScreened(
  checkouts: CheckoutBindings,
  descriptor: ResourceDescriptor,
  recordDirs: readonly string[],
): Promise<{ readonly measured: ResourceDescriptor; readonly leftOut: readonly LeftOut[] }> {
  const name = descriptor.name;
  if (name === undefined) {
    throw new RunRefusedError(
      `refusing to run: substrate ${TREE_SUBSTRATE_URI} has no name, so it names no tree to measure`,
    );
  }
  const binding = boundCheckout(checkouts, descriptor);
  if (binding === undefined) {
    throw new RunRefusedError(
      `refusing to run: substrate ${name} names a working tree, and the caller stands in no folder to measure it in; run from inside one`,
    );
  }
  const { directory } = binding;
  const ctx = await boundContext(binding);
  const head = await gitRevParse(ctx, "HEAD");
  const reads = readsOf(descriptor);
  const reverted = revertedOf(descriptor);
  if (reverted !== undefined && (await gitRevParse(ctx, `${reverted.at}^{commit}`)) === null) {
    throw new RunRefusedError(
      `refusing to run: the working tree bound for substrate ${name} holds no commit ${reverted.at}, which the run holds ${reverted.paths.join(", ")} as at; fetch it`,
    );
  }
  let screened: Awaited<ReturnType<typeof screenTree>>;
  try {
    screened = await screenTree(ctx, directory, recordDirs, reads);
  } catch (error) {
    if (error instanceof RunRefusedError) {
      throw error;
    }
    throw new RunRefusedError(`refusing to run: the working tree bound for substrate ${name} could not be measured`);
  }
  const scratchDir = await mkdtemp(join(tmpdir(), "musai-substrate-"));
  try {
    const patterns = head === null ? NO_COMMIT_EXCLUDES : [];
    const index = join(scratchDir, "index");
    const whole = await gitWorkingTreeTree(
      ctx,
      directory,
      index,
      head ?? undefined,
      screened.excluded,
      patterns,
      screened.only,
    );
    const stood =
      reverted === undefined
        ? whole
        : await gitRevertedTree(ctx, whole, reverted.at, reverted.paths, join(scratchDir, "reverted"));
    const measured =
      reads === undefined
        ? stood
        : await gitNarrowTree(ctx, stood, (path) => readCovers(reads, path), join(scratchDir, "narrowed"));
    return { measured: { name, digest: { gitTree: measured } }, leftOut: screened.leftOut };
  } catch {
    throw new RunRefusedError(`refusing to run: the working tree bound for substrate ${name} could not be measured`);
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

/** The commit the caller's checkout stood at as a run measured its tree, and whether that tree is
 * the commit's, narrowed alike: a run on uncommitted edits names the commit they sit on. */
export async function checkoutCommit(
  checkouts: CheckoutBindings,
  declared: ResourceDescriptor,
  resolved: ResourceDescriptor,
): Promise<{ readonly commit: string; readonly clean: boolean } | undefined> {
  const binding = boundCheckout(checkouts, declared);
  const measured = resolved.digest?.gitTree;
  if (!namesTree(declared) || binding === undefined || measured === undefined) {
    return undefined;
  }
  const ctx = await boundContext(binding);
  const commit = await gitRevParse(ctx, "HEAD");
  const committed = commit === null ? null : await gitRevParse(ctx, `${commit}^{tree}`);
  if (commit === null || committed === null) {
    return undefined;
  }
  const reads = readsOf(declared);
  if (reads === undefined) {
    return { commit, clean: committed === measured };
  }
  const scratchDir = await mkdtemp(join(tmpdir(), "musai-commit-"));
  try {
    const narrowed = await gitNarrowTree(ctx, committed, (path) => readCovers(reads, path), join(scratchDir, "index"));
    return { commit, clean: narrowed === measured };
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

/** The narrowed tree checked out under `scratch`, where a run on it stands as a receiver's does,
 * so a read of another path fails here as there; `undefined` for a tree narrowed to nothing. */
export async function checkOutReads(
  checkouts: CheckoutBindings,
  declared: ResourceDescriptor,
  resolved: ResourceDescriptor,
  scratch: string,
): Promise<string | undefined> {
  const binding = boundCheckout(checkouts, declared);
  const tree = resolved.digest?.gitTree;
  if (!namesTree(declared) || readsOf(declared) === undefined || binding === undefined || tree === undefined) {
    return undefined;
  }
  const ctx = await boundContext(binding);
  const leaving = await linksLeaving(ctx, tree);
  if (leaving.length > 0) {
    throw new RunRefusedError(
      `refusing to run: the paths it reads hold ${leaving.map(({ link, why }) => `the link ${link}, which ${why}`).join("; ")}, and the run's copy of them would follow it out; name paths that hold no such link`,
      "invalid-input",
      leaving.map(({ link }) => link),
    );
  }
  const directory = join(scratch, READS_COPY_DIR);
  await mkdir(directory, { recursive: true });
  await gitCheckoutTree(ctx, tree, directory, join(scratch, `${READS_COPY_DIR}.index`));
  return directory;
}

/** The bound checkout copied under `scratch`, cloned where the filesystem can, with the paths the
 * substrate holds as at a commit put back so; `undefined` for a tree holding none so. */
export async function checkOutReverted(
  checkouts: CheckoutBindings,
  declared: ResourceDescriptor,
  scratch: string,
): Promise<string | undefined> {
  const binding = boundCheckout(checkouts, declared);
  const reverted = revertedOf(declared);
  if (!namesTree(declared) || reverted === undefined || binding === undefined) {
    return undefined;
  }
  const ctx = await boundContext(binding);
  const directory = join(scratch, REVERTED_COPY_DIR);
  const workspace = join(binding.directory, MUSAI_DIR);
  await cp(binding.directory, directory, {
    recursive: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
    filter: (source) => source !== workspace,
  });
  for (const path of reverted.paths) {
    await rm(join(directory, path), { recursive: true, force: true });
  }
  const held = await gitNarrowTree(
    ctx,
    `${reverted.at}^{tree}`,
    (path) => readCovers(reverted.paths, path),
    join(scratch, `${REVERTED_COPY_DIR}.narrowed`),
  );
  await gitCheckoutTree(ctx, held, directory, join(scratch, `${REVERTED_COPY_DIR}.index`));
  return directory;
}

/** The links of `tree` that may lead out of it once checked out, by the rule a receiver applies. */
async function linksLeaving(ctx: GitContext, tree: string): Promise<{ readonly link: string; readonly why: string }[]> {
  const links = (await gitLsTree(ctx, tree)).filter(({ mode }) => mode === "120000");
  const targets = new Map<string, string | null>();
  let at = 0;
  for await (const content of gitCatFileBatch(
    ctx,
    links.map(({ sha }) => sha),
  )) {
    targets.set(links[at++]!.path, content === null ? null : utf8OrNull(content));
  }
  return linksLeavingTree(targets);
}

function utf8OrNull(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Each of `reads` under which the tree measured at `binding` holds no file, with why the measure
 * left it out where it did, and the links among them a run's copy would follow out. */
export async function readsWithoutFiles(
  binding: CheckoutBinding,
  recordDirs: readonly string[],
  reads: readonly string[],
): Promise<{
  readonly empty: readonly { readonly path: string; readonly why: LeftOut["why"] | null }[];
  readonly links: readonly { readonly link: string; readonly why: string }[];
}> {
  const ctx = await boundContext(binding);
  const { measured, leftOut } = await measureScreened(
    { [TREE_SUBSTRATE_NAME]: binding },
    { name: TREE_SUBSTRATE_NAME, uri: TREE_SUBSTRATE_URI, annotations: { [READS_ANNOTATION]: readsText(reads) } },
    recordDirs,
  );
  const narrowed = measured.digest!.gitTree!;
  const files = (await gitLsTree(ctx, narrowed)).map(({ path }) => path);
  const empty = reads
    .filter((read) => !files.some((file) => readCovers([read], file)))
    .map((path) => ({
      path,
      why: leftOut.find((left) => readCovers([path], left.path) || readCovers([left.path], path))?.why ?? null,
    }));
  return { empty, links: await linksLeaving(ctx, narrowed) };
}

/** An input read in a working tree: its path's tree from the tree measured as a run's would be,
 * its files from the directory bound for it. */
async function resolveInput(
  checkouts: CheckoutBindings,
  descriptor: ResourceDescriptor,
  recordDirs: readonly string[],
  again: InputAgain = {},
): Promise<ResourceDescriptor> {
  const checkout = probeCheckout(descriptor);
  const binding = checkout === undefined ? undefined : boundCheckout(checkouts, { name: checkout });
  const bound = binding?.directory;
  if (checkout === undefined || binding === undefined || bound === undefined) {
    throw new RunRefusedError(
      `refusing to run: the input ${descriptor.name ?? ""} names no working tree bound here to read it in`,
    );
  }
  let measured: Promise<ResourceDescriptor> | undefined;
  return resolveProbe(
    descriptor,
    {
      image: localImage,
      ...(again.signal === undefined ? {} : { signal: again.signal }),
      file: async (path) => {
        const inside = await pathWithin(bound, join(bound, path));
        if (inside === null || inside === "") {
          throw new RunRefusedError(`refusing to read ${path}: its real path leaves the tree`);
        }
        return readFile(join(bound, path)).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") {
            return null;
          }
          throw new RunRefusedError(`refusing to read ${path}: ${error.code ?? "unreadable"}`);
        });
      },
      ref: async (name) => gitRevParse(await boundContext(binding), name),
      tree: async (path) => {
        measured ??= measureTree(checkouts, { name: checkout, uri: TREE_SUBSTRATE_URI }, recordDirs);
        const tree = (await measured).digest!.gitTree!;
        if (path === ".") {
          return tree;
        }
        return gitRevParse(await boundContext(binding), `${tree}:${path}`);
      },
    },
    again.held,
  );
}

/** What an input read again asks after, and the signal that ends its reading. */
export interface InputAgain {
  readonly held?: HeldValue;
  readonly signal?: AbortSignal;
}

/** An input read again as a run of `substrates` would read it, asking after what it last held. */
export async function rereadInput(
  substrates: readonly ResourceDescriptor[],
  declared: ResourceDescriptor,
  localDir: string | undefined,
  treeRoot: string | undefined,
  again: InputAgain,
): Promise<ResourceDescriptor> {
  const checkouts = await checkoutBindingsFor(substrates, localDir, treeRoot);
  return resolveInput(checkouts, declared, localDir === undefined ? [] : [dirname(localDir)], again);
}

/** Keeps declared positions so the two lists compare entry by entry. A checkout resolves to its
 * name, any commit and its measured tree, never its directory. */
export async function resolveSubstrates(
  declared: readonly ResourceDescriptor[],
  checkouts: CheckoutBindings,
  recordDirs: readonly string[] = [],
): Promise<ResourceDescriptor[]> {
  const resolved: ResourceDescriptor[] = [];
  for (const descriptor of declared) {
    assertResolvable(descriptor);
    if (namesCommit(descriptor)) {
      resolved.push(await measureCheckout(checkouts, descriptor));
      continue;
    }
    if (namesTree(descriptor)) {
      resolved.push(await measureTree(checkouts, descriptor, recordDirs));
      continue;
    }
    if (namesProbe(descriptor)) {
      resolved.push(await resolveInput(checkouts, descriptor, recordDirs));
      continue;
    }
    if (hasDigest(descriptor)) {
      resolved.push({ ...descriptor, digest: { ...descriptor.digest } });
      continue;
    }
    const fileDescriptor = await fileSubstrate(descriptor.uri!.replace(/^file:\/\//, ""));
    resolved.push({ ...descriptor, digest: fileDescriptor.digest });
  }
  return resolved;
}

/** The declared reference, never its digest, so a locator's read moves when it re-resolves. */
export function substrateReadId(declared: ResourceDescriptor): string {
  const reference = declared.uri ?? JSON.stringify(declared.digest ?? {});
  return `substrate:${reference}`;
}

/** The readings a run's inputs make, in declared order; the tree is compared as it measures now,
 * so it is no minted reading. */
export function readingsOfResolved(
  declared: readonly ResourceDescriptor[],
  resolved: readonly ResourceDescriptor[],
): { readonly id: RecordId; readonly reading: ReadingRecord }[] {
  return declared.flatMap((descriptor, index) => {
    const reading = namesProbe(descriptor) ? probeReadingOf(resolved[index]) : null;
    return reading === null ? [] : [{ id: recordId(reading), reading }];
  });
}

/** The read-set entries a run's readings make, under the record-id key. */
export function readingReads(
  declared: readonly ResourceDescriptor[],
  resolved: readonly ResourceDescriptor[],
): ReadEntry[] {
  return readingsOfResolved(declared, resolved).map(({ id }) => readEntryFor(id));
}

/** An image input a run read before it started that names another image now. */
export interface MovedImage {
  readonly subject: string;
  readonly before: string;
  readonly after: string;
}

/** Each image input of `recipe` read again now, against what the run resolved before it started;
 * a tag moved in between pairs the run with neither reading. */
export async function imagesMovedSince(
  recipe: RunRecipe,
  resolved: readonly ResourceDescriptor[],
  localDir: string | undefined,
  treeRoot: string | undefined,
): Promise<MovedImage[]> {
  const images = recipe.substrates.flatMap((descriptor, index) =>
    namesProbe(descriptor) && readsImage(descriptor) ? [{ descriptor, index }] : [],
  );
  if (images.length === 0) {
    return [];
  }
  const declared = images.map(({ descriptor }) => descriptor);
  // An input names the tree it is read beside, so the bindings are the whole recipe's.
  const checkouts = await checkoutBindingsFor(recipe.substrates, localDir, treeRoot);
  const now = await resolveSubstrates(declared, checkouts, localDir === undefined ? [] : [dirname(localDir)]);
  return images.flatMap(({ index }, at) => {
    const before = resolved[index];
    const after = now[at];
    if (before?.digest?.sha256 === after?.digest?.sha256) {
      return [];
    }
    return [
      {
        subject: subjectText(probeSubject(recipe.substrates[index]!) ?? ""),
        before: probeValueText(before),
        after: probeValueText(after),
      },
    ];
  });
}
