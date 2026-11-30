import type { CoreDeclaration } from "@musai/records";
import type { StoreBackend } from "@musai/store";
import type { DraftAdmission, DraftCitation } from "./contributed.js";
import type { OperationDescriptor } from "./registry.js";

/** What a surface is handed, so it holds nothing of any one distribution's own. */
export interface Distribution {
  readonly name: string;
  /** The binary a person types, where it differs from the distribution's name. */
  readonly command?: string;
  readonly version: string;
  /** Built by `buildRegistry`, which sorts it so every projected list is byte-stable. */
  readonly registry: ReadonlyMap<string, OperationDescriptor>;
  /** Where the kernel opens a workspace's records; absent, git, the one backend. */
  readonly store?: StoreBackend;
  /** Required, so a distribution cannot write a pack's drafts unadmitted. */
  readonly admitDrafts: DraftAdmission;
  /** Reads the sources a call to a pack's operation names; absent, `readFrom` refuses. */
  readonly citeDrafts?: DraftCitation;
  /** The operations, by `id@version`, a surface offers outside `lab`; absent, every one. */
  readonly publicOperations?: ReadonlySet<string>;
  /** The public operations a newcomer meets first, listed apart in help. */
  readonly everyday?: ReadonlySet<string>;
  /** A command the binary answers before the verbs load, listed beside them in the help. */
  readonly served?: { readonly command: string; readonly describe: string };
  /** Leads the command's help: when a person or a model would reach for it. */
  readonly reachFor?: string;
  /** Printed after the verbs the help lists, naming where a stranger starts. */
  readonly startHere?: string;
  /** The verb the command runs when it is typed alone, as a stranger's first try. */
  readonly bare?: string;
  /** The operations, by `id@version`, that make the operator's workspace where none stands yet,
   * each for the inputs its test passes. */
  readonly startsWorkspace?: ReadonlyMap<string, (input: Readonly<Record<string, unknown>>) => boolean>;
  /** The module whose slots and declarative rule the kernel reads, so the kernel names none;
   * absent, a read that needs one refuses. */
  readonly core?: CoreDeclaration;
}
