import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  type Distribution,
  installedManifests,
  type NamedManifest,
  type OperationDescriptor,
  openWorkspace,
} from "@musai/api-core";
import { versionString } from "@musai/records";
import { MUSAI_DIR } from "@musai/store";
import { type ArchitectureMap, architectureMap, renderMap } from "../map.js";

export type ArchitectureMapInput = Record<string, never>;

export interface ArchitectureMapOutput {
  readonly text: string;
  readonly map: ArchitectureMap;
}

const NAMED_TEXT = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "id", "documentation"],
  properties: { kind: { type: "string" }, id: { type: "string" }, documentation: { type: "string" } },
};

/** `architecture.map@1`, over the distribution it is bound into. */
export function architectureMapOperation(
  distribution: () => Distribution,
): OperationDescriptor<ArchitectureMapInput, ArchitectureMapOutput> {
  return {
    id: "architecture.map",
    version: versionString("1"),
    input: { type: "object", additionalProperties: false, properties: {} },
    output: {
      type: "object",
      additionalProperties: false,
      required: ["text", "map"],
      properties: {
        text: { type: "string" },
        map: {
          type: "object",
          additionalProperties: false,
          required: ["distribution", "version", "placement", "parts", "points", "modules", "drivers", "verbs"],
          properties: {
            distribution: { type: "string" },
            version: { type: "string" },
            placement: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["ask", "answer"],
                properties: { ask: { type: "string" }, answer: { type: "string" } },
              },
            },
            parts: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["dir", "name", "role", "holds"],
                properties: {
                  dir: { type: "string" },
                  name: { type: "string" },
                  role: { type: "string" },
                  holds: { type: "string" },
                },
              },
            },
            points: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["name", "role", "purpose", "filledBy"],
                properties: {
                  name: { type: "string" },
                  role: { type: "string" },
                  purpose: { type: "string" },
                  declaredBy: { type: "string" },
                  filledBy: {
                    type: "array",
                    items: {
                      type: "object",
                      additionalProperties: false,
                      required: ["module", "count"],
                      properties: { module: { type: "string" }, count: { type: "integer", minimum: 1 } },
                    },
                  },
                },
              },
            },
            modules: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["name", "from", "contributions"],
                properties: {
                  name: { type: "string" },
                  dir: { type: "string" },
                  from: { enum: ["shipped", "in the repository", "installed"] },
                  contributions: { type: "array", items: NAMED_TEXT },
                },
              },
            },
            drivers: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: false,
                required: ["seam", "options"],
                properties: { seam: { type: "string" }, options: { type: "array", items: { type: "string" } } },
              },
            },
            verbs: {
              type: "object",
              additionalProperties: false,
              required: ["top", "lab"],
              properties: {
                top: { type: "array", items: { type: "string" } },
                lab: { type: "array", items: { type: "string" } },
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
    reasons: ["invalid-input"],
    documentation:
      "Maps musai from its own code: the kernel's parts, every contribution point and which module fills it, the modules this build knows and the ones this workspace installed, the drivers, the verbs, and the test for where a new thing belongs. Read it before designing anything musai should do: most of what a domain needs is a point a module fills, and the rest is kernel. Writes nothing.",
    cli: {
      verb: "map",
      positional: [],
      flags: [],
      describe: "map the kernel, its contribution points and the modules filling them; read before extending musai",
    },
    renderText: (output) => output.text,
    exitCode: () => 0,
    async handler(_input, context) {
      const bound = distribution();
      let installed: readonly NamedManifest[] = [];
      if (existsSync(join(context.workspace, MUSAI_DIR))) {
        installed = await installedManifests(await openWorkspace(context));
      }
      const map = await architectureMap(bound, installed);
      return { text: renderMap(map, bound.command ?? bound.name), map };
    },
  };
}
