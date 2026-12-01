import type { OperationDescriptor } from "@musai/api-core";
import { attestationShow } from "./attestation.js";
import { draftAudit } from "./audit.js";
import { blobImport } from "./blobs.js";
import { checkRun } from "./check.js";
import { claimCite } from "./cite.js";
import { claimStatus } from "./claim.js";
import { claimList } from "./claims.js";
import { configGet, configSet, configUnset } from "./config.js";
import { templateCoverage } from "./coverage.js";
import { docsCheck } from "./docs.js";
import { doctorRun } from "./doctor.js";
import { claimDrop } from "./drop.js";
import { eventsSinceOperation } from "./events.js";
import { hookPostTool, hookPrompt, hookSessionStart, hookStop } from "./hook.js";
import { claimImpact } from "./impact.js";
import { forkKeep } from "./keep.js";
import { keyList, keyRotate } from "./key.js";
import { moduleBuild, moduleTest } from "./module.js";
import { narrowAdopt } from "./narrow.js";
import { privateDeclare } from "./private.js";
import { claimRead } from "./read.js";
import { remoteFetch, remotePush } from "./remote.js";
import { renderMarkdown } from "./render.js";
import { rulingMake } from "./ruling.js";
import { scopeDrop, scopeFork, scopeList, scopeMerge } from "./scope.js";
import { scribeRun } from "./scribe.js";
import { claimScript } from "./script.js";
import { storeRelayout } from "./store.js";
import { templateApply, templateCheck } from "./template.js";
import { timelineCheck } from "./timeline.js";
import { claimTrace } from "./trace.js";
import { view } from "./view.js";
import { claimWhy } from "./why.js";
import { workspaceInit } from "./workspace.js";

export const ALL_OPERATIONS: readonly OperationDescriptor[] = [
  attestationShow,
  blobImport,
  checkRun,
  claimCite,
  claimImpact,
  claimList,
  claimDrop,
  claimRead,
  claimScript,
  claimStatus,
  claimTrace,
  claimWhy,
  configGet,
  configSet,
  configUnset,
  doctorRun,
  draftAudit,
  docsCheck,
  eventsSinceOperation,
  forkKeep,
  hookStop,
  hookPostTool,
  hookPrompt,
  hookSessionStart,
  keyList,
  keyRotate,
  moduleBuild,
  moduleTest,
  narrowAdopt,
  privateDeclare,
  remoteFetch,
  remotePush,
  renderMarkdown,
  view,
  rulingMake,
  scopeDrop,
  scopeFork,
  scopeList,
  scopeMerge,
  storeRelayout,
  templateApply,
  templateCheck,
  timelineCheck,
  scribeRun,
  templateCoverage,
  workspaceInit,
];
