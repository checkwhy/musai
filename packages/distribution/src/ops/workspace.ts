import { resolve } from "node:path";
import {
  attestOwn,
  holdsWorkspace,
  initStoreOf,
  isShipped,
  namesNoOtherSigner,
  type OperationContext,
  type OperationDescriptor,
  OperationError,
  openWorkspace,
  ownSigner,
  signerFor,
  storageOf,
  WORKSPACE_INIT_OPERATION,
  workspaceSignerTrust,
  writerFor,
} from "@musai/api-core";
import { IndexDb } from "@musai/fold";
import {
  ANY_SCOPE,
  isRelayedChannel,
  type ModuleRecord,
  type PrincipalClass,
  type RecordId,
  versionString,
} from "@musai/records";
import { keyWriter, machineId, type WorkspaceStore } from "@musai/store";
import {
  agentHeld,
  isFile,
  keyPrincipalOf,
  may,
  operatorTrustFiles,
  parseAllowedSigners,
  principalsOf,
  publicKeyBeside,
  requireSshKeygen,
  writeSignerConfig,
} from "@musai/trust";
import { installClaudeHooks } from "../claude-hooks.js";
import { everyDistributionArtefact, installDistributionModule } from "../distribution.js";

export interface WorkspaceInitInput {
  /** The workspace every verb finds when absent: the operator's, in the home directory, unless
   * `--workspace`, `MUSAI_WORKSPACE` or a workspace above the caller names another. */
  readonly workspace?: string;
  /** A private key whose `.pub` sits beside it, as `ssh-keygen` writes a pair. */
  readonly key?: string;
  /** Installs the Claude Code harness module too, whose parser the Stop hook reads a turn by. */
  readonly harness?: boolean;
  /** Adds musai's Claude Code hooks to the local settings of the folder the call stands in, and
   * installs the harness module they read a turn by. */
  readonly hooks?: boolean;
  /** With hooks, writes them to the person's own Claude Code settings, for every project. */
  readonly user?: boolean;
  /** Modules this build ships to install as well, by name. */
  readonly modules?: readonly string[];
}

export interface Registration {
  /** The key as every record and the roles file name it. */
  readonly principal: string;
  /** The alias allowed-signers lists beside the key, for display; `null` where none was given. */
  readonly name: string | null;
  readonly key: string;
  /** Who the channel the call came through says registered it: a model's or a process's is an
   * agent's, and the trust files record it so. */
  readonly by: PrincipalClass;
  /** Whether only an `ssh-agent` holds the key, its private half no file an agent here reads. */
  readonly agentHeld: boolean;
}

export interface WorkspaceInitOutput {
  readonly gitDir: string;
  /** Whether this call made it; else it stood already, and gained what it lacked. */
  readonly created: boolean;
  readonly registered: Registration | null;
  /** The workspace's own key, which an agent here signs with, and whether the trust lists it. */
  readonly own: { readonly principal: string; readonly listed: boolean };
  /** The directory the call named, set up in place of which was the workspace already in force. */
  readonly inForce?: { readonly asked: string; readonly by: string };
  /** The settings file the hooks are in, and the events this call added there. */
  readonly hooks?: { readonly file: string; readonly added: readonly string[] };
  /** The shipped modules this call installed: each one lacked here, or held as another build. */
  readonly installed: readonly string[];
}

function renderInitText(output: WorkspaceInitOutput): string {
  const made = output.created ? "made the workspace" : "the workspace already stands at";
  const inForce =
    output.inForce === undefined
      ? []
      : [
          `${output.inForce.by} names this workspace for every call, so init set it up rather than make a second one at ${output.inForce.asked} that no call would read; to keep claims there, run without ${output.inForce.by}`,
        ];
  const own = output.own.listed
    ? `the workspace's own key ${output.own.principal} is an owner: an agent on this machine signs with it, and each record it signs says an agent did it`
    : `the trust branch lists other signers and not the workspace's own key ${output.own.principal}, so nothing an agent here attests counts until an owner adds it to allowed-signers and roles on main`;
  const registration =
    output.registered === null
      ? [
          "`init --key <private key>` registers a person's own key beside it, so what they sign is recorded as theirs",
          HELD_KEY_MEANING,
        ]
      : registeredLines(output.registered);
  const hooks =
    output.hooks === undefined
      ? []
      : [
          output.hooks.added.length === 0
            ? `Claude Code here already runs musai's hooks; ${output.hooks.file} is unchanged`
            : `added musai's ${output.hooks.added.join(" and ")} hooks to ${output.hooks.file}, which Claude Code reads at a session's start: a check a session runs by hand is pointed at its claim, and kept as its testimony at the turn's end`,
        ];
  const installed = output.installed.length === 0 ? [] : [`installed this build's ${output.installed.join(", ")}`];
  return [`${made} ${output.gitDir}`, ...inForce, own, ...registration, ...hooks, ...installed].join("\n");
}

/** Said wherever a person's key is registered, since what a label rests on is the key's custody. */
const HELD_KEY_MEANING =
  "a key file on this machine is one an agent here can sign with too, so a record called a person's is a label; a key the agent cannot read (held by ssh-agent asking for confirmation, or a hardware key) is what makes it mean the person";

function registeredLines(registered: Registration): string[] {
  const named = registered.name === null ? registered.principal : `${registered.name} (${registered.principal})`;
  const custody = registered.agentHeld
    ? `held by the ssh-agent at SSH_AUTH_SOCK, its private half no file here: what it signs, the agent signed`
    : `a file on this machine, which an agent here can read and sign with as well`;
  const by =
    registered.by === "agent"
      ? [
          `registered through a model or a process, so the trust files record the registration as an agent's; a person's own \`init --key\` adds theirs beside it`,
        ]
      : [];
  return [
    `registered ${named} as owner, signing with ${registered.key}, ${custody}`,
    ...by,
    ...(registered.agentHeld ? [] : [HELD_KEY_MEANING]),
    NARROWING,
  ];
}

/** Said with the advice to narrow, since a removed role leaves standing what its key signed. */
const NARROWING =
  "to narrow what an agent here may do, change the workspace key's line in roles on main, to delegate for one that only rules; removing a role retracts nothing the key already signed, which still counts under the trust commit it names, and listing the key in revoked-keys on main is what retracts it";

function refuseRegistration(detail: string, about: string): OperationError {
  return new OperationError({ reason: "invalid-input", about: [about], detail });
}

/** The operator's key as the trust files will hold it. */
interface OperatorKey {
  readonly principal: string;
  readonly name: string | null;
  readonly keyPath: string;
  readonly publicKey: string;
}

/** OpenSSH splits an allowed-signers principal list on commas and the roles file on whitespace;
 * a key's and a pseudonym's forms are a principal's own, never an alias. */
const PRINCIPAL_NAME = /^(?!key:|pseudonym:)[^\s,"]+$/;

/** Read and checked before anything is created, so a refusal leaves no workspace behind. */
async function operatorKey(key: string, context: OperationContext): Promise<OperatorKey> {
  const name = context.principalName ?? null;
  if (name !== null && !PRINCIPAL_NAME.test(name)) {
    throw refuseRegistration(
      `refusing to register ${key} for ${JSON.stringify(name)}: a name the trust files list holds no whitespace, comma or quote and is spelled as no key or pseudonym; set MUSAI_PRINCIPAL to one that is not`,
      name,
    );
  }
  const keyPath = await pairPath(resolve(key));
  const publicKey = await publicKeyBeside(keyPath);
  if (publicKey === null) {
    throw refuseRegistration(
      `refusing to register ${keyPath}: no key ssh-keygen signs with is there, a private key with its public half at ${keyPath}.pub, or that public half alone with the ssh-agent at SSH_AUTH_SOCK holding its key`,
      keyPath,
    );
  }
  return { principal: keyPrincipalOf(publicKey), name, keyPath, publicKey };
}

/** A key named by its public half, as one only an agent holds is, names the pair it is half of. */
async function pairPath(named: string): Promise<string> {
  return named.endsWith(".pub") && !(await isFile(`${named}.pub`)) ? named.slice(0, -".pub".length) : named;
}

/** The lines the trust files hold for an operator a model or a process registered. */
function agentRegistered(files: { readonly "allowed-signers": string; readonly roles: string }) {
  const note = "# registered through a model or a process: an agent's registration\n";
  return { "allowed-signers": `${note}${files["allowed-signers"]}`, roles: `${note}${files.roles}` };
}

/** Adds the operator's key as owner beside what the trust lists: a person's whatever stands, so an
 * agent's earlier registration never locks the person out, an agent's only over the workspace's. */
async function registerOperator(
  storage: WorkspaceStore,
  operator: OperatorKey,
  context: OperationContext,
): Promise<Registration> {
  const { principal, name, keyPath, publicKey } = operator;
  const by = context.via !== undefined && isRelayedChannel(context.via) ? "agent" : "person";
  const trust = await storage.trust();
  const own = await workspaceSignerTrust(storage.localDir);
  const listed = parseAllowedSigners(trust.allowedSigners).some((signer) => principalsOf(signer).includes(principal));
  if (by === "agent" && !listed && !namesNoOtherSigner(trust, own)) {
    throw refuseRegistration(
      `refusing to register ${principal} through a model or a process: this workspace's trust branch already names its signers or roles; a person registers their own key with \`init --key\`, or an owner edits allowed-signers and roles on main`,
      principal,
    );
  }
  if (!listed) {
    const operatorFiles = operatorTrustFiles(principal, name, publicKey);
    const files = by === "agent" ? agentRegistered(operatorFiles) : operatorFiles;
    await storage.writeTrust(
      {
        "allowed-signers": `${trust.allowedSigners.trim().length === 0 ? "" : trust.allowedSigners}${files["allowed-signers"]}`,
        roles: `${trust.roles.trim().length === 0 ? "" : trust.roles}${files.roles}`,
      },
      context.now,
    );
  }
  await writeSignerConfig(storage.localDir, { keyPath });
  return { principal, name, key: keyPath, by, agentHeld: await agentHeld(keyPath) };
}

/** A shipped install over a build an installer vouched for is vouched for too, so a later build's
 * workspace runs the last install rather than falling back past it to the vouched one. */
async function vouchFor(ids: readonly RecordId[], context: OperationContext, key: string | undefined): Promise<void> {
  using opened = await openWorkspace(context);
  const { principal } = await signerFor(opened, context, key);
  if (!may(opened.matrix, principal, "install", ANY_SCOPE)) {
    return;
  }
  for (const id of ids) {
    await attestOwn(opened, context, id, "made", key);
  }
}

/** `workspace.init@1`: creates a workspace, or reports the existing one, which gains `local/` and
 * its collection settings; either gets this build's core module and every shipped one it holds. */
export const workspaceInit: OperationDescriptor<WorkspaceInitInput, WorkspaceInitOutput> = {
  id: WORKSPACE_INIT_OPERATION,
  version: versionString("1"),
  input: {
    type: "object",
    additionalProperties: false,
    properties: {
      workspace: {
        type: "string",
        description: "the directory to keep the workspace in, as .musai/ there; absent, the one every other call uses",
      },
      key: {
        type: "string",
        minLength: 1,
        description:
          "the path of the person's private SSH signing key, whose .pub sits beside it, or of that .pub alone where ssh-agent holds the key; registered through a model, it is recorded as an agent's registration",
      },
      harness: {
        type: "boolean",
        description: "also install the reader of Claude Code session transcripts that musai's Stop hook uses",
      },
      hooks: {
        type: "boolean",
        description:
          "also add musai's Claude Code hooks to settings.local.json in the .claude directory of the folder you stand in, which point a check run by hand at its claim and keep it as the session's testimony, and install the transcript reader they use",
      },
      user: {
        type: "boolean",
        description:
          "with hooks, add them to your own Claude Code settings (settings.json in ~/.claude) so a session in any project runs them",
      },
      modules: {
        type: "array",
        items: { type: "string", minLength: 1 },
        description:
          "also install these modules this build ships, by name (musai.world, musai.story); every shipped module the workspace holds is brought to this build's on each init, named or not",
      },
    },
  },
  output: {
    type: "object",
    additionalProperties: false,
    required: ["gitDir", "created", "registered", "own", "installed"],
    properties: {
      gitDir: { type: "string" },
      created: { type: "boolean" },
      own: {
        type: "object",
        additionalProperties: false,
        required: ["principal", "listed"],
        properties: { principal: { type: "string" }, listed: { type: "boolean" } },
      },
      inForce: {
        type: "object",
        additionalProperties: false,
        required: ["asked", "by"],
        properties: { asked: { type: "string" }, by: { type: "string" } },
      },
      hooks: {
        type: "object",
        additionalProperties: false,
        required: ["file", "added"],
        properties: { file: { type: "string" }, added: { type: "array", items: { type: "string" } } },
      },
      installed: { type: "array", items: { type: "string" } },
      registered: {
        oneOf: [
          { type: "null" },
          {
            type: "object",
            additionalProperties: false,
            required: ["principal", "name", "key", "by", "agentHeld"],
            properties: {
              principal: { type: "string" },
              name: { type: ["string", "null"] },
              key: { type: "string" },
              by: { enum: ["person", "agent"] },
              agentHeld: { type: "boolean" },
            },
          },
        ],
      },
    },
  },
  effect: "write",
  authority: null,
  plans: false,
  reasons: ["head-moved", "no-such-record", "invalid-input"],
  documentation:
    "Sets up the workspace that keeps every claim you check, apart per folder. You never need it before check_run, which makes one on first use, and a plain folder needs neither git nor this. Call it to register the person's own signing key (key), so what they sign is recorded as theirs rather than an agent's, or to keep claims in another directory (workspace); where MUSAI_WORKSPACE or --workspace already names one, that one is set up instead and the answer says so. Returns where the workspace is, whether it was made now, and the key it registered, if any.",
  paths: ["workspace", "key"],
  makesWorkspace: true,
  cli: {
    verb: "init",
    positional: ["workspace"],
    flags: ["key", "harness", "hooks", "user", "modules"],
    describe:
      "create the workspace every verb here finds, your home directory's unless one is named or nearer (init . gives a repository its own), registering the operator's signing key when one is named, and with --harness the Claude Code harness",
  },
  renderText: renderInitText,
  exitCode: () => 0,
  async handler(input, context) {
    // Read first: an unbuilt distribution must be refused before a workspace exists to be reported.
    const artefacts = await everyDistributionArtefact();
    const shipped = Object.values(artefacts);
    const wanted = new Set(input.modules ?? []);
    const unknown = [...wanted].filter((name) => !shipped.some((each) => each.name === name));
    if (unknown.length > 0) {
      throw new OperationError({
        reason: "invalid-input",
        about: unknown,
        detail: `this build ships no module named ${unknown.join(", ")}; it ships ${shipped.map((each) => each.name).join(", ")}`,
      });
    }
    wanted.add(artefacts.core.name);
    if (input.harness === true || input.hooks === true) {
      wanted.add(artefacts.harness.name);
    }
    const operator = input.key === undefined ? null : await operatorKey(input.key, context);
    const asked = input.workspace === undefined ? undefined : resolve(context.checkout ?? "", input.workspace);
    const inForce =
      asked !== undefined && context.workspaceNamedBy !== undefined && asked !== resolve(context.workspace)
        ? { asked, by: context.workspaceNamedBy }
        : undefined;
    const workspace = inForce === undefined ? (asked ?? context.workspace) : context.workspace;
    if (!(await holdsWorkspace(workspace))) {
      await requireSshKeygen();
    }
    const result = await initStoreOf(context).init(workspace, { now: context.now });
    const storage = storageOf({ ...context, workspace });
    // Before any record that could need authority, so no workspace stands with an empty trust.
    const own = await ownSigner(storage, context.now);
    const writer =
      operator === null
        ? await writerFor(storage.localDir)
        : keyWriter(operator.principal, await machineId(storage.localDir));
    // Every scope no writer holds yet is this machine's writer's, named once.
    await storage.claimScopes(writer);

    const store = storage.scope({ scope: context.scope, now: context.now, writer: async () => writer });
    const index = new IndexDb(":memory:");
    const installed: string[] = [];
    const vouching: RecordId[] = [];
    try {
      await index.fold(store);
      // A shipped module held here resolves to this build's: an upgrade's first init installs it.
      for (const each of shipped) {
        await index.fold(store);
        const holds = index.recordsOfKind("module").some(({ record }) => (record as ModuleRecord).name === each.name);
        if (!wanted.has(each.name) && !holds) {
          continue;
        }
        const held = index.installedModuleRecords().find((installed) => installed.name === each.name);
        if (held === undefined || !isShipped(index.recordById(held.id)!.record as ModuleRecord, [each])) {
          const vouched = index
            .recordsOfKind("module")
            .some(
              ({ id, record }) =>
                (record as ModuleRecord).name === each.name &&
                index.attestationsBySubject(id).some(({ record }) => record.purpose === "made"),
            );
          const { moduleRecordId } = await installDistributionModule(each, store, storage.blobs(context.now), index);
          installed.push(each.name);
          if (vouched) {
            vouching.push(moduleRecordId);
          }
        }
      }
    } finally {
      index.close();
    }

    const registered = operator === null ? null : await registerOperator(storage, operator, context);
    if (vouching.length > 0) {
      await vouchFor(vouching, { ...context, workspace }, input.key);
    }
    if (input.user === true && input.hooks !== true) {
      throw new OperationError({
        reason: "invalid-input",
        about: ["user"],
        detail: "--user says where the hooks go, so it is given with --hooks",
      });
    }
    const hooks =
      input.hooks === true ? await installClaudeHooks(context.checkout ?? workspace, input.user === true) : undefined;
    return {
      gitDir: result.gitDir,
      created: result.created,
      registered,
      own,
      ...(inForce === undefined ? {} : { inForce }),
      ...(hooks === undefined ? {} : { hooks }),
      installed,
    };
  },
};
