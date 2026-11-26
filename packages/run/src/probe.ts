import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  CURRENT_SCHEMA_VERSIONS,
  canonicalBytes,
  hexOfRecordId,
  namedSubject,
  parseSubject,
  type ReadingRecord,
  type ResourceDescriptor,
  rawId,
  readCovers,
  recordId,
  type Subject,
  TREE_SUBJECT,
  validateRecord,
} from "@musai/records";
import { RunRefusedError } from "./hygiene.js";

/** A recipe names an input by its subject alone; the reading's id belongs to the observation. */
const PROBE_SUBSTRATE_URI = "musai:probe";

const SUBJECT_ANNOTATION = "subject";
const CHECKOUT_ANNOTATION = "checkout";
const VALUE_ANNOTATION = "value";

const PROBE_TIMEOUT_MS = 30_000;

/** What a template asks the kernel to read; the kernel performs it, the parser reads it. */
type ProbeRequest =
  | { readonly kind: "image"; readonly reference: ImageReference }
  | { readonly kind: "tree"; readonly path: string }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "ref"; readonly name: string }
  | { readonly kind: "http"; readonly url: string; readonly accept?: string };

/** An HTTP answer, or a file read for a `file:` locator, which needs no network. */
interface ProbeResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

/** An image by registry, repository and tag, each as the probe's arguments spell it. */
export interface ImageReference {
  readonly registry: string;
  readonly name: string;
  readonly tag: string;
}

/** What a container engine holds under a tag: the image's id and the manifest digests it was
 * pulled by, each spelled `<repository>@sha256:<hex>`. */
export interface LocalImage {
  readonly id: string;
  readonly repoDigests: readonly string[];
}

/** The tree read answers the git tree's hex, a file read its bytes; `null` where nothing stands.
 * An image answers from the engine where it holds the tag, else from its registry. */
export type ProbeAnswer =
  | { readonly kind: "image"; readonly local: LocalImage; readonly reference: ImageReference }
  | { readonly kind: "tree"; readonly tree: string | null }
  | { readonly kind: "file"; readonly bytes: Uint8Array | null }
  | { readonly kind: "ref"; readonly object: string | null }
  | { readonly kind: "http"; readonly response: ProbeResponse };

interface ProbeTemplate {
  readonly parser: string;
  /** Hosts beyond those its arguments name that it may reach, such as a registry's token realm. */
  readonly network: readonly string[];
  /** How long a reading it makes backs a run from its start; absent, until its value moves. */
  readonly lifetimeMs?: number;
  readonly request: (args: Readonly<Record<string, string>>) => ProbeRequest;
  readonly parse: (answer: ProbeAnswer) => unknown;
  /** The conditional headers that ask the server to answer 304 where the held value still holds. */
  readonly validators?: (held: HeldValue) => Readonly<Record<string, string>>;
}

/** What a reading held and when the run citing it started, which a read again asks after. */
export interface HeldValue {
  readonly value: unknown;
  readonly readAt?: string;
}

const IMAGE_MEDIA_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

const DEFAULT_REGISTRY = "registry-1.docker.io";

/** A registry on this machine speaks plain HTTP, as an engine treats one by default. */
function loopback(registry: string): boolean {
  const host = registry.replace(/:\d+$/, "");
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}
const DEFAULT_PYPI_INDEX = "https://pypi.org";

function refusedAnswer(what: string, answer: ProbeAnswer): never {
  throw new RunRefusedError(`refusing to read ${what}: the probe answered ${answer.kind}, not what its parser reads`);
}

/** `null` for a 404, the subject read as absent; any status but 200 is no reading at all. */
function okBody(what: string, answer: ProbeAnswer): ProbeResponse | null {
  if (answer.kind !== "http") {
    refusedAnswer(what, answer);
  }
  if (answer.response.status === 404) {
    return null;
  }
  if (answer.response.status !== 200) {
    throw new RunRefusedError(`refusing to read ${what}: it answered HTTP ${answer.response.status}`);
  }
  return answer.response;
}

function jsonOf(what: string, body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw new RunRefusedError(`refusing to read ${what}: its body is not JSON`);
  }
}

/** Pure: the object id at the path, a subtree or a file, or `null` where it holds nothing. */
function parseGitTree(answer: ProbeAnswer): string | null {
  return answer.kind === "tree" ? answer.tree : refusedAnswer("a subtree", answer);
}

/** Pure: the object a ref names, or `null` where the repository holds no such ref. */
function parseRefObject(answer: ProbeAnswer): string | null {
  return answer.kind === "ref" ? answer.object : refusedAnswer("a ref", answer);
}

/** Pure: the file's digest, or `null` where no file stands. */
export function parseFileDigest(answer: ProbeAnswer): string | null {
  if (answer.kind !== "file") {
    refusedAnswer("a lockfile", answer);
  }
  return answer.bytes === null ? null : rawId(answer.bytes);
}

/** An image's identity: the manifest digest it is pulled by, portable to any machine, or where it
 * was pulled by none, as for one built or imported here, the engine's id for it. */
export type ImageIdentity = { readonly digest: string } | { readonly id: string };

/** One repository in one spelling, so `ministore@sha256:…` names `ministore:6.5.1`'s image. */
function repositoryOf(reference: string): string {
  const hub = /^(?:index\.)?docker\.io\//.exec(reference);
  const spelled = hub === null ? reference : reference.slice(hub[0].length);
  const { registry, name } = imageArguments(spelled, `${spelled}:tag`);
  return `${registry}/${name}`;
}

/** Pure: the manifest digest the engine pulled the tag's repository by, else the engine's image id;
 * from a registry, the digest it names the manifest by, else its body's. */
export function parseImageIdentity(answer: ProbeAnswer): ImageIdentity | null {
  if (answer.kind === "image") {
    const wanted = `${answer.reference.registry}/${answer.reference.name}`;
    const pulled = answer.local.repoDigests.find((entry) => {
      const at = entry.lastIndexOf("@");
      return at > 0 && repositoryOf(entry.slice(0, at)) === wanted;
    });
    return pulled === undefined ? { id: answer.local.id } : { digest: pulled.slice(pulled.lastIndexOf("@") + 1) };
  }
  const response = okBody("an image manifest", answer);
  if (response === null) {
    return null;
  }
  return { digest: response.headers["docker-content-digest"] ?? rawId(response.body) };
}

/** Pure: a project's latest version, or one release's file digests in code-unit order. */
export function parsePypiRelease(answer: ProbeAnswer): unknown {
  const response = okBody("a PyPI project", answer);
  if (response === null) {
    return null;
  }
  const document = jsonOf("a PyPI project", response.body) as {
    info?: { version?: unknown };
    urls?: { digests?: { sha256?: unknown } }[];
  };
  const version = document.info?.version;
  if (typeof version !== "string") {
    throw new RunRefusedError("refusing to read a PyPI project: its JSON names no info.version");
  }
  const files = (document.urls ?? []).flatMap(({ digests }) =>
    typeof digests?.sha256 === "string" ? [`sha256:${digests.sha256}`] : [],
  );
  return { version, files: files.sort() };
}

const ETAG_PREFIX = "etag:";

/** Pure: the entity tag a server names a body by, else the body's digest. */
export function parseEntityTag(answer: ProbeAnswer): string | null {
  const response = okBody("a URL", answer);
  if (response === null) {
    return null;
  }
  const tag = response.headers["etag"];
  return tag === undefined ? rawId(response.body) : `${ETAG_PREFIX}${tag}`;
}

/** A server's clock may run behind the one that stamped the read, so `If-Modified-Since` asks
 * from an hour earlier: a skew within it costs a body, never a missed change. */
const SINCE_SKEW_MS = 60 * 60 * 1000;

/** Pure: `If-None-Match` for a value read as an entity tag, `If-Modified-Since` from the read's
 * time for any other; none for a value read as absent, which a 304 could not confirm. */
export function conditionalHeaders({ value, readAt }: HeldValue): Record<string, string> {
  if (value === null) {
    return {};
  }
  if (typeof value === "string" && value.startsWith(ETAG_PREFIX)) {
    return { "if-none-match": value.slice(ETAG_PREFIX.length) };
  }
  const at = readAt === undefined ? Number.NaN : Date.parse(readAt);
  return Number.isNaN(at) ? {} : { "if-modified-since": new Date(at - SINCE_SKEW_MS).toUTCString() };
}

function insidePath(path: string): string {
  const portable = posix.normalize(path.replaceAll("\\", "/")).replace(/\/+$/, "");
  if (portable === "" || posix.isAbsolute(portable) || portable === ".." || portable.startsWith("../")) {
    throw new RunRefusedError(`refusing to read ${path}: an input's path is relative and stays inside the tree`);
  }
  return portable;
}

/** A registry tag, a package's latest release and a URL move with no trace in the tree, and a read
 * reaches no network to see it, so a reading of one backs a run for a day. */
const MOVING_REFERENCE_LIFETIME_MS = 24 * 60 * 60 * 1000;

const TEMPLATES: Readonly<Record<string, ProbeTemplate>> = {
  subtree: {
    parser: "git-tree",
    network: [],
    request: ({ path }) => ({ kind: "tree", path: path! }),
    parse: parseGitTree,
  },
  lockfile: {
    parser: "sha256",
    network: [],
    request: ({ path }) => ({ kind: "file", path: path! }),
    parse: parseFileDigest,
  },
  ref: {
    parser: "object",
    network: [],
    request: ({ name }) => ({ kind: "ref", name: name! }),
    parse: parseRefObject,
  },
  image: {
    parser: "identity",
    network: ["auth.docker.io"],
    lifetimeMs: MOVING_REFERENCE_LIFETIME_MS,
    request: ({ registry, name, tag }) => ({
      kind: "image",
      reference: { registry: registry!, name: name!, tag: tag! },
    }),
    parse: parseImageIdentity,
  },
  pypi: {
    parser: "release",
    network: [],
    lifetimeMs: MOVING_REFERENCE_LIFETIME_MS,
    request: ({ name, version, index }) => ({
      kind: "http",
      url: `${index}/pypi/${name}${version === undefined ? "" : `/${version}`}/json`,
    }),
    parse: parsePypiRelease,
    validators: conditionalHeaders,
  },
  http: {
    parser: "etag",
    network: [],
    lifetimeMs: MOVING_REFERENCE_LIFETIME_MS,
    request: ({ url }) => ({ kind: "http", url: url! }),
    parse: parseEntityTag,
    validators: conditionalHeaders,
  },
};

/** The kinds `--input` takes, in the order a refusal lists them. */
const PROBE_KINDS = Object.keys(TEMPLATES).sort();

function refusedSpec(spec: string, why: string): never {
  throw new RunRefusedError(
    `refusing the input ${spec}: ${why}; an input is one of ${PROBE_KINDS.map((kind) => `${kind}:`).join(", ")}`,
  );
}

const FILE_PREFIX = "file:";

/** An http or https URL, or `file:<path>` relative to the tree, so a subject names no machine's
 * layout. */
function locator(spec: string, value: string): string {
  if (value.startsWith(FILE_PREFIX)) {
    const path = value.slice(FILE_PREFIX.length);
    if (path.startsWith("/")) {
      refusedSpec(spec, `${value} names a file by an absolute path; name it as file:<path> inside the tree`);
    }
    return `${FILE_PREFIX}${insidePath(path)}`;
  }
  if (!URL.canParse(value) || !["http:", "https:"].includes(new URL(value).protocol)) {
    refusedSpec(spec, `${value} is no http, https or file locator`);
  }
  return value;
}

/** A ref as git spells one, by its short or full name, never a revision expression or an option. */
function refName(spec: string, name: string): string {
  if (!/^[A-Za-z0-9][\w./-]*$/.test(name) || name.includes("..") || name.endsWith("/") || name.endsWith(".lock")) {
    refusedSpec(spec, "a ref is named as git spells a branch, tag or remote branch, such as ref:origin/main");
  }
  return name;
}

function imageArguments(spec: string, rest: string): Record<string, string> {
  const slash = rest.indexOf("/");
  const first = slash === -1 ? "" : rest.slice(0, slash);
  const namesRegistry = first.includes(".") || first.includes(":") || first === "localhost";
  const registry = namesRegistry ? first : DEFAULT_REGISTRY;
  const reference = namesRegistry ? rest.slice(slash + 1) : rest;
  const colon = reference.lastIndexOf(":");
  if (colon <= 0 || colon === reference.length - 1) {
    refusedSpec(spec, "an image is named as [<registry>/]<name>:<tag>");
  }
  const bare = reference.slice(0, colon);
  const name = registry === DEFAULT_REGISTRY && !bare.includes("/") ? `library/${bare}` : bare;
  return { registry, name, tag: reference.slice(colon + 1) };
}

function pypiArguments(spec: string, rest: string): Record<string, string> {
  const at = rest.indexOf("@");
  const project = at === -1 ? rest : rest.slice(0, at);
  const index = (at === -1 ? DEFAULT_PYPI_INDEX : rest.slice(at + 1)).replace(/\/+$/, "");
  const [name, version, ...more] = project.split("==");
  if (name === undefined || name === "" || more.length > 0 || version === "") {
    refusedSpec(spec, "a PyPI project is named as <name>[==<version>][@<index>]");
  }
  return { name, ...(version === undefined ? {} : { version }), index: locator(spec, index) };
}

function argumentsOf(spec: string, kind: string, rest: string): Record<string, string> {
  if (rest === "") {
    refusedSpec(spec, `the ${kind} input names nothing to read`);
  }
  switch (kind) {
    case "subtree": {
      const path = insidePath(rest);
      if (path === ".") {
        refusedSpec(spec, `the whole tree is always read, as ${TREE_SUBJECT}; name a path inside it`);
      }
      return { path };
    }
    case "lockfile":
      return { path: insidePath(rest) };
    case "ref":
      return { name: refName(spec, rest) };
    case "image":
      return imageArguments(spec, rest);
    case "pypi":
      return pypiArguments(spec, rest);
    default:
      return { url: locator(spec, rest) };
  }
}

/** The input kind `spec` is spelled in, `undefined` where it names none, as a plain path does. */
export function inputKindOf(spec: string): string | undefined {
  const colon = spec.indexOf(":");
  return colon === -1 || TEMPLATES[spec.slice(0, colon)] === undefined ? undefined : spec.slice(0, colon);
}

/** The subject an input spelled `<kind>:<what>` reads, named under `module`, the core's name. */
export function inputSubject(spec: string, module: string): Subject {
  const colon = spec.indexOf(":");
  const kind = colon === -1 ? spec : spec.slice(0, colon);
  const template = TEMPLATES[kind];
  if (colon === -1 || template === undefined) {
    refusedSpec(spec, `${kind} is no input kind`);
  }
  return namedSubject(module, kind, argumentsOf(spec, kind, spec.slice(colon + 1)), template.parser);
}

/** The substrate a recipe names an input by: its subject, read in the checkout named `checkout`. */
export function probeSubstrate(spec: string, checkout: string, module: string): ResourceDescriptor {
  return {
    name: spec,
    uri: PROBE_SUBSTRATE_URI,
    annotations: { [SUBJECT_ANNOTATION]: inputSubject(spec, module), [CHECKOUT_ANNOTATION]: checkout },
  };
}

export function namesProbe(descriptor: ResourceDescriptor): boolean {
  return descriptor.uri === PROBE_SUBSTRATE_URI;
}

/** The checkout a probe substrate reads its paths in. */
export function probeCheckout(descriptor: ResourceDescriptor): string | undefined {
  return descriptor.annotations?.[CHECKOUT_ANNOTATION];
}

/** The subject a probe substrate reads, `undefined` for any other substrate. */
export function probeSubject(descriptor: ResourceDescriptor): string | undefined {
  return namesProbe(descriptor) ? descriptor.annotations?.[SUBJECT_ANNOTATION] : undefined;
}

/** Whether an input reads the checkout alone, its tree or its repository's refs, so measuring it
 * again reaches no network. */
export function readsCheckoutOnly(descriptor: ResourceDescriptor): boolean {
  const call = templateCall(descriptor);
  const request = call.template.request(call.args);
  return request.kind !== "image" && (request.kind !== "http" || request.url.startsWith(FILE_PREFIX));
}

/** Whether an input's reading moves with the file at `path`, a subtree holding it or a file read
 * at it, or with the listing of the directory a `path` ending in `/` names. */
export function inputCoversPath(subject: string, path: string): boolean {
  const call = templateCall({ annotations: { [SUBJECT_ANNOTATION]: subject } });
  const request = call.template.request(call.args);
  if (path.endsWith("/")) {
    const listed = path.slice(0, -1);
    return request.kind === "tree" && (listed === request.path || listed.startsWith(`${request.path}/`));
  }
  switch (request.kind) {
    case "tree":
      return path === request.path || path.startsWith(`${request.path}/`);
    case "file":
      return path === request.path;
    case "http":
      return request.url === `${FILE_PREFIX}${path}`;
    case "image":
    case "ref":
      return false;
  }
}

/** What a planned change touches: a file or directory in the tree, or what an input names. */
export type PlannedTouch = { readonly path: string } | { readonly subject: string };

function pathsOverlap(a: string, b: string): boolean {
  return readCovers([a], b) || readCovers([b], a);
}

function requestOf(subject: string): ProbeRequest {
  const call = templateCall({ annotations: { [SUBJECT_ANNOTATION]: subject } });
  return call.template.request(call.args);
}

function requestPath(request: ProbeRequest): string | undefined {
  switch (request.kind) {
    case "tree":
    case "file":
      return request.path;
    case "http":
      return request.url.startsWith(FILE_PREFIX) ? request.url.slice(FILE_PREFIX.length) : undefined;
    case "image":
    case "ref":
      return undefined;
  }
}

/** Whether a reading of `subject` would move with `touch`: a path read in the tree overlapping it,
 * or the same image tag or URL, compared by what each template asks the kernel to read. */
export function inputMovesWith(subject: string, touch: PlannedTouch): boolean {
  const read = requestOf(subject);
  const path = requestPath(read);
  if ("path" in touch) {
    return path !== undefined && pathsOverlap(path, touch.path);
  }
  const touched = requestOf(touch.subject);
  const touchedPath = requestPath(touched);
  if (path !== undefined || touchedPath !== undefined) {
    return path !== undefined && touchedPath !== undefined && pathsOverlap(path, touchedPath);
  }
  if (read.kind === "image" && touched.kind === "image") {
    return isDeepStrictEqual(read.reference, touched.reference);
  }
  if (read.kind === "ref" && touched.kind === "ref") {
    return read.name === touched.name;
  }
  return read.kind === "http" && touched.kind === "http" && read.url === touched.url;
}

/** How long a reading of `subject` backs the run citing it, from that run's start; `undefined`
 * where no template makes it, or it reads the tree, which a read measures again. */
export function readingLifetimeMs(subject: string): number | undefined {
  const parsed = parseSubject(subject);
  if (!parsed.ok || parsed.subject.form !== "named") {
    return undefined;
  }
  const template = TEMPLATES[parsed.subject.kind];
  if (template?.parser !== parsed.subject.parser) {
    return undefined;
  }
  const request = template.request(parsed.subject.arguments as Record<string, string>);
  const moving = request.kind === "image" || (request.kind === "http" && !request.url.startsWith(FILE_PREFIX));
  return moving ? template.lifetimeMs : undefined;
}

interface TemplateCall {
  readonly subject: Subject;
  readonly template: ProbeTemplate;
  readonly args: Readonly<Record<string, string>>;
}

function templateCall(descriptor: ResourceDescriptor): TemplateCall {
  const subject = descriptor.annotations?.[SUBJECT_ANNOTATION];
  const parsed = parseSubject(subject);
  if (!parsed.ok || parsed.subject.form !== "named") {
    throw new RunRefusedError(`refusing to run: the input ${descriptor.name ?? ""} names no subject a template reads`);
  }
  const template = TEMPLATES[parsed.subject.kind];
  if (template === undefined || template.parser !== parsed.subject.parser) {
    throw new RunRefusedError(`refusing to run: no template reads ${subject}`);
  }
  return { subject: subject as Subject, template, args: parsed.subject.arguments as Record<string, string> };
}

/** Where a probe's own I/O happens, so a template stays a pure request and parse. */
export interface ProbeReader {
  /** What the container engine the run would use holds under the tag, `null` where it holds none
   * or no engine answers; absent, the registry alone is asked. */
  readonly image?: (reference: ImageReference) => Promise<LocalImage | null>;
  /** The object git holds at `path` in the tree the run stands on, `null` where none. */
  readonly tree: (path: string) => Promise<string | null>;
  /** The file at `path`, `null` where none; refused where its real path leaves the tree. */
  readonly file: (path: string) => Promise<Uint8Array | null>;
  /** The object the tree's repository holds under the ref, `null` where it holds no such ref. */
  readonly ref: (name: string) => Promise<string | null>;
  /** Ends every request the probe makes once it aborts. */
  readonly signal?: AbortSignal;
}

/** The host a locator names; a bare `host:port`, as a registry argument is, names itself. */
function hostOf(value: string): string | null {
  if (!value.includes("://")) {
    return null;
  }
  try {
    return new URL(value).host;
  } catch {
    return null;
  }
}

/** A template reaches only hosts its arguments name and its own list: never one a body names. */
function allowedHosts(call: TemplateCall): ReadonlySet<string> {
  const named = Object.values(call.args).flatMap((value) => {
    const host = hostOf(value);
    return host === null ? [value] : [host];
  });
  return new Set([...named, ...call.template.network]);
}

function refuseHost(url: string, allowed: ReadonlySet<string>, subject: Subject): void {
  const host = hostOf(url);
  if (host === null || !allowed.has(host)) {
    throw new RunRefusedError(`refusing to read ${subject}: ${url} reaches a host its template is not granted`);
  }
}

async function fileResponse(reader: ProbeReader, path: string): Promise<ProbeResponse> {
  const body = await reader.file(path);
  return body === null ? { status: 404, headers: {}, body: new Uint8Array() } : { status: 200, headers: {}, body };
}

async function httpResponse(
  url: string,
  headers: Record<string, string>,
  ended: AbortSignal | undefined,
): Promise<ProbeResponse> {
  const timeout = AbortSignal.timeout(PROBE_TIMEOUT_MS);
  const signal = ended === undefined ? timeout : AbortSignal.any([ended, timeout]);
  let response: Response;
  try {
    response = await fetch(url, { headers, redirect: "manual", signal });
  } catch (error) {
    throw new RunRefusedError(`refusing to read ${url}: the request failed (${(error as Error).name})`);
  }
  const body = new Uint8Array(await response.arrayBuffer());
  return { status: response.status, headers: Object.fromEntries(response.headers), body };
}

/** A registry's anonymous bearer challenge, answered once from a realm the template is granted. */
async function challengeToken(
  challenge: string,
  allowed: ReadonlySet<string>,
  subject: Subject,
  ended: AbortSignal | undefined,
): Promise<string | null> {
  if (!challenge.startsWith("Bearer ")) {
    return null;
  }
  const fields = Object.fromEntries([...challenge.matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
  if (fields["realm"] === undefined) {
    return null;
  }
  const realm = new URL(fields["realm"]);
  for (const key of ["service", "scope"]) {
    if (fields[key] !== undefined) {
      realm.searchParams.set(key, fields[key]);
    }
  }
  refuseHost(realm.href, allowed, subject);
  const answer = await httpResponse(realm.href, {}, ended);
  if (answer.status !== 200) {
    return null;
  }
  const token = (jsonOf("a registry token", answer.body) as { token?: unknown }).token;
  return typeof token === "string" ? token : null;
}

async function performHttp(
  call: TemplateCall,
  reader: ProbeReader,
  url: string,
  accept: string | undefined,
  conditional: Readonly<Record<string, string>> = {},
): Promise<ProbeResponse> {
  if (url.startsWith(FILE_PREFIX)) {
    return fileResponse(reader, url.slice(FILE_PREFIX.length));
  }
  const allowed = allowedHosts(call);
  refuseHost(url, allowed, call.subject);
  const headers: Record<string, string> = { ...conditional, ...(accept === undefined ? {} : { accept }) };
  const first = await httpResponse(url, headers, reader.signal);
  const challenge = first.status === 401 ? first.headers["www-authenticate"] : undefined;
  const token = challenge === undefined ? null : await challengeToken(challenge, allowed, call.subject, reader.signal);
  return token === null ? first : httpResponse(url, { ...headers, authorization: `Bearer ${token}` }, reader.signal);
}

/** The manifest URL a registry answers a tag at, plain HTTP on this machine as an engine has it. */
function manifestUrl({ registry, name, tag }: ImageReference): string {
  return `${loopback(registry) ? "http" : "https"}://${registry}/v2/${name}/manifests/${tag}`;
}

/** The spelling an engine and a person name an image by, the default registry and `library/` left
 * implicit as `docker pull` prints them. */
export function imageSpelling({ registry, name }: Pick<ImageReference, "registry" | "name">): string {
  if (registry !== DEFAULT_REGISTRY) {
    return `${registry}/${name}`;
  }
  return name.startsWith("library/") ? name.slice("library/".length) : name;
}

/** Asks the engine first, as the run's own `docker run` would find the tag there; a registry that
 * asks for credentials is refused saying how to give the engine the image. */
async function imageAnswer(call: TemplateCall, reader: ProbeReader, reference: ImageReference): Promise<ProbeAnswer> {
  const local = (await reader.image?.(reference)) ?? null;
  if (local !== null) {
    return { kind: "image", local, reference };
  }
  const response = await performHttp(call, reader, manifestUrl(reference), IMAGE_MEDIA_TYPES);
  if (response.status === 401 || response.status === 403) {
    const spelled = `${imageSpelling(reference)}:${reference.tag}`;
    throw new RunRefusedError(
      `refusing to read the image ${spelled}: no container engine here holds it, and its registry ${reference.registry} answered HTTP ${response.status} to an anonymous read; pull it first (docker pull ${spelled}), so the engine answers with what a run would use`,
    );
  }
  return { kind: "http", response };
}

async function answerOf(
  call: TemplateCall,
  reader: ProbeReader,
  conditional: Readonly<Record<string, string>>,
): Promise<ProbeAnswer> {
  if (reader.signal?.aborted === true) {
    throw new RunRefusedError(`refusing to read ${call.subject}: the time for reading it ran out`);
  }
  const request = call.template.request(call.args);
  switch (request.kind) {
    case "image":
      return imageAnswer(call, reader, request.reference);
    case "tree":
      return { kind: "tree", tree: await reader.tree(request.path) };
    case "file":
      return { kind: "file", bytes: await reader.file(request.path) };
    case "ref":
      return { kind: "ref", object: await reader.ref(request.name) };
    case "http":
      return { kind: "http", response: await performHttp(call, reader, request.url, request.accept, conditional) };
  }
}

/** The reading a subject's value makes, in the form the store mints its id from. */
export function readingOf(subject: Subject, value: unknown): ReadingRecord {
  const result = validateRecord({ kind: "reading", schemaVersion: CURRENT_SCHEMA_VERSIONS.reading, subject, value });
  if (!result.ok) {
    throw new RunRefusedError(`refusing to record a reading of ${subject}: ${result.error}`);
  }
  return result.record as ReadingRecord;
}

/** Performs the input's template and parses its answer, asking after what it last `held` where its
 * template can; the resolved entry names the reading by id and carries its value. */
export async function resolveProbe(
  descriptor: ResourceDescriptor,
  reader: ProbeReader,
  held?: HeldValue,
): Promise<ResourceDescriptor> {
  const call = templateCall(descriptor);
  const conditional = held === undefined ? {} : (call.template.validators?.(held) ?? {});
  const answer = await answerOf(call, reader, conditional);
  const asked = Object.keys(conditional).length > 0;
  const unchanged = held !== undefined && asked && answer.kind === "http" && answer.response.status === 304;
  const value = unchanged ? held.value : call.template.parse(answer);
  const id = recordId(readingOf(call.subject, value));
  return {
    ...(descriptor.name === undefined ? {} : { name: descriptor.name }),
    digest: { sha256: hexOfRecordId(id) },
    annotations: {
      [SUBJECT_ANNOTATION]: call.subject,
      [VALUE_ANNOTATION]: new TextDecoder().decode(canonicalBytes(value)),
    },
  };
}

/** The reading a resolved input carries, rebuilt from its entry; `null` for any other entry. */
export function probeReadingOf(entry: ResourceDescriptor | undefined): ReadingRecord | null {
  const subject = entry?.annotations?.[SUBJECT_ANNOTATION];
  const value = entry?.annotations?.[VALUE_ANNOTATION];
  return subject === undefined || value === undefined ? null : readingOf(subject as Subject, JSON.parse(value));
}

/** Whether an input reads a container image. */
export function readsImage(descriptor: ResourceDescriptor): boolean {
  const call = templateCall(descriptor);
  return call.template.request(call.args).kind === "image";
}

/** The value a resolved input read, as RFC 8785 text, or `nothing` where it read none. */
export function probeValueText(entry: ResourceDescriptor | undefined): string {
  return entry?.annotations?.[VALUE_ANNOTATION] ?? "nothing";
}

/** The variable naming every image input a run reads, and one per image by its last path part. */
const IMAGE_VARIABLE = "MUSAI_IMAGE";

function imageVariable(name: string): string {
  const last = name.slice(name.lastIndexOf("/") + 1);
  return `${IMAGE_VARIABLE}_${last.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
}

/** An image input as read: its tag, the reference pinned to what was read, a manifest digest a
 * registry serves or an id only an engine holding the image knows, and the variable naming it. */
export interface PinnedImage {
  readonly tagged: string;
  readonly reference: string;
  readonly pulled: boolean;
  readonly variable: string;
}

/** Each image input a run's resolved substrates read, in the order its recipe declares them. */
export function pinnedImages(
  declared: readonly ResourceDescriptor[],
  resolved: readonly ResourceDescriptor[],
): PinnedImage[] {
  return declared.flatMap((descriptor, index) => {
    if (!namesProbe(descriptor)) {
      return [];
    }
    const call = templateCall(descriptor);
    const request = call.template.request(call.args);
    const value = resolved[index]?.annotations?.[VALUE_ANNOTATION];
    if (request.kind !== "image" || value === undefined) {
      return [];
    }
    const identity = JSON.parse(value) as ImageIdentity | null;
    if (identity === null) {
      return [];
    }
    const spelled = imageSpelling(request.reference);
    const pulled = "digest" in identity;
    return [
      {
        tagged: `${spelled}:${request.reference.tag}`,
        reference: pulled ? `${spelled}@${identity.digest}` : identity.id,
        pulled,
        variable: imageVariable(request.reference.name),
      },
    ];
  });
}

/** Each image input's reference pinned to what was read, for the run to use in place of its tag:
 * `MUSAI_IMAGE_<NAME>`, and `MUSAI_IMAGE` too where the run reads one image. */
export function imageEnvironment(
  declared: readonly ResourceDescriptor[],
  resolved: readonly ResourceDescriptor[],
): Record<string, string> {
  const pinned = pinnedImages(declared, resolved);
  return Object.fromEntries([
    ...(pinned.length === 1 ? [[IMAGE_VARIABLE, pinned[0]!.reference]] : []),
    ...pinned.map(({ variable, reference }) => [variable, reference]),
  ]);
}

/** The variable a run is handed an image input's pinned reference in, `undefined` for another
 * input. */
export function imageVariableOf(spec: string, module: string): string | undefined {
  const subject = inputSubject(spec, module);
  const call = templateCall({ annotations: { [SUBJECT_ANNOTATION]: subject } });
  const request = call.template.request(call.args);
  return request.kind === "image" ? imageVariable(request.reference.name) : undefined;
}

/** How a person names what a subject reads: `the image <name>:<tag>` for an image, `the URL <url>`
 * for a URL, else the subject as it is spelled. */
export function subjectText(subject: string): string {
  const parsed = parseSubject(subject);
  if (!parsed.ok || parsed.subject.form !== "named") {
    return subject;
  }
  if (parsed.subject.kind === "http") {
    const { url } = parsed.subject.arguments as Record<string, string>;
    return url === undefined ? subject : `the URL ${url}`;
  }
  if (parsed.subject.kind === "ref") {
    const { name } = parsed.subject.arguments as Record<string, string>;
    return name === undefined ? subject : `the ref ${name}`;
  }
  if (parsed.subject.kind !== "image") {
    return subject;
  }
  const { registry, name, tag } = parsed.subject.arguments as Record<string, string>;
  return registry === undefined || name === undefined || tag === undefined
    ? subject
    : `the image ${imageSpelling({ registry, name })}:${tag}`;
}
