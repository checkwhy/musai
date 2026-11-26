import { realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { READS_ANNOTATION, type ResourceDescriptor, type RunRecipe } from "@musai/records";
import { execa } from "execa";
import { BinaryNotFoundError, resolveBinaries } from "./binaries.js";
import { hygienicEnvironment, onHost, RunRefusedError, withScratch } from "./hygiene.js";
import { SANDBOX_EXEC, streamReports, watchProfile } from "./sandbox.js";
import { seatbeltHere } from "./seatbelt.js";
import {
  DEADLINE_KILL_GRACE_MS,
  endTreeOnExit,
  exitCodeFor,
  ISOLATOR,
  openedByReports,
  settleByDeadline,
  TRACER,
  type TraceMode,
} from "./spawn.js";
import { checkoutBindingsFor, namesTree, resolveSubstrates } from "./substrate.js";
import {
  beneathIsolation,
  type FoundProgram,
  openedUnder,
  programsSearched,
  type TracedPaths,
  tracedCommand,
} from "./trace.js";
import { tracesIn, withTraceDir } from "./trace-dir.js";

/** What watches a run here: strace, isolating it where it names an isolator, or macOS's
 * reporting sandbox; or why nothing can. */
export type Observer =
  | { readonly by: "strace"; readonly tracer: string; readonly isolator?: string }
  | { readonly by: "sandbox-exec" }
  | { readonly unavailable: string };

/** Whether `process.execPath` runs to its end under the tracer, as the watch of a run needs. */
async function traces(tracing: { readonly tracer: string; readonly isolator?: string }): Promise<boolean> {
  const probe = await withTraceDir((dir) =>
    execa(...tracedCommand({ ...tracing, dir }, process.execPath, ["-e", ""]), {
      reject: false,
      env: {},
      extendEnv: false,
    }),
  );
  return probe.exitCode === 0;
}

/** A program's path on this machine's `PATH`, or `undefined` where it holds none. */
async function onPath(name: string): Promise<string | undefined> {
  try {
    const [found] = await resolveBinaries([name]);
    return join(found!.directory, name);
  } catch (error) {
    if (error instanceof BinaryNotFoundError) {
      return undefined;
    }
    throw error;
  }
}

/** What can watch a run here: macOS's reporting sandbox, or strace where it may attach, as a
 * container forbidding ptrace refuses, isolated where unshare gives it a namespace of its own. */
export async function observerHere(): Promise<Observer> {
  if (process.platform === "darwin") {
    return (await seatbeltHere())
      ? { by: "sandbox-exec" }
      : { unavailable: "this Mac holds no sandbox-exec or log to watch a run with" };
  }
  if (process.platform !== "linux") {
    return { unavailable: `runs are watched on Linux and macOS only, and this machine runs ${process.platform}` };
  }
  const tracer = await onPath(TRACER);
  if (tracer === undefined) {
    return { unavailable: "no strace is on this machine's PATH" };
  }
  const isolator = await onPath(ISOLATOR);
  if (isolator !== undefined && (await traces({ tracer, isolator }))) {
    return { by: "strace", tracer, isolator };
  }
  return (await traces({ tracer }))
    ? { by: "strace", tracer }
    : { unavailable: "strace may not attach to a process here, as a container forbidding ptrace refuses it" };
}

/** How a run is traced under an observer. */
export function traceModeOf(observer: Exclude<Observer, { unavailable: string }>): TraceMode {
  if (observer.by === "sandbox-exec") {
    return "sandboxed";
  }
  return observer.isolator === undefined ? "unguarded" : "isolated";
}

/** What a run of a recipe in the tree it stands on did: what it found there, which programs it
 * ran, and how it ended. Never evidence: no receipt is minted from it. */
export interface Observed {
  readonly tree: string;
  readonly paths: TracedPaths;
  /** Each program it ran from a directory on the caller's `PATH`, and each sought there in vain. */
  readonly programs: { readonly found: readonly FoundProgram[]; readonly absent: readonly string[] };
  /** How it ended: its exit code, or `null` where the deadline ended it. */
  readonly exitCode: number | null;
}

export interface ObserveOptions {
  readonly observer: Exclude<Observer, { unavailable: string }>;
  readonly localDir: string;
  readonly treeRoot: string;
  readonly timeoutMs?: number;
}

/** The recipe's tree substrate standing on the whole tree, its reads dropped. */
function wholeTree(substrate: ResourceDescriptor): ResourceDescriptor {
  const { [READS_ANNOTATION]: _reads, ...annotations } = substrate.annotations ?? {};
  return { ...substrate, annotations };
}

/** Runs a recipe once watched where it stands, in the tree itself, with the hygienic environment
 * but this process's own `PATH`, to learn what it reads and which programs it runs. */
export async function observeRecipe(recipe: RunRecipe, options: ObserveOptions): Promise<Observed> {
  const treeIndex = recipe.substrates.findIndex(namesTree);
  if (treeIndex === -1) {
    throw new RunRefusedError("refusing to observe: the recipe stands on no working tree to learn its reads in");
  }
  const declared = wholeTree(recipe.substrates[treeIndex]!);
  const checkouts = await checkoutBindingsFor([declared], options.localDir, options.treeRoot);
  const [resolved] = await resolveSubstrates([declared], checkouts, [dirname(options.localDir)]);
  const searchPath = process.env["PATH"] ?? "";
  const runDirectory = resolve(options.treeRoot, recipe.workingDirectory);
  return withTraceDir((traceDir) =>
    withScratch(async (scratch) => {
      const [program, ...args] = recipe.command;
      const { observer } = options;
      const root = await realpath(options.treeRoot);
      const [tracer, tracerArgs] =
        observer.by === "sandbox-exec"
          ? [SANDBOX_EXEC, ["-p", watchProfile(root), program!, ...args]]
          : tracedCommand(
              {
                tracer: observer.tracer,
                ...(observer.isolator === undefined ? {} : { isolator: observer.isolator }),
                dir: traceDir,
              },
              program!,
              args,
            );
      const reportLog =
        observer.by === "sandbox-exec" ? await streamReports(join(traceDir, "reports"), [root]) : undefined;
      const subprocess = execa(tracer, tracerArgs, {
        reject: false,
        killDescendants: true,
        forceKillAfterDelay: DEADLINE_KILL_GRACE_MS,
        cleanup: false,
        cwd: runDirectory,
        env: { ...hygienicEnvironment(recipe, onHost(scratch), {}), PATH: searchPath },
        extendEnv: false,
      });
      const unwatch = subprocess.pid === undefined ? undefined : endTreeOnExit(subprocess.pid);
      const { result, timedOut } = await settleByDeadline(subprocess, options.timeoutMs).finally(() => unwatch?.());
      const reported = await reportLog?.stop();
      const paths =
        reported !== undefined
          ? await openedByReports(reported, root)
          : await tracesIn(traceDir).then(async (written) =>
              openedUnder(
                observer.by === "strace" && observer.isolator !== undefined ? beneathIsolation(written) : written,
                root,
                await realpath(runDirectory),
              ),
            );
      return {
        tree: resolved!.digest!.gitTree!,
        paths,
        programs: programsSearched(paths.executed, searchPath),
        exitCode: timedOut ? null : exitCodeFor(result),
      };
    }),
  );
}
