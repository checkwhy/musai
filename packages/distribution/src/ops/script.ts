import { realpath, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  type DeclarativeParameters,
  declarativeParametersOf,
  type OperationContext,
  type OperationDescriptor,
  OperationError,
  openWorkspace,
  type Workspace,
} from "@musai/api-core";
import {
  type ClaimRecord,
  DEFAULT_RUN_DEADLINE_SECONDS,
  namesFolder,
  type PerformedRunRecord,
  REPOSITORY_CONDITION,
  type RunRecipe,
  readsOf,
  renderedTextOf,
  revertedOf,
  TREE_SUBSTRATE_URI,
  versionString,
} from "@musai/records";
import {
  DOLLAR_QUOTE_SHELLS,
  holdsDollarWord,
  namesProbe,
  pinnedImages,
  printable,
  probeSubject,
  probeValueText,
  readsImage,
  subjectText,
} from "@musai/run";
import type { GitContext } from "@musai/store";
import { type LabelledClaim, labelledClaim } from "../claim.js";
import { CHECK_CLAIM_TYPE, shortIdOf } from "../claim-ref.js";
import { DECLARATIVE_RULE } from "../core.js";
import { concludedCheck } from "../evaluation.js";
import { familyNamed } from "../family.js";
import { refuseOutsideCall } from "../model-writes.js";
import {
  type ScriptAnswer,
  type ScriptFile,
  type ScriptMember,
  type ScriptPlan,
  type ScriptRun,
  scriptText,
} from "../script/render.js";
import { screenedTree, treesContext } from "../script/tree.js";

/** Names standard output where a path would stand, so the output carries the script. */
const STANDARD_OUTPUT = "-";

export interface ClaimScriptInput {
  /** A claim's sentence or short id, or a family's sentence for every target it was checked on. */
  readonly claim: string;
  /** The path the script is written to; absent, the output carries it. */
  readonly out?: string;
  /** Leaves out the header line naming what made the script. */
  readonly unnamed?: boolean;
}

export interface ClaimScriptOutput {
  readonly statement: string;
  /** Where the script was written, or absent where `script` carries it. */
  readonly path?: string;
  readonly script?: string;
  readonly members: readonly { readonly target: string | null; readonly recorded: "holds" | "fails" | "open" }[];
  /** The files the script writes and runs on, every path. */
  readonly files: readonly string[];
  readonly images: readonly { readonly tagged: string; readonly reference: string }[];
  readonly needs: readonly string[];
  /** Where the receiver runs it from, where the check read a whole repository it does not carry. */
  readonly checkout?: string;
}

/** How many files a claim that named nothing it reads may carry unasked. */
const UNNAMED_FILE_BOUND = 20;

/** How many bytes of files a script carries, which a mail or an issue still holds. */
const CARRIED_BYTE_BOUND = 2 * 1024 * 1024;

const FILE_NAME = "check.sh";

function refused(about: string, detail: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [about], detail });
}

interface Member {
  readonly target: string | null;
  readonly labelled: LabelledClaim;
}

async function membersNamed(opened: Workspace, context: OperationContext, named: string): Promise<Member[]> {
  const family = await familyNamed(context, named);
  if (family === null) {
    return [{ target: null, labelled: await labelledClaim(opened, named, "recorded") }];
  }
  const members: Member[] = [];
  for (const { slot, target } of family.members) {
    members.push({ target, labelled: await labelledClaim(opened, slot, "recorded") });
  }
  return members;
}

/** The latest receipt the concluding rule read for `recipe`, found by its recipe as `why` does. */
function receiptOf(labelled: LabelledClaim, recipe: RunRecipe): PerformedRunRecord | undefined {
  return (labelled.ruleRuns ?? [])
    .map(({ record }) => record)
    .filter((record) => isDeepStrictEqual(record.recipe, recipe))
    .reduce<PerformedRunRecord | undefined>(
      (latest, run) =>
        latest === undefined || (run.observation.startedAt ?? "") > (latest.observation.startedAt ?? "") ? run : latest,
      undefined,
    );
}

/** How the recipe named `name` answers, read from the claim's expectations. */
function answerOf(parameters: DeclarativeParameters, name: string, short: string): ScriptAnswer {
  const expectations = parameters.expectations.filter((expectation) => expectation.recipe === name);
  const value = parameters.expectations.find(
    (expectation) =>
      expectation.kind === "valueIs" && (expectation as { selector?: { recipe?: string } }).selector?.recipe === name,
  ) as { value: string; within?: string } | undefined;
  if (value !== undefined) {
    return { kind: "value", expect: value.value, ...(value.within === undefined ? {} : { within: value.within }) };
  }
  const [exit, ...others] = expectations as { kind: string; value?: unknown; failsWith?: unknown }[];
  if (exit?.kind !== "exitCodeIs" || others.length > 0 || typeof exit.value !== "number") {
    throw refused(
      short,
      `refusing to write a script for ${short}: its ${name} run is judged by more than an exit code or a printed value, which a plain script does not read`,
    );
  }
  const no = Array.isArray(exit.failsWith) ? (exit.failsWith as number[]) : exit.value === 0 ? [1] : null;
  if (no === null) {
    throw refused(
      short,
      `refusing to write a script for ${short}: its ${name} run names no exit that decides no, which a plain script would have to guess`,
    );
  }
  return { kind: "exit", yes: exit.value, no };
}

interface Carried {
  readonly trees: ScriptFile[][];
  readonly byDigest: Map<string, number>;
  checkout?: { readonly commit: string; readonly clean: boolean };
}

/** The tree a receipt read, carried as files, or `null` where the receiver's checkout stands in. */
async function treeOf(
  opened: Workspace,
  ctx: GitContext,
  receipt: PerformedRunRecord,
  carried: Carried,
  short: string,
): Promise<number | null> {
  const at = receipt.recipe.substrates.findIndex((substrate) => substrate.uri === TREE_SUBSTRATE_URI);
  const substrate = receipt.recipe.substrates[at]!;
  const tree = receipt.observation.resolved[at]?.digest?.gitTree;
  const place = substrate.annotations?.[REPOSITORY_CONDITION];
  if (tree === undefined || place === undefined) {
    throw refused(short, `refusing to write a script for ${short}: its run read no tree a script could carry`);
  }
  const reads = readsOf(substrate);
  if (!namesFolder(place) && reads === undefined) {
    const checkout = receipt.observation.checkout;
    if (revertedOf(substrate) !== undefined) {
      throw refused(
        short,
        `refusing to write a script for ${short}: its control ran on the whole repository with paths as at an earlier commit, which a receiver's checkout does not hold; check it again naming what its command reads, as check "<sentence>" --reads <path> -- <command>, and write the script from that`,
      );
    }
    if (checkout === undefined) {
      throw refused(
        short,
        `refusing to write a script for ${short}: its run read the whole repository at no commit, so nothing names what a receiver checks out; check it again naming what its command reads, as check "<sentence>" --reads <path> -- <command>, and write the script from that`,
      );
    }
    carried.checkout = checkout;
    return null;
  }
  const held = carried.byDigest.get(tree);
  if (held !== undefined) {
    return held;
  }
  const { files } = await screenedTree(opened, ctx, tree, place);
  if (reads === undefined && files.length > UNNAMED_FILE_BOUND) {
    throw refused(
      short,
      `refusing to write a script for ${short}: its claim named nothing it reads, so it stands on the folder's ${files.length} files, and the script would carry every one; check it again naming what its command reads, as check "<sentence>" --reads <path> -- <command>, and write the script from that`,
    );
  }
  carried.trees.push(files.map(({ path, mode, bytes }) => ({ path, mode, bytes })));
  carried.byDigest.set(tree, carried.trees.length - 1);
  return carried.trees.length - 1;
}

/** One recipe as the script runs it, from its receipt. */
async function scriptRun(
  opened: Workspace,
  ctx: GitContext,
  receipt: PerformedRunRecord,
  answer: ScriptAnswer,
  carried: Carried,
  short: string,
): Promise<ScriptRun> {
  const { recipe, observation } = receipt;
  const bound = new Map(observation.bindings.map((binding) => [binding.name, binding]));
  return {
    command: recipe.command,
    workingDirectory: recipe.workingDirectory,
    environment: recipe.environment,
    plain: recipe.declared.flatMap(({ name, secret }) => {
      const value = bound.get(name)?.value;
      return secret || value === null || value === undefined ? [] : [{ name, value }];
    }),
    secrets: recipe.declared.filter(({ secret }) => secret).map(({ name }) => name),
    tree: await treeOf(opened, ctx, receipt, carried, short),
    images: pinnedImages(recipe.substrates, observation.resolved),
    deadlineSeconds: recipe.deadlineSeconds ?? DEFAULT_RUN_DEADLINE_SECONDS,
    answer,
  };
}

/** What a receipt read beyond its tree and images, as one line each. */
function readingsOf(receipt: PerformedRunRecord): string[] {
  return receipt.recipe.substrates.flatMap((substrate, index) =>
    namesProbe(substrate) && !readsImage(substrate)
      ? [`${subjectText(probeSubject(substrate)!)} = ${probeValueText(receipt.observation.resolved[index])}`]
      : [],
  );
}

/** A word only `$'…'` spells keeps a script from dash and every `sh` older than POSIX.1-2024. */
function refuseDollarWords(members: readonly ScriptMember[], trees: readonly ScriptFile[][], named: string): void {
  const runs = members.flatMap(({ check, control }) => [check, ...(control === undefined ? [] : [control.run])]);
  const words = [
    ...members.flatMap(({ target, control }) => [
      ...(target === null ? [] : [target]),
      ...(control ? [control.target] : []),
    ]),
    ...runs.flatMap((run) => [
      ...run.command,
      ...Object.values(run.environment),
      ...run.plain.map(({ value }) => value),
      ...run.images.flatMap(({ tagged, reference }) => [tagged, reference]),
    ]),
    ...trees.flat().map(({ path }) => path),
  ];
  if (holdsDollarWord(words)) {
    throw refused(
      named,
      `refusing to write a script for ${named}: a target, command word, value or file path in it holds a character only ${DOLLAR_QUOTE_SHELLS} spells, and the script must run under any POSIX sh; rename it and check the claim again`,
    );
  }
}

function programsOf(recipes: readonly RunRecipe[]): string[] {
  return [
    ...new Set(
      recipes.flatMap(({ command, tooling }) => [
        ...(command[0]!.includes("/") ? [] : [command[0]!]),
        ...(tooling ?? []),
      ]),
    ),
  ];
}

async function planned(
  opened: Workspace,
  members: readonly Member[],
  named: string,
  made: string | null,
): Promise<ScriptPlan> {
  const ctx = await treesContext(opened);
  const carried: Carried = { trees: [], byDigest: new Map() };
  const runs = new Map<string, ScriptRun>();
  const receipts: PerformedRunRecord[] = [];
  const scripted: ScriptMember[] = [];
  for (const { target, labelled } of members) {
    const record = labelled.indexed.record as ClaimRecord;
    const short = shortIdOf(labelled.indexed.slot);
    if (record.type !== CHECK_CLAIM_TYPE || typeof record.conditions[DECLARATIVE_RULE] !== "string") {
      throw refused(
        short,
        `refusing to write a script for ${short}: no command decides it, and a plain script runs a command`,
      );
    }
    const { status } = labelled;
    // An input only a run reads again is pinned in the script as read; any other move is not.
    const unread = status.label === "open" && status.reason === "unmeasured";
    if (status.label === "open" && (!unread || (labelled.moves ?? []).some(({ cause }) => cause !== "unmeasured"))) {
      throw refused(
        short,
        `refusing to write a script for ${short}: it reads open (${status.reason}), so no run answers for it as it stands; check it again, and write the script once it holds or fails`,
      );
    }
    const parameters = declarativeParametersOf(DECLARATIVE_RULE, labelled.indexed.id, record.conditions)!;
    const runOf = async (name: string): Promise<ScriptRun | undefined> => {
      const entry = parameters.recipes.find((candidate) => candidate.name === name);
      if (entry === undefined) {
        return undefined;
      }
      const receipt = receiptOf(labelled, entry.recipe);
      if (receipt === undefined) {
        throw refused(
          short,
          `refusing to write a script for ${short}: no receipt of its ${name} run is held here; check it again and write the script from that`,
        );
      }
      receipts.push(receipt);
      // One control serves every target, so it is one run in the script, run once.
      const key = JSON.stringify(receipt.recipe);
      const held = runs.get(key);
      if (held !== undefined) {
        return held;
      }
      const run = await scriptRun(opened, ctx, receipt, answerOf(parameters, name, short), carried, short);
      runs.set(key, run);
      return run;
    };
    const check = (await runOf("check"))!;
    const control = await runOf("control");
    const controlTarget = record.conditions["control"];
    const controlExpects = parameters.expectations.find((expectation) => expectation.recipe === "control")?.value;
    scripted.push({
      target,
      check,
      ...(control === undefined
        ? {}
        : {
            control: {
              target: typeof controlTarget === "string" ? controlTarget : "the control",
              run: control,
              expects: controlExpects === 0 ? ("holds" as const) : ("fails" as const),
            },
          }),
      recorded: unread ? (concludedCheck(opened.index, record, () => true)?.verdict ?? "open") : status.label,
    });
  }
  const recipes = receipts.map(({ recipe }) => recipe);
  const programs = programsOf(recipes);
  const images = [...runs.values()].some((run) => run.images.length > 0);
  const engine = programs.includes("podman") ? "podman" : programs.includes("docker") || images ? "docker" : null;
  const bytes = carried.trees.flat().reduce((sum, file) => sum + file.bytes.length, 0);
  if (bytes > CARRIED_BYTE_BOUND) {
    throw refused(
      named,
      `refusing to write a script for ${named}: it would carry ${bytes} bytes of files, past the ${CARRIED_BYTE_BOUND} a script holds; check it again naming fewer files with --reads, and write the script from that`,
    );
  }
  refuseDollarWords(scripted, carried.trees, named);
  const first = members[0]!.labelled.indexed.record as ClaimRecord;
  const family = first.conditions["family"];
  return {
    statement: members[0]!.target === null || typeof family !== "string" ? renderedTextOf(first.rendering) : family,
    checkedAt:
      receipts
        .map(({ observation }) => observation.finishedAt ?? "")
        .sort()
        .at(-1) ?? "",
    made,
    members: scripted,
    trees: carried.trees,
    ...(carried.checkout === undefined ? {} : { checkout: carried.checkout }),
    programs: engine === null || programs.includes(engine) ? programs : [...programs, engine],
    engine,
    readings: [...new Set(receipts.flatMap(readingsOf))],
  };
}

function renderScriptText(output: ClaimScriptOutput): string {
  if (output.script !== undefined) {
    return output.script.replace(/\n$/, "");
  }
  const recorded = output.members
    .map(({ target, recorded }) => (target === null ? recorded : `${recorded} on ${target}`))
    .join(", ");
  return [
    `wrote ${output.path}: ${output.statement}`,
    `it ${recorded} as checked; it runs with no musai, on ${output.needs.join(", ")}, and exits 0 where the sentence holds, 1 where it does not, 2 where it could not decide`,
    ...(output.files.length === 0
      ? []
      : [
          `it carries ${output.files.length} file${output.files.length === 1 ? "" : "s"}: ${output.files.map(printable).join(", ")}`,
        ]),
    ...output.images.map(({ tagged, reference }) => `it pins ${tagged} to ${reference}`),
    ...(output.checkout === undefined ? [] : [`it runs from inside a checkout of the repository: ${output.checkout}`]),
    `send ${basename(output.path!)}; the receiver runs: sh ${basename(output.path!)}`,
  ].join("\n");
}

export const claimScript: OperationDescriptor<ClaimScriptInput, ClaimScriptOutput> = {
  id: "claim.script",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["claim"],
    properties: {
      claim: {
        type: "string",
        description: "a claim's sentence or short id, or the sentence a check over targets was made with",
      },
      out: { type: "string", description: "the path to write the script to; absent or -, the result carries it" },
      unnamed: {
        type: "boolean",
        description: "leave out the header line naming musai, for a text that may not say how it was made",
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["statement", "members", "files", "images", "needs"],
    properties: {
      statement: { type: "string" },
      path: { type: "string" },
      script: { type: "string" },
      members: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["target", "recorded"],
          properties: {
            target: { type: ["string", "null"] },
            recorded: { enum: ["holds", "fails", "open"] },
          },
        },
      },
      files: { type: "array", items: { type: "string" } },
      images: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["tagged", "reference"],
          properties: { tagged: { type: "string" }, reference: { type: "string" } },
        },
      },
      needs: { type: "array", items: { type: "string" } },
      checkout: { type: "string" },
    },
  },
  effect: "read",
  authority: null,
  plans: false,
  readsClaims: true,
  reasons: ["invalid-input", "no-such-record", "sibling-conflict"],
  documentation:
    "For when the user wants to hand a bug, a check or a proof to a maintainer or anyone without musai: writes the claim's check as one plain POSIX sh script with pinned versions, holding the files the check read as it read them, each image pinned to the digest it read, its timeout, its control and every target of a check made over targets. The receiver runs sh check.sh, or names targets, and it exits 0 where the sentence holds, 1 where it does not, 2 where it could not decide. Nothing is released or signed: it carries no record, no run's output and no file the claim did not read, and refuses a private or secret-looking file. Give unnamed to leave out the header line naming musai. Give out to write it, which a model's call writes only under the directory it stands in or the workspace; absent, the result carries the script. Refuses a claim that reads open: check it again first.",
  paths: ["out"],
  cli: {
    verb: "why",
    positional: ["claim"],
    flags: ["out", "unnamed"],
    selectedBy: ["out"],
    spelled: { out: "script" },
    describe:
      "write a claim's check as a plain sh script with pinned versions, which runs with no musai: why <claim> --script proof.sh",
  },
  renderText: renderScriptText,
  exitCode: () => 0,
  async handler(input, context) {
    using opened = await openWorkspace(context);
    const members = await membersNamed(opened, context, input.claim);
    const plan = await planned(opened, members, input.claim, input.unnamed === true ? null : "musai");
    const path =
      input.out === undefined || input.out === STANDARD_OUTPUT ? undefined : resolve(context.checkout ?? "", input.out);
    const script = scriptText(plan, path === undefined ? FILE_NAME : basename(path));
    if (path !== undefined) {
      if (context.via === "model") {
        await refuseOutsideCall(
          path,
          [context.checkout, context.workspace],
          "a claim_script call",
          "musai why <claim> --script",
        );
      }
      await writeFile(join(await realpath(dirname(path)), basename(path)), script, { flag: "wx", mode: 0o755 }).catch(
        (error: NodeJS.ErrnoException) => {
          throw error.code === "EEXIST"
            ? refused(
                path,
                `${path} already exists, and a script is never written over a file: name another with --script`,
              )
            : error;
        },
      );
    }
    return {
      statement: plan.statement,
      ...(path === undefined ? { script } : { path }),
      members: plan.members.map(({ target, recorded }) => ({ target, recorded })),
      files: plan.trees.flatMap((files) => files.map(({ path: file }) => file)),
      images: [
        ...new Map(
          plan.members
            .flatMap(({ check, control }) => [...check.images, ...(control?.run.images ?? [])])
            .map(({ tagged, reference }) => [tagged, { tagged, reference }] as const),
        ).values(),
      ],
      needs: plan.programs,
      ...(plan.checkout === undefined ? {} : { checkout: `at commit ${plan.checkout.commit}` }),
    };
  },
};
