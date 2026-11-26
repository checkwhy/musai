export {
  type ClaimTypeDeclarations,
  ClaimTypeRefusedError,
  claimTypeDeclarationFromEntry,
  readClaimTypeDeclarations,
} from "./module/claim-type-registry.js";
export {
  type DimensionDeclarations,
  DimensionRefusedError,
  dimensionFromEntry,
  readDimensionDeclarations,
} from "./module/dimension-registry.js";
export {
  FoldRefusedError,
  foldExtensionsFrom,
  foldTableFromEntry,
  foldTablesFrom,
  readFoldDeclarations,
} from "./module/fold-registry.js";
export {
  type HostContribution,
  type HostFactory,
  inProcessHost,
  invokerFromModuleHost,
  invokeThroughHost,
  type ModuleHost,
} from "./module/hosts.js";
export {
  EMPTY_INSTALLED_MODULES,
  type InstalledModuleEntry,
  type InstalledModules,
  type InstallModuleResult,
  installModule,
} from "./module/install.js";
export { PointRefusedError, type PointRegistry, pointFor, readPointDeclarations } from "./module/point-registry.js";
export {
  QueryRefusedError,
  queryDeclarationFromEntry,
  queryFor,
  readQueryDeclarations,
} from "./module/query-registry.js";
export { partitionRequirementRows, readRequirementDeclarations } from "./module/requirements.js";
export { readSlotDeclarations } from "./module/slot-registry.js";
export {
  type ClaimTemplate,
  type ClaimTemplateDeclarations,
  ClaimTemplateRefusedError,
  claimForItem,
  claimTemplateFor,
  claimTemplateFromRow,
  ITEM_CONDITION,
  type ItemClaim,
  inputsForItem,
  readClaimTemplates,
  TEMPLATE_CONDITION,
  type TemplateClaim,
  type TemplateSelector,
  VANISHED_CONDITION,
} from "./module/template-registry.js";
export type {
  Rule,
  RuleErrorOutput,
  RuleEvidence,
  RuleInput,
  RuleInvocation,
  RuleOutput,
  RuleRecord,
  RuleRefusal,
  RuleRequestOutput,
  RuleVerdictOutput,
} from "./rule/contract.js";
export {
  type AttestIntent,
  type ContributionPoint,
  DESCRIBE_OUTPUT_SCHEMA,
  type Diagnostic,
  decodeResponse,
  ENVELOPE_PROTOCOL,
  type EnvelopeError,
  type EnvelopeRequest,
  type EnvelopeResponse,
  type EnvelopeValidation,
  ERROR_CODES,
  type ErrorCode,
  type EventPayload,
  encodeRequest,
  type InvokedContribution,
  isErrorCode,
  isPointRole,
  KERNEL_POINT_TABLE,
  kernelPoint,
  type Need,
  needId,
  type OperationPlan,
  type PlannedRecord,
  type PointRole,
  validateEnvelopeInput,
  validateEnvelopeOutput,
} from "./rule/envelope.js";
export {
  DEFAULT_MEMORY_LIMIT_MB,
  DEFAULT_TIME_LIMIT_MS,
  type HostInvocation,
  type InProcessHandle,
  InProcessHost,
  type InvocationLimits,
  type InvokeRuleResult,
  type Invoker,
  invocationLimitsFromSlots,
  RuleImportError,
  readLogForRequest,
} from "./rule/host.js";
export { type ReadLog, recordRead } from "./rule/read-log.js";
