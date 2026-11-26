import { readdir, readFile, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { type OperationDescriptor, OperationError } from "@musai/api-core";
import { ENVELOPE_PROTOCOL, InProcessHost, kernelPoint } from "@musai/modules";
import { exitCodeForClass, versionString } from "@musai/records";
import { distributionArtefactsDir, readDistributionArtefacts } from "../artefacts.js";
import { TIMELINE_CHECK_OPERATION } from "../operation-ids.js";

export interface TimelineInput {
  readonly sources: readonly string[];
}

export interface TimelineOutput {
  readonly text: string;
  readonly breaks: number;
  readonly unread: number;
  readonly data: unknown;
}

const SUFFIXES = [".canon", ".md"];

const READ_LIMIT_BYTES = 8 * 1024 * 1024;

function refused(path: string, why: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [path], detail: `refusing to read ${path}: ${why}` });
}

async function filesUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") {
      continue;
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await filesUnder(path)));
    } else if (entry.isFile() && SUFFIXES.some((suffix) => entry.name.endsWith(suffix))) {
      found.push(path);
    }
  }
  return found;
}

/** Each named file, and each canon file under a named folder, by its path from `here`, which no
 * path may climb out of. */
async function readSources(here: string, sources: readonly string[]): Promise<{ path: string; text: string }[]> {
  const paths: string[] = [];
  for (const source of sources) {
    const full = resolve(here, source);
    const shown = relative(here, full);
    if (shown.startsWith("..") || isAbsolute(shown)) {
      throw refused(source, "it is outside the folder the call stands in");
    }
    const found = await stat(full).catch(() => null);
    if (found === null) {
      throw refused(source, "there is no such file or folder");
    }
    paths.push(...(found.isDirectory() ? await filesUnder(full) : [full]));
  }
  let bytes = 0;
  const files: { path: string; text: string }[] = [];
  for (const full of [...new Set(paths)]) {
    const path = relative(here, full).split(sep).join("/");
    const raw = await readFile(full);
    bytes += raw.byteLength;
    if (bytes > READ_LIMIT_BYTES) {
      throw refused(path, `the files pass ${READ_LIMIT_BYTES / 1024 / 1024} MiB; name fewer`);
    }
    try {
      files.push({ path, text: new TextDecoder("utf-8", { fatal: true }).decode(raw) });
    } catch {
      throw refused(path, "it is not UTF-8 text");
    }
  }
  if (files.length === 0) {
    throw refused(sources.join(", "), "it holds no .canon file and no .md note");
  }
  return files;
}

/** The world module's timeline reader, run in the host every shipped module runs in. */
async function readTimeline(files: readonly { path: string; text: string }[], sources: readonly string[]) {
  const artefacts = await readDistributionArtefacts("world");
  const entry = artefacts.manifest.contributions.find(
    (each) => each.kind === "reader" && each.id === `${artefacts.name}/schedule`,
  );
  const point = kernelPoint("reader");
  if (entry === undefined || point === undefined) {
    throw new OperationError({
      reason: "no-such-record",
      about: [artefacts.name],
      detail: `the world module this distribution ships answers no schedule reader`,
    });
  }
  const host = new InProcessHost();
  try {
    const loaded = await host.load(join(distributionArtefactsDir("world"), "bundle.js"), "invoke");
    const { response } = await host.invoke(
      loaded,
      {
        protocol: ENVELOPE_PROTOCOL,
        contribution: "reader",
        id: entry.id,
        version: entry.version,
        input: { arguments: { sources }, answers: [], files },
      },
      { entry, point },
    );
    if (!response.ok) {
      throw new OperationError({ reason: "invalid-input", about: [entry.id], detail: response.error.message });
    }
    return response.output as {
      readonly text: string;
      readonly data: { readonly breaks: unknown[]; readonly problems: unknown[] };
    };
  } finally {
    await host.close();
  }
}

/** `timeline.check@1`: dated moments, gaps and travel times read from canon files alone, with no
 * workspace and no world, each break shown as the steps that cannot all hold. */
export const timelineCheck: OperationDescriptor<TimelineInput, TimelineOutput> = {
  id: TIMELINE_CHECK_OPERATION,
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["sources"],
    properties: {
      sources: {
        type: "array",
        minItems: 1,
        items: { type: "string", minLength: 1 },
        description:
          "canon files or folders, from where the call stands: a folder gives every .canon file under it and the canon-fenced blocks of every .md note",
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["text", "breaks", "unread", "data"],
    properties: {
      text: { type: "string" },
      breaks: { type: "integer", minimum: 0 },
      unread: { type: "integer", minimum: 0 },
      data: {
        type: "object",
        additionalProperties: false,
        required: ["files", "moments", "laws", "problems", "breaks", "schedule"],
        properties: {
          files: { type: "array", items: { type: "string" } },
          moments: { type: "integer", minimum: 0 },
          laws: { type: "array", items: { type: "string" } },
          problems: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["path", "line", "words", "problem"],
              properties: {
                path: { type: "string" },
                line: { type: "integer", minimum: 0 },
                words: { type: "string" },
                problem: { type: "string" },
              },
            },
          },
          breaks: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["law", "form", "subjects", "follows", "at", "reason", "because", "line"],
              properties: {
                law: { type: ["string", "null"] },
                form: { enum: ["travel", "elapsed", "bound", "requires", "clock"] },
                subjects: { type: "array", items: { type: "string" } },
                follows: { type: ["string", "null"] },
                at: { type: "string" },
                reason: { type: "string" },
                because: {
                  type: "array",
                  items: {
                    type: "object",
                    additionalProperties: false,
                    required: ["says", "at", "source", "sentence"],
                    properties: {
                      says: { type: "string" },
                      at: { type: ["string", "null"] },
                      source: { type: ["string", "null"] },
                      sentence: { type: ["string", "null"] },
                    },
                  },
                },
                line: { type: "string" },
              },
            },
          },
          schedule: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["moment", "falls"],
              properties: { moment: { type: "string" }, falls: { type: "string" } },
            },
          },
        },
      },
    },
  },
  effect: "read",
  authority: null,
  plans: true,
  needsNoWorkspace: true,
  reasons: ["invalid-input", "no-such-record"],
  documentation:
    "Checks a timeline someone typed: moments with dates (an ISO offset such as +09:00 reads the date in that zone), gaps and durations, travel times between places and where each person is, in the canon language, with no workspace and no world. Each break comes as its proof: every step that cannot hold together, at its file:line, and how much story time is missing; with none, when each moment starts. Writes nothing.",
  paths: ["sources"],
  cli: {
    verb: "timeline",
    positional: [],
    rest: "sources",
    flags: [],
    describe: "check dated moments, gaps and travel times in canon files, each break shown as its proof",
  },
  renderText: (output) => output.text,
  exitCode: (output) =>
    output.unread > 0 ? exitCodeForClass("invocation") : output.breaks > 0 ? exitCodeForClass("unheld") : 0,
  async handler(input, context) {
    const files = await readSources(context.checkout ?? context.workspace, input.sources);
    const answer = await readTimeline(files, input.sources);
    return {
      text: answer.text,
      breaks: answer.data.breaks.length,
      unread: answer.data.problems.length,
      data: answer.data,
    };
  },
};
