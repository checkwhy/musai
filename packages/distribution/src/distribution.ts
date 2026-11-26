import type { ModuleArtefacts } from "@musai/devkit";
import type { IndexDb } from "@musai/fold";
import { type InstallModuleResult, installModule } from "@musai/modules";
import type { BlobStore, Store } from "@musai/store";

export { everyDistributionArtefact, readDistributionArtefacts } from "./artefacts.js";

/** Installs a shipped module with the same two writes a module build makes, in the same order. */
export async function installDistributionModule(
  artefacts: ModuleArtefacts,
  store: Store,
  blobs: BlobStore,
  index: IndexDb,
): Promise<InstallModuleResult> {
  const buildReceiptId = await store.put("run", artefacts.buildReceipt);
  return installModule(
    artefacts.name,
    artefacts.version,
    artefacts.manifest,
    artefacts.bundleBytes,
    buildReceiptId,
    store,
    blobs,
    index,
  );
}
