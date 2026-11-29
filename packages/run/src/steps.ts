import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hexOfRecordId, rawId } from "@musai/records";

/** A pure call: a command, the input it is handed, and a digest of everything else it reads. */
export interface Step {
  readonly command: readonly string[];
  readonly input: string;
  /** Variables the command is handed beyond those its performer declares, part of what it is. */
  readonly env?: Readonly<Record<string, string>>;
  /** Each further thing the step reads, by name, as a digest of what it held: a file, an image, a
   * program, or an earlier step's testimony, which is what stops an unchanged answer rebuilding. */
  readonly reads?: Readonly<Record<string, string>>;
  /** Asking the same step again is a new step only when meant so. */
  readonly attempt?: number;
}

/** What a step answered. */
export interface Testimony {
  readonly exit: number;
  readonly output: string;
}

/** A step's key: the digest of its command, its input, what it reads and its try. */
export function stepKey(step: Step): string {
  const reads = step.reads === undefined || Object.keys(step.reads).length === 0 ? [] : [sorted(step.reads)];
  const attempt = step.attempt === undefined || step.attempt === 0 ? [] : [step.attempt];
  const env = step.env === undefined || Object.keys(step.env).length === 0 ? [] : [{ env: sorted(step.env) }];
  return sha256(JSON.stringify([step.command, step.input, ...reads, ...attempt, ...env]));
}

/** The digest a later step names this testimony by in its reads. */
export function testimonyDigest(testimony: Testimony): string {
  return sha256(JSON.stringify([testimony.exit, testimony.output]));
}

/** Where testimony is kept by step key. */
export interface StepStore {
  held(key: string): Promise<Testimony | null>;
  keep(key: string, testimony: Testimony): Promise<void>;
}

/** Testimony kept as one file a key in a directory, written whole or not at all. */
export function stepDirectory(dir: string): StepStore {
  const path = (key: string) => join(dir, key.slice(0, 2), key + ".json");
  return {
    async held(key) {
      const text = await readFile(path(key), "utf8").catch(() => null);
      return text === null ? null : testimonyOf(text);
    },
    async keep(key, testimony) {
      await mkdir(join(dir, key.slice(0, 2)), { recursive: true });
      const part = path(key) + "." + process.pid + ".part";
      await writeFile(part, JSON.stringify(testimony));
      await rename(part, path(key));
    },
  };
}

/** Performs a step that is not yet held. */
export type Perform = (step: Step) => Promise<Testimony>;

/** Every step a build asks for, performed once and kept under its key, so asking again after a
 * rerun, a crash or on another machine holding the store costs nothing; `width` run at once. */
export class Steps {
  private readonly pending = new Map<string, Promise<Testimony>>();
  private readonly waiting: (() => void)[] = [];
  private running = 0;
  /** The key and testimony of each step performed here, in the order each finished. */
  readonly made: { readonly key: string; readonly testimony: Testimony }[] = [];
  kept = 0;

  private readonly store: StepStore;
  private readonly perform: Perform;
  private readonly width: number;

  constructor(store: StepStore, perform: Perform, width: number) {
    this.store = store;
    this.perform = perform;
    this.width = width;
  }

  /** A step's testimony, the one held where there is one; `again` performs it anyway. */
  run(step: Step, again = false): Promise<Testimony> {
    const key = stepKey(step);
    const known = this.pending.get(key);
    if (known !== undefined) {
      return known;
    }
    const answer = this.answer(key, step, again);
    this.pending.set(key, answer);
    // A step that fails is asked again by the next call that needs it, never kept.
    answer.catch(() => this.pending.delete(key));
    return answer;
  }

  /** Whether this build performed the step, rather than finding it held. */
  performed(step: Step): boolean {
    const key = stepKey(step);
    return this.made.some((each) => each.key === key);
  }

  /** Starts a step a build will ask for, so it is ready when asked. */
  ahead(step: Step): void {
    this.run(step).catch(() => undefined);
  }

  /** Waits for every step started, so none a call paid for is lost when the call stops. */
  async settled(): Promise<void> {
    await Promise.allSettled([...this.pending.values()]);
  }

  private async answer(key: string, step: Step, again: boolean): Promise<Testimony> {
    const held = again ? null : await this.store.held(key);
    if (held !== null) {
      this.kept += 1;
      return held;
    }
    await this.turn();
    try {
      const testimony = await this.perform(step);
      await this.store.keep(key, testimony);
      this.made.push({ key, testimony });
      return testimony;
    } finally {
      this.running -= 1;
      this.waiting.shift()?.();
    }
  }

  private turn(): Promise<void> {
    if (this.running < this.width) {
      this.running += 1;
      return Promise.resolve();
    }
    return new Promise((go) => {
      this.waiting.push(() => {
        this.running += 1;
        go();
      });
    });
  }
}

function sha256(text: string): string {
  return hexOfRecordId(rawId(new TextEncoder().encode(text)));
}

function sorted(reads: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(reads).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function testimonyOf(text: string): Testimony | null {
  try {
    const parsed = JSON.parse(text) as Partial<Testimony>;
    return typeof parsed.exit === "number" && typeof parsed.output === "string"
      ? { exit: parsed.exit, output: parsed.output }
      : null;
  } catch {
    return null;
  }
}
