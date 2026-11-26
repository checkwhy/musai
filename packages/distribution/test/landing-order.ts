import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type OperationContext, type OperationDescriptor, openWorkspace, runHandler } from "@musai/api-core";
import { idFromPath, type RecordId, recipeReadKey, recordId } from "@musai/records";
import { LOCAL_DIR, MUSAI_DIR } from "@musai/store";
import {
  deleteFolds,
  fixedClock,
  runScenarioInto,
  SCENARIO_PRINCIPAL,
  type Scenario,
  stepInstant,
} from "@musai/test-support";
import { execa } from "execa";
import { expect } from "vitest";
import { MUSAI } from "../src/musai.js";

const SCENARIOS = fileURLToPath(new URL("../../scenarios", import.meta.url));

interface Landed {
  readonly path: string;
  readonly blob: string;
}

/** One way a workspace's records reach git: the commits, each a set of records, and each commit's
 * parents among them; the last commit is the tip. */
interface Landing {
  readonly name: string;
  readonly commits: readonly { readonly records: readonly Landed[]; readonly parents: readonly number[] }[];
}

/** A fixed-seed permutation, so a failure names an order that reproduces. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let state = seed;
  for (let i = out.length - 1; i > 0; i--) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function chain(records: readonly Landed[], from = 0): Landing["commits"] {
  return records.map((record, index) => ({ records: [record], parents: index === 0 ? [] : [from + index - 1] }));
}

/** Every grouping and order a producer's log or a receiver's import may land one record set in. */
function landingsOf(minted: readonly Landed[]): Landing[] {
  const even = minted.filter((_, index) => index % 2 === 0);
  const odd = minted.filter((_, index) => index % 2 === 1);
  const machines = [...chain(even), ...chain(odd, even.length)];
  return [
    { name: "one commit", commits: [{ records: minted, parents: [] }] },
    { name: "one commit per record, in mint order", commits: chain(minted) },
    { name: "one commit per record, reversed", commits: chain([...minted].reverse()) },
    { name: "one commit per record, shuffled", commits: chain(shuffled(minted, 7)) },
    {
      name: "two machines merged",
      commits:
        even.length === 0 || odd.length === 0
          ? [{ records: minted, parents: [] }]
          : [...machines, { records: [], parents: [even.length - 1, minted.length - 1] }],
    },
  ];
}

async function git(gitDir: string, args: readonly string[], input?: string, env?: Record<string, string>) {
  const { stdout } = await execa("git", ["--git-dir", gitDir, ...args], {
    input,
    env: { GIT_AUTHOR_NAME: "l", GIT_AUTHOR_EMAIL: "l@l", GIT_COMMITTER_NAME: "l", GIT_COMMITTER_EMAIL: "l@l", ...env },
  });
  return stdout;
}

/** Each record the scope's tip holds, in the order its log first added them. */
async function mintedIn(gitDir: string, ref: string): Promise<Landed[]> {
  const tree = (await git(gitDir, ["ls-tree", "-r", ref])).split("\n").filter((line) => line.length > 0);
  const blobs = new Map(
    tree.map((line) => {
      const [meta, path] = line.split("\t");
      return [path!, meta!.split(" ")[2]!];
    }),
  );
  const added = (
    await git(gitDir, ["log", "--reverse", "--topo-order", "--diff-filter=A", "--name-only", "--format=", ref])
  )
    .split("\n")
    .filter((path) => blobs.has(path));
  return [...new Set([...added, ...blobs.keys()])].map((path) => ({ path, blob: blobs.get(path)! }));
}

/** Lands `landing` as fresh history under `refs`, every commit dated apart so no reading can rest
 * on a shared second either. */
async function land(gitDir: string, landing: Landing, refs: readonly string[], seed: number): Promise<void> {
  const trees: Landed[][] = [];
  const stream: string[] = [];
  for (const [index, commit] of landing.commits.entries()) {
    const held = new Map<string, Landed>();
    for (const parent of commit.parents) {
      for (const record of trees[parent]!) {
        held.set(record.path, record);
      }
    }
    for (const record of commit.records) {
      held.set(record.path, record);
    }
    trees.push([...held.values()]);
    const message = `${landing.name} ${index}`;
    const [first, ...merged] = commit.parents;
    stream.push(
      ...(first === undefined ? [`reset ${LANDING_REF}`] : []),
      `commit ${LANDING_REF}`,
      `mark :${index + 1}`,
      `committer l <l@l> ${1_800_000_000 - seed * 100_000 + index * 7} +0000`,
      `data ${Buffer.byteLength(message)}`,
      message,
      ...(first === undefined ? [] : [`from :${first + 1}`]),
      ...merged.map((parent) => `merge :${parent + 1}`),
      "deleteall",
      ...[...held.values()].map(({ path, blob }) => `M 100644 ${blob} ${path}`),
      "",
    );
  }
  await git(gitDir, ["fast-import", "--quiet", "--force", "--done"], `${stream.join("\n")}done\n`);
  const tip = await git(gitDir, ["rev-parse", LANDING_REF]);
  for (const ref of refs) {
    await git(gitDir, ["update-ref", ref, tip]);
  }
  await git(gitDir, ["update-ref", "-d", LANDING_REF]);
}

/** Where a landing's history is built before its tip is set under the scope's refs. */
const LANDING_REF = "refs/landing/building";

function operation(id: string): OperationDescriptor {
  return [...MUSAI.registry.values()].filter((descriptor) => descriptor.id === id).at(-1)!;
}

async function answer(descriptor: OperationDescriptor, input: unknown, context: OperationContext): Promise<unknown> {
  try {
    return await runHandler(descriptor, input, context);
  } catch (error) {
    const { reason, detail } = error as { reason?: unknown; detail?: unknown };
    return { refused: reason ?? String(error), detail };
  }
}

/** Everything a scope concludes that a landing could move, each claim's derivation where `derived`:
 * verdicts, doctor, receipt order, each read's staleness, each subject's latest reading. */
async function readingsOf(context: OperationContext, derived: boolean): Promise<Record<string, unknown>> {
  const read: Record<string, unknown> = {};
  let slots: string[];
  {
    using opened = await openWorkspace(context);
    const records = [...opened.index.recordsWithHexPrefix("")];
    slots = [...new Set(records.flatMap(({ record }) => (record.kind === "claim" ? [record.slot] : [])))].sort();
    const recipes = [
      ...new Set(records.flatMap(({ record }) => (record.kind === "run" ? [recordId(record.recipe)] : []))),
    ].sort();
    for (const recipe of recipes) {
      read[`receipts ${recipe}`] = opened.index.receiptsByRecipe(recipe).map(({ recordId: id }) => id);
      read[`reach ${recipe}`] = opened.index.reachOf(recipeReadKey(recipe)).map(({ reader }) => reader);
    }
    for (const { id, record } of records) {
      if (record.kind === "run") {
        read[`moved ${id}`] = record.observation.reads.map((entry) => opened.index.readMoved(id, entry));
      }
      if (record.kind === "reading") {
        read[`latest reading ${record.subject}`] = opened.index.latestReading(record.subject)?.id;
      }
      read[`successors ${id}`] = opened.index.successorsOf(id as RecordId).map(({ successor }) => successor);
    }
    read["refusals"] = opened.index
      .refusals()
      .map(({ id, path, reason }) => `${id} ${path} ${reason}`)
      .sort();
  }
  for (const slot of slots) {
    read[`status ${slot}`] = await answer(operation("claim.status"), { claim: slot }, context);
    if (derived) {
      read[`why ${slot}`] = await answer(operation("claim.why"), { claim: slot, full: true }, context);
    }
  }
  const doctor = (await answer(operation("doctor.run"), {}, context)) as { local?: { name: string }[] };
  // How many loose objects git holds is the store's housekeeping, not anything the records say.
  read["doctor"] = { ...doctor, local: doctor.local?.filter(({ name }) => name !== "loose-objects") };
  {
    using opened = await openWorkspace(context);
    for (const id of opened.index.forkedSlots().map((slot) => opened.index.forkAtSlot(slot)[0]!.id)) {
      read[`keep ${id}`] = await answer(operation("fork.keep"), { record: id }, context);
    }
  }
  return read;
}

/** Each key the two readings answer differently, the first with both answers. */
function differences(a: Record<string, unknown>, b: Record<string, unknown>): string | undefined {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]),
  );
  const [key] = keys;
  return key === undefined
    ? undefined
    : [`${key}\n  ${JSON.stringify(a[key])}\n  ${JSON.stringify(b[key])}`, ...keys.slice(1)].join("\n");
}

/** Every recorded scenario. */
export async function landedScenarios(): Promise<string[]> {
  const recorded: string[] = [];
  for (const entry of await readdir(SCENARIOS, { withFileTypes: true })) {
    if (
      entry.isDirectory() &&
      (await stat(join(SCENARIOS, entry.name, "scenario.json")).then(
        () => true,
        () => false,
      ))
    ) {
      recorded.push(entry.name);
    }
  }
  return recorded.sort();
}

/** The scenario a shard file runs, named by the file itself, so a copied shard runs its own. */
export function scenarioOfShard(file: string): string {
  return basename(file, ".test.ts");
}

/** A scenario's run and each landing's readings take minutes, not the suite's seconds. */
export const SCENARIO_TIMEOUT = 600_000;

/** Runs scenario `name`, then lands its records every way and holds every reading alike. */
export async function concludesAlikeHoweverLanded(name: string): Promise<void> {
  const dir = join(SCENARIOS, name);
  const scenario = JSON.parse(await readFile(join(dir, "scenario.json"), "utf8")) as Scenario;
  const now = fixedClock(scenario.steps.map(stepInstant).sort().at(-1)!);
  const root = await mkdtemp(join(tmpdir(), "musai-landing-"));
  try {
    const workspace = join(root, basename(dir));
    await runScenarioInto(dir, workspace);
    const gitDir = join(workspace, MUSAI_DIR);
    const refs = (await git(gitDir, ["for-each-ref", "--format=%(refname)"])).split("\n");
    const scopes = refs.flatMap((ref) => (ref.startsWith("refs/heads/scope/") ? [ref.slice(17)] : []));
    const minted = new Map<string, Landed[]>();
    for (const scope of scopes) {
      minted.set(scope, await mintedIn(gitDir, `refs/heads/scope/${scope}`));
    }
    const [, ...earlier] = await snapshotsOf(gitDir, minted.get("default") ?? []);
    await holdsAlike(gitDir, workspace, refs, scopes, minted, now, EVERY_LANDING);
    for (const held of earlier) {
      await holdsAlike(gitDir, workspace, refs, scopes, new Map([...minted, ["default", held]]), now, SOME_LANDINGS);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const EVERY_LANDING = [0, 1, 2, 3, 4];

/** One commit against one per record reversed, the two furthest apart, derivations left out. */
const SOME_LANDINGS = [0, 2];

/** The whole record set, and the sets held just before the first and the last record superseding
 * another was minted: a scenario that ends closing its forks has its forks to land too. */
async function snapshotsOf(gitDir: string, minted: readonly Landed[]): Promise<Landed[][]> {
  const bodies = await git(gitDir, ["cat-file", "--batch"], `${minted.map(({ blob }) => blob).join("\n")}\n`);
  const superseding = bodies
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .flatMap((line, index) => ((JSON.parse(line) as { supersedes?: unknown[] }).supersedes?.length ? [index] : []));
  const picked = [...new Set([superseding[0], superseding.at(-1)])].flatMap((index) =>
    index === undefined ? [] : [index],
  );
  return [[...minted], ...picked.map((index) => minted.slice(0, index))];
}

/** Lands `minted` each way `landings` picks from `landingsOf` and holds every reading alike. */
async function holdsAlike(
  gitDir: string,
  workspace: string,
  refs: readonly string[],
  scopes: readonly string[],
  minted: ReadonlyMap<string, readonly Landed[]>,
  now: OperationContext["now"],
  landings: readonly number[],
): Promise<void> {
  let first: { readonly name: string; readonly read: Record<string, unknown> } | undefined;
  for (const [seed, name] of landingsOf([]).flatMap(({ name }, index) =>
    landings.includes(index) ? [[index, name] as const] : [],
  )) {
    for (const scope of scopes) {
      const landing = landingsOf(minted.get(scope)!)[seed]!;
      const owned = refs.filter((ref) => ref === `refs/heads/scope/${scope}` || ref.endsWith(`/${scope}`));
      await land(gitDir, landing, owned, seed);
    }
    await deleteFolds(join(gitDir, LOCAL_DIR)).catch(() => undefined);
    for (const scope of scopes) {
      await foldsEveryRecord({ workspace, scope, now, store: MUSAI.store, core: MUSAI.core }, minted.get(scope)!, name);
    }
    const read: Record<string, unknown> = {};
    for (const scope of scopes) {
      const context: OperationContext = {
        workspace,
        scope,
        now,
        principalName: SCENARIO_PRINCIPAL,
        store: MUSAI.store,
        core: MUSAI.core,
      };
      read[scope] = await readingsOf(context, landings === EVERY_LANDING);
    }
    if (first === undefined) {
      first = { name, read };
      continue;
    }
    const difference = differences(
      Object.assign({}, ...scopes.map((scope) => prefixed(scope, first!.read[scope]))),
      Object.assign({}, ...scopes.map((scope) => prefixed(scope, read[scope]))),
    );
    expect(difference, `${minted.get("default")?.length} records, ${first.name} against ${name}`).toBeUndefined();
  }
}

/** Each landing folds every record minted and refuses none, so no record goes untested by being
 * refused alike in all of them. */
async function foldsEveryRecord(context: OperationContext, minted: readonly Landed[], landing: string): Promise<void> {
  using opened = await openWorkspace(context);
  const ids = minted.flatMap(({ path }) => (path.endsWith(".json") ? [idFromPath(path)] : []));
  expect(
    ids.filter((id) => !opened.index.holds(id)),
    `${context.scope}, ${landing}: records the fold does not hold`,
  ).toEqual([]);
  expect(opened.index.refusals(), `${context.scope}, ${landing}: records the fold refused`).toEqual([]);
}

function prefixed(scope: string, read: unknown): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(read as Record<string, unknown>).map(([key, value]) => [`${scope}: ${key}`, value]),
  );
}
