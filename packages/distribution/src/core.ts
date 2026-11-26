import type { ClaimTypeDeclaration, CoreDeclaration } from "@musai/records";
import { shippedModules } from "./artefacts.js";

/** The base type every claim satisfies trivially, identified by subject, predicate and object. */
export const TRIPLE_CLAIM_TYPE = "triple@1";

export const TRIPLE_DECLARATION: ClaimTypeDeclaration = {
  type: TRIPLE_CLAIM_TYPE,
  identityDimensions: ["subject", "predicate", "object"],
};

/** musai's core, whose slots, declarative rule and base type the kernel reads through it alone. */
export const MUSAI_CORE: CoreDeclaration = {
  module: "musai.core",
  slots: {
    packIrreversible: "musai.core/pack-irreversible",
    isolationPolicy: "musai.core/isolation-policy",
    invocationLimits: "musai.core/invocation-limits",
    resolutionAge: "musai.core/resolution-age",
    needConcurrency: "musai.core/need-concurrency",
  },
  declarativeRule: "musai.core/declarative",
  claimTypes: [TRIPLE_DECLARATION],
  shipped: shippedModules,
};

export const DECLARATIVE_RULE = MUSAI_CORE.declarativeRule;
