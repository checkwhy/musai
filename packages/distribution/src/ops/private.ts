import {
  type OperationDescriptor,
  OperationError,
  openWorkspace,
  PRIVATE_PATHS_CONFIG_KEY,
  privatePathsFromConfig,
  refusedThroughRelay,
  repositoryOf,
  spelledPath,
} from "@musai/api-core";
import { minimalReads, versionString } from "@musai/records";
import { editedConfig } from "@musai/store";

export interface PrivateDeclareInput {
  readonly paths: readonly string[];
  /** Takes the paths off the list, which only the person does, on an MCP client's prompt. */
  readonly remove?: boolean;
}

export interface PrivateDeclareOutput {
  /** Every path private where the call stands, after it. */
  readonly paths: readonly string[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
}

export const PRIVATE_DECLARE_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["paths", "added", "removed"],
  properties: {
    paths: { type: "array", items: { type: "string" } },
    added: { type: "array", items: { type: "string" } },
    removed: { type: "array", items: { type: "string" } },
  },
} as const;

function refused(about: string, detail: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [about], detail });
}

function renderPrivateText(output: PrivateDeclareOutput): string {
  const changed = [
    ...(output.added.length === 0 ? [] : [`added ${output.added.join(", ")}`]),
    ...(output.removed.length === 0 ? [] : [`removed ${output.removed.join(", ")}`]),
  ];
  const held =
    output.paths.length === 0
      ? "no path here is private"
      : `private here, never read into a claim or carried in a script: ${output.paths.join(", ")}`;
  return [
    changed.length === 0 ? "nothing changed" : changed.join("; "),
    held,
    ...(output.paths.length === 0
      ? []
      : [
          "check refuses a run that reads one and reads that name one, script refuses to carry one, and only the person takes one off, confirming it on the prompt an MCP client shows them when private_declare is called with remove",
        ]),
  ].join("\n");
}

/** `private.declare@1`: names paths of the place the call stands in that no claim reads and no
 * script carries; anyone may add one, and only a person's elicited answer takes one off. */
export const privateDeclare: OperationDescriptor<PrivateDeclareInput, PrivateDeclareOutput> = {
  id: "private.declare",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["paths"],
    properties: {
      paths: {
        type: "array",
        minItems: 1,
        items: { type: "string", minLength: 1 },
        description: "files or directories here, such as manuscript and notes/private.md",
      },
      remove: {
        type: "boolean",
        description: "take the paths off the list, which only the person does, on the prompt their MCP client shows",
      },
    },
  },
  output: PRIVATE_DECLARE_OUTPUT_SCHEMA,
  effect: "write",
  authority: null,
  plans: true,
  reasons: ["invalid-input", "not-authorised", "workspace-incomplete", "head-moved"],
  documentation:
    'For when the person says some of their files must never leave, such as a manuscript or drafts: marks files or directories in the folder or repository the call stands in as private, never read into a claim, never carried in a script, as in paths ["manuscript", "drafts"]. From then on check_run refuses a run that reads one and reads that name one, and claim_script refuses to carry one, naming the path. A model may add paths; only the person takes one off, confirming it on the prompt their MCP client shows them.',
  cli: {
    verb: "private",
    positional: [],
    rest: "paths",
    flags: ["remove"],
    describe: "mark paths here that no claim reads and no script carries: musai private manuscript drafts",
  },
  renderText: renderPrivateText,
  exitCode: () => 0,
  async handler(input, context) {
    const opened = await openWorkspace(context);
    const { subject: place } = await repositoryOf(opened, "refusing to mark private paths");
    const paths = input.paths.map((path) => {
      const spelling = spelledPath(path);
      if ("problem" in spelling) {
        throw refused(path, `refusing to mark ${JSON.stringify(path)} private: it ${spelling.problem}`);
      }
      if (spelling.spelled === ".") {
        throw refused(path, "refusing to mark the whole folder private: a claim here could then read nothing");
      }
      return spelling.spelled;
    });
    if (input.remove === true && context.via !== "elicitation") {
      throw refusedThroughRelay(
        "private.declare@1",
        `take ${paths.join(", ")} off the private paths`,
        "a private path keeps a person's files out of every script, and a terminal is one a model can open, so only the person takes one off, confirming it on the prompt an MCP client shows them when private_declare is called with remove",
        context.via ?? "no channel",
      );
    }
    const held = privatePathsFromConfig((await opened.storage.trust()).config)[place] ?? [];
    const next =
      input.remove === true ? held.filter((path) => !paths.includes(path)) : minimalReads([...held, ...paths]);
    const added = next.filter((path) => !held.includes(path));
    const removed = held.filter((path) => !next.includes(path));
    if (context.mode !== "plan" && (added.length > 0 || removed.length > 0)) {
      const write = editedConfig((current) => {
        const byPlace = { ...privatePathsFromConfig({ values: current }) };
        if (next.length === 0) {
          delete byPlace[place];
        } else {
          byPlace[place] = next;
        }
        const { [PRIVATE_PATHS_CONFIG_KEY]: _held, ...rest } = current;
        return Object.keys(byPlace).length === 0 ? rest : { ...rest, [PRIVATE_PATHS_CONFIG_KEY]: byPlace };
      });
      await opened.storage.writeTrust({ "config.json": write }, opened.now);
    }
    return { paths: next, added, removed };
  },
};
