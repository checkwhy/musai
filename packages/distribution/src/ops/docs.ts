import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import {
  type OperationContext,
  type OperationDescriptor,
  OperationError,
  openWorkspace,
  type Workspace,
  WorkspaceSteps,
} from "@musai/api-core";
import { exitCodeForLabel, versionString } from "@musai/records";
import {
  BinaryNotFoundError,
  commandLine,
  RunRefusedError,
  resolveBinaries,
  type Step,
  Steps,
  stepKey,
  type Testimony,
  withScratch,
} from "@musai/run";
import { packageRootFrom } from "@musai/store";
import { claimSlotNamed, familyMembers, namesHere, shortIdOf } from "../claim-ref.js";
import { type DocExample, examplesIn, includedCode, type Misfenced, misfencedIn } from "../examples.js";
import { statesAResult } from "../stated.js";
import { markOf } from "../text.js";
import { checkRun } from "./check.js";

export interface DocsCheckInput {
  /** The pages, or the directories holding them, whose examples are read. */
  readonly in: readonly string[];
  /** The block languages whose examples the command runs, such as ["sql", "psql"]. */
  readonly lang?: readonly string[];
  /** The runner: it is handed each example as one JSON argument after these words. */
  readonly command: readonly string[];
  readonly targets?: readonly string[];
  readonly input?: readonly string[];
  readonly tool?: readonly string[];
  readonly reads?: readonly string[];
  readonly timeout?: number;
  /** Run every example again, even one whose step is kept. */
  readonly again?: boolean;
  /** How many examples run at once. */
  readonly parallel?: number;
  /** A file the report is written to, as Markdown. */
  readonly out?: string;
}

export type ExampleState = "holds" | "fails" | "open";

export interface CheckedExample {
  readonly target?: string;
  readonly state: ExampleState;
  /** The step's key, short, under which its testimony is kept. */
  readonly step: string;
  /** Whether the runner ran in this call, rather than its testimony being kept from before. */
  readonly ran: boolean;
  readonly reason?: string;
  /** The runner's last lines, where the example did not hold. */
  readonly said?: readonly string[];
  /** The command a stranger runs to see the same, where the example did not hold. */
  readonly rerun?: string;
  /** The claim, short, whose receipt shows a failing example fails. */
  readonly claim?: string;
}

export interface DocExampleRow {
  readonly file: string;
  readonly line: number;
  readonly lang: string;
  readonly statement: string;
  readonly code: string;
  /** One per target, or one where the examples run on none. */
  readonly checks: readonly CheckedExample[];
}

export interface DocsCheckOutput {
  readonly label: "holds" | "fails" | "open";
  readonly pages: number;
  readonly examples: readonly DocExampleRow[];
  readonly counts: Readonly<Record<ExampleState, number>>;
  /** Examples the runner ran in this call; every other one's testimony was kept. */
  readonly ran: number;
  /** Blocks fenced as what they do not hold: a lint apart from the examples' states. */
  readonly misfenced: readonly (Misfenced & { readonly file: string })[];
}

const STATES: readonly ExampleState[] = ["holds", "fails", "open"];
const PAGE = /\.(md|markdown|mdx|rst)$/;
const FIRST_LINE_WIDTH = 60;
const SAID_LINES = 8;
const DEFAULT_TIMEOUT_S = 600;
const FIRST_LOOK_TIMEOUT_S = 30;

function refused(detail: string, about: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [about], detail });
}

/** The pages under each path, in a stable order, leaving out hidden, `_`-prefixed and dependency
 * directories, which a documentation build does not publish. */
async function pagesUnder(path: string): Promise<string[]> {
  const found = await stat(path).catch(() => null);
  if (found === null) {
    throw refused(`refusing to read the docs: ${path} holds no such file or directory`, path);
  }
  if (found.isFile()) {
    return [path];
  }
  const entries = (await readdir(path, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1));
  const pages: string[] = [];
  for (const entry of entries) {
    if (entry.isDirectory() && !/^[._]/.test(entry.name) && entry.name !== "node_modules") {
      pages.push(...(await pagesUnder(join(path, entry.name))));
    } else if (entry.isFile() && PAGE.test(entry.name)) {
      pages.push(join(path, entry.name));
    }
  }
  return pages;
}

function firstLine(code: string): string {
  const line =
    code
      .split("\n")
      .find((each) => each.trim() !== "")
      ?.trim() ?? "";
  return line.length > FIRST_LINE_WIDTH ? `${line.slice(0, FIRST_LINE_WIDTH - 1)}…` : line;
}

/** Each example's sentence names its page and its words, never its line, so an edit elsewhere on
 * the page leaves its sentence where it stands. */
function statementsOf(file: string, examples: readonly DocExample[], says: string): string[] {
  const seen = new Map<string, number>();
  return examples.map(({ lang, code }) => {
    const base = `the ${lang === "" ? "untagged" : lang} example "${firstLine(code)}" in ${file} ${says}`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base} (${count})`;
  });
}

/** What the runner is handed: the example, the output the page shows for it, and the examples of
 * the page before it, which a reader would have run first. */
function runnerArgument(example: DocExample, before: readonly DocExample[]): string {
  const shown = (each: DocExample) => ({
    lang: each.lang,
    code: each.code,
    ...(each.shows === undefined ? {} : { shows: each.shows }),
  });
  return JSON.stringify({ ...shown(example), before: before.map(shown) });
}

function filled(words: readonly string[], target: string | undefined): string[] {
  return target === undefined ? [...words] : words.map((word) => word.replaceAll("{target}", target));
}

function sha256(bytes: string | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** What a target's examples read beyond the command and the example, by digest: each file named,
 * each program, each image as its engine holds it now. */
async function readsOn(
  here: string,
  input: DocsCheckInput,
  target: string | undefined,
): Promise<{ readonly reads: Record<string, string>; readonly path: string }> {
  const reads: Record<string, string> = {};
  for (const path of input.reads ?? []) {
    const bytes = await readFile(resolve(here, path)).catch(() => null);
    if (bytes === null) {
      throw refused(`refusing to check: --reads names ${path}, and no file stands there`, path);
    }
    reads["file:" + path] = sha256(bytes);
  }
  const programs = [...new Set([...(input.tool ?? []), input.command[0] as string])];
  const directories: string[] = [];
  for (const name of programs) {
    const [binary] = await resolveBinaries([name]).catch((error: unknown) => {
      throw error instanceof BinaryNotFoundError
        ? refused(`refusing to check: the runner runs ${name}, and no directory on PATH holds it`, name)
        : error;
    });
    reads["tool:" + name] = binary!.digest;
    directories.push(binary!.directory);
  }
  for (const spec of filled(input.input ?? [], target)) {
    const image = /^image:(.+)$/.exec(spec)?.[1];
    if (image === undefined) {
      const bytes = await readFile(resolve(here, spec)).catch(() => null);
      if (bytes === null) {
        throw refused(`refusing to check: --input ${spec} is neither image:<name> nor a file here`, spec);
      }
      reads["file:" + spec] = sha256(bytes);
    } else {
      reads[spec] = await imageId(image);
    }
  }
  return { reads, path: [...new Set(directories)].join(":") };
}

/** The image's id as the engine holds it, so a re-tagged image is a new input. */
async function imageId(image: string): Promise<string> {
  const said = await spawned(["docker", "image", "inspect", "--format", "{{.Id}}", image], {}, 60).catch(() => null);
  if (said === null || said.exit !== 0) {
    throw refused(`refusing to check: no engine here holds the image ${image}; pull it and check again`, image);
  }
  return said.output.trim();
}

/** Runs a command under the variables named alone, its output both streams in order. */
function spawned(
  argv: readonly string[],
  env: Readonly<Record<string, string>>,
  seconds: number,
  cwd?: string,
): Promise<Testimony> {
  const [program, ...args] = argv as [string, ...string[]];
  return new Promise((done, fail) => {
    const child = spawn(program, args, {
      env: { PATH: process.env["PATH"] ?? "", ...env },
      stdio: ["ignore", "pipe", "pipe"],
      ...(cwd === undefined ? {} : { cwd }),
    });
    const chunks: Buffer[] = [];
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      child.kill("SIGKILL");
    }, seconds * 1000);
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      fail(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (late) {
        fail(new Error(`it ran past its ${seconds} s limit and was ended`));
        return;
      }
      done({ exit: code ?? -1, output: Buffer.concat(chunks).toString("utf8") });
    });
  });
}

/** Performs a runner's step under a declared environment: the PATH holding its programs, and a
 * scratch home and temp of its own, never the shell's variables. */
function performer(here: string, path: string, seconds: number): (step: Step) => Promise<Testimony> {
  return (step) =>
    withScratch(({ root }) =>
      spawned(
        step.command,
        {
          PATH: path,
          HOME: join(root, "home"),
          TMPDIR: join(root, "tmp"),
          LANG: "C",
          LC_ALL: "C",
          TZ: "UTC",
        },
        seconds,
        here,
      ),
    );
}

function stateOf(exit: number): ExampleState {
  return exit === 0 ? "holds" : exit === 1 ? "fails" : "open";
}

function renderDocsText(output: DocsCheckOutput): string {
  const lines = output.examples.flatMap((row) =>
    row.checks.map((check) => {
      const on = check.target === undefined ? "" : ` on ${check.target}`;
      const said = check.said === undefined || check.said.length === 0 ? "" : ` — ${check.said.at(-1)}`;
      return `${markOf(check.state)} ${check.state}${on} · ${row.file}:${row.line} · ${row.lang} ${JSON.stringify(firstLine(row.code))} · ${check.step}${said}`;
    }),
  );
  const tally = STATES.filter((state) => output.counts[state] > 0)
    .map((state) => `${output.counts[state]} ${state}`)
    .join(", ");
  return [
    ...lines,
    ...output.misfenced.map(({ file, line, says }) => `lint · ${file}:${line} · ${says}`),
    `${output.examples.length} examples on ${output.pages} pages: ${tally === "" ? "none" : tally}; ${output.ran} ran, the rest kept`,
  ].join("\n");
}

/** The report a docs maintainer reads: each example that does not hold, page by page, with what
 * the runner said and the command that shows it again. */
export function docsReport(output: DocsCheckOutput): string {
  const tally = STATES.filter((state) => output.counts[state] > 0)
    .map((state) => `${output.counts[state]} ${state}`)
    .join(", ");
  const sections: string[] = [
    "# Documentation examples",
    "",
    `${output.examples.length} examples on ${output.pages} pages: ${tally === "" ? "none" : tally}.`,
  ];
  const byPage = new Map<string, DocExampleRow[]>();
  for (const row of output.examples) {
    if (row.checks.some(({ state }) => state !== "holds")) {
      byPage.set(row.file, [...(byPage.get(row.file) ?? []), row]);
    }
  }
  for (const [file, rows] of byPage) {
    sections.push("", `## ${file}`);
    for (const row of rows) {
      const states = row.checks
        .map(({ target, state }) => (target === undefined ? state : `${state} on ${target}`))
        .join(", ");
      const fence = "`".repeat(Math.max(3, ...[...row.code.matchAll(/`+/g)].map(([run]) => run.length + 1)));
      sections.push("", `### Line ${row.line}: ${states}`, "", `${fence}${row.lang}`, row.code, fence);
      for (const check of row.checks.filter(({ state }) => state !== "holds")) {
        const on = check.target === undefined ? "" : ` on ${check.target}`;
        if (check.said !== undefined && check.said.length > 0) {
          sections.push("", `The runner said${on}:`, "", "```text", ...check.said, "```");
        }
        if (check.claim !== undefined) {
          sections.push(
            "",
            `Receipt${on}: \`musai why ${check.claim}\`, as a plain script: \`musai why ${check.claim} --script -\`.`,
          );
        } else if (check.rerun !== undefined) {
          sections.push("", `To see it${on}, run:`, "", "```sh", check.rerun, "```");
        }
      }
    }
  }
  if (output.misfenced.length > 0) {
    sections.push("", "## Fences holding the wrong thing", "");
    sections.push(...output.misfenced.map(({ file, line, says }) => `- ${file}:${line}: ${says}`));
  }
  return `${sections.join("\n")}\n`;
}

interface Receipting {
  readonly statement: string;
  readonly argument: string;
  readonly input: DocsCheckInput;
  readonly opened: Workspace;
  readonly names: readonly string[];
  readonly context: OperationContext;
}

/** Each failing example's claim, with a receipt a stranger reruns, checked again wherever its step
 * ran in this call, so a fixed example's claim holds and a held answer costs nothing again. */
async function withReceipts(
  checks: readonly CheckedExample[],
  targets: readonly (string | undefined)[],
  { statement, argument, input, opened, names, context }: Receipting,
): Promise<CheckedExample[]> {
  const out = [...checks];
  const due: (string | undefined)[] = [];
  for (const [index, check] of checks.entries()) {
    // An example the runner cannot decide answers nothing a claim could hold.
    const slot = check.state === "open" ? undefined : existingSlot(opened, statement, targets[index], names);
    if (slot !== undefined && !check.ran) {
      out[index] = { ...check, claim: shortIdOf(slot) };
    } else if (check.state === "fails" || slot !== undefined) {
      due.push(targets[index]);
    }
  }
  if (due.length === 0) {
    return out;
  }
  const named = due.filter((target): target is string => target !== undefined);
  const ran = await checkRun
    .handler(
      {
        statement,
        command: [...input.command, argument],
        replace: true,
        ...(named.length === 0 ? {} : { targets: named }),
        ...(input.input === undefined ? {} : { input: input.input }),
        ...(input.tool === undefined ? {} : { tool: input.tool }),
        ...(input.reads === undefined ? {} : { reads: input.reads }),
        ...(input.timeout === undefined ? {} : { timeout: input.timeout }),
      },
      context,
    )
    .catch((error: unknown) => {
      if (error instanceof RunRefusedError) {
        return error;
      }
      throw error;
    });
  if (ran instanceof RunRefusedError) {
    for (const target of due) {
      const at = targets.indexOf(target);
      out[at] = { ...out[at]!, reason: `no receipt: ${ran.message}` };
    }
    return out;
  }
  for (const member of ran.members ?? [ran]) {
    const at = targets.indexOf(member.target);
    out[at] = {
      ...out[at]!,
      claim: member.short,
      ...(member.label === out[at]!.state
        ? {}
        : { reason: `its receipt reads ${member.label}: the runner answered otherwise` }),
    };
  }
  return out;
}

/** The claim an example's sentence names on one target, where one was made. */
function existingSlot(
  opened: Workspace,
  statement: string,
  target: string | undefined,
  names: readonly string[],
): string | undefined {
  if (target !== undefined) {
    return familyMembers(opened.index, statement, names).members.find((member) => member.target === target)?.slot;
  }
  const slot = claimSlotNamed(opened.index, statement, names);
  return opened.index.claimAtSlot(slot) === undefined ? undefined : slot;
}

/** `docs.check`: every code example of a documentation tree as a step that runs it as the page
 * shows, by a runner the caller names, on each target. */
export const docsCheck: OperationDescriptor<DocsCheckInput, DocsCheckOutput> = {
  id: "docs.check",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["in", "command"],
    properties: {
      in: {
        type: "array",
        minItems: 1,
        items: { type: "string", minLength: 1 },
        description:
          "the pages, or directories holding them (Markdown, MyST or reStructuredText), whose examples are read",
      },
      lang: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description:
          "the block languages whose examples the command runs, such as sql and psql; absent, every language",
      },
      command: {
        type: "array",
        items: { type: "string" },
        description:
          "the runner, handed each example as one more argument, JSON holding its lang, code, the output the page shows for it (shows) and the page's earlier examples (before), which it replays in one session before the example where a page's state carries, as a SET does; it exits 0 where the example runs as shown, 1 where it does not, and any other code where it cannot tell, such as an example needing data the page never loads",
      },
      targets: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description:
          "the versions each example is checked on, which the command and inputs name as {target}, such as 5.10.16 and 6.5.1",
      },
      input: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description:
          "what the runner reads beyond the example, each an image as image:<name> or a file, such as image:postgres:{target}, so an image re-tagged runs every example on it again",
      },
      tool: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description: "the programs the runner reaches for by name",
      },
      reads: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description: "the files the runner reads, such as its own script, so an edit to one runs every example again",
      },
      timeout: { type: "integer", minimum: 1, description: "seconds one example may run; absent, 600" },
      again: {
        type: "boolean",
        description: "run every example again, even one whose testimony is kept",
      },
      parallel: {
        type: "integer",
        minimum: 1,
        description:
          "how many examples run at once; examples of one target share whatever the runner starts for it, so raise it only for a runner whose examples cannot meet; absent, 1",
      },
      out: { type: "string", minLength: 1, description: "a file the report is written to, as Markdown" },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["label", "ran", "pages", "examples", "counts", "misfenced"],
    properties: {
      label: { enum: ["holds", "fails", "open"] },
      ran: { type: "integer", minimum: 0 },
      pages: { type: "integer", minimum: 0 },
      examples: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["file", "line", "lang", "statement", "code", "checks"],
          properties: {
            file: { type: "string" },
            line: { type: "integer", minimum: 1 },
            lang: { type: "string" },
            statement: { type: "string" },
            code: { type: "string" },
            checks: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["state", "step", "ran"],
                properties: {
                  target: { type: "string" },
                  state: { enum: [...STATES] },
                  step: { type: "string" },
                  ran: { type: "boolean" },
                  reason: { type: "string" },
                  said: { type: "array", items: { type: "string" } },
                  rerun: { type: "string" },
                  claim: { type: "string" },
                },
              },
            },
          },
        },
      },
      counts: {
        type: "object",
        additionalProperties: false,
        required: [...STATES],
        properties: Object.fromEntries(STATES.map((state) => [state, { type: "integer", minimum: 0 }])),
      },
      misfenced: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["file", "line", "lang", "says"],
          properties: {
            file: { type: "string" },
            line: { type: "integer", minimum: 1 },
            lang: { type: "string" },
            says: { type: "string" },
          },
        },
      },
    },
  },
  effect: "write",
  authority: null,
  plans: false,
  reasons: ["invalid-input"],
  documentation:
    "For documentation that must not lie: runs every code example of a docs tree (Markdown, MyST or reStructuredText) with a runner you name on each target, such as each release of the product the docs describe. The runner is handed one example at a time with the page's earlier examples and the output the page prints for it, under a declared environment, and exits 0 where it runs as shown, 1 where it does not, or another code where it cannot tell. Each run is a step kept under the digest of the runner's command, the example, and what it reads (the files named, the programs, each image as the engine holds it), so a second call runs only the examples whose page, runner, programs or image moved, and a workspace handed the steps directory of another whose key it trusts runs nothing it already holds. Each failing example is also checked as a claim, so it carries a receipt a stranger reruns (why, script), made once while its step stands. With out, it writes a Markdown report of every example that does not hold, with the runner's words and the receipt or the command that shows it again.",
  paths: ["in", "out", "reads"],
  cli: {
    verb: "docs",
    positional: [],
    rest: "command",
    flags: ["in", "lang", "targets", "input", "tool", "reads", "timeout", "again", "parallel", "out"],
    describe:
      "check every code example of a docs tree with a runner, per version: docs --in docs --lang sql --targets 6.5.1 -- python3 run.py {target}",
  },
  renderText: renderDocsText,
  exitCode: (output) => exitCodeForLabel(output.label),
  async handler(input, context) {
    if (input.command.length === 0) {
      throw refused("refusing to check the docs: name the runner after --, as -- python3 run.py {target}", "command");
    }
    const output = await checkExamples(input, context, { says: "runs as the page shows" });
    if (input.out !== undefined) {
      await writeFile(resolve(context.checkout ?? context.workspace, input.out), docsReport(output));
    }
    return output;
  },
};

/** How a pass words its examples' sentences, which it checks, and what else its steps read. */
interface ExamplePass {
  readonly says: string;
  readonly select?: (example: DocExample) => boolean;
  /** What its steps read beyond what the input names, by digest. */
  readonly reads?: Readonly<Record<string, string>>;
}

/** Each example of the pages as a step, by the runner the input names; each failing one a claim. */
async function checkExamples(
  input: DocsCheckInput,
  context: OperationContext,
  pass: ExamplePass,
): Promise<DocsCheckOutput> {
  const here = context.checkout ?? context.workspace;
  const opened = await openWorkspace(context);
  const repository = await opened.repository();
  const top = repository === null ? here : repository.top;
  const langs =
    input.lang === undefined || input.lang.length === 0
      ? undefined
      : new Set(input.lang.map((lang) => lang.toLowerCase()));
  const targets: readonly (string | undefined)[] =
    input.targets === undefined || input.targets.length === 0 ? [undefined] : [...new Set(input.targets)];
  const seconds = input.timeout ?? DEFAULT_TIMEOUT_S;
  const read = (await Promise.all(targets.map((target) => readsOn(here, input, target)))).map((each) => ({
    ...each,
    reads: { ...each.reads, ...pass.reads },
  }));
  const kept = await WorkspaceSteps.of(opened);
  const steps = new Steps(kept, performer(here, read[0]!.path, seconds), input.parallel ?? 1);
  const pages = [...new Set((await Promise.all(input.in.map((path) => pagesUnder(resolve(here, path))))).flat())];
  const planned: {
    readonly row: Omit<DocExampleRow, "checks">;
    readonly argument: string;
    readonly steps: Step[];
  }[] = [];
  const misfenced: (Misfenced & { readonly file: string })[] = [];
  for (const page of pages) {
    const file = relative(top, page);
    const text = await readFile(page, "utf8");
    misfenced.push(...misfencedIn(text, page.endsWith(".rst")).map((found) => ({ file, ...found })));
    const examples = await Promise.all(
      examplesIn(text, page.endsWith(".rst"))
        .filter(({ lang }) => langs === undefined || langs.has(lang))
        .map(async (example) => {
          if (example.include === undefined) {
            return example;
          }
          // An included file the tree lacks shows nothing, and the runner reads that.
          const text = await readFile(resolve(dirname(page), example.include.path), "utf8").catch(() => "");
          return { ...example, code: includedCode(text, example.include) };
        }),
    );
    // An example the pass leaves unchecked still runs before the ones after it, as a reader's does.
    const checked = examples.flatMap((example, at) =>
      pass.select === undefined || pass.select(example) ? [{ example, at }] : [],
    );
    const statements = statementsOf(
      file,
      checked.map(({ example }) => example),
      pass.says,
    );
    for (const [index, { example, at }] of checked.entries()) {
      const argument = runnerArgument(example, examples.slice(0, at));
      planned.push({
        row: { file, line: example.line, lang: example.lang, statement: statements[index]!, code: example.code },
        argument,
        steps: targets.map((target, on) => ({
          command: [...filled(input.command, target), argument],
          input: "",
          reads: read[on]!.reads,
        })),
      });
    }
  }
  const again = input.again === true;
  const answers = planned.map(({ steps: each }) =>
    each.map((step) =>
      steps.run(step, again).then(
        (testimony) => ({ testimony, ran: steps.performed(step) }),
        (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }),
      ),
    ),
  );
  const names = await namesHere(opened);
  const rows: DocExampleRow[] = [];
  for (const [at, { row, argument, steps: each }] of planned.entries()) {
    const checks: CheckedExample[] = [];
    for (const [index, target] of targets.entries()) {
      const answer = await answers[at]![index]!;
      const step = each[index]!;
      const short = stepKey(step).slice(0, 12);
      const on = target === undefined ? {} : { target };
      if ("error" in answer) {
        checks.push({ ...on, state: "open", step: short, ran: true, reason: answer.error, said: [answer.error] });
        continue;
      }
      const state = stateOf(answer.testimony.exit);
      const lines = answer.testimony.output.trimEnd().split("\n");
      checks.push({
        ...on,
        state,
        step: short,
        ran: answer.ran,
        ...(state === "holds" ? {} : { said: lines.slice(-SAID_LINES), rerun: commandLine(step.command) }),
      });
    }
    rows.push({
      ...row,
      checks: await withReceipts(checks, targets, {
        statement: row.statement,
        argument,
        input,
        opened,
        names,
        context,
      }),
    });
    await context.reportProgress?.(
      `${row.file}:${row.line} ${checks.map((c) => (c.target === undefined ? "" : c.target + " ") + c.state).join(", ")}`,
    );
  }
  await steps.settled();
  await kept.vouch(opened);
  const counts = Object.fromEntries(STATES.map((state) => [state, 0])) as Record<ExampleState, number>;
  let ran = 0;
  for (const { checks } of rows) {
    for (const check of checks) {
      counts[check.state] += 1;
      ran += check.ran ? 1 : 0;
    }
  }
  const label = counts.fails > 0 ? "fails" : counts.holds === rows.length * targets.length ? "holds" : "open";
  return { label, pages: pages.length, examples: rows, counts, ran, misfenced };
}

/** Words a first look's sentences end in, apart from a runner the caller names. */
export const FIRST_LOOK_SAYS = "gives what the page says";

const FIRST_LOOK_STATEMENT = new RegExp(`^the \\S+ example ".*" in (.+) ${FIRST_LOOK_SAYS}( \\(\\d+\\))?$`);

/** Whether a claim's sentence is one a first look makes, so the look says which still stand. */
export function isFirstLookStatement(statement: string): boolean {
  return FIRST_LOOK_STATEMENT.test(statement);
}

/** What a repository tells a stranger to read first: its README, and its docs or doc tree. */
async function firstLookPages(top: string): Promise<string[]> {
  const entries = await readdir(top, { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.isFile() && /^readme(\.(md|markdown|mdx|rst))?$/i.test(entry.name) && PAGE.test(entry.name)) {
      found.push(join(top, entry.name));
    } else if (entry.isDirectory() && /^docs?$/.test(entry.name)) {
      found.push(...(await pagesUnder(join(top, entry.name))));
    }
  }
  return found;
}

/** The working tree as git sees it, each file by size and change time, and the directories an
 * install fills, so a first look runs again once anything it could have read has moved. */
async function treeReads(top: string): Promise<Record<string, string>> {
  const listed = await spawned(["git", "ls-files", "-z", "-co", "--exclude-standard"], {}, 60, top).catch(() => null);
  const files = listed === null || listed.exit !== 0 ? [] : listed.output.split("\0").filter((path) => path !== "");
  const installs = ["node_modules", "node_modules/.package-lock.json", ".venv", "venv"];
  const marks: string[] = [];
  for (const path of [...files, ...installs]) {
    const found = await stat(join(top, path)).catch(() => null);
    marks.push(found === null ? `${path} -` : `${path} ${found.size} ${found.mtimeMs}`);
  }
  return { "tree:.": sha256(marks.join("\n")) };
}

/** A first look's answer: each example the pages state a result for, checked unasked. */
export interface FirstLook {
  readonly pages: readonly string[];
  readonly examples: readonly DocExampleRow[];
  readonly counts: Readonly<Record<ExampleState, number>>;
}

/** Every example of this repository's README and docs that states its result, run by the runner
 * musai ships under its seat belt; undefined where no page is found. */
export async function firstLook(context: OperationContext): Promise<FirstLook | undefined> {
  const here = context.checkout ?? context.workspace;
  const repository = await (await openWorkspace(context)).repository();
  const top = repository === null ? here : repository.top;
  const pages = await firstLookPages(top);
  if (pages.length === 0) {
    return undefined;
  }
  // A status screen is the answer; the pass's line per example would bury it.
  const { reportProgress: _, ...quiet } = context;
  const runner = join(packageRootFrom(import.meta.url), "dist", "bin", "example.js");
  const python = await resolveBinaries(["python3"]).then(
    () => ["python3"],
    () => [],
  );
  const output = await checkExamples(
    {
      in: pages,
      command: ["node", runner],
      tool: python,
      timeout: FIRST_LOOK_TIMEOUT_S,
      parallel: Math.max(1, Math.min(8, availableParallelism())),
    },
    { ...quiet, checkout: top },
    {
      says: FIRST_LOOK_SAYS,
      select: ({ lang, code }) => statesAResult(lang, code),
      reads: { ...(await treeReads(top)), "runner:first-look": sha256(await readFile(runner)) },
    },
  );
  return {
    pages: [...new Set(output.examples.map(({ file }) => file))],
    examples: output.examples,
    counts: output.counts,
  };
}
