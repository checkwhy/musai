import { buildRegistry, type Distribution } from "@musai/api-core";
import { admitPrecompiledValidators, DEPRECATED_REASONS } from "@musai/records";
import { GIT_STORE } from "@musai/store";
import { citeDrafts } from "./cited-drafts.js";
import { MUSAI_CORE } from "./core.js";
import { admitDrafts } from "./drafts.js";
import { KERNEL_VALIDATORS } from "./kernel-schemas.js";
import { ALL_OPERATIONS } from "./ops/index.js";
import { architectureMapOperation } from "./ops/map.js";

admitPrecompiledValidators(KERNEL_VALIDATORS);

/** Every operation the distribution declares, keyed by `id@version`. */
export const REGISTRY = buildRegistry([...ALL_OPERATIONS, architectureMapOperation(() => MUSAI)], DEPRECATED_REASONS);

/** The musai distribution as a surface is handed it. */
export const MUSAI: Distribution = {
  name: "musai",
  command: "musai",
  version: "0.1.4",
  registry: REGISTRY,
  store: GIT_STORE,
  admitDrafts,
  citeDrafts,
  core: MUSAI_CORE,
  publicOperations: new Set([
    "check.run@1",
    "claim.status@4",
    "claim.why@8",
    "scribe.run@1",
    "claim.cite@1",
    "claim.drop@1",
    "draft.audit@1",
    "claim.read@1",
    "claim.impact@1",
    "claim.script@1",
    "docs.check@1",
    "render.markdown@2",
    "view@1",
    "timeline.check@1",
    "private.declare@1",
    "doctor.run@2",
    "workspace.init@1",
    "architecture.map@1",
  ]),
  everyday: new Set(["check.run@1", "claim.status@4", "claim.why@8", "scribe.run@1"]),
  served: { command: "mcp", describe: "serve these verbs as MCP tools over stdio" },
  reachFor:
    'Reach for musai before saying that something works, passes, is consistent or is still true, when checking a statement someone else made, or when proof is wanted for a colleague. Four verbs do the everyday work. musai status lists every claim here and whether it still holds, or answers for one; musai status --file <draft> reads a report, a pull request body or a memory file for the claims it makes and reports each sentence as holds, fails, stale, unbacked or opinion, exiting non-zero only where the text is contradicted. musai check "<sentence>" -- <command> runs the command that shows it and keeps the result, which goes stale when a file it read changes; where no command can show it, musai check "<sentence>" --from <file>#L<first>-L<last> keeps the lines it was read from instead, stale when they change. musai why <claim> says what a claim rests on, what changed since it last answered otherwise and the command to rerun it, and --script <file> writes it as a proof a stranger runs with no musai. Holding a text rather than a command (a story, a log, a draft) to keep as a ledger, musai scribe <file> turns it into canon a passage at a time, a cheap model writing the whole text. Before designing anything musai should do, run musai map: the kernel, its contribution points, which module fills each, and where a new thing belongs.',
  startHere:
    "Start here, in any repository: musai\nAlone, it checks every example the README and docs state a result for, and every claim made here; then make one in any folder, a git repository or not: musai check \"tests pass\" -- node --test\nThe first call makes your workspace, ~/.musai, which holds every folder's claims apart.\nTo hold Claude Code to what it says, checking each turn's report: musai init --hooks (--user for every project)\nmusai view writes the claims as a page to read.\nTo give a model the verbs as tools too: claude mcp add musai -- musai mcp",
  bare: "status",
  startsWorkspace: new Map([
    ["check.run@1", () => true],
    ["claim.status@4", (input: Readonly<Record<string, unknown>>) => input["claim"] === undefined],
    ["claim.cite@1", () => true],
    ["draft.audit@1", () => true],
    ["docs.check@1", () => true],
    ["hook.session-start@1", () => true],
    ["hook.post-tool@1", () => true],
    ["hook.stop@1", () => true],
  ]),
};
