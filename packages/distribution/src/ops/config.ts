import {
  actingPrincipal,
  FLOOR_CONFIG_KEY,
  floorFrom,
  type OperationContext,
  type OperationDescriptor,
  OperationError,
  PRIVATE_PATHS_CONFIG_KEY,
  policyTextAt,
  privatePathsFromConfig,
  refusedThroughRelay,
  storageOf,
  TRACE_CONFIG_KEY,
  traceFromConfig,
} from "@musai/api-core";
import { BLOB_THRESHOLD_CONFIG_KEY, isRelayedChannel, TrustFileError, versionString } from "@musai/records";
import {
  DECLARED_NAMES_CONFIG_KEY,
  layerDeclarationsFromConfig,
  TOOLS_CONFIG_KEY,
  workspaceToolsFromConfig,
} from "@musai/run";
import {
  editedConfig,
  type MainFileContent,
  projectLayerSlots,
  SLOTS_CONFIG_KEY,
  type TrustBranch,
  type WorkspaceConfig,
  type WorkspaceStore,
} from "@musai/store";
import {
  assertMayConfigure,
  editedPolicy,
  isPolicyKey,
  POLICY_FILE,
  POLICY_KEY_PREFIX,
  POLICY_KEYS,
  type PolicyKey,
  parseAllowedSigners,
  parsePolicy,
  parseRoles,
  policyKeyNamed,
  policyValue,
  roleMatrix,
} from "@musai/trust";
import { GATES_CONFIG_KEY, gatesFromConfig } from "../gates.js";
import { READER_CONFIG_KEY, readerFromConfig } from "../reader.js";
import { SENTENCES_CONFIG_KEY, sentencesFromConfig } from "../sentences.js";

export interface ConfigGetInput {
  readonly key: string;
}

export interface ConfigSetInput extends ConfigGetInput {
  readonly value: string;
}

/** `value` is `null` where the key is not set, which no key accepts as a value. */
export interface ConfigValue {
  readonly key: string;
  readonly value: unknown;
}

type KeyReader = (config: WorkspaceConfig) => unknown;

/** Each key the kernel reads, with the reader that refuses a value it cannot use. */
const KEY_READERS: ReadonlyMap<string, KeyReader> = new Map<string, KeyReader>([
  [
    BLOB_THRESHOLD_CONFIG_KEY,
    (config) => {
      const threshold = config.values[BLOB_THRESHOLD_CONFIG_KEY];
      if (typeof threshold !== "number" || !Number.isSafeInteger(threshold) || threshold < 0) {
        throw new RangeError(`${BLOB_THRESHOLD_CONFIG_KEY} must be a whole number of bytes, zero or more`);
      }
    },
  ],
  [DECLARED_NAMES_CONFIG_KEY, layerDeclarationsFromConfig],
  [FLOOR_CONFIG_KEY, floorFrom],
  [GATES_CONFIG_KEY, gatesFromConfig],
  [PRIVATE_PATHS_CONFIG_KEY, privatePathsFromConfig],
  [READER_CONFIG_KEY, readerFromConfig],
  [SENTENCES_CONFIG_KEY, sentencesFromConfig],
  [SLOTS_CONFIG_KEY, projectLayerSlots],
  [TOOLS_CONFIG_KEY, workspaceToolsFromConfig],
  [TRACE_CONFIG_KEY, traceFromConfig],
]);

const CONFIG_VALUE_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["key", "value"],
  properties: { key: { type: "string" }, value: {} },
} as const;

function renderConfigValue(output: ConfigValue): string {
  if (output.value === null) {
    return `${output.key} is not set`;
  }
  return typeof output.value === "string" ? output.value : JSON.stringify(output.value);
}

const KNOWN_KEYS = [...KEY_READERS.keys(), ...POLICY_KEYS.map((key) => `${POLICY_KEY_PREFIX}${key}`)];

function unknownKey(key: string): OperationError {
  return new OperationError({
    reason: "invalid-input",
    about: [key],
    detail: `${key} is no configuration key; the known keys are ${KNOWN_KEYS.join(", ")}`,
  });
}

function knownKey(key: string): KeyReader {
  const read = KEY_READERS.get(key);
  if (read === undefined) {
    throw unknownKey(key);
  }
  return read;
}

/** The policy key a configuration key names, `null` for a key of `config.json`. */
function policyKeyOf(key: string): PolicyKey | null {
  const named = policyKeyNamed(key);
  if (named === null) {
    return null;
  }
  if (!isPolicyKey(named)) {
    throw unknownKey(key);
  }
  return named;
}

/** What `policy.json` itself sets for `key`, `null` where it leaves the key to its default. */
async function setPolicyValue(storage: WorkspaceStore, key: PolicyKey): Promise<unknown> {
  const commit = await storage.trustTip();
  const text = await policyTextAt(storage, commit);
  parsePolicy(text, commit);
  return text === null ? null : ((JSON.parse(text) as Record<string, unknown>)[key] ?? null);
}

/** `policy.json`'s new text as a function of the tip's, so a write keeps the other keys. */
function editedPolicyFile(key: PolicyKey, value: unknown): (current: string | null) => string {
  return (current) => editedPolicy(current, key, value);
}

/** JSON where the text is JSON, else the text itself, so `person` and `["sh"]` are spelled bare. */
function parsedValue(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** `config.get@1`: a key of the trust branch's configuration, `null` where it is not set. */
export const configGet: OperationDescriptor<ConfigGetInput, ConfigValue> = {
  id: "config.get",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["key"],
    properties: { key: { type: "string" } },
  },
  output: CONFIG_VALUE_OUTPUT_SCHEMA,
  effect: "read",
  authority: null,
  plans: true,
  reasons: ["invalid-input", "workspace-incomplete"],
  documentation: "Reads one key of the configuration on the trust branch, null where it is not set.",
  cli: {
    verb: "get",
    group: "config",
    positional: ["key"],
    flags: [],
    describe: "print a key of the trust branch's configuration",
  },
  renderText: renderConfigValue,
  exitCode: () => 0,
  async handler(input, context) {
    const policyKey = policyKeyOf(input.key);
    if (policyKey !== null) {
      return { key: input.key, value: await setPolicyValue(storageOf(context), policyKey) };
    }
    knownKey(input.key);
    const config = await storageOf(context).config();
    return { key: input.key, value: config.values[input.key] ?? null };
  },
};

function assertFromTerminal(operation: string, action: string, context: OperationContext): void {
  if (context.via === undefined || isRelayedChannel(context.via)) {
    throw refusedThroughRelay(
      operation,
      action,
      "the trust branch's configuration is the floor, so changing it asks a person; run it from a terminal",
      context.via ?? "no channel",
    );
  }
}

/** The private paths change only through `private.declare`, which takes one off on a person's
 * elicited answer alone; a terminal is one a model can open. */
function refusePrivatePaths(key: string): void {
  if (key === PRIVATE_PATHS_CONFIG_KEY) {
    throw new OperationError({
      reason: "not-authorised",
      about: [key],
      detail: `refusing to edit ${key} as configuration: musai private <path> adds one, and only the person takes one off, confirming it on the prompt an MCP client shows them when private_declare is called with remove`,
    });
  }
}

async function trustHeldToConfigure(key: string, context: OperationContext): Promise<TrustBranch> {
  const storage = storageOf(context);
  const trust = await storage.trust();
  const allowedSigners = parseAllowedSigners(trust.allowedSigners);
  const matrix = roleMatrix(allowedSigners, parseRoles(trust.roles), trust.commit);
  const principal = await actingPrincipal(
    { localDir: storage.localDir, allowedSigners, now: context.now },
    context.principalName,
    undefined,
  );
  assertMayConfigure(matrix, principal, key);
  return trust;
}

/** `config.set@1`: a key of the trust branch's configuration, as its reader accepts it. */
export const configSet: OperationDescriptor<ConfigSetInput, ConfigValue> = {
  id: "config.set",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["key", "value"],
    properties: {
      key: { type: "string" },
      value: { type: "string", description: "JSON, or bare text where the value is a string" },
    },
  },
  output: CONFIG_VALUE_OUTPUT_SCHEMA,
  effect: "write",
  authority: null,
  plans: true,
  reasons: ["invalid-input", "not-authorised", "workspace-incomplete", "head-moved"],
  documentation:
    "Sets one key of the configuration on the trust branch as a new commit, which asks a person holding configure-floor, at a terminal.",
  cli: {
    verb: "set",
    group: "config",
    positional: ["key", "value"],
    flags: [],
    describe: "set a key of the trust branch's configuration",
  },
  renderText: renderConfigValue,
  exitCode: () => 0,
  async handler(input, context) {
    assertFromTerminal("config.set@1", "set a configuration value", context);
    refusePrivatePaths(input.key);
    const policyKey = policyKeyOf(input.key);
    const value = parsedValue(input.value);
    try {
      if (policyKey === null) {
        knownKey(input.key)({ commit: "the value given", values: { [input.key]: value } });
      } else {
        policyValue(policyKey, value);
      }
    } catch (error) {
      if (error instanceof OperationError) {
        throw error;
      }
      throw new OperationError({
        reason: "invalid-input",
        about: [input.key],
        detail:
          error instanceof TrustFileError ? error.problem : error instanceof Error ? error.message : String(error),
      });
    }
    await trustHeldToConfigure(input.key, context);
    if (context.mode !== "plan") {
      const files: Record<string, MainFileContent> =
        policyKey === null
          ? { "config.json": editedConfig((values) => ({ ...values, [input.key]: value })) }
          : { [POLICY_FILE]: editedPolicyFile(policyKey, value) };
      await storageOf(context).writeTrust(files, context.now);
    }
    return { key: input.key, value };
  },
};

/** `config.unset@1`: removes a key of the trust branch configuration; absent is a no-op. */
export const configUnset: OperationDescriptor<ConfigGetInput, ConfigValue> = {
  id: "config.unset",
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    required: ["key"],
    properties: { key: { type: "string" } },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["key", "value"],
    properties: { key: { type: "string" }, value: { type: "null" } },
  },
  effect: "write",
  authority: null,
  plans: true,
  reasons: ["invalid-input", "not-authorised", "workspace-incomplete", "head-moved"],
  documentation:
    "Removes one key of the configuration on the trust branch as a new commit, which asks a person holding configure-floor, at a terminal.",
  cli: {
    verb: "unset",
    group: "config",
    positional: ["key"],
    flags: [],
    describe: "remove a key of the trust branch's configuration",
  },
  renderText: renderConfigValue,
  exitCode: () => 0,
  async handler(input, context) {
    assertFromTerminal("config.unset@1", "remove a configuration value", context);
    refusePrivatePaths(input.key);
    const storage = storageOf(context);
    const policyKey = policyKeyOf(input.key);
    if (policyKey === null) {
      knownKey(input.key);
    }
    const trust = await trustHeldToConfigure(input.key, context);
    if (policyKey !== null) {
      const text = await policyTextAt(storage, trust.commit);
      if (context.mode !== "plan" && text !== null && policyKey in (JSON.parse(text) as object)) {
        await storage.writeTrust({ [POLICY_FILE]: editedPolicyFile(policyKey, undefined) }, context.now);
      }
      return { key: input.key, value: null };
    }
    if (context.mode !== "plan" && input.key in trust.config.values) {
      const edit = editedConfig(({ [input.key]: _removed, ...rest }) => rest);
      await storage.writeTrust({ "config.json": edit }, context.now);
    }
    return { key: input.key, value: null };
  },
};
