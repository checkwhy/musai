import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { type OperationDescriptor, OperationError, openWorkspace, type Workspace } from "@musai/api-core";
import { exitCodeForLabel, versionString } from "@musai/records";
import { RunRefusedError } from "@musai/run";
import { labelledClaim } from "../claim.js";
import { claimSlotNamed, familyMembers, namesHere, shortIdOf } from "../claim-ref.js";
import { type DocExample, examplesIn, includedCode, type Misfenced, misfencedIn } from "../examples.js";
import { markOf } from "../text.js";
import { type CheckRunOutput, checkRun, judgedBy } from "./check.js";
import { claimWhy } from "./why.js";

export interface DocsCheckInput {
  /** The pages, or the directories holding them, whose examples are read. */
  readonly in: readonly string[];
  /** The block languages whose examples the command runs, such as ["sql", "psql"]. */
  readonly lang?: readonly string[];
  /** The runner: it is handed each example as one JSON argument after these words. */
  readonly command?: readonly string[];
  readonly targets?: readonly string[];
  readonly input?: readonly string[];
  readonly tool?: readonly string[];
  readonly reads?: readonly string[];
  readonly timeout?: number;
  /** Run every example again, even one whose claim still holds or fails as recorded. */
  readonly again?: boolean;
  /** A file the report is written to, as Markdown. */
  readonly out?: string;
}

export type ExampleState = "holds" | "fails" | "open" | "stale" | "changed" | "no claim";

export interface CheckedExample {
  readonly target?: string;
  readonly state: ExampleState;
  readonly claim?: string;
  readonly reason?: string;
  /** The runner's last lines, where the example did not hold. */
  readonly said?: readonly string[];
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
  readonly ran: boolean;
  readonly pages: number;
  readonly examples: readonly DocExampleRow[];
  readonly counts: Readonly<Record<ExampleState, number>>;
  /** Blocks fenced as what they do not hold: a lint apart from the examples' states. */
  readonly misfenced: readonly (Misfenced & { readonly file: string })[];
}

const STATES: readonly ExampleState[] = ["holds", "fails", "open", "stale", "changed", "no claim"];
const STALE_REASONS: ReadonlySet<string> = new Set(["stale", "expired", "unmeasured"]);
const PAGE = /\.(md|markdown|mdx|rst)$/;
const FIRST_LINE_WIDTH = 60;
const SAID_LINES = 8;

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
 * the page leaves its claim where it stands. */
function statementsOf(file: string, examples: readonly DocExample[]): string[] {
  const seen = new Map<string, number>();
  return examples.map(({ lang, code }) => {
    const base = `the ${lang === "" ? "untagged" : lang} example "${firstLine(code)}" in ${file} runs as the page shows`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base} (${count})`;
  });
}

/** What the runner is handed: the example, the output the page shows for it, and the examples of
 * the page before it, which a reader would have run first. */
function runnerArgument(example: DocExample, before: readonly DocExample[]): string {
  const shown = (each: DocExample) => ({ code: each.code, ...(each.shows === undefined ? {} : { shows: each.shows }) });
  return JSON.stringify({ lang: example.lang, ...shown(example), before: before.map(shown) });
}

/** The state an example's claim reads, its inputs read again and nothing run; `changed` where
 * the claim's command is not the one the page's example now asks for. */
async function recorded(
  opened: Workspace,
  slot: string,
  command: readonly string[] | undefined,
): Promise<CheckedExample> {
  const { status, indexed } = await labelledClaim(opened, slot, "reread");
  const short = shortIdOf(slot);
  const conditions = (indexed.record as { conditions: Record<string, unknown> }).conditions;
  if (command !== undefined && judgedBy(conditions).key !== JSON.stringify(command)) {
    return { state: "changed", claim: short, reason: "the page's example no longer reads as the claim's" };
  }
  if (status.label === "holds" || status.label === "fails") {
    return { state: status.label, claim: short };
  }
  return { state: STALE_REASONS.has(status.reason) ? "stale" : "open", claim: short, reason: status.reason };
}

async function saidBy(short: string, context: Parameters<typeof claimWhy.handler>[1]): Promise<string[]> {
  const why = await claimWhy.handler({ claim: short }, context);
  return (why.runs[0]?.outputTail ?? []).slice(-SAID_LINES);
}

function filled(words: readonly string[], target: string | undefined): string[] {
  return target === undefined ? [...words] : words.map((word) => word.replaceAll("{target}", target));
}

function ranRow(output: CheckRunOutput): CheckedExample {
  return {
    ...(output.target === undefined ? {} : { target: output.target }),
    state: output.label,
    claim: output.short,
    ...(output.reason === null ? {} : { reason: output.reason }),
  };
}

function renderDocsText(output: DocsCheckOutput): string {
  const lines = output.examples.flatMap((row) =>
    row.checks.map((check) => {
      const mark =
        check.state === "holds" || check.state === "fails" || check.state === "open" ? markOf(check.state) : "◌";
      const on = check.target === undefined ? "" : ` on ${check.target}`;
      const claim = check.claim === undefined ? "" : ` · ${check.claim}`;
      const said = check.said === undefined || check.said.length === 0 ? "" : ` — ${check.said.at(-1)}`;
      return `${mark} ${check.state}${on} · ${row.file}:${row.line} · ${row.lang} ${JSON.stringify(firstLine(row.code))}${claim}${said}`;
    }),
  );
  const tally = STATES.filter((state) => output.counts[state] > 0)
    .map((state) => `${output.counts[state]} ${state}`)
    .join(", ");
  return [
    ...lines,
    ...output.misfenced.map(({ file, line, says }) => `lint · ${file}:${line} · ${says}`),
    `${output.examples.length} examples on ${output.pages} pages: ${tally === "" ? "none" : tally}`,
  ].join("\n");
}

/** The report a docs maintainer reads: each example that does not hold, page by page, with what
 * the runner said and the calls that show and hand on the receipt. */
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
            `Receipt${on}: \`musai why ${check.claim}\`, as a plain script: \`musai script ${check.claim}\`.`,
          );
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

/** `docs.check`: every code example of a documentation tree as a claim that it runs as the page
 * shows, checked by a runner the caller names, on each target. */
export const docsCheck: OperationDescriptor<DocsCheckInput, DocsCheckOutput> = {
  id: "docs.check",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["in"],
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
          "the runner, handed each example as one more argument, JSON holding its lang, code, the output the page shows for it (shows) and the page's earlier examples (before), which it replays in one session before the example where a page's state carries, as a SET does; it exits 0 where the example runs as shown, 1 where it does not, and any other code where it cannot tell, such as an example needing data the page never loads; absent, nothing runs and each example reads as its claim was last recorded",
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
        description: "what the runner reads beyond the tree, as check_run takes it, such as image:postgres:{target}",
      },
      tool: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description: "the programs the runner reaches for by name",
      },
      reads: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description: "the files the runner reads, such as its own script, so each claim stands on those alone",
      },
      timeout: { type: "integer", minimum: 1, description: "seconds one example may run; absent, 600" },
      again: {
        type: "boolean",
        description: "run every example again, even one whose claim still holds or fails as recorded",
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
      ran: { type: "boolean" },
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
                required: ["state"],
                properties: {
                  target: { type: "string" },
                  state: { enum: [...STATES] },
                  claim: { type: "string" },
                  reason: { type: "string" },
                  said: { type: "array", items: { type: "string" } },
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
    "For documentation that must not lie: reads every code example of a docs tree (Markdown, MyST or reStructuredText) and makes each a claim that it runs as the page shows, checked by a runner you name on each target, such as each release of the product the docs describe. The runner is handed one example at a time with the page's earlier examples and the output the page prints for it, and exits 0, 1, or another code where it cannot tell. Each example's claim goes stale when its target moves (an image re-tagged, a new release) and reads changed once the page's example is edited, and only those run again. Without a command it runs nothing and reports each example as last recorded. With out, it writes a Markdown report of every example that does not hold, with the runner's words and the receipt.",
  paths: ["in", "out", "reads"],
  cli: {
    verb: "docs",
    positional: [],
    rest: "command",
    flags: ["in", "lang", "targets", "input", "tool", "reads", "timeout", "again", "out"],
    describe:
      "check every code example of a docs tree with a runner, per version: docs --in docs --lang sql --targets 6.5.1 -- python3 run.py {target}",
  },
  renderText: renderDocsText,
  exitCode: (output) => exitCodeForLabel(output.label),
  async handler(input, context) {
    const here = context.checkout ?? context.workspace;
    const opened = await openWorkspace(context);
    const repository = await opened.repository();
    const top = repository === null ? here : repository.top;
    const names = await namesHere(opened);
    const runner = input.command === undefined || input.command.length === 0 ? undefined : input.command;
    const langs =
      input.lang === undefined || input.lang.length === 0
        ? undefined
        : new Set(input.lang.map((lang) => lang.toLowerCase()));
    const targets: readonly (string | undefined)[] =
      input.targets === undefined || input.targets.length === 0 ? [undefined] : [...new Set(input.targets)];
    const pages = [...new Set((await Promise.all(input.in.map((path) => pagesUnder(resolve(here, path))))).flat())];
    const rows: DocExampleRow[] = [];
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
      const statements = statementsOf(file, examples);
      for (const [at, example] of examples.entries()) {
        const statement = statements[at]!;
        const command = runner === undefined ? undefined : [...runner, runnerArgument(example, examples.slice(0, at))];
        const checks: CheckedExample[] = [];
        for (const target of targets) {
          const slot = existingSlot(opened, statement, target, names);
          const last =
            slot === undefined
              ? ({ state: "no claim" } as const)
              : await recorded(opened, slot, command === undefined ? undefined : filled(command, target));
          checks.push({ ...(target === undefined ? {} : { target }), ...last });
        }
        const settled = (check: CheckedExample) => check.state === "holds" || check.state === "fails";
        const due = targets.filter((_, index) => input.again === true || !settled(checks[index]!));
        if (command !== undefined && due.length > 0) {
          const named = due.filter((target): target is string => target !== undefined);
          const ran = await checkRun
            .handler(
              {
                statement,
                command,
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
              checks[at] = { ...checks[at]!, state: "open", reason: ran.message, said: [ran.message] };
            }
          } else {
            for (const member of (ran.members ?? [ran]).map(ranRow)) {
              checks[targets.indexOf(member.target)] = member;
            }
          }
        }
        for (const [index, check] of checks.entries()) {
          if (
            command !== undefined &&
            check.claim !== undefined &&
            check.state !== "holds" &&
            check.said === undefined
          ) {
            checks[index] = { ...check, said: await saidBy(check.claim, context) };
          }
        }
        rows.push({ file, line: example.line, lang: example.lang, statement, code: example.code, checks });
        await context.reportProgress?.(
          `${file}:${example.line} ${checks.map((c) => (c.target === undefined ? "" : c.target + " ") + c.state).join(", ")}`,
        );
      }
    }
    const counts = Object.fromEntries(STATES.map((state) => [state, 0])) as Record<ExampleState, number>;
    for (const { checks } of rows) {
      for (const { state } of checks) {
        counts[state] += 1;
      }
    }
    const label = counts.fails > 0 ? "fails" : counts.holds === rows.length * targets.length ? "holds" : "open";
    const output: DocsCheckOutput = {
      label,
      ran: runner !== undefined,
      pages: pages.length,
      examples: rows,
      counts,
      misfenced,
    };
    if (input.out !== undefined) {
      await writeFile(resolve(here, input.out), docsReport(output));
    }
    return output;
  },
};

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
