import { readlinkSync, rmSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type { DeclaredName, Reason } from "@musai/records";
import { KernelError } from "@musai/records";
import { onExit } from "signal-exit";

/** Created eagerly, so a tool spawned under the scratch never finds a dangling path. */
export const CREATED_SCRATCH_SUBDIRS = ["home", "tmp", "xdg-config", "xdg-cache", "xdg-data", "xdg-state"] as const;

/** Neutralised by assignment: pointed at the scratch, or set to turn the ambient source off. */
const ASSIGNED_CHANNELS = [
  "HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
  "XDG_CONFIG_HOME",
  "XDG_CACHE_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "SSH_AUTH_SOCK",
  "GIT_CONFIG_NOSYSTEM",
  "GIT_CONFIG_GLOBAL",
  "LANG",
  "LC_ALL",
  "TZ",
] as const;

/** Neutralised by absence: git reads each as set when present, the empty string included, so
 * the only neutral value is none. */
export const ABSENT_CHANNELS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_CONFIG_COUNT"] as const;

/** Closed: a channel not named here is not one the runner claims to have nulled. */
export const AMBIENT_CHANNELS = [...ASSIGNED_CHANNELS, ...ABSENT_CHANNELS] as const;

export type AmbientChannel = (typeof AMBIENT_CHANNELS)[number];

/** The child's `PATH` is the kernel's own to build. */
const RESERVED_NAME = "PATH";

/** Raised before anything spawns, when a run request cannot proceed. */
export class RunRefusedError extends KernelError {
  constructor(message: string, reason: Reason = "invalid-input", about: readonly string[] = []) {
    super({ reason, detail: message, about });
    this.name = "RunRefusedError";
  }
}

/** A recipe reaches for a binary no installed module declares. A binary under test is a
 * substrate pinned by digest and never reaches this check. */
export class UndeclaredBinaryError extends RunRefusedError {
  readonly binary: string;

  constructor(binary: string) {
    super(
      `refusing to run ${binary}: no installed module declares it as a requirement, and the workspace's config.json's "tools" does not name it; add it there to admit it`,
      "undeclared-binary",
      [binary],
    );
    this.name = "UndeclaredBinaryError";
    this.binary = binary;
  }
}

/** One run's scratch root, created for that run and removed when it ends. */
export interface ScratchPaths {
  readonly root: string;
}

const SCRATCH_PREFIX = "musai-run-";

/** Whose a run scratch is: a process by its pid, in the pid namespace and on the host named. */
export interface ScratchOwner {
  readonly host: string;
  /** The pid namespace's inode, or "" where the platform names none. */
  readonly space: string;
  readonly pid: number;
}

/** Two containers sharing a temporary directory and a host name read pids in their own tables,
 * so a pid is judged only by a process of the namespace it names. */
export function scratchOwner(): ScratchOwner {
  let space = "";
  try {
    space = /\[(\d+)\]/.exec(readlinkSync("/proc/self/ns/pid"))?.[1] ?? "";
  } catch {}
  return { host: hostname(), space, pid: process.pid };
}

/** The host in hex and the namespace in digits, so the `.` after them ends both. */
export function scratchPrefix({ host, space, pid }: ScratchOwner): string {
  return `${SCRATCH_PREFIX}${Buffer.from(host).toString("hex")}-${space}.${pid}.`;
}

/** Whether a process of this host's table answers to `pid`; one owned by another user does. */
function processLives(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Whether this user owns `path`; on a platform without uids, every path is the user's. */
async function ownedByThisUser(path: string): Promise<boolean> {
  const uid = process.getuid?.();
  return uid === undefined || (await lstat(path).catch(() => null))?.uid === uid;
}

/** Removes the run scratch this user's processes of this host and pid namespace left behind when
 * killed outright; one it cannot remove stays, as a shared temporary directory may refuse it. */
export async function sweepStaleScratch(parent: string = tmpdir(), owner = scratchOwner()): Promise<string[]> {
  const host = Buffer.from(owner.host).toString("hex");
  const ours = new RegExp(`^${SCRATCH_PREFIX}${host}-${owner.space}\\.(\\d+)\\.[^.]+$`);
  const swept: string[] = [];
  for (const name of await readdir(parent).catch(() => [])) {
    const pid = ours.exec(name)?.[1];
    const path = join(parent, name);
    if (pid === undefined || Number(pid) === owner.pid || processLives(Number(pid)) || !(await ownedByThisUser(path))) {
      continue;
    }
    if (
      await rm(path, { recursive: true, force: true }).then(
        () => true,
        () => false,
      )
    ) {
      swept.push(name);
    }
  }
  return swept;
}

/** Scratch for exactly one run: nothing an earlier run left is visible, and nothing outlives it,
 * a run ended by a signal included. */
export async function withScratch<T>(fn: (scratch: ScratchPaths) => Promise<T>): Promise<T> {
  const owner = scratchOwner();
  await sweepStaleScratch(tmpdir(), owner);
  const root = await mkdtemp(join(tmpdir(), scratchPrefix(owner)));
  const removeOnSignal = onExit(() => rmSync(root, { recursive: true, force: true }));
  try {
    await Promise.all(CREATED_SCRATCH_SUBDIRS.map((name) => mkdir(join(root, name), { recursive: true })));
    return await fn({ root });
  } finally {
    removeOnSignal();
    await rm(root, { recursive: true, force: true });
  }
}

/** Where the child finds an entry of its run's scratch. */
export type ScratchPlace = (entry: string) => string;

export function onHost(scratch: ScratchPaths): ScratchPlace {
  return (entry) => join(scratch.root, entry);
}

/** Per-user git configuration points at a scratch path never created, not a device name, since
 * a device present on one platform is absent on another. */
function hygieneAssignments(at: ScratchPlace): Record<(typeof ASSIGNED_CHANNELS)[number], string> {
  const home = at("home");
  const tmp = at("tmp");
  return {
    HOME: home,
    TMPDIR: tmp,
    TEMP: tmp,
    TMP: tmp,
    XDG_CONFIG_HOME: at("xdg-config"),
    XDG_CACHE_HOME: at("xdg-cache"),
    XDG_DATA_HOME: at("xdg-data"),
    XDG_STATE_HOME: at("xdg-state"),
    SSH_AUTH_SOCK: "",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: at("unwritten-global-config"),
    // The one locale and zone every machine has, so a run reads alike wherever it is rerun.
    LANG: "C",
    LC_ALL: "C",
    TZ: "UTC",
  };
}

interface HygienicEnvironmentRecipe {
  readonly environment: Readonly<Record<string, string>>;
  readonly declared: readonly DeclaredName[];
}

/** Read by a container engine's own client, which a bound value reaches through its environment. */
const ENGINE_CLIENT_PREFIXES = ["DOCKER_", "CONTAINER_", "CONTAINERS_", "PODMAN_", "BUILDAH_", "LD_", "DYLD_"];

/** Refuses a declared name that would steer the engine running a container rather than the run. */
export function refuseEngineClientNames(declared: readonly DeclaredName[]): void {
  for (const { name } of declared) {
    if (ENGINE_CLIENT_PREFIXES.some((prefix) => name.startsWith(prefix))) {
      throw new RunRefusedError(
        `refusing ${name}: a container run's bound values reach its engine's own client, which reads ${name}`,
      );
    }
  }
}

function assertNoCollision(name: string, hygieneKeys: ReadonlySet<string>): void {
  if (name === RESERVED_NAME) {
    throw new RunRefusedError(`refusing ${name}: the child's PATH is the kernel's own to build`);
  }
  if (hygieneKeys.has(name)) {
    throw new RunRefusedError(`refusing ${name}: it is a channel the kernel's hygiene neutralises`);
  }
}

/** Hygiene, then recipe literals, then bound names, in that fixed order. A declared name absent
 * from `bound` is left out, unlike one bound to the empty string. */
export function hygienicEnvironment(
  recipe: HygienicEnvironmentRecipe,
  at: ScratchPlace,
  bound: Readonly<Record<string, string>>,
): Record<string, string> {
  const assignments = hygieneAssignments(at);
  const hygieneKeys = new Set<string>(AMBIENT_CHANNELS);

  for (const name of Object.keys(recipe.environment)) {
    assertNoCollision(name, hygieneKeys);
  }
  for (const declared of recipe.declared) {
    assertNoCollision(declared.name, hygieneKeys);
  }

  const boundValues: Record<string, string> = {};
  for (const declared of recipe.declared) {
    if (declared.name in bound) {
      boundValues[declared.name] = bound[declared.name]!;
    }
  }

  return { ...assignments, ...recipe.environment, ...boundValues };
}
