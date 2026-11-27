import { type ChildProcess, spawn } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { homedir, constants as osConstants, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import type { ResourceDescriptor, SlotRegistry } from "@musai/records";
import {
  type BindingObservation,
  type Clock,
  DEFAULT_RUN_DEADLINE_SECONDS,
  type IsolationLevel,
  type RunObservation,
  type RunRecipe,
  recipeProblems,
  resolveCoreSlot,
  SIGNAL_EXIT_BASE,
  type SlotLayers,
  timestamp,
  toolingRefusal,
} from "@musai/records";
import { type WorkspaceKey, workspaceKey } from "@musai/store";
import { execa } from "execa";
import { onExit } from "signal-exit";
import {
  authorisedBinary,
  BinaryNotFoundError,
  declaredProgramsPath,
  type RequirementRegistry,
  resolveBinaries,
} from "./binaries.js";
import {
  type BindingsFile,
  bindDeclaredNames,
  type CheckoutBindings,
  type LayerDeclaration,
  readBindings,
  UNRECORDABLE_BINDING_REMEDY,
} from "./bindings.js";
import {
  CONTAINER_MOUNT_ROOT,
  ContainerUnavailableError,
  containerArgv,
  containerEngineAvailable,
  containerName,
  DEFAULT_CONTAINER_ENGINE,
  endContainer,
  endContainerOnExit,
  isContainerImageSubstrate,
} from "./container.js";
import { HERMETIC_SKELETON_DIR, hermeticTree, withMountTable } from "./hermetic.js";
import {
  hygienicEnvironment,
  onHost,
  RunRefusedError,
  refuseEngineClientNames,
  UndeclaredBinaryError,
  withScratch,
} from "./hygiene.js";
import { readMachineTools } from "./machine-tools.js";
import { portableValue, WORKING_ROOT_LABEL } from "./portable.js";
import { imageEnvironment, namesProbe } from "./probe.js";
import {
  descendantsOf,
  holdersOf,
  type ListedProcess,
  outputEnds,
  ProcessTableError,
  signalIfLive,
  signalListed,
  startTimeOf,
} from "./process-table.js";
import { reportedPaths, SANDBOX_EXEC, sandboxReports, streamReports, watchProfile } from "./sandbox.js";
import {
  type BoundSecret,
  refuseSecretInArgv,
  scrubHostPaths,
  scrubOutput,
  secretObservation,
  secretReadId,
} from "./secrets.js";
import { commandLine } from "./shell.js";
import {
  boundDirectory,
  checkOutReads,
  checkOutReverted,
  checkoutBindingsFor,
  checkoutCommit,
  insideCheckout,
  measuredObjects,
  namesRoot,
  namesTree,
  readingReads,
  resolveSubstrates,
} from "./substrate.js";
import {
  beneathIsolation,
  type FoundProgram,
  openedUnder,
  programsSearched,
  type TracedPaths,
  tracedCommand,
} from "./trace.js";
import { tracesIn, withTraceDir } from "./trace-dir.js";

/** The cannot-hold policy the isolation-policy slot resolves to, `refuse` without a registry.
 * `ask` refuses: nothing here can ask a person, and refusing never does less than declared. */
export function containerPolicyFromSlot(
  registry: SlotRegistry | undefined,
  layers: SlotLayers | undefined,
): "refuse" | "degrade" {
  if (registry === undefined) {
    return "refuse";
  }
  const resolution = resolveCoreSlot("isolationPolicy", registry, layers ?? {});
  return resolution.value === "degrade" ? "degrade" : "refuse";
}

export { ContainerUnavailableError } from "./container.js";

function hasDigest(descriptor: ResourceDescriptor): boolean {
  return descriptor.digest !== undefined && Object.keys(descriptor.digest).length > 0;
}

/** A digest or a `file://` locator resolves locally; a moving reference needs `resolveMoving`. */
async function resolveDeclaredSubstrates(
  substrates: readonly ResourceDescriptor[],
  resolveMoving: ((descriptor: ResourceDescriptor) => Promise<ResourceDescriptor>) | undefined,
  checkouts: CheckoutBindings,
  recordDirs: readonly string[],
): Promise<ResourceDescriptor[]> {
  const resolved: ResourceDescriptor[] = [];
  for (const descriptor of substrates) {
    if (
      hasDigest(descriptor) ||
      namesTree(descriptor) ||
      namesProbe(descriptor) ||
      (descriptor.uri?.startsWith("file://") ?? false)
    ) {
      const [local] = await resolveSubstrates([descriptor], checkouts, recordDirs);
      resolved.push(local!);
      continue;
    }
    if (resolveMoving === undefined) {
      throw new RunRefusedError(
        `refusing to run: substrate ${descriptor.uri ?? JSON.stringify(descriptor)} names a moving reference, and no resolver was supplied for it`,
      );
    }
    resolved.push(await resolveMoving(descriptor));
  }
  return resolved;
}

export { RunRefusedError } from "./hygiene.js";

export interface SpawnResult {
  readonly recipe: RunRecipe;
  readonly observation: RunObservation;
  /** Content ids this run read, a secret binding's among them, for dirty propagation. */
  readonly reads: ReadonlySet<string>;
  /** Whether `timeoutMs` ended the run before the recipe's own deadline, which records it. */
  readonly timedOut: boolean;
  /** Under `trace`, what the run found in its tree, and each path as it named it. */
  readonly traced?: TracedPaths;
  /** Under `trace`, each program it ran from its declared `PATH`, and each sought there in vain. */
  readonly tracedPrograms?: { readonly found: readonly FoundProgram[]; readonly absent: readonly string[] };
}

/** A canary's measurement of hygiene nulling, typed here because `canary.ts` imports this. */
export interface HygieneProof {
  readonly channels: readonly { readonly status: "absent" | "denied" | "present" }[];
}

/** How long a run ended at its deadline has to stop before its whole process tree is killed: past a
 * crashing child's core dump, so its own signal still decides its class. */
export const DEADLINE_KILL_GRACE_MS = 5000;

/** A bound secret shorter than this is not scrubbed, so output never becomes substitutions. */
const DEFAULT_SCRUB_MINIMUM_LENGTH = 6;

export interface PerformRecipeOptions {
  /** Where the bindings, checkout and key files live; read only by a recipe that needs one. */
  readonly localDir?: string;
  /** Used in place of the bindings file. A secret flag here can raise a name the recipe
   * declared plain, never lower one it declared secret. */
  readonly bindings?: BindingsFile;
  /** Where the recipe's tree substrate is checked out, which a relative working directory
   * resolves against when the recipe names no checkout. */
  readonly workingRoot?: string;
  /** Where a working tree the recipe names stands when `checkouts.json` binds it nowhere, and
   * never where a recipe naming none runs; absent, `workingRoot`, and with neither, refused. */
  readonly treeRoot?: string;
  /** Directories beyond the workspace's that the run's records are written into, which a working
   * tree holding them is measured without. */
  readonly recordDirs?: readonly string[];
  /** Directories a plain binding's absolute path may sit under, each recorded by its label in
   * place of the directory, so a receipt names no path of this machine. */
  readonly bindingRoots?: Readonly<Record<string, string>>;
  /** The project layer's declaration of each name. */
  readonly layerDeclarations?: ReadonlyMap<string, LayerDeclaration>;
  readonly now?: Clock;
  readonly hygieneProof?: HygieneProof;
  /** Resolves a moving reference through `resolve.ts` without this module needing the store. */
  readonly resolveMovingSubstrate?: (descriptor: ResourceDescriptor) => Promise<ResourceDescriptor>;
  /** The engine binary that runs a declared image. */
  readonly containerEngine?: string;
  /** What a declared image does when no engine can hold it: `refuse` before spawning, or
   * `degrade` to hygiene with both levels recorded. Defaults to the isolation-policy slot. */
  readonly containerPolicy?: "refuse" | "degrade";
  /** The installed modules' slot registry, which the cannot-hold policy resolves against. */
  readonly slotRegistry?: SlotRegistry;
  /** The workspace's layer assignments; empty resolves the slot to its default. */
  readonly slotLayers?: SlotLayers;
  /** Installed modules' declared tooling; a recipe naming an undeclared binary is refused. Unset
   * by the kernel's own infrastructure, which mints no receipt a claim cites. */
  readonly requirementRegistry?: RequirementRegistry;
  /** Programs handed to the run beyond those its recipe names, recorded in its observation by
   * digest and never in its recipe; the registry's workspace tools are handed to it as well. */
  readonly extraTools?: readonly string[];
  /** Bytes written to the child's standard input before it is closed. */
  readonly input?: Uint8Array | string;
  /** How long to wait before ending the run and every process it started; `timedOut` tells that
   * ending apart. */
  readonly timeoutMs?: number;
  /** The paths of the tree a ruling adopted as all a container run reads, which makes it hermetic:
   * inputs add to the tree and never narrow it. */
  readonly declaredSet?: readonly string[];
  /** Runs the command watched on this host to learn what it reads in its tree, as `TraceMode`
   * names the ways. */
  readonly trace?: TraceMode;
  /** Set where the output is a protocol its caller parses, never a receipt's, so its host paths
   * stand as written: a module host's answer reads as the in-process host's does. */
  readonly keepHostPaths?: true;
}

/** How a traced command is watched: under strace where it cannot reach its tracer or where it
 * can, or in a sandbox that reports what it reads, which the command cannot silence. */
export type TraceMode = "isolated" | "unguarded" | "sandboxed";

/** The program a traced run runs under, admitted as any program a recipe names is. */
export const TRACER = "strace";

/** The program that gives a traced run a process namespace of its own, admitted as strace is. */
export const ISOLATOR = "unshare";

function isolationHeldFrom(declared: IsolationLevel, proof: HygieneProof | undefined): IsolationLevel {
  if (declared !== "hygiene" || proof === undefined) {
    return declared;
  }
  const everyChannelNulled = proof.channels.every((entry) => entry.status !== "present");
  return everyChannelNulled ? "hygiene" : "none";
}

/** A child that never started is refused by its error code alone, since the error's message
 * names a host directory. */
export function exitCodeFor(result: { exitCode?: number; signal?: NodeJS.Signals; code?: string }): number {
  if (result.signal !== undefined) {
    const signalNumber = osConstants.signals[result.signal];
    return SIGNAL_EXIT_BASE + signalNumber;
  }
  if (result.exitCode === undefined) {
    throw new RunRefusedError(
      `refusing to record a run that never started: spawning it failed with ${result.code ?? "no error code"}`,
    );
  }
  return result.exitCode;
}

/** A tracked symlink is measured as the target it names, so a working directory reached through
 * one could stand on an unmeasured tree. No refusal names a host path. */
async function refuseEscapingWorkingDirectory(
  hostWorkingDirectory: string,
  checkoutDirectory: string,
  checkoutName: string,
): Promise<void> {
  let real: string;
  let realCheckout: string;
  try {
    [real, realCheckout] = await Promise.all([realpath(hostWorkingDirectory), realpath(checkoutDirectory)]);
  } catch (error) {
    throw new RunRefusedError(
      `refusing to run: the working directory in the checkout bound for substrate ${checkoutName} could not be resolved (${(error as NodeJS.ErrnoException).code ?? "no error code"})`,
    );
  }
  if (real !== realCheckout && !real.startsWith(realCheckout + sep)) {
    throw new RunRefusedError(
      `refusing to run: the working directory resolves outside the checkout bound for substrate ${checkoutName}, so the run would stand on a tree nobody measured`,
    );
  }
}

export function decodeLossy(bytes: Uint8Array): { readonly text: string; readonly lossy: boolean } {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  return { text, lossy: text.includes("�") };
}

/** The workspace's current key, minting the key file when none exists yet. */
export async function currentWorkspaceKey(localDir: string | undefined, now: Clock): Promise<WorkspaceKey> {
  if (localDir === undefined) {
    throw new RunRefusedError(
      "refusing to bind a secret: no workspace local directory was supplied to mint or read its key",
    );
  }
  return workspaceKey(localDir, { now });
}

/** The recipe's program, once a module declares or the workspace admits it, every tool the recipe
 * names and every runner it is spawned under. A binary under test is never tooling. */
export function authorisedProgram(
  recipe: RunRecipe,
  registry: RequirementRegistry | undefined,
  runners: readonly string[] = [],
): string {
  const refusedTooling = toolingRefusal(recipe);
  if (refusedTooling !== null) {
    throw new RunRefusedError(`refusing to run: ${refusedTooling}`);
  }
  const program = recipe.command[0];
  if (program === undefined) {
    throw new RunRefusedError("a recipe's run request must name a command");
  }
  if (registry !== undefined) {
    for (const name of [program, ...(recipe.tooling ?? []), ...runners]) {
      if (authorisedBinary(registry, name) === undefined && !registry.tools.has(name)) {
        throw new UndeclaredBinaryError(name);
      }
    }
  }
  return program;
}

/** Where a recipe's working directory lies on this machine, under the first checkout it names or
 * else the given root, a checkout that is not bound being absent from `checkoutDirectories`. */
function workingPlaceOf(
  recipe: RunRecipe,
  checkouts: CheckoutBindings,
  options: Pick<PerformRecipeOptions, "workingRoot">,
) {
  const checkoutDirectories = recipe.substrates
    .filter(namesRoot)
    .flatMap((descriptor) => boundDirectory(checkouts, descriptor) ?? []);
  const workingRoot = checkoutDirectories.length === 0 ? options.workingRoot : checkoutDirectories[0];
  return { checkoutDirectories, workingRoot, host: resolve(workingRoot ?? "", recipe.workingDirectory) };
}

/** The refusals a recipe earns from its own words, before anything is resolved on this machine. */
function refuseMisdeclared(recipe: RunRecipe, workingRoot: string | undefined): void {
  const shaped = recipeProblems(recipe)[0];
  if (shaped !== undefined) {
    throw new RunRefusedError(`refusing to run ${commandLine(recipe.command)}: ${shaped.detail}`);
  }
  const rootSubstrates = recipe.substrates.filter(namesRoot);
  const rootLabels = rootSubstrates.map(
    (descriptor) => descriptor.name ?? descriptor.uri ?? `commit ${descriptor.digest!.gitCommit}`,
  );
  if (rootSubstrates.length > 0 && !insideCheckout(recipe.workingDirectory)) {
    throw new RunRefusedError(
      `refusing to run: the working directory ${recipe.workingDirectory} leaves the checkout ${rootLabels.join(", ")}, so the run would stand on a tree nobody measured`,
    );
  }
  if (!isAbsolute(recipe.workingDirectory)) {
    if (rootSubstrates.length > 1) {
      throw new RunRefusedError(
        `refusing to run: the working directory ${recipe.workingDirectory} is relative, and the recipe names the checkouts ${rootLabels.join(", ")}, so it names no single root to resolve against`,
      );
    }
    if (rootSubstrates.length === 0 && workingRoot === undefined) {
      throw new RunRefusedError(
        `refusing to run: the working directory ${recipe.workingDirectory} is relative and needs the root of the substrate it is relative to`,
      );
    }
  }
  const declaresImage = recipe.substrates.some(isContainerImageSubstrate);
  if (recipe.isolation === "container" && !declaresImage) {
    throw new RunRefusedError(
      "refusing to run: a recipe declaring container isolation must name exactly one image substrate",
    );
  }
  if (declaresImage) {
    refuseEngineClientNames(recipe.declared);
  }
}

/** The programs a trace in `mode` spawns: strace, and unshare where it isolates the command; a
 * sandboxed one runs macOS's own sandbox-exec by its path. */
function tracerPrograms(mode: TraceMode): string[] {
  return mode === "sandboxed" ? [] : mode === "isolated" ? [TRACER, ISOLATOR] : [TRACER];
}

/** strace reads Linux's own system calls and runs on no other platform; the reporting sandbox is
 * macOS's. */
function refuseUntraceable(mode: TraceMode): void {
  if (mode === "sandboxed" && process.platform !== "darwin") {
    throw new RunRefusedError(
      `refusing to trace: ${SANDBOX_EXEC} is macOS's, and this machine runs ${process.platform}`,
      "tool-unavailable",
      [SANDBOX_EXEC],
    );
  }
  if (mode !== "sandboxed" && process.platform !== "linux") {
    throw new RunRefusedError(
      `refusing to trace: ${TRACER} reads Linux's system calls, and this machine runs ${process.platform}`,
      "tool-unavailable",
      [TRACER],
    );
  }
}

/** A missing strace or unshare refused with the line its requirement gives for installing it;
 * any other failure to resolve as it was raised. */
function tracerMissing(error: unknown, registry: RequirementRegistry | undefined): unknown {
  const missing = error instanceof BinaryNotFoundError ? error.about[0] : undefined;
  if (missing !== TRACER && missing !== ISOLATOR) {
    return error;
  }
  const install = registry?.byBinary.get(missing)?.install;
  return new RunRefusedError(
    `refusing to trace: no binary named ${missing} is on this machine's PATH${install === undefined ? "" : `; ${install}`}`,
    "tool-unavailable",
    [missing],
  );
}

/** Every file of the tree at `root` a traced run's command opened, refused where strace saw no
 * command start, as where the machine forbids it to attach or the command a namespace. */
async function openedByTrace(
  traceDir: string,
  mode: TraceMode,
  root: string,
  workingDirectory: string,
): Promise<TracedPaths> {
  const written = await tracesIn(traceDir);
  const traces = mode === "isolated" ? beneathIsolation(written) : written;
  const paths = openedUnder(traces, await realpath(root), await realpath(workingDirectory));
  // An isolator refused its namespace may still fork a child that dies before it runs anything.
  if (!paths.executed.some(({ ran }) => ran)) {
    throw new RunRefusedError(
      `refusing to trace: ${TRACER} saw no command start, as where this machine forbids it to attach to a process or ${ISOLATOR} a process namespace of its own`,
      "tool-unavailable",
      [TRACER, ISOLATOR],
    );
  }
  if (paths.stray.length > 0) {
    throw new RunRefusedError(
      `refusing to trace: the trace holds files no process ${TRACER} started wrote, so it is no evidence of what the run read`,
    );
  }
  return paths;
}

/** What a sandboxed run's reports found under `root`, a program named under the `PATH` it was
 * handed; refused where the log dropped reports, as its reads are then not all known. */
export async function openedByReports(
  log: string,
  root: string,
  programs?: { readonly real: string; readonly handed: string },
): Promise<TracedPaths> {
  const reports = sandboxReports(log);
  if (reports === null) {
    throw new RunRefusedError(
      "refusing to trace: the unified log dropped reports of the run, so what it read is not all known",
    );
  }
  const directories = new Set<string>();
  for (const { operation, path } of reports) {
    if (operation === "data" && (path === root || path.startsWith(`${root}/`)) && !directories.has(path)) {
      if ((await lstat(path).catch(() => null))?.isDirectory() === true) {
        directories.add(path);
      }
    }
  }
  const paths = reportedPaths(reports, root, programs?.real, directories);
  if (programs === undefined) {
    return paths;
  }
  return {
    ...paths,
    executed: paths.executed.map(({ path, ran }) => ({
      path: path.startsWith(`${programs.real}/`) ? join(programs.handed, path.slice(programs.real.length + 1)) : path,
      ran,
    })),
  };
}

/** The grace's SIGKILL is dropped once the call settles, so a group ignoring SIGTERM ends here. */
function endGroup(pid: number): void {
  if (process.platform !== "win32") {
    signalIfLive(-pid, "SIGKILL");
  }
}

/** The run's descendants, or none where the process table cannot be read: the group still ends,
 * and `doctor`'s process-table row names the table. */
function sweptDescendants(pid: number): readonly ListedProcess[] {
  try {
    return descendantsOf(pid);
  } catch (error) {
    if (error instanceof ProcessTableError) {
      return [];
    }
    throw error;
  }
}

/** SIGTERM goes out as the listing is read; a later SIGKILL checks each is still the one listed. */
function signalSwept(swept: readonly ListedProcess[], signal: NodeJS.Signals): void {
  for (const entry of swept) {
    if (signal === "SIGTERM") {
      signalIfLive(entry.pid, signal);
    } else {
      signalListed(entry, signal);
    }
  }
}

/** How long a run's output may stay open once its own process has exited; past it, what holds the
 * output is a process the run left behind, a daemon say, and nothing would ever close it. */
const OUTPUT_LINGER_MS = 2000;

/** A run as `settleByDeadline` awaits it, a call that settles once its output closes. */
type Settling = PromiseLike<unknown> & {
  readonly pid?: number;
  readonly stdout?: Readable | null;
  readonly stderr?: Readable | null;
  readonly nodeChildProcess: ChildProcess;
  kill(): boolean;
};

/** Ends what a run left holding its output once its own process is gone: its group, then every
 * process found holding the pipes, then, should the output still not close, stops reading it. */
function releaseOutput(subprocess: Settling, pid: number, ends: ReadonlySet<string>): NodeJS.Timeout {
  endGroup(pid);
  for (const holder of holdersOf(ends, pid)) {
    signalIfLive(holder, "SIGKILL");
  }
  return setTimeout(() => {
    subprocess.stdout?.destroy();
    subprocess.stderr?.destroy();
  }, OUTPUT_LINGER_MS);
}

/** Awaits a run, ending its tree at `timeoutMs` (SIGTERM, SIGKILL past the grace) and, once its
 * own process exits, whatever it left holding its output, so no daemon holds the call. */
export async function settleByDeadline<S extends Settling>(
  subprocess: S,
  timeoutMs: number | undefined,
): Promise<{ readonly result: Awaited<S>; readonly timedOut: boolean }> {
  const { pid } = subprocess;
  let swept: readonly ListedProcess[] | undefined;
  let grace: NodeJS.Timeout | undefined;
  let linger: NodeJS.Timeout | undefined;
  let release: NodeJS.Timeout | undefined;
  if (pid !== undefined) {
    // Read as the call starts, while the run's own process still holds them.
    const ends = outputEnds(pid);
    const lingering = () => {
      linger = setTimeout(() => {
        release = releaseOutput(subprocess, pid, ends);
      }, OUTPUT_LINGER_MS);
    };
    subprocess.nodeChildProcess.once("exit", lingering);
  }
  const deadline =
    timeoutMs === undefined || pid === undefined
      ? undefined
      : setTimeout(() => {
          // Listed before any signal, while every descendant still hangs from the run.
          const listed = sweptDescendants(pid);
          swept = listed;
          subprocess.kill();
          signalSwept(listed, "SIGTERM");
          grace = setTimeout(() => signalSwept(listed, "SIGKILL"), DEADLINE_KILL_GRACE_MS);
        }, timeoutMs);
  try {
    const result = await subprocess;
    if (swept !== undefined) {
      endGroup(pid!);
      signalSwept(swept, "SIGKILL");
    }
    return { result, timedOut: swept !== undefined };
  } finally {
    clearTimeout(deadline);
    clearTimeout(grace);
    clearTimeout(linger);
    clearTimeout(release);
  }
}

/** The script a detached process runs to SIGKILL a run's group and listed descendants once the
 * grace has passed, should this process exit first: an exiting process runs no timer. */
export function treeKillerScript(group: number, swept: readonly ListedProcess[], graceMs: number): string {
  const listed = swept.map(({ pid, started }) => ({ pid, started }));
  return `const startTimeOf = ${startTimeOf.toString()};
const group = ${group};
const swept = ${JSON.stringify(listed)};
const live = (target) => { try { process.kill(target, 0); return true; } catch { return false; } };
const kill = (target) => { try { process.kill(target, "SIGKILL"); } catch {} };
const poll = setInterval(() => live(-group) || swept.some(({ pid }) => live(pid)) || process.exit(), 100);
setTimeout(() => {
  clearInterval(poll);
  kill(-group);
  for (const { pid, started } of swept) if (startTimeOf(pid) === started) kill(pid);
}, ${graceMs});`;
}

/** Ends a run's tree should this process exit first, in place of execa's cleanup, which would
 * signal the group before its descendants were listed. */
export function endTreeOnExit(pid: number): () => void {
  if (process.platform === "win32") {
    return () => {};
  }
  return onExit(() => {
    const swept = sweptDescendants(pid);
    signalIfLive(-pid, "SIGTERM");
    signalSwept(swept, "SIGTERM");
    // The script carries its values, so no runtime's way of passing `-e` arguments matters.
    spawn(process.execPath, ["-e", treeKillerScript(pid, swept, DEADLINE_KILL_GRACE_MS)], {
      detached: true,
      stdio: "ignore",
      env: {},
    }).unref();
  });
}

/** The kernel's one spawn path. Everything refusable is refused before the child starts, and a
 * non-zero exit is data on the observation, never a thrown error. */
export async function performRecipe(recipe: RunRecipe, options: PerformRecipeOptions = {}): Promise<SpawnResult> {
  const engine = options.containerEngine ?? DEFAULT_CONTAINER_ENGINE;
  // Only a caller that never turns the observation into a record omits the clock.
  const now = options.now ?? (() => timestamp(new Date().toISOString()));
  const layerDeclarations = options.layerDeclarations ?? new Map<string, LayerDeclaration>();

  if (options.trace !== undefined) {
    refuseUntraceable(options.trace);
  }
  const program = authorisedProgram(
    recipe,
    options.requirementRegistry,
    options.trace === undefined ? [] : tracerPrograms(options.trace),
  );
  const args = recipe.command.slice(1);
  const rootSubstrates = recipe.substrates.filter(namesRoot);
  refuseMisdeclared(recipe, options.workingRoot);
  const imageSubstrateIndex = recipe.substrates.findIndex(isContainerImageSubstrate);
  const declaresImage = imageSubstrateIndex !== -1;
  const containerHeld = declaresImage && (await containerEngineAvailable(engine));
  if (options.trace !== undefined && containerHeld) {
    throw new RunRefusedError(
      "refusing to trace: a trace watches a run on this host, and this one runs in a container",
    );
  }
  if (declaresImage && !containerHeld) {
    const policy = options.containerPolicy ?? containerPolicyFromSlot(options.slotRegistry, options.slotLayers);
    if (policy === "refuse") {
      const image = recipe.substrates[imageSubstrateIndex]!;
      throw new ContainerUnavailableError(
        `refusing to run: the recipe declares the image ${image.uri ?? image.digest?.sha256}, but ${engine} is not available on this machine`,
      );
    }
    // A permitting policy spawns the plain command under hygiene, recorded as not held.
  }

  // An image's digest fixes every program in it, so a container run names no host binary.
  const machineTools = containerHeld || options.localDir === undefined ? [] : await readMachineTools(options.localDir);
  const handedTools = containerHeld
    ? []
    : [...(options.requirementRegistry?.tools ?? []), ...(options.extraTools ?? [])].sort();
  // A missing binary is refused before the checkout is measured, since measuring runs git.
  const resolvedBinaries = containerHeld
    ? []
    : await resolveBinaries([...new Set([program, ...(recipe.tooling ?? []), ...handedTools, ...machineTools])]).catch(
        (error: unknown) => {
          throw tracerMissing(error, options.requirementRegistry);
        },
      );
  // The tracer is spawned by its path, so the run is handed and records only its own programs.
  const tracing =
    options.trace !== undefined && options.trace !== "sandboxed"
      ? await resolveBinaries(tracerPrograms(options.trace))
          .then(([tracer, isolator]) => ({
            tracer: join(tracer!.directory, TRACER),
            ...(isolator === undefined ? {} : { isolator: join(isolator.directory, ISOLATOR) }),
          }))
          .catch((error: unknown) => {
            throw tracerMissing(error, options.requirementRegistry);
          })
      : undefined;
  const checkouts = await checkoutBindingsFor(
    recipe.substrates,
    options.localDir,
    options.treeRoot ?? options.workingRoot,
  );
  const resolvedSubstrates = await resolveDeclaredSubstrates(
    recipe.substrates,
    options.resolveMovingSubstrate,
    checkouts,
    [...(options.localDir === undefined ? [] : [dirname(options.localDir)]), ...(options.recordDirs ?? [])],
  );
  // Every named checkout is bound by now: resolution refuses one that is not.
  const { checkoutDirectories, workingRoot, host: hostWorkingDirectory } = workingPlaceOf(recipe, checkouts, options);
  const treeIndex = recipe.substrates.findIndex(namesTree);
  const tracedTree = treeIndex === -1 ? undefined : boundDirectory(checkouts, recipe.substrates[treeIndex]!);
  if (options.trace !== undefined && tracedTree === undefined) {
    throw new RunRefusedError("refusing to trace: the recipe stands on no working tree to learn its reads in");
  }
  if (checkoutDirectories.length > 0) {
    await refuseEscapingWorkingDirectory(hostWorkingDirectory, checkoutDirectories[0]!, rootSubstrates[0]!.name!);
  }

  const imageDigestHex = declaresImage ? resolvedSubstrates[imageSubstrateIndex]?.digest?.sha256 : undefined;
  if (declaresImage && imageDigestHex === undefined) {
    throw new RunRefusedError("refusing to run: the declared image substrate resolved to no digest");
  }

  const bindingsSource =
    options.bindings ??
    (recipe.declared.length > 0 && options.localDir !== undefined ? await readBindings(options.localDir) : {});
  const { bound, resolved } = await bindDeclaredNames(recipe.declared, bindingsSource, layerDeclarations);

  const boundSecrets: BoundSecret[] = resolved
    .filter((entry) => entry.secret)
    .map((entry) => ({ name: entry.name, value: entry.value }));
  refuseSecretInArgv(recipe.command, boundSecrets);

  const key = boundSecrets.length > 0 ? await currentWorkspaceKey(options.localDir, now) : undefined;

  const roots = new Map([
    ...(workingRoot === undefined ? [] : [[WORKING_ROOT_LABEL, workingRoot] as const]),
    ...Object.entries(options.bindingRoots ?? {}),
  ]);
  const recordedValue = (name: string, value: string): string => {
    const portable = portableValue(value, roots);
    if (portable === null) {
      throw new RunRefusedError(
        `refusing to run: the binding ${name} names ${value}, a path under neither the run's working root nor a root it declares, and its receipt would carry this machine's layout; ${UNRECORDABLE_BINDING_REMEDY}`,
        "workspace-incomplete",
        [name],
      );
    }
    return portable;
  };
  // A helper is found on this machine's PATH or by its path; the receipt names it by program.
  const recordedCommand = (name: string, [helper, ...args]: readonly string[]): string[] => [
    basename(helper!),
    ...args.map((arg) => recordedValue(name, arg)),
  ];
  const reads = new Set<string>();
  const bindingObservations: BindingObservation[] = resolved.map((entry) => {
    if (entry.secret) {
      const observation = secretObservation(key!, entry.name, entry.value);
      reads.add(secretReadId(observation.name, observation.keyId!, observation.keyedHash!));
      return observation;
    }
    return {
      name: entry.name,
      secret: false,
      layer: "bindings",
      value:
        entry.command !== undefined
          ? JSON.stringify(recordedCommand(entry.name, entry.command))
          : recordedValue(entry.name, entry.value),
      keyedHash: null,
      keyId: null,
    };
  });

  const declaredPaths = options.declaredSet ?? [];
  const leaving = declaredPaths.find((path) => !insideCheckout(path));
  if (leaving !== undefined) {
    throw new RunRefusedError(`refusing to run: the declared path ${leaving} leaves the tree`);
  }
  if (declaredPaths.length > 0 && recipe.workingDirectory !== ".") {
    throw new RunRefusedError(
      "refusing to run hermetically: the skeleton stands for the tree's root, so the run must too",
    );
  }
  const hermetic = containerHeld && declaredPaths.length > 0 && treeIndex !== -1 && checkoutDirectories.length > 0;

  const traceDirectory =
    options.trace === undefined ? <T>(fn: (dir: undefined) => Promise<T>) => fn(undefined) : withTraceDir;
  return traceDirectory((traceDir) =>
    withScratch(async (scratch) => {
      const readsRoot =
        treeIndex === -1
          ? undefined
          : await checkOutReads(checkouts, recipe.substrates[treeIndex]!, resolvedSubstrates[treeIndex]!, scratch.root);
      const revertedRoot =
        treeIndex === -1 || readsRoot !== undefined
          ? undefined
          : await checkOutReverted(checkouts, recipe.substrates[treeIndex]!, scratch.root);
      const runRoot = readsRoot ?? revertedRoot;
      const runDirectory = runRoot === undefined ? hostWorkingDirectory : resolve(runRoot, recipe.workingDirectory);
      const mounts = hermetic
        ? await hermeticTree(
            {
              directory: checkoutDirectories[0]!,
              ...(options.localDir === undefined ? {} : { objects: measuredObjects(options.localDir) }),
            },
            resolvedSubstrates[treeIndex]!.digest!.gitTree!,
            join(scratch.root, HERMETIC_SKELETON_DIR),
            declaredPaths,
            CONTAINER_MOUNT_ROOT,
          )
        : undefined;
      const spawned = {
        reject: false,
        encoding: "buffer",
        // Kept, since stdout and stderr are joined: a stripped newline would glue their lines.
        stripFinalNewline: false,
        input: options.input,
        // A grandchild holding the output pipes would hold the call past its deadline.
        killDescendants: true,
        forceKillAfterDelay: DEADLINE_KILL_GRACE_MS,
        // Windows' `taskkill /T` needs no listing first; elsewhere `endTreeOnExit` takes its place.
        cleanup: process.platform === "win32",
      } as const;
      const container = containerHeld ? containerName() : undefined;
      const handedPath = containerHeld ? "" : await declaredProgramsPath(scratch.root, resolvedBinaries);
      const watchedRoot = options.trace === "sandboxed" ? await realpath(readsRoot ?? tracedTree!) : undefined;
      const programsRoot = watchedRoot === undefined ? undefined : await realpath(handedPath);
      const [spawnedProgram, spawnedArgs]: readonly [string, readonly string[]] =
        traceDir === undefined
          ? [program, args]
          : watchedRoot !== undefined
            ? [SANDBOX_EXEC, ["-p", watchProfile(watchedRoot, programsRoot!), program, ...args]]
            : tracedCommand({ ...tracing!, dir: traceDir }, program, args);
      const reportLog =
        watchedRoot === undefined
          ? undefined
          : await streamReports(join(traceDir!, "reports"), [watchedRoot, programsRoot!]);
      const startedAt = now();
      const subprocess = containerHeld
        ? execa(
            engine,
            containerArgv(recipe, imageDigestHex!, {
              tree: runDirectory,
              scratch: scratch.root,
              name: container!,
              ...(mounts === undefined ? {} : { hermetic: mounts }),
            }),
            { ...spawned, env: bound },
          )
        : execa(spawnedProgram, spawnedArgs, {
            ...spawned,
            cwd: runDirectory,
            env: {
              ...hygienicEnvironment(recipe, onHost(scratch), bound),
              // Derived from the inputs the receipt resolves, so a receiver's run gets its own.
              ...imageEnvironment(recipe.substrates, resolvedSubstrates),
              PATH: handedPath,
            },
            extendEnv: false,
          });
      const unwatchTree = subprocess.pid === undefined ? undefined : endTreeOnExit(subprocess.pid);
      const unwatchContainer = container === undefined ? undefined : endContainerOnExit(engine, container, bound);
      const deadlineMs = (recipe.deadlineSeconds ?? DEFAULT_RUN_DEADLINE_SECONDS) * 1000;
      const budgetFirst = options.timeoutMs !== undefined && options.timeoutMs < deadlineMs;
      const { result, timedOut } = await settleByDeadline(subprocess, budgetFirst ? options.timeoutMs : deadlineMs)
        .then(async (settled) => {
          if (settled.timedOut && container !== undefined) {
            await endContainer(engine, container, bound);
          }
          return settled;
        })
        .finally(() => {
          unwatchTree?.();
          unwatchContainer?.();
        });
      const finishedAt = now();

      const captured = Buffer.concat([result.stdout ?? new Uint8Array(), result.stderr ?? new Uint8Array()]);
      const { text, lossy } = decodeLossy(captured);
      const { text: secretless, report } = scrubOutput(text, boundSecrets, DEFAULT_SCRUB_MINIMUM_LENGTH);
      const { text: scrubbedText, report: pathReport } =
        options.keepHostPaths === true
          ? { text: secretless, report: [] }
          : await scrubHostPaths(secretless, [
              { name: "run", path: runDirectory },
              { name: "scratch", path: scratch.root },
              ...checkoutDirectories.map((path) => ({ name: "tree", path })),
              { name: "home", path: homedir() },
              { name: "tmp", path: tmpdir() },
            ]);
      const checkout =
        treeIndex === -1
          ? undefined
          : await checkoutCommit(checkouts, recipe.substrates[treeIndex]!, resolvedSubstrates[treeIndex]!);

      const isolationHeld = declaresImage
        ? containerHeld
          ? "container"
          : "hygiene"
        : isolationHeldFrom(recipe.isolation, options.hygieneProof);

      const observation: RunObservation = {
        resolved:
          mounts === undefined ? resolvedSubstrates : withMountTable(resolvedSubstrates, imageSubstrateIndex, mounts),
        isolationHeld,
        binaries: resolvedBinaries.map((binary) => ({ name: binary.name, digest: binary.digest })),
        bindings: bindingObservations,
        output: scrubbedText,
        outputLossy: lossy,
        exitCode: exitCodeFor(result),
        scrubbed: [...report, ...pathReport],
        startedAt,
        finishedAt,
        reads: readingReads(recipe.substrates, resolvedSubstrates),
        cost: {},
        ...(timedOut && !budgetFirst ? { timedOut: true as const } : {}),
        ...(checkout === undefined ? {} : { checkout }),
      };
      const reported = reportLog === undefined ? undefined : await reportLog.stop();
      const traced =
        traceDir === undefined
          ? undefined
          : reported !== undefined
            ? await openedByReports(reported, watchedRoot!, { real: programsRoot!, handed: handedPath })
            : await openedByTrace(traceDir, options.trace!, readsRoot ?? tracedTree!, runDirectory);
      return {
        recipe,
        observation,
        reads,
        timedOut: timedOut && budgetFirst,
        ...(traced === undefined ? {} : { traced, tracedPrograms: programsSearched(traced.executed, handedPath) }),
      };
    }),
  );
}
