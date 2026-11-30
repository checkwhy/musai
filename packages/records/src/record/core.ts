import type { VersionString } from "../canonical/numbers.js";
import type { SlotCore } from "../conditions/slot-contribution.js";
import type { ClaimTypeDeclaration } from "./claim-types.js";
import type { ModuleManifest } from "./kinds/module.js";
import type { RunRecord } from "./kinds/run.js";

/** A module the distribution ships: its own build is trusted by the binary, not by the log. */
export interface ShippedModule {
  readonly name: string;
  readonly version: VersionString;
  readonly manifest: ModuleManifest;
  readonly bundleBytes: Uint8Array;
  /** Carried, a workspace holding only another build of it installs this one as it opens. */
  readonly buildReceipt?: RunRecord;
}

/** What a distribution names as its core, so the kernel reads its slots, its declarative rule and
 * its base claim types without naming any module or type itself. */
export interface CoreDeclaration extends SlotCore {
  readonly declarativeRule: string;
  /** Known to a workspace before its fold is read, so no type a pack declares can shadow one. */
  readonly claimTypes: readonly ClaimTypeDeclaration[];
  /** A module record carrying one of these counts wherever the trust names its installer or not. */
  readonly shipped?: () => Promise<readonly ShippedModule[]>;
}
