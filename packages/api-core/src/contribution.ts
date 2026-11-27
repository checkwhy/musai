import {
  type ContributionPoint,
  ENVELOPE_PROTOCOL,
  type EnvelopeError,
  type EnvelopeRequest,
  type EnvelopeResponse,
  pointFor,
  queryFor,
  readQueryDeclarations,
} from "@musai/modules";
import {
  ACTIONS,
  ANY_SCOPE,
  type ContributionEntry,
  isPlainObject,
  type ModuleManifest,
  type NextCall,
  type Reason,
  type RecordId,
} from "@musai/records";
import { may, shownPrincipal } from "@musai/trust";
import { buildAdmissionWorkspace } from "./admission.js";
import { OperationError } from "./errors.js";
import { installedModules } from "./events.js";
import { type AskedRead, type ReadFile, readAskedFiles } from "./files.js";
import { givesPrincipalClass, signatureCheck, writerOf } from "./signature-check.js";
import type { Workspace } from "./workspace.js";

/** Read from the module record, never the bundle: a receiver audits it without running it. */
export interface NamedManifest {
  readonly moduleName: string;
  readonly manifest: ModuleManifest;
}

/** Every installed module's manifest, by module name ascending. */
export async function installedManifests(opened: Workspace): Promise<readonly NamedManifest[]> {
  const installed = await installedModules(opened);
  const manifests: NamedManifest[] = [];
  for (const [moduleName, entry] of installed.byName) {
    const record = opened.read(entry.moduleRecordId);
    if (record.kind === "module") {
      manifests.push({ moduleName, manifest: record.manifest });
    }
  }
  return manifests;
}

/** Answers a contribution through the first available host, or from the fold for a `query`. */
export async function invokeContribution(
  opened: Workspace,
  moduleName: string,
  entry: ContributionEntry,
  input: unknown,
): Promise<EnvelopeResponse> {
  const point = pointFor(entry.kind, opened.index);
  if (point === undefined) {
    throw new OperationError({
      reason: "no-such-record",
      about: [entry.id, entry.kind],
      detail: `the workspace holds no point named ${entry.kind}, the kind contribution ${entry.id} names`,
    });
  }

  // A query opens no bundle, so it is answered before any bundle path is resolved.
  if (point.role === "data") {
    if (entry.kind !== "query") {
      throw new OperationError({
        reason: "no-such-record",
        about: [entry.id, entry.kind],
        detail: `contribution ${entry.id} answers at ${entry.kind}, a point read from the fold rather than called, so there is nothing here to invoke`,
      });
    }
    const declaration = queryFor(entry.id, readQueryDeclarations(opened.index));
    const rows = opened.index.runQuery(declaration, input as Record<string, unknown>);
    const attested = (entry.input as { readonly attested?: Attested }).attested;
    return {
      ok: true,
      output: {
        rows: attested === undefined ? rows : await attestedRows(opened, attested, rows as Record<string, unknown>[]),
      },
      diagnostics: [],
    };
  }

  const invoker = await openInvoker(opened, moduleName, entry, point);
  try {
    return await invoker.invoke(input);
  } finally {
    await invoker.close();
  }
}

/** The columns of a query's row the kernel answers with who stands behind the row's record, and,
 * where named, whether a person accepted it, how many machine writers and named models wrote it. */
interface Attested {
  readonly record: string;
  readonly principal: string;
  readonly shown: string;
  readonly actions: string;
  readonly reviewed?: string;
  readonly writings?: string;
  readonly models?: string;
  readonly disputes?: string;
}

interface Author {
  readonly principal: string | null;
  readonly shown: string | null;
  readonly actions: string | null;
  readonly reviewed: number;
  readonly writings: number;
  readonly models: number;
  readonly disputes: number;
}

const UNATTESTED: Author = {
  principal: null,
  shown: null,
  actions: null,
  reviewed: 0,
  writings: 0,
  models: 0,
  disputes: 0,
};

/** Each row with its record's author as the kernel reads it, never as the row's own bytes say:
 * a module reads no signature, so only the kernel can tell an author from a forgery. */
async function attestedRows(
  opened: Workspace,
  attested: Attested,
  rows: readonly Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
  const authors = new Map<string, Author>();
  const answered: Record<string, unknown>[] = [];
  for (const row of rows) {
    const record = row[attested.record];
    const known = typeof record === "string" ? authors.get(record) : UNATTESTED;
    const author = known ?? (await authorOf(opened, record as RecordId));
    authors.set(String(record), author);
    answered.push({
      ...row,
      [attested.principal]: author.principal,
      [attested.shown]: author.shown,
      [attested.actions]: author.actions,
      ...(attested.reviewed === undefined ? {} : { [attested.reviewed]: author.reviewed }),
      ...(attested.writings === undefined ? {} : { [attested.writings]: author.writings }),
      ...(attested.models === undefined ? {} : { [attested.models]: author.models }),
      ...(attested.disputes === undefined ? {} : { [attested.disputes]: author.disputes }),
    });
  }
  return answered;
}

/** The first counting maker's principal, else asserter's, with what its trust grants, whether a
 * person's attestation counts, and how many distinct machine writers, models and disputers do. */
async function authorOf(opened: Workspace, subject: RecordId): Promise<Author> {
  const all = opened.index.attestationsBySubject(subject);
  const disputers = new Set<string>();
  for (const attestation of all.filter(({ record }) => record.purpose === "disputed")) {
    if ((await signatureCheck(opened, attestation)).good) {
      disputers.add(writerOf(attestation.record));
    }
  }
  const giving = all
    .filter(({ record }) => givesPrincipalClass(record))
    .sort((a, b) =>
      a.record.purpose !== b.record.purpose
        ? a.record.purpose === "made"
          ? -1
          : 1
        : a.record.at < b.record.at
          ? -1
          : a.record.at > b.record.at
            ? 1
            : 0,
    );
  let author: Omit<Author, "reviewed" | "writings" | "models" | "disputes"> | null = null;
  let reviewed = 0;
  const writers = new Set<string>();
  const models = new Set<string>();
  for (const attestation of giving) {
    const check = await signatureCheck(opened, attestation);
    if (!check.good) {
      continue;
    }
    const { principal, principalClass } = attestation.record;
    if (principalClass === "person") {
      reviewed = 1;
    } else {
      writers.add(writerOf(attestation.record));
      const model = "session" in attestation.record ? attestation.record.session?.model : undefined;
      if (model !== undefined) {
        models.add(model);
      }
    }
    if (author === null) {
      const granted = ACTIONS.filter((action) => may(check.trust.matrix, principal, action, ANY_SCOPE));
      author = { principal, shown: shownPrincipal(opened.allowedSigners, principal), actions: JSON.stringify(granted) };
    }
  }
  return author === null
    ? UNATTESTED
    : { ...author, reviewed, writings: writers.size, models: models.size, disputes: disputers.size };
}

interface Invoker {
  invoke(input: unknown): Promise<EnvelopeResponse>;
  close(): Promise<void>;
}

/** One contribution's module loaded once in a host, so the rounds of one call share it. */
async function openInvoker(
  opened: Workspace,
  moduleName: string,
  entry: ContributionEntry,
  point: ContributionPoint,
): Promise<Invoker> {
  const installed = await installedModules(opened);
  const admission = await buildAdmissionWorkspace(opened, installed);

  const host = admission.moduleHost();
  try {
    const loaded = await host.load(admission.modulePath(moduleName), "invoke");
    return {
      async invoke(input) {
        const request: EnvelopeRequest = {
          protocol: ENVELOPE_PROTOCOL,
          contribution: entry.kind,
          id: entry.id,
          version: entry.version,
          input,
        };
        const { response } = await host.invoke(loaded, request, { entry, point }, admission.invocationLimits);
        return response;
      },
      async close() {
        await host.close?.();
      },
    };
  } catch (error) {
    await host.close?.();
    throw error;
  }
}

interface AskedQuery {
  readonly id: string;
  readonly input: Record<string, unknown>;
}

interface Answered extends AskedQuery {
  readonly rows: readonly unknown[];
}

/** Rounds an asking contribution may ask in before it is refused, so one that never ends does. */
const ASKING_ROUNDS = 8;

/** Invokes a reader or an operation with the caller's arguments, running each query of its own
 * module it asks for and reading the files it names, until it answers with no request. */
export async function invokeAsking(
  opened: Workspace,
  moduleName: string,
  entry: ContributionEntry,
  args: Record<string, unknown>,
): Promise<EnvelopeResponse> {
  const own = (await installedManifests(opened)).find((named) => named.moduleName === moduleName);
  const queries = new Map(
    (own?.manifest.contributions ?? []).filter((item) => item.kind === "query").map((item) => [item.id, item]),
  );
  const answers: Answered[] = [];
  const point = pointFor(entry.kind, opened.index);
  if (point === undefined) {
    return invokeContribution(opened, moduleName, entry, { arguments: args, answers });
  }
  const invoker = await openInvoker(opened, moduleName, entry, point);
  try {
    return await askRounds(opened, moduleName, entry, args, invoker, queries, answers);
  } finally {
    await invoker.close();
  }
}

async function askRounds(
  opened: Workspace,
  moduleName: string,
  entry: ContributionEntry,
  args: Record<string, unknown>,
  invoker: Invoker,
  queries: ReadonlyMap<string, ContributionEntry>,
  answers: Answered[],
): Promise<EnvelopeResponse> {
  let files: ReadFile[] | undefined;
  const filled: Filled[] = [];
  for (let round = 0; round < ASKING_ROUNDS; round++) {
    const response = await invoker.invoke({
      arguments: args,
      answers,
      ...(files === undefined ? {} : { files }),
      ...(filled.length === 0 ? {} : { filled }),
    });
    if (!response.ok || !isAsking(response.output)) {
      return response;
    }
    for (const fill of response.output.fills ?? []) {
      filled.push({ ...fill, answers: await fillPoint(opened, entry, fill) });
    }
    for (const query of response.output.queries ?? []) {
      const declared = queries.get(query.id);
      if (declared === undefined) {
        throw new OperationError({
          reason: "no-such-record",
          about: [entry.id, query.id],
          detail: `${entry.id} asked for ${query.id}, which is no query of module ${moduleName}`,
        });
      }
      const answered = await invokeContribution(opened, moduleName, declared, query.input);
      if (!answered.ok) {
        throw new OperationError({
          reason: reasonForEnvelopeRefusal(answered.error),
          about: [query.id],
          detail: `${query.id} refused: ${answered.error.message}`,
        });
      }
      answers.push({ ...query, rows: (answered.output as { readonly rows: readonly unknown[] }).rows });
    }
    if (response.output.reads !== undefined) {
      const held = new Set((files ?? []).map((file) => file.path));
      const read = await readAskedFiles(opened, response.output.reads);
      files = [...(files ?? []), ...read.filter((file) => !held.has(file.path))];
    }
  }
  throw new OperationError({
    reason: "invalid-output",
    about: [entry.id],
    detail: `${entry.id} asked for queries ${ASKING_ROUNDS} times without answering`,
  });
}

interface AskedFill {
  readonly point: string;
  readonly input: Record<string, unknown>;
}

interface Filled extends AskedFill {
  readonly answers: readonly { readonly module: string; readonly id: string; readonly output: unknown }[];
}

/** Every installed contribution at a point, by id: an invoked one answers the input, a data one
 * with its declaration. The asker names no module, so it never imports the modules extending it. */
async function fillPoint(opened: Workspace, asker: ContributionEntry, fill: AskedFill): Promise<Filled["answers"]> {
  const point = pointFor(fill.point, opened.index);
  if (point === undefined) {
    throw new OperationError({
      reason: "no-such-record",
      about: [asker.id, fill.point],
      detail: `${asker.id} asked to fill ${fill.point}, which no installed module declares as a point`,
    });
  }
  const filling = (await installedManifests(opened)).flatMap(({ moduleName, manifest }) =>
    manifest.contributions.filter((each) => each.kind === fill.point).map((each) => ({ moduleName, entry: each })),
  );
  const answers: { module: string; id: string; output: unknown }[] = [];
  for (const { moduleName, entry } of filling.sort((a, b) => (a.entry.id < b.entry.id ? -1 : 1))) {
    if (point.role === "data") {
      answers.push({ module: moduleName, id: entry.id, output: entry.input });
      continue;
    }
    const answered = await invokeContribution(opened, moduleName, entry, fill.input);
    if (!answered.ok) {
      throw new OperationError({
        reason: reasonForEnvelopeRefusal(answered.error),
        about: [asker.id, entry.id],
        detail: `${entry.id}, filling ${fill.point} for ${asker.id}, refused: ${answered.error.message}`,
      });
    }
    answers.push({ module: moduleName, id: entry.id, output: answered.output });
  }
  return answers;
}

function isAsking(output: unknown): output is {
  readonly queries?: readonly AskedQuery[];
  readonly reads?: readonly AskedRead[];
  readonly fills?: readonly AskedFill[];
} {
  return typeof output === "object" && output !== null && (output as { kind?: unknown }).kind === "request";
}

/** Any refusal but the boundary's own two names something the workspace could not answer with. */
export function reasonForEnvelopeRefusal(error: EnvelopeError): Reason {
  if (error.code === "invalid-input" || error.code === "invalid-output") {
    return error.code;
  }
  return OVER_BUDGET.has(error.code) ? "over-budget" : "no-such-record";
}

/** Each a bound the invocation ran past, which a smaller question or a larger bound answers. */
const OVER_BUDGET: ReadonlySet<EnvelopeError["code"]> = new Set(["time-limit", "memory-limit", "evaluation-limit"]);

/** A verb's refusal in its module's own words, carrying the calls its data names under `next`. */
export function verbRefusal(about: string, error: EnvelopeError): OperationError {
  const next = nextCallsOf(error.data);
  return new OperationError({
    reason: reasonForEnvelopeRefusal(error),
    about: [about],
    detail: `${about} refused: ${error.message}`,
    ...(next.length > 0 ? { next } : {}),
  });
}

function nextCallsOf(data: unknown): NextCall[] {
  const named = isPlainObject(data) ? data["next"] : undefined;
  return Array.isArray(named)
    ? named.filter(
        (call): call is NextCall =>
          isPlainObject(call) && typeof call["operation"] === "string" && isPlainObject(call["input"]),
      )
    : [];
}
