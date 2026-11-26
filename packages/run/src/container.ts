import type { ResourceDescriptor, RunRecipe } from "@musai/records";
import { KernelError } from "@musai/records";
import { execa, execaSync } from "execa";
import { onExit } from "signal-exit";
import { HERMETIC_USER, type HermeticMount, mountArgs } from "./hermetic.js";
import { CREATED_SCRATCH_SUBDIRS, hygienicEnvironment } from "./hygiene.js";

/** Marks the substrate that is the declared image; its tag resolves like any moving reference. */
export const CONTAINER_IMAGE_MEDIA_TYPE = "application/vnd.oci.image.manifest.v1+json";

export function isContainerImageSubstrate(descriptor: ResourceDescriptor): boolean {
  return descriptor.mediaType === CONTAINER_IMAGE_MEDIA_TYPE;
}

/** The tree's read-only mount, fixed so a working directory stays relative and portable. */
export const CONTAINER_MOUNT_ROOT = "/musai/tree";

const CONTAINER_SCRATCH_ROOT = "/musai/scratch";

/** A tmpfs per scratch directory, as an image's root leaves what it writes there unremovable by the
 * author in a bind-mounted scratch; executable, as a build runs what it writes to its temp. */
const CONTAINER_PRIVATE_ROOT = "/musai/private";

/** An engine slower than this to answer reads as unavailable rather than hanging the run. */
const ENGINE_PROBE_TIMEOUT_MS = 5000;

export const DEFAULT_CONTAINER_ENGINE = "docker";

/** No engine can hold a declared image and the policy refuses, which is the default. */
export class ContainerUnavailableError extends KernelError {
  constructor(message: string) {
    super({ reason: "tool-unavailable", detail: message });
    this.name = "ContainerUnavailableError";
  }
}

/** Asks the engine's own `info` rather than probing a socket, whose location differs by
 * platform and installation. */
export async function containerEngineAvailable(engine: string): Promise<boolean> {
  try {
    const result = await execa(engine, ["info"], { reject: false, timeout: ENGINE_PROBE_TIMEOUT_MS });
    return result.exitCode === 0;
  } catch {
    return false;
  }
}

/** A name no concurrent run's container holds; it reaches no receipt, so nothing digests it. */
export function containerName(): string {
  return `musai-run-${globalThis.crypto.randomUUID()}`;
}

/** Ends a container its run outlived, whose PID 1 ignores SIGTERM, through its run's engine
 * environment; `kill` goes first, as podman's `rm -f` stops gently before it kills. */
export async function endContainer(
  engine: string,
  name: string,
  environment: Readonly<Record<string, string>>,
): Promise<void> {
  const options = { reject: false, timeout: ENGINE_PROBE_TIMEOUT_MS, env: environment } as const;
  await execa(engine, ["kill", name], options);
  await execa(engine, ["rm", "-f", name], options);
}

/** How long an exiting process waits on each live run's `kill`: a supervisor's stop allows seconds
 * for every run at once, and `--rm` removes the container once it is dead. */
const EXIT_KILL_TIMEOUT_MS = 2000;

/** Kills the container should this process exit first, as the run's own exit handler ends its
 * tree; an exiting process runs nothing asynchronous, so the engine is called synchronously. */
export function endContainerOnExit(
  engine: string,
  name: string,
  environment: Readonly<Record<string, string>>,
): () => void {
  return onExit(() => {
    execaSync(engine, ["kill", name], { reject: false, timeout: EXIT_KILL_TIMEOUT_MS, env: environment });
  });
}

/** Strips a `:tag` so the digest replaces it. A colon before the last `/` is a registry port. */
function imageRepository(uri: string): string {
  const lastSlash = uri.lastIndexOf("/");
  const searchFrom = lastSlash === -1 ? 0 : lastSlash + 1;
  const colon = uri.indexOf(":", searchFrom);
  return colon === -1 ? uri : uri.slice(0, colon);
}

/** A scratch entry where the container finds it: its own directories on a tmpfs, the rest in the
 * mounted scratch. */
function insideContainer(entry: string): string {
  const own = (CREATED_SCRATCH_SUBDIRS as readonly string[]).includes(entry);
  return `${own ? CONTAINER_PRIVATE_ROOT : CONTAINER_SCRATCH_ROOT}/${entry}`;
}

/** Hygiene, then the recipe's literals in RFC 8785 key order, then each declared name once, which
 * the engine reads from its own environment: an argv is any local user's. */
function environmentArgs(recipe: RunRecipe): string[] {
  const literals = Object.entries(recipe.environment).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const declared = new Set(recipe.declared.map(({ name }) => name));
  const hygiene = Object.entries(hygienicEnvironment(recipe, insideContainer, {})).filter(
    ([name]) => !Object.hasOwn(recipe.environment, name),
  );
  const entries = [
    ...[...hygiene, ...literals].map(([name, value]) => (declared.has(name) ? name : `${name}=${value}`)),
    ...[...declared].filter((name) => !Object.hasOwn(recipe.environment, name)),
  ];
  return entries.flatMap((entry) => ["-e", entry]);
}

/** Where a container run's argv names this machine: the directory it mounts as the tree, its
 * scratch, and the container's name. */
export interface ContainerHost {
  readonly tree: string;
  readonly scratch: string;
  readonly name?: string;
  /** Set for a hermetic run: the binds that stand in for the whole tree. */
  readonly hermetic?: readonly HermeticMount[];
}

/** The engine's arguments for a declared-image run, naming the image by digest. Networking is
 * off: a network a recipe cannot declare is a channel the receipt cannot describe. */
export function containerArgv(recipe: RunRecipe, resolvedImageDigest: string, host: ContainerHost): string[] {
  const imageDescriptor = recipe.substrates.find(isContainerImageSubstrate);
  if (imageDescriptor === undefined || imageDescriptor.uri === undefined) {
    throw new ContainerUnavailableError(
      "refusing to build a container argument array: the recipe names no image substrate with a locator",
    );
  }
  const imageRef = `${imageRepository(imageDescriptor.uri)}@sha256:${resolvedImageDigest}`;
  // An engine's own tmpfs defaults to noexec, and the long `--mount` form names no exec.
  const privateArgs = CREATED_SCRATCH_SUBDIRS.flatMap((directory) => [
    "--tmpfs",
    `${CONTAINER_PRIVATE_ROOT}/${directory}:exec,mode=1777`,
  ]);
  // An image's own entrypoint would take the command as its arguments: the receipt names what runs.
  const [program, ...programArguments] = recipe.command;

  return [
    "run",
    "--rm",
    ...(host.name === undefined ? [] : ["--name", host.name]),
    "--network",
    "none",
    ...(host.hermetic === undefined
      ? ["-v", `${host.tree}:${CONTAINER_MOUNT_ROOT}:ro`]
      : ["--user", HERMETIC_USER, ...mountArgs(host.hermetic)]),
    "-v",
    `${host.scratch}:${CONTAINER_SCRATCH_ROOT}:rw`,
    ...privateArgs,
    "-w",
    CONTAINER_MOUNT_ROOT,
    ...environmentArgs(recipe),
    "--entrypoint",
    program,
    imageRef,
    ...programArguments,
  ];
}
