import { rm } from "node:fs/promises";
import { KernelError } from "@musai/records";
import { type GitContext, gitDeleteRefCas, gitForEachRef, gitIsAncestor, gitRevParse, gitUpdateRefCas } from "./git.js";
import { scopeLocalDir } from "./init.js";
import { listWriterTips, scopeRefName, writerRefName, writersOf } from "./store.js";

const SCOPE_REF_PREFIX = "refs/heads/scope/";

export interface ScopeTip {
  readonly scope: string;
  readonly tip: string;
}

/** Every scope holding a ref, by name, at its union's tip; a scope only writers' refs hold yet,
 * as a clone first has it, at the first writer's. */
export async function listScopes(ctx: GitContext): Promise<ScopeTip[]> {
  const scopes = new Map(
    (await gitForEachRef(ctx, SCOPE_REF_PREFIX)).map(({ ref, sha }) => [ref.slice(SCOPE_REF_PREFIX.length), sha]),
  );
  for (const { scope, tip } of await listWriterTips(ctx)) {
    if (!scopes.has(scope)) {
      scopes.set(scope, tip);
    }
  }
  return [...scopes]
    .map(([scope, tip]) => ({ scope, tip }))
    .sort((a, b) => (a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0));
}

function held(scope: string, tip: string | null): KernelError {
  return new KernelError({
    reason: "invalid-input",
    about: [scope],
    detail: `scope ${scope} already holds a ref, at ${tip}; drop it or name another scope`,
  });
}

/** The tip `listScopes` names the scope at. */
async function scopeTip(ctx: GitContext, scope: string): Promise<string | null> {
  return (await gitRevParse(ctx, scopeRefName(scope))) ?? (await writersOf(ctx, scope))[0]?.tip ?? null;
}

/** Refuses a name some ref already holds, as `createScope` would. */
export async function assertScopeFree(ctx: GitContext, scope: string): Promise<void> {
  const tip = await scopeTip(ctx, scope);
  if (tip !== null) {
    throw held(scope, tip);
  }
}

/** Claims the scope's ref at `at`, only where no ref holds the name. */
export async function createScope(ctx: GitContext, scope: string, at: string): Promise<void> {
  await assertScopeFree(ctx, scope);
  const ref = scopeRefName(scope);
  if (!(await gitUpdateRefCas(ctx, ref, at, null))) {
    throw held(scope, await gitRevParse(ctx, ref));
  }
}

function moved(scope: string, expected: string, held: string | null): KernelError {
  return new KernelError({
    reason: "head-moved",
    about: [scope],
    detail: `scope ${scope} is at ${held ?? "no commit"}, not ${expected}; read it again before dropping it`,
  });
}

/** Refuses a scope not at `expectedTip`, or holding a writer's ref past it, as `dropScope` would,
 * since a drop takes every writer's ref and must take no record its caller never read. */
export async function assertScopeAt(ctx: GitContext, scope: string, expectedTip: string): Promise<void> {
  const tip = await scopeTip(ctx, scope);
  if (tip !== expectedTip) {
    throw moved(scope, expectedTip, tip);
  }
  for (const writer of await writersOf(ctx, scope)) {
    if (writer.tip !== expectedTip && !(await gitIsAncestor(ctx, writer.tip, expectedTip))) {
      throw moved(scope, expectedTip, writer.tip);
    }
  }
}

/** The fold goes before the refs, since a ref without its fold refolds on open; each writer's ref
 * goes too, or the union would merge it back in. A fetch brings another's back; objects stay. */
export async function dropScope(ctx: GitContext, scope: string, expectedTip: string): Promise<void> {
  await assertScopeAt(ctx, scope, expectedTip);
  const ref = scopeRefName(scope);
  await rm(scopeLocalDir(ctx.gitDir, scope), { recursive: true, force: true });
  for (const writer of await writersOf(ctx, scope)) {
    if (!(await gitDeleteRefCas(ctx, writerRefName(writer.writer, scope), writer.tip))) {
      throw moved(scope, expectedTip, await scopeTip(ctx, scope));
    }
  }
  const union = await gitRevParse(ctx, ref);
  if (union !== null && !(await gitDeleteRefCas(ctx, ref, expectedTip))) {
    throw moved(scope, expectedTip, await gitRevParse(ctx, ref));
  }
}

/** Names `writer` as the writer of every scope only its union holds, at the union's tip, so that
 * history stays one writer's; answers the scopes it named. */
export async function claimScopes(ctx: GitContext, writer: string): Promise<ScopeTip[]> {
  const written = new Set((await listWriterTips(ctx)).map(({ scope }) => scope));
  const claimed: ScopeTip[] = [];
  for (const { ref, sha } of await gitForEachRef(ctx, SCOPE_REF_PREFIX)) {
    const scope = ref.slice(SCOPE_REF_PREFIX.length);
    if (!written.has(scope) && (await gitUpdateRefCas(ctx, writerRefName(writer, scope), sha, null))) {
      claimed.push({ scope, tip: sha });
    }
  }
  return claimed;
}
