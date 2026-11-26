import { canonicalBytes, hexOfRecordId, rawId } from "../canonical/canonicalize.js";

/** What a reading read and how it was parsed, in one of the three spellings the kernel writes. */
export type Subject = string & { readonly subjectBrand: true };

export type ParsedSubject =
  | {
      readonly form: "named";
      readonly module: string;
      readonly kind: string;
      readonly arguments: unknown;
      readonly parser: string;
    }
  | { readonly form: "inline"; readonly command: string; readonly parser: string }
  | { readonly form: "kernel"; readonly name: string; readonly parser: string };

/** The instant an evaluation took from its injected clock. */
export const CLOCK_SUBJECT = "musai:clock#instant" as Subject;

/** The git tree of the whole working tree a run read, its value the tree's hex digest. */
export const TREE_SUBJECT = "musai:tree#git-tree" as Subject;

const KERNEL_SUBJECTS: ReadonlySet<string> = new Set([CLOCK_SUBJECT, TREE_SUBJECT]);

const INLINE_PREFIX = "inline:";
const KERNEL_PREFIX = "musai:";

const NAME = /^[^\s/#()]+$/;
const PARSER = /^[^\s#()]+$/;
const HEX = /^[0-9a-f]{64}$/;

function nameRefusal(value: string, what: string): string | null {
  return NAME.test(value) ? null : `${what} must be non-empty with no whitespace, slash, hash or parenthesis`;
}

function parserRefusal(parser: string): string | null {
  return PARSER.test(parser) ? null : "a subject's parser must be non-empty with no whitespace, hash or parenthesis";
}

/** `<module>/<kind>(<arguments as RFC 8785 text>)#<parser>`, so one reading has one spelling. */
export function namedSubject(module: string, kind: string, args: unknown, parser: string): Subject {
  const refusal =
    nameRefusal(module, "a subject's module") ?? nameRefusal(kind, "a subject's kind") ?? parserRefusal(parser);
  if (refusal !== null) {
    throw new RangeError(refusal);
  }
  const subject = `${module}/${kind}(${new TextDecoder().decode(canonicalBytes(args))})#${parser}`;
  const parsed = parseSubject(subject);
  if (!parsed.ok || parsed.subject.form !== "named") {
    throw new RangeError(`a module named ${module} spells a subject the kernel reads as another form`);
  }
  return subject as Subject;
}

/** The command is hashed over its argv's canonical bytes, which `sha256sum` reproduces. */
export function inlineSubject(command: readonly string[], parser: string): Subject {
  if (command.length === 0) {
    throw new RangeError("an inline probe names a command of at least one argument");
  }
  const refusal = parserRefusal(parser);
  if (refusal !== null) {
    throw new RangeError(refusal);
  }
  return `${INLINE_PREFIX}${hexOfRecordId(rawId(canonicalBytes(command)))}#${parser}` as Subject;
}

/** Reads a subject in the spelling the kernel writes, or names why it is not one. */
export function parseSubject(
  value: unknown,
): { readonly ok: true; readonly subject: ParsedSubject } | { readonly ok: false; readonly error: string } {
  if (typeof value !== "string") {
    return { ok: false, error: "a subject must be a string" };
  }
  const hash = value.lastIndexOf("#");
  if (hash === -1) {
    return { ok: false, error: "a subject must end in #<parser>" };
  }
  const head = value.slice(0, hash);
  const parser = value.slice(hash + 1);
  const parserProblem = parserRefusal(parser);
  if (parserProblem !== null) {
    return { ok: false, error: parserProblem };
  }
  if (head.startsWith(KERNEL_PREFIX)) {
    if (!KERNEL_SUBJECTS.has(value)) {
      return { ok: false, error: `the musai: subjects are the kernel's, and it reads none named ${value}` };
    }
    return { ok: true, subject: { form: "kernel", name: head.slice(KERNEL_PREFIX.length), parser } };
  }
  if (head.startsWith(INLINE_PREFIX)) {
    const command = head.slice(INLINE_PREFIX.length);
    if (!HEX.test(command)) {
      return { ok: false, error: "an inline subject names its command by 64 lowercase hex digits" };
    }
    return { ok: true, subject: { form: "inline", command, parser } };
  }
  const open = head.indexOf("(");
  const slash = head.indexOf("/");
  if (open === -1 || !head.endsWith(")") || slash === -1 || slash > open) {
    return { ok: false, error: "a named subject is <module>/<kind>(<arguments>)#<parser>" };
  }
  const module = head.slice(0, slash);
  const kind = head.slice(slash + 1, open);
  const refusal = nameRefusal(module, "a subject's module") ?? nameRefusal(kind, "a subject's kind");
  if (refusal !== null) {
    return { ok: false, error: refusal };
  }
  const text = head.slice(open + 1, -1);
  let args: unknown;
  try {
    args = JSON.parse(text);
  } catch {
    return { ok: false, error: "a named subject's arguments must be JSON" };
  }
  if (new TextDecoder().decode(canonicalBytes(args)) !== text) {
    return { ok: false, error: "a named subject's arguments must be spelled in RFC 8785 canonical form" };
  }
  return { ok: true, subject: { form: "named", module, kind, arguments: args, parser } };
}
