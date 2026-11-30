import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ENVELOPE_PROTOCOL, InProcessHost, type InvokedContribution, kernelPoint } from "@musai/modules";
import { type ContributionEntry, type ModuleManifest, versionString } from "@musai/records";
import { distributionArtefactsDir } from "../src/artefacts.js";

/** A world reader's answer: its text, and its data as the reader's output schema gives it. */
export interface WorldAnswer {
  readonly text: string;
  readonly data: unknown;
}

interface Fill {
  readonly point: string;
  readonly input: Record<string, unknown>;
}

/** The modules filling the world's points, as a workspace holding both would install them. */
const FILLERS = ["story"] as const;

/** Every filler's declaration at a point, by id, as the kernel hands a reader that asked to fill
 * it: the world's one point is a data point. */
async function filled(fill: Fill) {
  const answers: { module: string; id: string; output: unknown }[] = [];
  for (const filler of FILLERS) {
    const dir = distributionArtefactsDir(filler);
    const manifest = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as ModuleManifest;
    const { name } = JSON.parse(await readFile(join(dir, "install.json"), "utf8")) as { name: string };
    for (const entry of manifest.contributions.filter((each: ContributionEntry) => each.kind === fill.point)) {
      answers.push({ module: name, id: entry.id, output: entry.input });
    }
  }
  return { ...fill, answers };
}

/** A world reader run in process over canon files, against a world holding no records yet, with
 * every point it asks to fill filled by the modules a world folder installs beside it. */
export async function readWorld(
  world: string,
  reader: string,
  args: Record<string, unknown>,
  files: Readonly<Record<string, string>>,
): Promise<WorldAnswer> {
  const host = new InProcessHost();
  try {
    const loaded = await host.load(join(distributionArtefactsDir("world"), "bundle.js"), "invoke");
    const id = "musai.world/" + reader;
    const manifest = JSON.parse(
      await readFile(join(distributionArtefactsDir("world"), "manifest.json"), "utf8"),
    ) as ModuleManifest;
    const entry = manifest.contributions.find((each) => each.kind === "reader" && each.id === id);
    if (entry === undefined) {
      throw new Error("the world module has no reader " + id);
    }
    const invoked: InvokedContribution = { entry, point: kernelPoint("reader")! };
    const input = {
      arguments: { world, ...args },
      answers: [{ id: "musai.world/rows", input: { world }, rows: [] }],
      files: Object.entries(files).map(([path, text]) => ({ path, text })),
    };
    const ask = async (asked: Record<string, unknown>) => {
      const request = { protocol: ENVELOPE_PROTOCOL, contribution: "reader" as const, id, version: versionString("1") };
      const { response } = await host.invoke(loaded, { ...request, input: asked }, invoked);
      if (!response.ok) {
        throw new Error(response.error.message);
      }
      return response.output as
        | (WorldAnswer & { readonly kind: "answer" })
        | { readonly kind: "request"; readonly fills: readonly Fill[] };
    };
    const first = await ask(input);
    if (first.kind !== "request") {
      return first;
    }
    const fills = await Promise.all(first.fills.map((fill) => filled(fill)));
    return (await ask({ ...input, filled: fills })) as WorldAnswer;
  } finally {
    await host.close();
  }
}

/** The world module's first answer to a call: a request for what it lacks, or its answer. */
export async function firstAnswer(
  kind: "reader" | "operation",
  verb: string,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const host = new InProcessHost();
  try {
    const loaded = await host.load(join(distributionArtefactsDir("world"), "bundle.js"), "invoke");
    const id = "musai.world/" + verb;
    const manifest = JSON.parse(
      await readFile(join(distributionArtefactsDir("world"), "manifest.json"), "utf8"),
    ) as ModuleManifest;
    const entry = manifest.contributions.find((each) => each.kind === kind && each.id === id);
    if (entry === undefined) {
      throw new Error("the world module has no " + kind + " " + id);
    }
    const request = { protocol: ENVELOPE_PROTOCOL, contribution: kind, id, version: versionString("1"), input };
    const { response } = await host.invoke(loaded, request, { entry, point: kernelPoint(kind)! });
    if (!response.ok) {
      throw new Error(response.error.message);
    }
    return response.output as Record<string, unknown>;
  } finally {
    await host.close();
  }
}
