import { basename, delimiter, dirname, join, posix } from "node:path";
import { namedSubject, parseSubject, type ReadingRecord, type RecordId, type Subject } from "@musai/records";
import { readingOf } from "./probe.js";

/** Each call that names a path a process reads, executes, inspects or moves into, and whether it
 * takes a directory descriptor first; one opening a file also names its flags. */
const PATH_CALLS: Readonly<Record<string, { readonly at: boolean; readonly opens?: true }>> = {
  open: { at: false, opens: true },
  openat: { at: true, opens: true },
  openat2: { at: true, opens: true },
  execve: { at: false },
  execveat: { at: true },
  stat: { at: false },
  lstat: { at: false },
  stat64: { at: false },
  lstat64: { at: false },
  newfstatat: { at: true },
  fstatat64: { at: true },
  statx: { at: true },
  access: { at: false },
  faccessat: { at: true },
  faccessat2: { at: true },
  readlink: { at: false },
  readlinkat: { at: true },
  chdir: { at: false },
};

/** The calls that start a process or thread, whose result is the new one's pid. */
const SPAWN_CALLS = ["clone", "clone3", "fork", "vfork"];

/** What strace watches: every call in `PATH_CALLS`, the spawning calls and `fchdir`, a `?` letting
 * through one an architecture lacks, as aarch64 lacks `open` and `stat`. */
const STRACE_ARGUMENTS = [
  "-ff",
  "-qq",
  "-y",
  "--pidns-translation",
  "-e",
  `trace=${[...Object.keys(PATH_CALLS), ...SPAWN_CALLS, "fchdir"].map((call) => `?${call}`).join(",")}`,
  "-e",
  "signal=none",
];

/** A process and mount namespace with its own `/proc`, in which a traced command cannot see its
 * tracer, so cannot read the trace's path from its arguments nor reopen its files. */
const ISOLATION_ARGUMENTS = ["--user", "--map-current-user", "--pid", "--fork", "--mount-proc", "--kill-child"];

/** The program and arguments that run `program` under strace, writing one file per process into
 * `dir`, isolated from strace where an isolator is given. */
export function tracedCommand(
  tracing: { readonly tracer: string; readonly isolator?: string; readonly dir: string },
  program: string,
  args: readonly string[],
): readonly [string, readonly string[]] {
  const isolation = tracing.isolator === undefined ? [] : [tracing.isolator, ...ISOLATION_ARGUMENTS, "--"];
  return [
    tracing.tracer,
    [...STRACE_ARGUMENTS, "-o", join(tracing.dir, "process"), "--", ...isolation, program, ...args],
  ];
}

const TRACE_KIND = "trace";
const TRACE_PARSER = "strace";

/** The subject a claim's trace is read under: what its recipes opened in the tree. */
export function traceSubject(claim: RecordId, module: string): Subject {
  return namedSubject(module, TRACE_KIND, { claim }, TRACE_PARSER);
}

/** What a trace saw: the tree it ran on, each file of it the run found and directory it listed. */
export interface TracedValue {
  readonly tree: string;
  readonly read: readonly string[];
}

export function tracedReading(subject: Subject, value: TracedValue): ReadingRecord {
  return readingOf(subject, { tree: value.tree, read: [...new Set(value.read)].sort() });
}

/** A traced reading's value, `null` where its subject is no trace or its value not that form. */
export function tracedValue(reading: ReadingRecord): TracedValue | null {
  const parsed = parseSubject(reading.subject);
  const { tree, read } = (reading.value ?? {}) as Record<string, unknown>;
  return parsed.ok &&
    parsed.subject.form === "named" &&
    parsed.subject.kind === TRACE_KIND &&
    parsed.subject.parser === TRACE_PARSER &&
    typeof tree === "string" &&
    Array.isArray(read) &&
    read.every((path) => typeof path === "string")
    ? { tree, read }
    : null;
}

const SIMPLE_ESCAPES: Readonly<Record<string, number>> = { n: 10, t: 9, r: 13, v: 11, f: 12 };

/** A line read left to right, as strace spells its arguments. */
class Cursor {
  readonly line: string;
  at = 0;

  constructor(line: string) {
    this.line = line;
  }

  next(): string | undefined {
    return this.line[this.at];
  }

  take(text: string): boolean {
    if (!this.line.startsWith(text, this.at)) {
      return false;
    }
    this.at += text.length;
    return true;
  }

  /** The text up to the unescaped `close`, its escapes decoded as the bytes strace wrote. */
  escaped(close: string): string | null {
    const bytes: number[] = [];
    const encoder = new TextEncoder();
    while (this.at < this.line.length) {
      const char = this.line[this.at++]!;
      if (char === close) {
        return new TextDecoder().decode(new Uint8Array(bytes));
      }
      if (char !== "\\") {
        bytes.push(...encoder.encode(char));
        continue;
      }
      const escaped = this.line[this.at] ?? "";
      const octal = /^[0-7]{1,3}/.exec(this.line.slice(this.at))?.[0];
      const hex = escaped === "x" ? /^[0-9a-fA-F]{2}/.exec(this.line.slice(this.at + 1))?.[0] : undefined;
      if (octal !== undefined) {
        bytes.push(Number.parseInt(octal, 8));
        this.at += octal.length;
      } else if (hex !== undefined) {
        bytes.push(Number.parseInt(hex, 16));
        this.at += 3;
      } else {
        bytes.push(SIMPLE_ESCAPES[escaped] ?? escaped.charCodeAt(0));
        this.at += 1;
      }
    }
    return null;
  }

  quoted(): string | null {
    return this.take('"') ? this.escaped('"') : null;
  }

  /** The path `-y` names a descriptor by, `null` where it names none. */
  annotation(): string | null {
    return this.take("<") ? this.escaped(">") : null;
  }

  /** Steps past one argument, to the comma or the parenthesis that ends it. */
  skipArgument(): void {
    let depth = 0;
    while (this.at < this.line.length) {
      const char = this.line[this.at]!;
      if (depth === 0 && (char === "," || char === ")")) {
        return;
      }
      if (char === '"') {
        this.quoted();
        continue;
      }
      depth += char === "{" || char === "[" ? 1 : char === "}" || char === "]" ? -1 : 0;
      this.at += 1;
    }
  }

  /** The `) = ` before the result, which strace pads with spaces on a short line. */
  takeResult(): boolean {
    const result = /^\) *= /.exec(this.line.slice(this.at))?.[0];
    if (result === undefined) {
      return false;
    }
    this.at += result.length;
    return true;
  }

  /** Steps past every argument left, to the result. */
  toResult(): boolean {
    while (this.at < this.line.length && !this.takeResult()) {
      this.take(", ");
      const before = this.at;
      this.skipArgument();
      if (this.at === before && this.line[this.at] !== ")") {
        return false;
      }
    }
    return this.at < this.line.length;
  }
}

/** A descriptor's path or the working directory `AT_FDCWD` stands for, as `-y` decodes it. */
function directoryArgument(cursor: Cursor): string | null {
  if (!cursor.take("AT_FDCWD")) {
    const fd = /^\d+/.exec(cursor.line.slice(cursor.at))?.[0];
    if (fd === undefined) {
      return null;
    }
    cursor.at += fd.length;
  }
  return cursor.annotation();
}

/** The flags an open names, as strace spells them, whether bare or in `openat2`'s struct. */
function flagsArgument(cursor: Cursor): string {
  const start = cursor.at;
  cursor.skipArgument();
  return cursor.line.slice(start, cursor.at);
}

/** A write-only open reads nothing; any other at least finds the file, which a result may use. */
function readsContent(flags: string): boolean {
  return !/\bO_WRONLY\b/.test(flags);
}

/** One call's find: the kernel's path, none for a move, and the call's own, so the symlinks it
 * crossed can be named. */
interface Found {
  readonly path: string | null;
  readonly listed: boolean;
  readonly literal: string;
  /** Whether the call may have made the file, as an open naming `O_CREAT` may. */
  readonly created: boolean;
  /** Whether the call only wrote it, which reads nothing. */
  readonly writeOnly: boolean;
}

function readOf(line: string, cwd: { value: string }): Found | null {
  const call = /^(\w+)\(/.exec(line)?.[1];
  const shape = call === undefined ? undefined : PATH_CALLS[call];
  if (shape === undefined) {
    return null;
  }
  const cursor = new Cursor(line);
  cursor.at = call!.length + 1;
  let base = cwd.value;
  if (shape.at) {
    const directory = directoryArgument(cursor);
    if (directory === null || !cursor.take(", ")) {
      return null;
    }
    if (line.startsWith("AT_FDCWD", call!.length + 1)) {
      cwd.value = directory;
    }
    base = directory;
  }
  const path = cursor.quoted();
  if (path === null) {
    return null;
  }
  const flags = shape.opens === true && cursor.take(", ") ? flagsArgument(cursor) : "";
  if (!cursor.toResult()) {
    return null;
  }
  const result = /^\d+/.exec(line.slice(cursor.at))?.[0];
  if (result === undefined) {
    return null;
  }
  cursor.at += result.length;
  const literal = path.startsWith("/") ? path : `${base}/${path}`;
  const resolved = (shape.opens === true ? cursor.annotation() : null) ?? posix.resolve(base, path);
  if (call === "chdir") {
    cwd.value = resolved;
    return { path: null, listed: false, literal, created: false, writeOnly: false };
  }
  return {
    path: resolved,
    listed: /\bO_DIRECTORY\b/.test(flags) && !/\bO_PATH\b/.test(flags),
    literal,
    created: /\bO_CREAT\b/.test(flags),
    writeOnly: shape.opens === true && !readsContent(flags),
  };
}

/** The pid a spawning call's line names as its result, or `undefined`. */
function spawnedBy(line: string): number | undefined {
  const call = /^(\w+)\(/.exec(line)?.[1];
  if (call === undefined || !SPAWN_CALLS.includes(call)) {
    return undefined;
  }
  // Under `--pidns-translation` a pid the command's namespace numbers is followed by strace's.
  const pid = /\) *= (\d+)(?: \/\* (\d+) in strace's PID NS \*\/)?$/.exec(line);
  return pid === null ? undefined : Number(pid[2] ?? pid[1]);
}

/** The directory an `fchdir` moved into, as `-y` names its descriptor, or `undefined`. */
function fchdirTo(line: string): string | undefined {
  const cursor = new Cursor(line);
  if (!cursor.take("fchdir(") || /^\d+/.exec(line.slice(cursor.at)) === null) {
    return undefined;
  }
  cursor.at += /^\d+/.exec(line.slice(cursor.at))![0].length;
  const directory = cursor.annotation();
  return directory !== null && /\) *= 0$/.test(line) ? directory : undefined;
}

/** What a trace found under its tree's root, each path relative to it and code-unit sorted. */
export interface TracedPaths {
  /** Each path a call found short of writing it; a listed directory ends in `/`, the root `./`. */
  readonly found: readonly string[];
  /** Each path as a call named it, unnormalised, so a symlink the call crossed can be named. */
  readonly named: readonly string[];
  /** Each directory a process listed and then opened a file directly in, ending in `/`. */
  readonly followed: readonly string[];
  /** Each path a call may have made, which the run itself put there. */
  readonly created: readonly string[];
  /** Each program a process executed or tried to, in the order each made the call. */
  readonly executed: readonly Executed[];
  /** Each pid whose trace no process the tracer started accounts for, which is no evidence. */
  readonly stray: readonly number[];
}

/** `path` relative to `root` where it lies under it, its components kept as spelled. */
function under(root: string, path: string): string | null {
  return path.startsWith(`${root}/`) ? path.slice(root.length + 1) : null;
}

/** Each pid whose trace no other process's trace started. */
function startedByNone(traces: ReadonlyMap<number, string>): number[] {
  const children = new Set<number>();
  for (const trace of traces.values()) {
    for (const line of trace.split("\n")) {
      const child = spawnedBy(line);
      if (child !== undefined) {
        children.add(child);
      }
    }
  }
  return [...traces.keys()].filter((pid) => !children.has(pid));
}

/** Pure: what the traces found and named under `root`, read from the one process no other
 * started, each child from the directory its parent stood in when it started it. */
export function openedUnder(traces: ReadonlyMap<number, string>, root: string, workingDirectory: string): TracedPaths {
  const roots = startedByNone(traces);
  const found = new Set<string>();
  const named = new Set<string>();
  const followed = new Set<string>();
  const created = new Set<string>();
  const executed: Executed[] = [];
  const reached = new Set<number>();
  const pending: { readonly pid: number; readonly cwd: string }[] =
    roots.length === 1 ? [{ pid: roots[0]!, cwd: workingDirectory }] : [];
  while (pending.length > 0) {
    const { pid, cwd: started } = pending.shift()!;
    const trace = traces.get(pid);
    if (trace === undefined || reached.has(pid)) {
      continue;
    }
    reached.add(pid);
    // A relative path resolves from the directory the process last named or moved into.
    const cwd = { value: started };
    const listed = new Set<string>();
    for (const line of trace.split("\n")) {
      const child = spawnedBy(line);
      if (child !== undefined) {
        pending.push({ pid: child, cwd: cwd.value });
        continue;
      }
      const moved = fchdirTo(line);
      if (moved !== undefined) {
        cwd.value = moved;
        continue;
      }
      const ran = executedBy(line);
      if (ran !== undefined) {
        executed.push(ran);
      }
      const read = readOf(line, cwd);
      if (read === null) {
        continue;
      }
      const literal = under(root, read.literal);
      if (literal !== null) {
        named.add(literal);
      }
      const inside = read.path === null ? null : posix.relative(root, read.path);
      if (inside === null || inside === ".." || inside.startsWith("../") || (inside === "" && !read.listed)) {
        continue;
      }
      if (read.created) {
        created.add(inside);
      }
      if (read.writeOnly) {
        continue;
      }
      if (read.listed) {
        const directory = `${inside === "" ? "." : inside}/`;
        found.add(directory);
        listed.add(directory);
        continue;
      }
      found.add(inside);
      const parent = `${posix.dirname(inside)}/`;
      if (listed.has(parent)) {
        followed.add(parent);
      }
    }
  }
  return {
    found: [...found].sort(),
    named: [...named].sort(),
    followed: [...followed].sort(),
    created: [...created].sort(),
    executed,
    stray: [...traces.keys()].filter((pid) => !reached.has(pid)).sort((a, b) => a - b),
  };
}

/** The traces beneath the one process strace started, the isolating one, whose own calls are
 * not the command's; where strace started no single process, the traces as they are. */
export function beneathIsolation(traces: ReadonlyMap<number, string>): Map<number, string> {
  const roots = startedByNone(traces);
  const beneath = new Map(traces);
  if (roots.length === 1) {
    beneath.delete(roots[0]!);
  }
  return beneath;
}

/** Each pid's trace, as `-ff` names its files `<prefix>.<pid>`; a file named otherwise is no
 * process's and stands as stray pid -1. */
export function tracesByPid(files: ReadonlyMap<string, string>): Map<number, string> {
  const traces = new Map<number, string>();
  for (const [name, text] of files) {
    const pid = /^process\.(\d+)$/.exec(name)?.[1];
    traces.set(pid === undefined ? -1 - traces.size : Number(pid), text);
  }
  return traces;
}

/** One program a traced process executed, or tried to: the path it named and whether the kernel
 * ran it. */
export interface Executed {
  readonly path: string;
  readonly ran: boolean;
}

/** One `execve` line's program and whether the kernel ran it, or `undefined`. */
function executedBy(line: string): Executed | undefined {
  const cursor = new Cursor(line);
  if (!cursor.take("execve(")) {
    return undefined;
  }
  const path = cursor.quoted();
  if (path === null || !cursor.toResult()) {
    return undefined;
  }
  return { path, ran: /^0\b/.test(line.slice(cursor.at)) };
}

/** The most symlinks one path resolves through, as Linux's own limit. */
const SYMLINK_HOPS = 40;

/** Pure: each symlink of the tree a path crosses, given the tree's symlinks by path with their
 * targets, followed as the kernel follows them; a target leaving the tree ends the walk. */
export function crossedSymlinks(path: string, links: ReadonlyMap<string, string>): string[] {
  const crossed: string[] = [];
  const pending = path.split("/");
  const at: string[] = [];
  let hops = 0;
  while (pending.length > 0) {
    const part = pending.shift()!;
    if (part === "" || part === ".") {
      continue;
    }
    if (part === "..") {
      if (at.pop() === undefined) {
        return crossed;
      }
      continue;
    }
    const candidate = [...at, part].join("/");
    const target = links.get(candidate);
    if (target === undefined) {
      at.push(part);
      continue;
    }
    crossed.push(candidate);
    if (target.startsWith("/") || ++hops > SYMLINK_HOPS) {
      return crossed;
    }
    pending.unshift(...target.split("/"));
  }
  return crossed;
}

/** A program found by searching the caller's `PATH`, which a recorded run must be handed. */
export interface FoundProgram {
  readonly name: string;
  readonly path: string;
}

/** Pure: each program run from a directory on `searchPath`, once by name, and each sought there
 * in vain; one run by a path elsewhere, a helper or a tree's file, needs no name on any `PATH`. */
export function programsSearched(
  executed: readonly Executed[],
  searchPath: string,
): { readonly found: readonly FoundProgram[]; readonly absent: readonly string[] } {
  const directories = new Set(searchPath.split(delimiter).filter((entry) => entry.length > 0));
  const found = new Map<string, string>();
  const tried = new Set<string>();
  for (const { path, ran } of executed) {
    if (!directories.has(dirname(path))) {
      continue;
    }
    const name = basename(path);
    if (ran && !found.has(name)) {
      found.set(name, path);
    }
    tried.add(name);
  }
  return {
    found: [...found].map(([name, path]) => ({ name, path })).sort((a, b) => (a.name < b.name ? -1 : 1)),
    absent: [...tried].filter((name) => !found.has(name)).sort(),
  };
}
