import { readFile, stat } from "node:fs/promises";
import { posix } from "node:path";
import { execa } from "execa";
import { RunRefusedError } from "./hygiene.js";
import type { Executed, TracedPaths } from "./trace.js";

/** macOS's sandbox runner: deprecated, yet it ships with every release and needs no root. */
export const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

/** The kernel logs each report to the unified log, the only place it can be read without root. */
export const LOG = "/usr/bin/log";

/** How long a report takes to reach `log stream` after the run ends, as macOS delivers it. */
export const LOG_SETTLE_MS = 1500;

/** A path as one string in a profile or a log predicate. */
export function quoted(path: string): string {
  return `"${path.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/** Pure: a profile letting a run do all it would, which reports each read and creation under
 * `top`, each program it runs, and each look into `programs`, where its `PATH` is one directory. */
export function watchProfile(top: string, programs?: string): string {
  return [
    "(version 1)",
    "(allow default)",
    "(allow process-exec* (with report))",
    `(allow file-read* file-write-create (subpath ${quoted(top)}) (with report))`,
    ...(programs === undefined ? [] : [`(allow file-read-metadata (subpath ${quoted(programs)}) (with report))`]),
  ].join("\n");
}

/** One access the sandbox reported allowing: the process, the operation and the kernel's path. */
export interface SandboxReport {
  readonly pid: number;
  readonly operation: "data" | "metadata" | "create" | "exec";
  readonly path: string;
}

const REPORT =
  /\bSandbox: .+?\((\d+)\) allow (file-read-data|file-read-metadata|file-write-create|process-exec\*) (.+)$/;

const OPERATIONS: Readonly<Record<string, SandboxReport["operation"]>> = {
  "file-read-data": "data",
  "file-read-metadata": "metadata",
  "file-write-create": "create",
  "process-exec*": "exec",
};

/** `log stream`'s own line where it could not keep up, after which reports are missing. */
const DROPPED = "Messages dropped during live streaming";

/** Pure: each access a compact `log stream` reports allowing, in the order logged, or `null`
 * where the stream says it dropped messages, so the reports are not all there. */
export function sandboxReports(log: string): SandboxReport[] | null {
  const reports: SandboxReport[] = [];
  for (const line of log.split("\n")) {
    if (line.includes(DROPPED)) {
      return null;
    }
    const report = REPORT.exec(line);
    if (report !== null) {
      reports.push({ pid: Number(report[1]), operation: OPERATIONS[report[2]!]!, path: report[3]! });
    }
  }
  return reports;
}

/** Pure: what the reports found under `root`, a data read of one of `directories` a listing; the
 * kernel names a link's target, so a program is named by its process's last look in `programs`. */
export function reportedPaths(
  reports: readonly SandboxReport[],
  root: string,
  programs: string | undefined,
  directories: ReadonlySet<string>,
): TracedPaths {
  const found = new Set<string>();
  const followed = new Set<string>();
  const created = new Set<string>();
  const executed: Executed[] = [];
  const listedBy = new Map<number, Set<string>>();
  const lookedUpBy = new Map<number, string>();
  for (const { pid, operation, path } of reports) {
    if (operation === "exec") {
      executed.push({ path: lookedUpBy.get(pid) ?? path, ran: true });
      lookedUpBy.delete(pid);
      continue;
    }
    if (programs !== undefined && path.startsWith(`${programs}/`) && operation === "metadata") {
      lookedUpBy.set(pid, path);
      continue;
    }
    const inside = path === root ? "" : path.startsWith(`${root}/`) ? path.slice(root.length + 1) : null;
    if (inside === null) {
      continue;
    }
    if (operation === "create") {
      created.add(inside);
      continue;
    }
    if (operation === "data" && directories.has(path)) {
      const directory = `${inside === "" ? "." : inside}/`;
      found.add(directory);
      listedBy.set(pid, new Set([...(listedBy.get(pid) ?? []), directory]));
      continue;
    }
    if (inside === "") {
      continue;
    }
    found.add(inside);
    const parent = `${posix.dirname(inside)}/`;
    if (listedBy.get(pid)?.has(parent) === true) {
      followed.add(parent);
    }
  }
  const files = [...found].filter((path) => !path.endsWith("/")).sort();
  return {
    found: [...found].sort(),
    named: files,
    followed: [...followed].sort(),
    created: [...created].sort(),
    executed,
    stray: [],
  };
}

/** How often the file `log stream` writes to is looked at until it is listening, and how many
 * looks it gets before the watch is refused: 10 seconds. */
const LISTENING_POLL_MS = 20;
const LISTENING_POLLS = 500;

/** Starts `log stream` writing the sandbox's reports on `paths` and programs run to `file`, which
 * keeps up where a pipe drops them, and resolves once it listens. */
export async function streamReports(
  file: string,
  paths: readonly string[],
): Promise<{ readonly stop: () => Promise<string> }> {
  const named = [
    ...paths.map((path) => `eventMessage CONTAINS ${quoted(path)}`),
    'eventMessage CONTAINS "process-exec"',
  ];
  const stream = execa(
    LOG,
    [
      "stream",
      "--style",
      "compact",
      "--info",
      "--debug",
      "--predicate",
      `sender == "Sandbox" AND eventMessage CONTAINS " allow " AND (${named.join(" OR ")})`,
    ],
    { reject: false, stdout: { file }, stderr: { file: `${file}.err` }, cleanup: true },
  );
  let ended = false;
  void stream.then(() => {
    ended = true;
  });
  for (let poll = 0; ((await stat(file).catch(() => null))?.size ?? 0) === 0; poll += 1) {
    if (ended || poll === LISTENING_POLLS) {
      stream.kill("SIGKILL");
      throw new RunRefusedError("refusing to trace: log stream never started listening, so no read could be seen");
    }
    await new Promise((settled) => setTimeout(settled, LISTENING_POLL_MS));
  }
  return {
    stop: async () => {
      await new Promise((settled) => setTimeout(settled, LOG_SETTLE_MS));
      stream.kill("SIGTERM");
      await stream;
      return [await readFile(file, "utf8"), await readFile(`${file}.err`, "utf8").catch(() => "")].join("\n");
    },
  };
}
