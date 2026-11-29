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
    "claim.cite@1",
    "claim.status@4",
    "claim.why@8",
    "draft.audit@1",
    "render.markdown@2",
    "claim.impact@1",
    "claim.script@1",
    "docs.check@1",
    "scribe.run@1",
    "timeline.check@1",
    "private.declare@1",
    "doctor.run@2",
    "workspace.init@1",
    "architecture.map@1",
  ]),
  served: { command: "mcp", describe: "serve these verbs as MCP tools over stdio" },
  reachFor:
    'Reach for musai before saying that something works, passes, is consistent or is still true, when checking a statement someone else made, or when proof is wanted for a colleague. First ask whether a claim for the sentence exists: musai status "<sentence>", or musai render to list this folder\'s. If none does, musai check "<sentence>" -- <command> runs the command that shows it and keeps the result, which goes stale when a file it read changes; where no command can show it, musai cite "<sentence>" --from <file>#L<first>-L<last> keeps the lines it was read from instead, stale when they change; musai why says what it rests on, and musai audit --file <draft> reports each sentence of a pull request body or memory file as holds, stale or no claim before it leaves. Holding a text rather than a command (a story, a log, a draft) to keep as a ledger, musai scribe <file> turns it into canon a passage at a time, a cheap model writing the whole text; where the text has totals, --second <model> has a stronger, different model reread the lines feeding each sum, so a total counts what both wrote alike and what they dispute. Before designing anything musai should do, run musai map: the kernel, its contribution points, which module fills each, and where a new thing belongs.',
  startHere:
    'Start here, in any folder, a git repository or not: musai check "tests pass" -- node --test\nThe first check makes your workspace, ~/.musai, which holds every folder\'s claims apart.\nTo give a model these verbs as tools, serve them over MCP: claude mcp add musai -- musai mcp',
  startsWorkspace: new Set([
    "check.run@1",
    "claim.cite@1",
    "docs.check@1",
    "hook.session-start@1",
    "hook.post-tool@1",
    "hook.stop@1",
  ]),
};
