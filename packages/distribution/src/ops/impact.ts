import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { type OperationDescriptor, OperationError, openWorkspace, spelledPath } from "@musai/api-core";
import { parseSubject, versionString } from "@musai/records";
import { inputKindOf, inputSubject, printable, RunRefusedError, subjectText } from "@musai/run";
import { MUSAI_CORE } from "../core.js";
import { type Impact, type ImpactCause, type ImpactedClaim, impactOf, type PlannedChange } from "../impact.js";
import { inside, located } from "../paths.js";

export interface ClaimImpactInput {
  /** Each a file or directory, relative to the directory the call stands in, or `<kind>:<what>`. */
  readonly changes?: readonly string[];
  /** A unified diff, as `git diff` prints it, whose files the change touches. */
  readonly patch?: string;
}

export interface ClaimImpactOutput extends Impact {
  readonly changes: readonly string[];
}

function refused(detail: string, about: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [about], detail });
}

/** The files a unified diff names on either side, relative to the repository's top. */
export function patchPaths(text: string): string[] {
  const paths = new Set<string>();
  for (const line of text.split("\n")) {
    const header = /^(?:---|\+\+\+) (.+)$/.exec(line);
    const named = header?.[1]?.split("\t")[0]?.trim();
    if (named === undefined || named === "/dev/null") {
      continue;
    }
    paths.add(named.replace(/^"(.*)"$/, "$1").replace(/^[ab]\//, ""));
  }
  return [...paths].sort();
}

function pathChange(path: string, about: string): PlannedChange {
  const spelling = spelledPath(path);
  if ("problem" in spelling || spelling.spelled === ".") {
    throw refused(
      `refusing to weigh ${JSON.stringify(about)}: ${"problem" in spelling ? `its path ${spelling.problem}` : "it names the whole folder, which every claim on it reads"}; name a file or directory inside it`,
      about,
    );
  }
  return { change: spelling.spelled, touch: { path: spelling.spelled } };
}

function inputChange(spec: string): PlannedChange {
  try {
    return { change: spec, touch: { subject: inputSubject(spec, MUSAI_CORE.module) } };
  } catch (error) {
    if (error instanceof RunRefusedError) {
      throw refused(error.message.replace(/^refusing the input/, "refusing to weigh"), spec);
    }
    throw error;
  }
}

/** Each change as the impact reads it: a path relative to the repository's top, or an input. */
async function plannedChanges(input: ClaimImpactInput, here: string, top: string): Promise<PlannedChange[]> {
  const planned: PlannedChange[] = [];
  for (const change of input.changes ?? []) {
    if (inputKindOf(change) !== undefined) {
      planned.push(inputChange(change));
      continue;
    }
    const within = await inside(top, resolve(here, change));
    if (within === null) {
      throw refused(`refusing to weigh ${JSON.stringify(change)}: it lies outside the folder's repository`, change);
    }
    planned.push(pathChange(within.split(sep).join("/"), change));
  }
  if (input.patch !== undefined) {
    const text = await readFile(resolve(here, input.patch), "utf8").catch(() => {
      throw refused(
        `refusing to weigh the patch ${JSON.stringify(input.patch)}: no file can be read there`,
        input.patch!,
      );
    });
    const paths = patchPaths(text);
    if (paths.length === 0) {
      throw refused(`refusing to weigh the patch ${JSON.stringify(input.patch)}: it names no file`, input.patch);
    }
    planned.push(...paths.map((path) => pathChange(path, path)));
  }
  if (planned.length === 0) {
    throw refused("refusing to weigh nothing: name a file, a directory, an input or a patch", "changes");
  }
  const byChange = new Map(planned.map((change) => [change.change, change]));
  return [...byChange.values()];
}

/** An input as a person names it: an image by its tag, any other by its kind and what it reads. */
function inputText(subject: string): string {
  const parsed = parseSubject(subject);
  if (!parsed.ok || parsed.subject.form !== "named" || parsed.subject.kind === "image") {
    return subjectText(subject);
  }
  const args = parsed.subject.arguments as Readonly<Record<string, string>>;
  return `the ${parsed.subject.kind} ${args["path"] ?? args["url"] ?? args["name"] ?? subject}`;
}

function causeText(cause: ImpactCause): string {
  switch (cause.via) {
    case "tree":
      return cause.reads === "whole"
        ? `${cause.change}: its receipt stands on the whole folder`
        : `${cause.change}: its receipt reads a path the change touches`;
    case "input":
      return `${cause.change}: its receipt read ${inputText(cause.subject)}`;
    case "claim":
      return `it leans on claim ${cause.claim}, which would go stale`;
    case "defence":
      return `claim ${cause.claim} defends what moved under it, and would go stale`;
  }
}

function claimLines(claim: ImpactedClaim): string[] {
  return [
    `- ${printable(JSON.stringify(claim.statement))} · ${claim.now} now · musai status ${claim.short}`,
    ...[...new Set(claim.because.map(causeText))].map((text) => `    ${printable(text)}`),
  ];
}

function renderImpactText(output: ClaimImpactOutput): string {
  const held = output.untouched === 1 ? "1 claim checked here holds" : `${output.untouched} claims checked here hold`;
  if (output.breaks.length === 0) {
    return `No claim checked here reads what ${output.changes.map(printable).join(", ")} touches; ${held} as recorded.`;
  }
  const holding = output.breaks.filter(({ now }) => now === "holds");
  const already = output.breaks.filter(({ now }) => now !== "holds");
  return [
    ...(holding.length === 0
      ? ["No claim holding now would go stale after this change."]
      : [
          `${holding.length === 1 ? "1 claim holding now would go" : `${holding.length} claims holding now would go`} stale after this change:`,
          ...holding.flatMap(claimLines),
        ]),
    ...(already.length === 0
      ? []
      : [
          `${already.length === 1 ? "1 claim the change also reaches already does" : `${already.length} claims the change also reaches already do`} not hold:`,
          ...already.flatMap(claimLines),
        ]),
    `${held} and no change reaches ${output.untouched === 1 ? "it" : "them"}. After the change, \`musai status\` checks each again.`,
  ].join("\n");
}

const CAUSE_SCHEMA = {
  oneOf: [
    {
      type: "object",
      additionalProperties: false,
      required: ["via", "change", "receipt", "reads"],
      properties: {
        via: { const: "tree" },
        change: { type: "string" },
        receipt: { type: "string" },
        reads: { enum: ["whole", "named"] },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["via", "change", "receipt", "subject"],
      properties: {
        via: { const: "input" },
        change: { type: "string" },
        receipt: { type: "string" },
        subject: { type: "string" },
      },
    },
    {
      type: "object",
      additionalProperties: false,
      required: ["via", "claim"],
      properties: { via: { enum: ["claim", "defence"] }, claim: { type: "string" } },
    },
  ],
} as const;

/** `claim.impact@1`: which claims checked here a planned change would leave stale, before it is
 * made, read from what each receipt recorded reading. */
export const claimImpact: OperationDescriptor<ClaimImpactInput, ClaimImpactOutput> = {
  id: "claim.impact",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    properties: {
      changes: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description:
          "what the change touches: files or directories relative to `directory`, or inputs as check_run names them, such as image:python:3.12, pypi:requests or http:https://example.com/spec.json",
      },
      patch: {
        type: "string",
        minLength: 1,
        description: "a file holding a unified diff, as git diff prints it; every file it names is touched",
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["changes", "breaks", "untouched"],
    properties: {
      changes: { type: "array", items: { type: "string" } },
      breaks: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["short", "slot", "statement", "now", "because"],
          properties: {
            short: { type: "string" },
            slot: { type: "string" },
            statement: { type: "string" },
            now: { type: "string" },
            because: { type: "array", items: CAUSE_SCHEMA },
          },
        },
      },
      untouched: { type: "integer", minimum: 0 },
    },
  },
  effect: "read",
  authority: null,
  plans: true,
  readsClaims: true,
  reasons: ["invalid-input"],
  documentation:
    "For before you edit a file, bump an image or a dependency, or apply a patch: lists which claims checked in this folder the change would leave stale, running nothing, from what each claim's receipts recorded reading (the files and directories, the whole folder, images, packages and URLs), and the claims that lean on or are defended by one of them. Name the change as paths, as inputs spelled like check_run's (image:python:3.12), or as a patch file. Each claim comes with how it reads now, so one already stale is not mistaken for one this change breaks.",
  paths: ["patch"],
  cli: {
    verb: "status",
    positional: [],
    flags: ["changes", "patch"],
    selectedBy: ["changes", "patch"],
    spelled: { changes: "ifChanged" },
    describe: "list the claims a planned change would leave stale, before making it: status --if-changed parse.ts",
  },
  renderText: renderImpactText,
  exitCode: () => 0,
  async handler(input, context) {
    const opened = await openWorkspace(context);
    const repository = await opened.repository();
    const here = context.checkout ?? context.workspace;
    const top = repository === null ? await located(here) : await located(repository.top);
    const changes = await plannedChanges(input, here, top);
    return { changes: changes.map(({ change }) => change), ...(await impactOf(opened, changes)) };
  },
};
