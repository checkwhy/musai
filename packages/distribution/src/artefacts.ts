import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { OperationError } from "@musai/api-core";
import type { ModuleArtefacts } from "@musai/devkit";
import { type ModuleManifest, type RunRecord, type ShippedModule, versionString } from "@musai/records";
import { packageRootFrom } from "@musai/store";

/** Where each module's build sits under the artefacts, the core module's at the top. */
const ARTEFACT_DIRS = { core: "", harness: "harness-claude", world: "world", story: "story" } as const;

type Artefacted = keyof typeof ARTEFACT_DIRS;

const ARTEFACTED = Object.keys(ARTEFACT_DIRS) as Artefacted[];

/** A built module's directory beside this package, found from the package root so source and
 * `dist/` read one directory. */
export function distributionArtefactsDir(module: Artefacted): string {
  return join(packageRootFrom(import.meta.url), "dist", "artefacts", ARTEFACT_DIRS[module]);
}

/** A built module's output beside this package; an unbuilt tree is refused by name. */
export async function readDistributionArtefacts(module: Artefacted = "core"): Promise<ModuleArtefacts> {
  const dir = distributionArtefactsDir(module);
  try {
    await access(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new OperationError({
        reason: "no-such-record",
        about: [dir],
        detail: `no distribution artefacts at ${dir}: the distribution was not built`,
      });
    }
    throw error;
  }

  const [bundleBytes, manifestText, receiptText, installText] = await Promise.all([
    readFile(join(dir, "bundle.js")),
    readFile(join(dir, "manifest.json"), "utf8"),
    readFile(join(dir, "build-receipt.json"), "utf8"),
    readFile(join(dir, "install.json"), "utf8"),
  ]);
  const install = JSON.parse(installText) as { name: string; version: string };
  return {
    name: install.name,
    version: versionString(install.version),
    bundleBytes: new Uint8Array(bundleBytes),
    manifest: JSON.parse(manifestText) as ModuleManifest,
    buildReceipt: JSON.parse(receiptText) as RunRecord,
  };
}

/** Every module this build ships; an unbuilt tree is refused by name. */
export async function everyDistributionArtefact(): Promise<Record<Artefacted, ModuleArtefacts>> {
  const read = await Promise.all(ARTEFACTED.map((module) => readDistributionArtefacts(module)));
  return Object.fromEntries(ARTEFACTED.map((module, at) => [module, read[at]!])) as Record<Artefacted, ModuleArtefacts>;
}

let shipped: Promise<readonly ShippedModule[]> | undefined;

/** The modules this build ships, read once a process; an unbuilt tree ships none. */
export function shippedModules(): Promise<readonly ShippedModule[]> {
  shipped ??= Promise.all(
    ARTEFACTED.map((module) =>
      readDistributionArtefacts(module).then(
        ({ name, version, manifest, bundleBytes, buildReceipt }): ShippedModule[] => [
          { name, version, manifest, bundleBytes, buildReceipt },
        ],
        () => [],
      ),
    ),
  ).then((each) => each.flat());
  return shipped;
}
