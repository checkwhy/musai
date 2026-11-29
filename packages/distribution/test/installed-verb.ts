import {
  type InstalledOperation,
  installedManifests,
  installedVerbDescriptor,
  type OperationContext,
  openWorkspace,
  runHandler,
} from "@musai/api-core";
import { citeDrafts } from "../src/cited-drafts.js";
import { admitDrafts } from "../src/drafts.js";

/** A module's verb run as the workspace has it installed, the way the command line runs it. */
export async function verb(context: OperationContext, id: string, args: Record<string, unknown>): Promise<unknown> {
  const opened = await openWorkspace(context);
  let installed: InstalledOperation | undefined;
  try {
    for (const { moduleName, manifest } of await installedManifests(opened)) {
      const entry = manifest.contributions.find((each) => each.id === id);
      if (entry !== undefined) {
        installed = { moduleName, verb: id.slice(id.indexOf("/") + 1), entry };
      }
    }
  } finally {
    opened.index.close();
  }
  if (installed === undefined) {
    throw new Error("no installed module answers " + id);
  }
  return runHandler(installedVerbDescriptor(installed, admitDrafts, citeDrafts), args, context);
}
