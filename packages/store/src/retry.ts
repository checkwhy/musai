import { KernelError } from "@musai/records";
import { type GitContext, gitRevParse, gitUpdateRefCas } from "./git.js";

/** Bounded exponential backoff, jittered so lanes that collide once do not collide in lockstep. */
export interface RetryPolicy {
  baseDelayMs: number;
  growthFactor: number;
  jitterFraction: number;
  maxAttempts: number;
}

/** `growthFactor` exceeds `1 + jitterFraction`, so each delay exceeds the last for any draw. */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  baseDelayMs: 20,
  growthFactor: 2,
  jitterFraction: 0.5,
  maxAttempts: 8,
};

export class CasExhaustedError extends KernelError {
  readonly ref: string;
  readonly attempts: number;

  constructor(ref: string, attempts: number) {
    super({
      reason: "head-moved",
      detail: `compare-and-swap of ${ref} did not land after ${attempts} attempt${attempts === 1 ? "" : "s"}`,
      about: [ref],
    });
    this.name = "CasExhaustedError";
    this.ref = ref;
    this.attempts = attempts;
  }
}

/** The ref moved past the tip a plan was decided at, so the plan is the caller's to make again. */
export class PlannedTipMovedError extends KernelError {
  constructor(ref: string, planned: string | null, found: string | null) {
    super({
      reason: "head-moved",
      detail: `refusing to write to ${ref}: the plan was decided at ${planned ?? "an empty store"}, and another write has since moved it to ${found ?? "nothing"}`,
      about: [ref],
    });
    this.name = "PlannedTipMovedError";
  }
}

export interface CasAttemptResult<T> {
  commitSha: string;
  value: T;
}

export interface CasRetryHooks {
  policy?: RetryPolicy;
  random?: () => number;
  sleep?: (durationMs: number) => Promise<void>;
  onRetry?: (attemptNumber: number, delayMs: number) => void;
  /** Runs between building a commit and swapping it in, so a test can force lanes to collide. */
  beforeSwap?: (tip: string | null, attemptNumber: number) => Promise<void>;
  /** The tip a plan was decided at: the commit lands on that tip or not at all. */
  planned?: { readonly tip: string | null };
}

export interface CasRetryOptions extends CasRetryHooks {
  ctx: GitContext;
  ref: string;
}

function defaultSleep(durationMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, durationMs));
}

function jitteredDelay(policy: RetryPolicy, attemptNumber: number, random: () => number): number {
  const base = policy.baseDelayMs * policy.growthFactor ** (attemptNumber - 1);
  return base + base * policy.jitterFraction * random();
}

/** The pause the default policy takes before its attempt after `attemptNumber`. */
export function retryPause(attemptNumber: number): Promise<void> {
  return defaultSleep(jitteredDelay(DEFAULT_RETRY_POLICY, attemptNumber, Math.random));
}

/** Swaps in the commit `attempt` builds, re-running it on the new tip after a lost swap; with
 * `planned`, a moved tip refuses instead, as what was checked against the old one may not hold. */
export async function withCasRetry<T>(
  options: CasRetryOptions,
  attempt: (tip: string | null, attemptNumber: number) => Promise<CasAttemptResult<T>>,
): Promise<T> {
  const { ctx, ref } = options;
  const policy = options.policy ?? DEFAULT_RETRY_POLICY;
  const random = options.random ?? Math.random;
  const sleep = options.sleep ?? defaultSleep;

  let tip = await gitRevParse(ctx, ref);

  for (let attemptNumber = 1; attemptNumber <= policy.maxAttempts; attemptNumber++) {
    if (options.planned !== undefined && tip !== options.planned.tip) {
      throw new PlannedTipMovedError(ref, options.planned.tip, tip);
    }
    const { commitSha, value } = await attempt(tip, attemptNumber);
    if (options.beforeSwap) {
      await options.beforeSwap(tip, attemptNumber);
    }
    const swapped = await gitUpdateRefCas(ctx, ref, commitSha, tip);
    if (swapped) {
      return value;
    }
    if (attemptNumber === policy.maxAttempts) {
      throw new CasExhaustedError(ref, attemptNumber);
    }
    const delayMs = jitteredDelay(policy, attemptNumber, random);
    options.onRetry?.(attemptNumber, delayMs);
    await sleep(delayMs);
    tip = await gitRevParse(ctx, ref);
  }

  throw new CasExhaustedError(ref, policy.maxAttempts);
}
