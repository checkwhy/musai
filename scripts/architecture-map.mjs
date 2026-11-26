#!/usr/bin/env node
import { access, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildModuleArtefacts } from "../packages/devkit/dist/index.js";
import { canonicalBytes } from "../packages/records/dist/index.js";
import { ROLES } from "./package-roles.mjs";

const PACKAGES_DIR = fileURLToPath(new URL("../packages/", import.meta.url));

// A shipped module's manifest is read from the build beside the map; any other is built here.
const SHIPPED = new Map([
  ["core-module", ""],
  ["harness-claude", "harness-claude"],
]);

// The map's modules carry no build instant, so a pinned one keeps their manifests byte-stable.
const PINNED_BUILD_INSTANT = /** @type {import("../packages/records/dist/index.js").Timestamp} */ (
  "1970-01-01T00:00:00.000Z"
);

/** Whether a file exists: a content package with no module entry is a library its modules bundle.
 * @param {string} path */
async function holds(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** Every package with its role and what it holds, each module with its manifest's contributions.
 * @param {string} artefactsDir */
async function architectureMap(artefactsDir) {
  const parts = [];
  const modules = [];
  for (const [dir, role] of ROLES) {
    const { name, description } = JSON.parse(await readFile(join(PACKAGES_DIR, dir, "package.json"), "utf8"));
    parts.push({ dir, name, role, holds: description ?? "" });
    if (role !== "content" || !(await holds(join(PACKAGES_DIR, dir, "module.ts")))) {
      continue;
    }
    const shipped = SHIPPED.get(dir);
    const manifest =
      shipped === undefined
        ? (await buildModuleArtefacts(join(PACKAGES_DIR, dir), { now: () => PINNED_BUILD_INSTANT })).manifest
        : JSON.parse(await readFile(join(artefactsDir, shipped, "manifest.json"), "utf8"));
    modules.push({
      dir,
      name,
      shipped: shipped !== undefined,
      contributions: manifest.contributions.map(
        /** @param {{ kind: string, id: string, documentation: string }} entry */
        ({ kind, id, documentation }) => ({ kind, id, documentation }),
      ),
    });
  }
  return { parts, modules };
}

const artefactsDir = process.argv[2];
if (artefactsDir === undefined) {
  console.error("usage: node scripts/architecture-map.mjs <artefacts directory>");
  process.exitCode = 1;
} else {
  await writeFile(join(artefactsDir, "map.json"), canonicalBytes(await architectureMap(artefactsDir)));
}
