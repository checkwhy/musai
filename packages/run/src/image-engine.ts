import { execa } from "execa";
import type { ImageReference, LocalImage } from "./probe.js";
import { imageSpelling } from "./probe.js";

/** The engines asked, in order: a run names its image to one of them. */
const ENGINES = ["docker", "podman"] as const;

/** An engine slower than this to answer reads as holding nothing, so the registry is asked. */
const INSPECT_TIMEOUT_MS = 10_000;

/** The variables an engine finds its socket, context and configuration by; nothing else of the
 * caller's environment reaches the probe. */
export const ENGINE_VARIABLES = [
  "PATH",
  "HOME",
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_CONFIG",
  "DOCKER_CERT_PATH",
  "DOCKER_TLS_VERIFY",
  "CONTAINER_HOST",
  "CONTAINERS_CONF",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
] as const;

/** The caller's values of the variables an engine needs to find its socket. */
export function engineEnvironment(environment: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    ENGINE_VARIABLES.flatMap((name) => {
      const value = environment[name];
      return value === undefined ? [] : [[name, value]];
    }),
  );
}

/** What the first engine that holds the tag holds under it, `null` where none does; the engine is
 * handed only what finds its socket, so nothing else of the caller's shell chooses the answer. */
export async function localImage(reference: ImageReference): Promise<LocalImage | null> {
  const spelled = `${imageSpelling(reference)}:${reference.tag}`;
  for (const engine of ENGINES) {
    // `--` ends the options, so a name beginning with a dash is read as a name.
    const inspected = await execa(engine, ["image", "inspect", "--format", "{{json .}}", "--", spelled], {
      reject: false,
      timeout: INSPECT_TIMEOUT_MS,
      env: engineEnvironment(process.env),
      extendEnv: false,
    }).catch(() => undefined);
    if (inspected === undefined || inspected.exitCode !== 0) {
      continue;
    }
    const image = inspectedImage(inspected.stdout);
    if (image !== null) {
      return image;
    }
  }
  return null;
}

/** The tags the first engine that answers holds of the repository `name`, as `image ls` lists
 * them; none where no engine answers. */
export async function localTags(name: string): Promise<string[]> {
  for (const engine of ENGINES) {
    const listed = await execa(engine, ["image", "ls", "--format", "{{.Tag}}", "--", name], {
      reject: false,
      timeout: INSPECT_TIMEOUT_MS,
      env: engineEnvironment(process.env),
      extendEnv: false,
    }).catch(() => undefined);
    if (listed !== undefined && listed.exitCode === 0) {
      return [...new Set(listed.stdout.split("\n").map((line) => line.trim()))].filter(
        (tag) => tag !== "" && tag !== "<none>",
      );
    }
  }
  return [];
}

/** An engine's `image inspect` JSON as the id and pulled digests, `null` where it names no id. */
export function inspectedImage(text: string): LocalImage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const { Id, RepoDigests } = (parsed ?? {}) as { Id?: unknown; RepoDigests?: unknown };
  if (typeof Id !== "string" || !/^sha256:[0-9a-f]{64}$/.test(Id)) {
    return null;
  }
  const repoDigests = Array.isArray(RepoDigests)
    ? RepoDigests.filter((entry): entry is string => typeof entry === "string")
    : [];
  return { id: Id, repoDigests };
}
