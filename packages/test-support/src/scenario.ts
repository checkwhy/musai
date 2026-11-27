import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import {
  appendFile,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { exitCodeForClass } from "@musai/records";
import { LOCAL_DIR, MUSAI_DIR, Store } from "@musai/store";
import { keyPrincipalOf } from "@musai/trust";
import { execa } from "execa";
import { fixedClock, SCENARIO_INSTANT } from "./clock.js";
import { fixWorkspaceKey } from "./pseudonyms.js";
import { receiptIds } from "./receipts.js";
import { writeTrustFile } from "./trust-fixtures.js";

/** A name no terminal answers to, so two runs mint the same attestation whoever runs them. */
export const SCENARIO_PRINCIPAL = "scenario-suite";

/** Exactly one of `append`, `json` and `remove`; `json` is written whole, so a path in it stays
 * valid. */
export interface Edit {
  readonly path: string;
  readonly append?: string;
  readonly json?: unknown;
  readonly remove?: true;
}

/** Replaces all of `repo` but `.git` with `from`, committed under a pinned identity and date, or
 * with no `message` only staged, as a repository before its first commit holds it. */
export interface Commit {
  readonly repo: string;
  readonly from: string;
  readonly message?: string;
}

/** The directory `from` names copied into `to`, made if absent: a person's own files appearing in a
 * folder that is no repository. */
export interface Copy {
  readonly from: string;
  readonly to: string;
}

/** A file `from` names, committed at `file` on the workspace's trust branch: a person's own commit
 * there, which no scenario step may make through the binary, since none runs at a terminal. */
export interface TrustWrite {
  readonly file: string;
  readonly from: string;
  /** The workspace whose trust branch takes the file; absent, `$WORKSPACE`. */
  readonly workspace?: string;
}

/** A tool called over the built MCP server; where it asks the person through an elicitation, the
 * client answers `choice`, the one person's channel a step reaches. */
export interface McpCall {
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly choice?: string;
  /** Starts the server naming no principal, as a model's client launching it would. */
  readonly unnamed?: true;
  /** Set where the kernel must refuse the call; the step's output is the refusal. */
  readonly refused?: true;
}

/** One invocation of the binary, one edit, one copy, one commit to a repository it owns or to the
 * workspace's trust branch, or one call of a tool over MCP. */
export interface Step {
  readonly id: string;
  readonly args?: readonly string[];
  readonly exit?: number;
  readonly edit?: Edit;
  readonly commit?: Commit;
  readonly copy?: Copy;
  readonly trust?: TrustWrite;
  readonly mcp?: McpCall;
  /** A CLI or MCP step's own instant, so a scenario can write an older record and a newer one; it
   * must not run earlier than a step before it, since receipt reuse compares ages. */
  readonly now?: string;
  /** A CLI step's directory, made if absent, in place of the workspace's. */
  readonly in?: string;
  /** A pair in the scenario's `keys/` a workspace this step makes takes as its own, so a second
   * writer's workspace signs alike on every run. */
  readonly key?: string;
  /** Lets a check watch its run, as it does wherever strace can; every other step's check runs
   * unwatched, so it answers alike on every machine. */
  readonly observe?: true;
  /** Paths to the ids a list in the output is sorted by, its last `[*]` naming the list, as
   * `$.claims[*].claim`; the list is held to its ids' order and recorded in its placeholders'. */
  readonly idOrdered?: readonly string[];
}

export function stepInstant(step: Step): string {
  return step.now ?? SCENARIO_INSTANT;
}

export interface Scenario {
  readonly steps: readonly Step[];
  /** Step ids replayed after the fold is deleted; each must answer as it did the first time. */
  readonly replay: readonly string[];
  /** Ids of `why` steps whose derivation must reach an evidence hop. */
  readonly holds: readonly string[];
  /** Steps whose bytes move with every commit to this repository: run and compared across runs,
   * never recorded; the measurement rule in `packages/scenarios/README.md` finds them. */
  readonly unrecorded?: readonly string[];
}

export interface ScenarioRun {
  readonly outputs: ReadonlyMap<string, string>;
  /** The first run's outputs before normalisation, for an assertion about what it would hide. */
  readonly raw: ReadonlyMap<string, string>;
  /** Both streams each CLI step of the first run printed, unnormalised; one alone is recorded. */
  readonly printed: ReadonlyMap<string, Printed>;
  /** The workspace path the first run used, as the runner spelled it. */
  readonly workspace: string;
  /** The receipts the first run left, so an event about a run reads as a receipt or not. */
  readonly receipts: ReadonlySet<string>;
}

export interface Printed {
  readonly stdout: string;
  readonly stderr: string;
}

interface StepsRun {
  readonly outputs: Map<string, string>;
  readonly raw: Map<string, string>;
  readonly printed: Map<string, Printed>;
}

interface RunContext {
  readonly repo: string;
  readonly scenarioDir: string;
  readonly workspace: string;
  readonly cli: string;
  readonly parsed: Map<string, unknown>;
}

const COMMIT_SHA = /\b[0-9a-f]{40}\b/g;
/** A writer's ref names the machine it writes from, an id minted at random on each run. */
const WRITER_MACHINE = /(?<=\b(?:workspace|key-[0-9a-f]{64})-)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g;
const INSTANT = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g;

/** A workspace key's id is minted at random; the hash after it is an id's width, and placeheld. */
const PSEUDONYM_KEY_ID = /pseudonym:[^:\s"]+:/g;

/** Each workspace's own key is minted at random when the workspace is made, so it is named by the
 * workspace it belongs to. */
function ownKeys(context: Pick<RunContext, "workspace">): [principal: string, name: string][] {
  const owners: [string, string][] = [
    [context.workspace, "<workspace-key>"],
    [homeForScenarios(), "<home-key>"],
  ];
  return owners.flatMap(([dir, name]) => {
    try {
      const line = readFileSync(join(dir, MUSAI_DIR, LOCAL_DIR, "signing", "key.pub"), "utf8");
      return [[keyPrincipalOf(line), name] as [string, string]];
    } catch {
      return [];
    }
  });
}

/** A directory as the system resolves it, which macOS spells under `/private` for a temporary one;
 * the resolved spelling is replaced first, since it holds the other. */
function realOf(dir: string): string {
  try {
    return realpathSync(dir);
  } catch {
    return dir;
  }
}

/** Where a system tool lives differs by platform (`/usr/bin/sh` on Linux, `/bin/sh` on macOS), so a
 * tool named at a system directory of PATH is recorded as `<path>/<tool>`. */
function withSystemTools(text: string): string {
  return text.replace(/(?<=["\s'(=])(?:\/usr)?(?:\/local)?\/s?bin\/(?=[\w.+-]+(?:["\s')]|$))/gm, "<path>/");
}

/** The user's name is left alone: every step pins its principal, and replacing it would rewrite
 * any word it spells. */
export function normalise(text: string, context: Pick<RunContext, "repo" | "scenarioDir" | "workspace">): string {
  const keyed = ownKeys(context).reduce(
    (replaced, [principal, name]) => replaced.replaceAll(principal, name).replaceAll(principal.slice(4), name),
    text,
  );
  const dirs: [dir: string, name: string][] = [
    [context.workspace, "<workspace>"],
    [context.scenarioDir, "<scenario>"],
    [context.repo, "<repo>"],
    [homeForScenarios(), "<home>"],
    [dirname(process.execPath), "<node>"],
  ];
  const named = dirs.reduce(
    (replaced, [dir, name]) => replaced.replaceAll(realOf(dir), name).replaceAll(dir, name),
    keyed,
  );
  return withSystemTools(named)
    .replace(COMMIT_SHA, "<commit>")
    .replace(WRITER_MACHINE, "<machine>")
    .replace(INSTANT, "<time>")
    .replace(PSEUDONYM_KEY_ID, "pseudonym:<key>:");
}

function lookup(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const segment of path) {
    if (current === null || typeof current !== "object") {
      throw new Error(`cannot read ${segment} of a ${typeof current}`);
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/** Beside the workspace, so a key never enters the tree a check measures. */
function keysDir(context: Pick<RunContext, "workspace">): string {
  return `${context.workspace}-keys`;
}

/** Git keeps no file mode but the executable bit, and `ssh-keygen` refuses a key others may read,
 * so a scenario's committed keys are copied out owner-only. */
async function prepareKeys(context: RunContext): Promise<void> {
  const committed = join(context.scenarioDir, "keys");
  const names = await readdir(committed).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  });
  await rm(keysDir(context), { recursive: true, force: true });
  for (const name of names) {
    await mkdir(keysDir(context), { recursive: true });
    await cp(join(committed, name), join(keysDir(context), name));
    await chmod(join(keysDir(context), name), 0o600);
  }
}

/** `$WORKSPACE`, `$REPO`, `$SCENARIO`, `$KEYS` and `$HOME` name the
 * directories; `${step.a.b.0}` reads a field of an earlier step's parsed JSON output. */
export function resolvePlaceholders(args: readonly string[], context: RunContext): string[] {
  return args.map((arg) =>
    arg
      .replaceAll("$KEYS", keysDir(context))
      .replaceAll("$HOME", homeForScenarios())
      .replaceAll("$WORKSPACE", context.workspace)
      .replaceAll("$REPO", context.repo)
      .replaceAll("$SCENARIO", context.scenarioDir)
      .replace(/\$\{([^}]+)\}/g, (_match, reference: string) => {
        const [stepId, ...path] = reference.split(".");
        const parsed = context.parsed.get(stepId ?? "");
        if (parsed === undefined) {
          throw new Error(`step ${stepId} has no parsed output to read ${reference} from`);
        }
        return String(lookup(parsed, path));
      }),
  );
}

function resolveJson(value: unknown, context: RunContext): unknown {
  if (typeof value === "string") {
    return resolvePlaceholders([value], context)[0];
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveJson(item, context));
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveJson(item, context)]));
  }
  return value;
}

/** The directory a run owns, its workspace's parent, which must lie under the system's temporary
 * directory, so no step can reach a clone or a home. */
function runDirectory(context: Pick<RunContext, "workspace">): string {
  const root = dirname(resolve(context.workspace));
  if (!root.startsWith(`${resolve(tmpdir())}${sep}`)) {
    throw new Error(
      `a scenario's workspace ${context.workspace} lies outside a directory of its own under ${tmpdir()}`,
    );
  }
  return root;
}

/** Refuses a step that would write, remove, copy over or commit at `path` outside the run's own
 * directory or the suite's home, before it acts: one did once empty the clone it ran from. */
function refuseOutsideRun(context: Pick<RunContext, "workspace">, path: string, act: string): void {
  const at = resolve(path);
  const inside = [runDirectory(context), homeForScenarios()].some((root) => at.startsWith(`${root}${sep}`));
  if (!inside) {
    throw new Error(
      `refusing to ${act} ${path}: it lies outside the run's own directory; name a path under $WORKSPACE`,
    );
  }
}

export async function applyEdit(edit: Edit, context: RunContext): Promise<void> {
  if ([edit.append, edit.json, edit.remove].filter((form) => form !== undefined).length !== 1) {
    throw new Error(`the edit of ${edit.path} must give exactly one of append, json and remove`);
  }
  const [path] = resolvePlaceholders([edit.path], context);
  refuseOutsideRun(context, path!, "edit");
  if (edit.remove !== undefined) {
    await rm(path!);
  } else if (edit.append !== undefined) {
    await mkdir(dirname(path!), { recursive: true });
    await appendFile(path!, edit.append);
  } else {
    await mkdir(dirname(path!), { recursive: true });
    await writeFile(path!, JSON.stringify(resolveJson(edit.json, context)));
  }
}

/** Pinned identity, dates and configuration give the same shas on every run on one machine; a
 * filesystem with no executable bit commits a different tree. */
export async function commitStep(
  commit: Commit,
  context: RunContext,
): Promise<{ commit: string | null; tree: string }> {
  const [repo, from] = resolvePlaceholders([commit.repo, commit.from], context);
  refuseOutsideRun(context, repo!, "commit into");
  const git = async (args: readonly string[]): Promise<string> =>
    (
      await execa("git", args, {
        cwd: repo!,
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: SCENARIO_PRINCIPAL,
          GIT_AUTHOR_EMAIL: "scenario-suite@musai.invalid",
          GIT_AUTHOR_DATE: SCENARIO_INSTANT,
          GIT_COMMITTER_NAME: SCENARIO_PRINCIPAL,
          GIT_COMMITTER_EMAIL: "scenario-suite@musai.invalid",
          GIT_COMMITTER_DATE: SCENARIO_INSTANT,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: join(context.workspace, "no-global-gitconfig"),
        },
      })
    ).stdout.trim();
  await mkdir(repo!, { recursive: true });
  const entries = await readdir(repo!);
  if (!entries.includes(".git")) {
    await git(["init", "--quiet", "--initial-branch", "main"]);
  }
  for (const entry of entries.filter((name) => name !== ".git")) {
    await rm(join(repo!, entry), { recursive: true, force: true });
  }
  await cp(from!, repo!, { recursive: true });
  await git(["add", "-A"]);
  if (commit.message === undefined) {
    return { commit: null, tree: await git(["write-tree"]) };
  }
  await git(["commit", "--quiet", "-m", commit.message]);
  return { commit: await git(["rev-parse", "HEAD"]), tree: await git(["rev-parse", "HEAD^{tree}"]) };
}

export async function trustStep(trust: TrustWrite, context: RunContext): Promise<{ file: string }> {
  const [from, workspace] = resolvePlaceholders([trust.from, trust.workspace ?? context.workspace], context);
  await writeTrustFile({ gitDir: join(workspace!, MUSAI_DIR) }, trust.file, await readFile(from!, "utf8"));
  return { file: trust.file };
}

/** Calls `mcp.tool` over the built MCP server, its client answering each elicitation `choice`. */
export async function mcpStep(step: Step, context: RunContext): Promise<unknown> {
  const { tool, choice, refused: expectRefused } = step.mcp!;
  const args = resolveJson(step.mcp!.arguments, context) as Record<string, unknown>;
  const server = join(context.repo, "packages", "distribution", "dist", "bin", "mcp.js");
  const client = new Client({ name: "musai-scenario", version: "0.0.0" }, { capabilities: { elicitation: {} } });
  client.setRequestHandler(ElicitRequestSchema, (request) => {
    if (choice === undefined) {
      throw new Error(`step ${step.id} names no choice, and ${tool} asked: ${request.params.message}`);
    }
    const schema = (request.params as { requestedSchema: { properties: Record<string, unknown> } }).requestedSchema;
    return {
      action: "accept",
      content: Object.fromEntries(Object.keys(schema.properties).map((key) => [key, choice])),
    };
  });
  const { MUSAI_PRINCIPAL: pinned, ...unnamed } = stepEnvironment(step, context.repo);
  const env = Object.fromEntries(
    Object.entries(step.mcp!.unnamed === true ? unnamed : { ...unnamed, MUSAI_PRINCIPAL: pinned }).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );
  const served = context.workspace;
  await mkdir(served, { recursive: true });
  await client.connect(
    new StdioClientTransport({
      command: "node",
      args: [server, "--workspace", served, "--lab", "--json"],
      cwd: served,
      env,
    }),
  );
  try {
    const answered = await client.callTool({ name: tool, arguments: args });
    const refused = answered.isError === true;
    if (refused !== (expectRefused === true)) {
      throw new Error(`step ${step.id} was ${refused ? "refused" : "answered"}: ${JSON.stringify(answered.content)}`);
    }
    return refused ? answered.content : answered.structuredContent;
  } finally {
    await client.close();
  }
}

/** Fixed whatever the shell had, since a build records the digest of the `node` a `PATH` lookup
 * resolves; Windows keeps no fixed tool directory, so the shell's entries follow there. */
export function scenarioPath(repo: string): string {
  const system = process.platform === "win32" ? (process.env["PATH"] ?? "").split(delimiter) : ["/usr/bin", "/bin"];
  return [dirname(process.execPath), join(repo, "node_modules", ".bin"), ...system].join(delimiter);
}

let scenarioHome: string | undefined;

/** One home for every surface a run spawns, so none reads or writes the operator's workspace; the
 * workspace guard's `MUSAI_WORKSPACE` passes through, so a step naming none refuses. */
function homeForScenarios(): string {
  if (scenarioHome === undefined) {
    const made = mkdtempSync(join(tmpdir(), "musai-scenario-home-"));
    process.once("exit", () => rmSync(made, { recursive: true, force: true }));
    scenarioHome = made;
  }
  return scenarioHome;
}

/** A surface's environment as an operator's whose home is `home` and who names no workspace. */
export function operatorEnvironment(home: string): Record<string, string | undefined> {
  const { MUSAI_WORKSPACE: _named, ...inherited } = process.env;
  return { ...inherited, HOME: home, USERPROFILE: home };
}

const COMMITTED_KEYS = fileURLToPath(new URL("../keys/", import.meta.url));

/** The principal a scenario's workspace signs as: the committed pair it was made with. */
export function scenarioWorkspacePrincipal(): string {
  return keyPrincipalOf(readFileSync(join(COMMITTED_KEYS, "workspace-signing-key.pub"), "utf8"));
}

/** One session every step acts in, so the attestations it lands repeat on every run. */
const SCENARIO_SESSION = "scenario:recorded";

export function stepEnvironment(step: Step, repo: string): Record<string, string | undefined> {
  const {
    MUSAI_OBSERVE: _shellsObserve,
    MUSAI_SESSION: _shellsSession,
    CLAUDE_CODE_SESSION_ID: _harnessSession,
    ...inherited
  } = process.env;
  const home = homeForScenarios();
  return {
    ...inherited,
    HOME: home,
    USERPROFILE: home,
    PATH: scenarioPath(repo),
    MUSAI_NOW: stepInstant(step),
    MUSAI_PRINCIPAL: SCENARIO_PRINCIPAL,
    MUSAI_SESSION: SCENARIO_SESSION,
    MUSAI_WORKSPACE_KEY: join(COMMITTED_KEYS, "workspace-signing-key"),
    ...(step.observe === true ? {} : { MUSAI_OBSERVE: "off" }),
  };
}

/** A maximal run of lowercase hex digits: never a piece of a longer run. */
const HEX_RUN = /(?<![0-9a-f])[0-9a-f]+(?![0-9a-f])/g;

const ID_WIDTH = 64;

/** A shorter hex run is more often a word or a number than a label shortening an id. */
const LABEL_FLOOR = 8;

function idsIn(text: string): string[] {
  return [...text.matchAll(HEX_RUN)].map(([run]) => run).filter((run) => run.length === ID_WIDTH);
}

/** A path's steps, `.name` into an object and `[*]` into every entry of an array. */
function pathSteps(path: string): string[] {
  const steps = path.slice(1).match(/\.[^.[]+|\[\*\]/g) ?? [];
  if (!path.startsWith("$") || steps.join("") !== path.slice(1)) {
    throw new Error(`${path} is no path: write $ followed by .name and [*] steps`);
  }
  return steps;
}

function reached(value: unknown, steps: readonly string[]): unknown[] {
  return steps.reduce<unknown[]>(
    (current, step) =>
      current.flatMap((held) => {
        if (step === "[*]") {
          return Array.isArray(held) ? held : [];
        }
        return held !== null && typeof held === "object" && !Array.isArray(held) && Object.hasOwn(held, step.slice(1))
          ? [(held as Record<string, unknown>)[step.slice(1)]]
          : [];
      }),
    [value],
  );
}

/** Each list `path` names, held ascending by its real ids and then put in the order of the
 * placeholders earlier outputs gave them, so no machine's ids decide where an entry stands. */
function inPlaceholderOrder(text: string, paths: readonly string[], numbers: ReadonlyMap<string, number>): string {
  const value: unknown = JSON.parse(text);
  if (JSON.stringify(value) !== text) {
    throw new Error("an output with a list in id order is compact JSON, so it prints alike once reordered");
  }
  for (const path of paths) {
    const steps = pathSteps(path);
    const list = steps.lastIndexOf("[*]");
    if (list === -1) {
      throw new Error(`${path} names no list: its last [*] is the list sorted by the ids it leads to`);
    }
    const lists = reached(value, steps.slice(0, list));
    if (lists.length === 0 || !lists.every(Array.isArray)) {
      throw new Error(`${path} names no list in the output`);
    }
    for (const entries of lists) {
      const keyed = entries.map((entry) => {
        const [key] = reached(entry, steps.slice(list + 1));
        const id = typeof key === "string" ? idsIn(key)[0] : undefined;
        if (id === undefined) {
          throw new Error(`${path} leads to no id in an entry of its list`);
        }
        const number = numbers.get(id);
        if (number === undefined) {
          throw new Error(`${path} lists ${id}, which no earlier step printed, so its place would follow its id`);
        }
        return { entry, id, number };
      });
      keyed.forEach(({ id }, at) => {
        if (at > 0 && keyed[at - 1]!.id >= id) {
          throw new Error(`${path} lists ${keyed[at - 1]!.id} before ${id}, out of the ids' order`);
        }
      });
      entries.splice(0, entries.length, ...keyed.sort((a, b) => a.number - b.number).map(({ entry }) => entry));
    }
  }
  return JSON.stringify(value);
}

const ID_OR_LABEL = `(?:sha256:|(?<![0-9a-f]))[0-9a-f]{${LABEL_FLOOR},${ID_WIDTH}}(?![0-9a-f])`;

const ID_RUN = new RegExp(`${ID_OR_LABEL}(?:(","|, )${ID_OR_LABEL}(?:\\1${ID_OR_LABEL})*)`);

const HEX_OR_ID_RUN = new RegExp(`${ID_RUN.source}|${HEX_RUN.source}`, "g");

/** Numbers each id and label by first appearance, and records a numbered run printed in id order
 * in its placeholders' order, so no machine's ids decide a recording. */
export function placeholderIds(
  outputs: readonly string[],
  idOrdered: readonly (readonly string[] | undefined)[] = [],
): string[] {
  const ids = new Set(outputs.flatMap(idsIn));
  const numbers = new Map<string, number>();
  const idOf = (run: string): string | undefined =>
    run.length === ID_WIDTH ? run : run.length >= LABEL_FLOOR ? onlyIdShortenedTo(run, ids) : undefined;
  const placeholder = (run: string): string => {
    const id = idOf(run);
    if (id === undefined) {
      return run;
    }
    let number = numbers.get(id);
    if (number === undefined) {
      number = numbers.size + 1;
      numbers.set(id, number);
    }
    return run.length === ID_WIDTH ? `<id-${number}>` : `<id-${number}:${run.length}>`;
  };
  const prefixed = (item: string): string => (item.startsWith("sha256:") ? "sha256:" : "");
  return outputs.map((output, at) => {
    const paths = idOrdered[at] ?? [];
    const text = paths.length === 0 ? output : inPlaceholderOrder(output, paths, numbers);
    return text.replace(HEX_OR_ID_RUN, (match, separator: string | undefined) => {
      if (separator === undefined) {
        return placeholder(match);
      }
      const items = match.split(separator);
      const resolved = items.map((item) => idOf(item.slice(prefixed(item).length)));
      const ascending = resolved.every((id, i) => id !== undefined && (i === 0 || resolved[i - 1]! < id));
      if (ascending && resolved.every((id) => numbers.has(id!))) {
        const number = new Map(items.map((item, i) => [item, numbers.get(resolved[i]!)!]));
        items.sort((a, b) => number.get(a)! - number.get(b)!);
      }
      return items.map((item) => prefixed(item) + placeholder(item.slice(prefixed(item).length))).join(separator);
    });
  });
}

function onlyIdShortenedTo(label: string, ids: ReadonlySet<string>): string | undefined {
  const shortened = [...ids].filter((id) => id.startsWith(label));
  return shortened.length === 1 ? shortened[0] : undefined;
}

/** The outputs with ids as placeholders, in the form a recording holds them; `idOrdered` names a
 * step's lists in id order, as `Step.idOrdered` does. */
export function withPlaceholderIds(
  outputs: ReadonlyMap<string, string>,
  idOrdered: ReadonlyMap<string, readonly string[]> = new Map(),
): Map<string, string> {
  const ids = [...outputs.keys()];
  const placeheld = placeholderIds(
    ids.map((id) => outputs.get(id)!),
    ids.map((id) => idOrdered.get(id)),
  );
  return new Map(ids.map((id, at) => [id, placeheld[at]!]));
}

export function firstDifference(
  actual: ReadonlyMap<string, string>,
  recorded: ReadonlyMap<string, string>,
  idOrdered: ReadonlyMap<string, readonly string[]> = new Map(),
): { readonly id: string; readonly recorded: string; readonly actual: string } | undefined {
  const placeheld = withPlaceholderIds(actual, idOrdered);
  for (const [id, text] of placeheld) {
    if (text !== recorded.get(id)) {
      return { id, recorded: recorded.get(id)!, actual: text };
    }
  }
  return undefined;
}

async function runSteps(scenario: Scenario, context: RunContext): Promise<StepsRun> {
  await prepareKeys(context);
  const outputs = new Map<string, string>();
  const raw = new Map<string, string>();
  const printed = new Map<string, Printed>();
  for (const step of scenario.steps) {
    if (step.edit !== undefined) {
      await applyEdit(step.edit, context);
      continue;
    }
    if (step.copy !== undefined) {
      const [from, to] = resolvePlaceholders([step.copy.from, step.copy.to], context);
      refuseOutsideRun(context, to!, "copy over");
      await cp(from!, to!, { recursive: true });
      continue;
    }
    if (step.commit !== undefined) {
      const answer = await commitStep(step.commit, context);
      raw.set(step.id, JSON.stringify(answer));
      outputs.set(step.id, normalise(JSON.stringify(answer), context));
      context.parsed.set(step.id, answer);
      continue;
    }
    if (step.mcp !== undefined) {
      const answer = await mcpStep(step, context);
      if (step.mcp.tool === "workspace_init") {
        await fixWorkspaceKey(context.workspace);
      }
      raw.set(step.id, JSON.stringify(answer));
      outputs.set(step.id, normalise(JSON.stringify(answer), context));
      context.parsed.set(step.id, answer);
      continue;
    }
    if (step.trust !== undefined) {
      const answer = await trustStep(step.trust, context);
      raw.set(step.id, JSON.stringify(answer));
      outputs.set(step.id, normalise(JSON.stringify(answer), context));
      continue;
    }
    const args = resolvePlaceholders(step.args ?? [], context);
    const [directory] = step.in === undefined ? [context.workspace] : resolvePlaceholders([step.in], context);
    if ((await stat(directory!).catch(() => null)) === null) {
      refuseOutsideRun(context, directory!, "make the directory");
    }
    await mkdir(directory!, { recursive: true });
    const workspace = args.includes("--workspace") ? [] : ["--workspace", context.workspace];
    const result = await execa("node", [context.cli, ...args, ...workspace, "--json"], {
      cwd: directory,
      env: {
        ...stepEnvironment(step, context.repo),
        ...(step.key === undefined ? {} : { MUSAI_WORKSPACE_KEY: join(keysDir(context), step.key) }),
      },
      extendEnv: false,
      reject: false,
    });
    const expectedExit = step.exit ?? 0;
    if (result.exitCode !== expectedExit) {
      throw new Error(`step ${step.id} exited ${result.exitCode}, expected ${expectedExit}\n${result.stderr}`);
    }
    // A claim that does not hold is an answer on stdout, where a refusal is on stderr.
    const text = expectedExit === 0 || expectedExit === exitCodeForClass("unheld") ? result.stdout : result.stderr;
    raw.set(step.id, text);
    outputs.set(step.id, normalise(text, context));
    printed.set(step.id, { stdout: result.stdout, stderr: result.stderr });
    if (text.length > 0) {
      context.parsed.set(step.id, JSON.parse(text));
    }
    // A workspace key minted per run would give each run its own pseudonyms and salts.
    if (args[0] === "init" && expectedExit === 0) {
      await fixWorkspaceKey(context.workspace);
    }
  }
  return { outputs, raw, printed };
}

export function derivationNodes(node: {
  readonly label: string;
  readonly children: readonly unknown[];
}): { readonly label: string }[] {
  const children = node.children as { readonly label: string; readonly children: readonly unknown[] }[];
  return [node, ...children.flatMap(derivationNodes)];
}

function contextFieldsFor(scenarioDir: string): Pick<RunContext, "repo" | "scenarioDir" | "cli" | "parsed"> {
  const repo = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
  return {
    repo,
    scenarioDir,
    cli: join(repo, "packages", "distribution", "dist", "bin", "cli.js"),
    parsed: new Map(),
  };
}

/** One path for both runs of a call, since an id may digest it; `root` is the call's own. */
async function contextFor(scenarioDir: string, root: string): Promise<RunContext> {
  const workspace = join(root, basename(scenarioDir));
  // The receiver's, the operator's and every other workspace a run makes beside its own.
  for (const entry of await readdir(root)) {
    if (entry === basename(workspace) || entry.startsWith(`${basename(workspace)}-`)) {
      await rm(join(root, entry), { recursive: true, force: true });
    }
  }
  await mkdir(workspace, { recursive: true });
  return { ...contextFieldsFor(scenarioDir), workspace };
}

/** The steps alone, into a directory the caller owns; an id minted here may differ from `expected/`
 * wherever the workspace path reaches it, so a test compares live answers only. */
export async function runScenarioInto(scenarioDir: string, workspace: string): Promise<ReadonlyMap<string, unknown>> {
  const scenario = JSON.parse(await readFile(join(scenarioDir, "scenario.json"), "utf8")) as Scenario;
  const context: RunContext = { ...contextFieldsFor(scenarioDir), workspace };
  await runSteps(scenario, context);
  return context.parsed;
}

/** Removing no `index.sqlite` means the fold has moved, and the replay check would pass without a
 * rebuild. */
export async function deleteFolds(localDir: string): Promise<void> {
  let removed = 0;
  async function walk(dir: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        return [];
      }
      throw error;
    });
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
      } else if (entry.name === "index.sqlite") {
        await rm(path, { force: true });
        removed += 1;
      }
    }
  }
  await walk(localDir);
  if (removed === 0) {
    throw new Error(
      `deleted no index.sqlite under ${localDir}: the replay check depends on the fold actually being ` +
        "deleted, so a moved fold path needs this walk updated rather than left to pass vacuously",
    );
  }
}

/** Each step's output as `<id>.stdout` in `dir`, every other file there removed; each file is
 * renamed into place, so two host projects recording one scenario at once never race on `dir`. */
export async function writeRecording(dir: string, outputs: ReadonlyMap<string, string>): Promise<void> {
  await mkdir(dir, { recursive: true });
  const names = new Set([...outputs.keys()].map((id) => `${id}.stdout`));
  const staging = await mkdtemp(join(dir, stagingPrefix(hostname(), process.pid)));
  try {
    for (const [id, text] of outputs) {
      await writeFile(join(staging, `${id}.stdout`), text);
      await rename(join(staging, `${id}.stdout`), join(dir, `${id}.stdout`));
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  for (const name of await readdir(dir)) {
    if (!names.has(name) && !(name.startsWith(STAGING) && stagedByLiveProcess(name))) {
      await rm(join(dir, name), { recursive: true, force: true });
    }
  }
}

const STAGING = ".recording-";

/** The host in hex, so the `.` after it, which hex never holds, ends it whatever its name. */
export function stagingPrefix(host: string, pid: number): string {
  return `${STAGING}${Buffer.from(host).toString("hex")}.${pid}.`;
}

/** The host and pid a staging name carries, `null` for a name `stagingPrefix` never wrote. */
export function stagedBy(name: string): { readonly host: string; readonly pid: number } | null {
  const encoded = /^((?:[0-9a-f]{2})+)\.(\d+)\./.exec(name.slice(STAGING.length));
  return encoded === null ? null : { host: Buffer.from(encoded[1]!, "hex").toString(), pid: Number(encoded[2]) };
}

/** Whether the recording that staged `name` may still be writing: one on another host or naming
 * none may be; one on this host whose process is gone was killed. */
export function stagedByLiveProcess(name: string): boolean {
  const staged = stagedBy(name);
  if (staged === null || staged.host !== hostname()) {
    return true;
  }
  const { pid } = staged;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Runs twice with a replay and a `holds` walk, then holds the outputs, ids as placeholders,
 * against `expected/`, or records them under `MUSAI_SCENARIO_RECORD=1`. */
export async function runScenario(scenarioDir: string): Promise<ScenarioRun> {
  const scenario = JSON.parse(await readFile(join(scenarioDir, "scenario.json"), "utf8")) as Scenario;
  const root = await mkdtemp(join(tmpdir(), "musai-scenario-"));
  try {
    const first = await contextFor(scenarioDir, root);
    const { outputs, raw, printed } = await runSteps(scenario, first);
    await deleteFolds(join(first.workspace, MUSAI_DIR, LOCAL_DIR));
    const { outputs: replayed } = await runSteps(
      { ...scenario, steps: scenario.steps.filter((step) => scenario.replay.includes(step.id)) },
      first,
    );
    for (const [id, text] of replayed) {
      if (outputs.get(id) !== text) {
        throw new Error(`step ${id} answered differently after the fold was rebuilt`);
      }
    }
    for (const id of scenario.holds) {
      const derivation = (
        first.parsed.get(id) as
          | { readonly derivation?: { readonly label: string; readonly children: readonly unknown[] } }
          | undefined
      )?.derivation;
      if (derivation === undefined || !derivationNodes(derivation).some((hop) => hop.label === "evidence")) {
        throw new Error(`step ${id} does not reach an evidence hop`);
      }
    }
    const second = await contextFor(scenarioDir, root);
    const { outputs: again } = await runSteps(scenario, second);
    for (const [id, text] of outputs) {
      if (again.get(id) !== text) {
        throw new Error(`step ${id} answered differently on the second run:\n${text}\n---\n${again.get(id)}`);
      }
    }
    const unrecorded = new Set(scenario.unrecorded ?? []);
    const expectedDir = join(scenarioDir, "expected");
    const compared = new Map([...outputs].filter(([id]) => !unrecorded.has(id)));
    const idOrdered = new Map(scenario.steps.flatMap(({ id, idOrdered: paths }) => (paths ? [[id, paths]] : [])));
    if (process.env["MUSAI_SCENARIO_RECORD"] === "1") {
      await writeRecording(expectedDir, withPlaceholderIds(compared, idOrdered));
    } else {
      const files = new Set(await readdir(expectedDir));
      const recorded = new Map<string, string>();
      for (const id of compared.keys()) {
        const file = `${id}.stdout`;
        if (!files.has(file)) {
          throw new Error(`no recorded output for step ${id}; run with MUSAI_SCENARIO_RECORD=1 and read the diff`);
        }
        recorded.set(id, await readFile(join(expectedDir, file), "utf8"));
        files.delete(file);
      }
      if (files.size > 0) {
        throw new Error(`recorded outputs with no step: ${[...files].join(", ")}`);
      }
      const difference = firstDifference(compared, recorded, idOrdered);
      if (difference !== undefined) {
        throw new Error(
          `step ${difference.id} differs from its recorded output:\n--- recorded\n${difference.recorded}\n--- actual\n${difference.actual}`,
        );
      }
    }
    const store = new Store({
      ctx: { gitDir: join(first.workspace, MUSAI_DIR) },
      scope: "default",
      now: fixedClock(SCENARIO_INSTANT),
    });
    return { outputs, raw, printed, workspace: first.workspace, receipts: new Set(await receiptIds(store)) };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
