import { lstat, mkdir, readlink, stat } from "node:fs/promises";
import { join, posix } from "node:path";
import { FOLDER_MAX_BYTES, FOLDER_MAX_FILES, readCovers } from "@musai/records";
import { type GitContext, gitInitBare, gitUntrackedFiles, isMarkedWorkspace } from "@musai/store";
import { RunRefusedError } from "./hygiene.js";

/** Names whose content is a credential more often than not, matched in any letter case at any
 * depth; one ending in `/` names a directory and all it holds. */
const SECRET_SHAPES = [
  ".env",
  ".env.*",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.jks",
  "*.keystore",
  "*.ppk",
  "*.tfstate",
  "*.tfstate.*",
  "id_rsa*",
  "id_dsa*",
  "id_ecdsa*",
  "id_ed25519*",
  ".netrc",
  "_netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".htpasswd",
  "credentials.json",
  "secrets.*",
  ".aws/",
  ".ssh/",
  ".gnupg/",
  ".docker/config.json",
  ".kube/config",
  ".envrc",
  "*.env",
  ".pgpass",
  "pgpass",
  ".vault-token",
  "*.tfvars",
  "*.p8",
  "kubeconfig",
  "*.pkcs12",
  "*.ovpn",
  "*.bek",
  "*.psafe3",
  "*.agilekeychain",
  "*.keychain",
  "*.kwallet",
  "*.kdb",
  "*.kdbx",
  "otr.private_key",
  "secret_token.rb",
  "credentials.xml",
  "*_rsa",
  "*_dsa",
  "*_ecdsa",
  "*_ed25519",
  ".s3cfg",
  ".dockercfg",
  ".gem/credentials",
  "doctl/config.yaml",
  ".config/hub",
  "sftp-config.json",
];

/** What a tree with no commit leaves out besides secrets, as a first `.gitignore` usually would. */
const BUILD_SHAPES = ["node_modules/", ".venv/", "__pycache__/", ".DS_Store"];

function pathspecOf(shape: string, magic: string): string {
  const pattern = shape.endsWith("/") ? `**/${shape}**` : `**/${shape}`;
  return `:(${magic}icase,glob)${pattern}`;
}

/** The exclude pathspecs a tree with no commit is measured under, a folder's and a repository's
 * alike; the tree's own `.gitignore` applies besides. */
export const NO_COMMIT_EXCLUDES: readonly string[] = [...SECRET_SHAPES, ...BUILD_SHAPES].map((shape) =>
  pathspecOf(shape, "exclude,"),
);

const SECRET_PATHSPECS = SECRET_SHAPES.map((shape) => pathspecOf(shape, ""));

const BUILD_EXCLUDES = BUILD_SHAPES.map((shape) => pathspecOf(shape, "exclude,"));

function shapePattern(shape: string): RegExp {
  const escaped = shape.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*");
  return new RegExp(`(?:^|/)${escaped}${shape.endsWith("/") ? "" : "$"}`, "i");
}

const SECRET_PATTERNS = SECRET_SHAPES.map(shapePattern);

/** Whether a path in a tree is shaped like a credential, as the measure's pathspecs judge it. */
export function secretShaped(path: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(path));
}

/** A file a tree with no commit leaves out, and why, for the caller to tell its user. */
export interface LeftOut {
  readonly path: string;
  readonly why: "secret-shaped" | "link-leaves-folder" | "workspace";
}

/** The empty git directory a folder outside any repository is measured under, beside `objects`
 * where its objects go: no operator configuration, so every machine measures one tree alike. */
export async function folderContext(objects: string): Promise<GitContext> {
  const gitDir = `${objects}.git`;
  if ((await stat(join(gitDir, "HEAD")).catch(() => null)) === null) {
    await gitInitBare(gitDir);
  }
  await mkdir(objects, { recursive: true });
  return { gitDir, objects: { directory: objects, alternates: [] } };
}

/** Whether a link's target, as stored, resolves outside the tree it sits in; an absolute target
 * would carry a path of this machine into every bundle. */
export function linkLeaves(path: string, target: string): boolean {
  if (posix.isAbsolute(target) || /^[A-Za-z]:|^\\/.test(target)) {
    return true;
  }
  const resolved = posix.normalize(posix.join(posix.dirname(path), target.replaceAll("\\", "/")));
  return resolved === ".." || resolved.startsWith("../");
}

/** The literal pathspecs naming each of `reads`, or the whole tree where it names none. */
export function readPathspecs(reads: readonly string[] | undefined): string[] {
  return reads === undefined ? ["."] : reads.map((path) => `:(literal)${path}`);
}

/** The pathspecs `git add -A` takes for `reads`: git drops a nested literal file from an add
 * given an exclude pathspec, never an icase one, and the narrow after keeps only exact paths. */
export function addPathspecs(reads: readonly string[] | undefined): string[] {
  return reads === undefined ? ["."] : reads.map((path) => `:(literal,icase)${path}`);
}

/** What a tree with no commit leaves out and the files it holds, past the bounds refused; only
 * the files `reads` covers are counted, and `scratchIndex` holds none, so a staged file counts. */
export async function screenNoCommitTree(
  ctx: GitContext,
  directory: string,
  excluded: readonly string[],
  scratchIndex: string,
  reads?: readonly string[],
): Promise<{ readonly leftOut: LeftOut[]; readonly files: readonly string[] }> {
  const listed = { indexFile: scratchIndex };
  const files = await gitUntrackedFiles(ctx, directory, excluded, {
    ...listed,
    patterns: NO_COMMIT_EXCLUDES,
    only: readPathspecs(reads),
  });
  const secrets = (
    await gitUntrackedFiles(ctx, directory, excluded, {
      ...listed,
      only: SECRET_PATHSPECS,
      patterns: BUILD_EXCLUDES,
    })
  ).filter((path) => reads === undefined || readCovers(reads, path));
  const remedy =
    reads === undefined
      ? "name the paths the check reads, or list what to leave out in a .gitignore there, and run it again"
      : "name fewer paths for the check to read and run it again";
  if (files.length > FOLDER_MAX_FILES) {
    throw new RunRefusedError(
      `refusing to measure ${directory}: it holds ${files.length} files outside its ignore rules, more than the ${FOLDER_MAX_FILES} a tree with no commit may; ${remedy}`,
    );
  }
  const links: LeftOut[] = [];
  let bytes = 0;
  for (const file of files) {
    const found = await lstat(join(directory, file));
    if (found.isSymbolicLink() && linkLeaves(file, await readlink(join(directory, file)))) {
      links.push({ path: file, why: "link-leaves-folder" });
    }
    bytes += found.size;
    if (bytes > FOLDER_MAX_BYTES) {
      throw new RunRefusedError(
        `refusing to measure ${directory}: its files outside its ignore rules hold more than the ${FOLDER_MAX_BYTES / 1024 / 1024} MiB a tree with no commit may; ${remedy}`,
      );
    }
  }
  return { leftOut: [...secrets.map((path): LeftOut => ({ path, why: "secret-shaped" })), ...links], files };
}

/** Each musai workspace among a tree's untracked files, by its directory and its own marker, whose
 * objects and keys no claim reads; a look-alike is measured as any directory. */
export async function workspacesAmong(directory: string, untracked: readonly string[]): Promise<string[]> {
  const candidates = [
    ...new Set(untracked.filter((path) => path.endsWith("/HEAD")).map((path) => path.slice(0, -"/HEAD".length))),
  ];
  const workspaces: string[] = [];
  for (const candidate of candidates) {
    if (await isMarkedWorkspace(join(directory, candidate)).catch(() => false)) {
      workspaces.push(candidate);
    }
  }
  return workspaces.filter((found) => !workspaces.some((outer) => found.startsWith(`${outer}/`)));
}
