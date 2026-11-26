const PROGRAM_NAME = /^[A-Za-z_][\w.+-]*$/;

/** Builtins and keywords no `PATH` holds a program for, ending a command's first word. */
const NOT_PROGRAMS = new Set([
  "!",
  ".",
  ":",
  "[",
  "[[",
  "alias",
  "break",
  "case",
  "cd",
  "continue",
  "declare",
  "do",
  "done",
  "echo",
  "elif",
  "else",
  "esac",
  "eval",
  "exit",
  "export",
  "false",
  "fi",
  "for",
  "function",
  "if",
  "in",
  "local",
  "printf",
  "pwd",
  "read",
  "readonly",
  "return",
  "select",
  "set",
  "shift",
  "source",
  "test",
  "then",
  "trap",
  "true",
  "type",
  "typeset",
  "ulimit",
  "umask",
  "unset",
  "until",
  "wait",
  "while",
]);

/** Words that run the program named after them, its options and a leading number skipped. */
const WRAPPERS = new Set(["command", "env", "exec", "nice", "nohup", "time", "timeout", "xargs"]);

/** Programs that read a script whose path is an argument, and run what it names. */
export const SHELLS = new Set(["ash", "bash", "busybox", "dash", "ksh", "mksh", "sh", "zsh"]);

/** Splits a line where a new simple command starts. */
const COMMAND_BREAK = /;;|;|\|\||&&|\||&|\$\(|`|\(|\)|\{|\}/;

/** Words that open a construct, after which a command starts. */
const OPENERS = new Set(["!", "do", "elif", "else", "if", "then", "time", "until", "while"]);

/** The program a simple command starts with, and each one a wrapper in it runs. */
function leadingPrograms(segment: string): string[] {
  const found: string[] = [];
  for (const raw of segment.trim().split(/\s+/)) {
    const word = raw.replace(/^["']|["']$/g, "");
    if (word === "" || OPENERS.has(word) || /^\w+=/.test(word) || word.startsWith("-") || /^\d+[smhd]?$/.test(word)) {
      continue;
    }
    if (NOT_PROGRAMS.has(word) || !PROGRAM_NAME.test(word)) {
      return found;
    }
    found.push(word);
    if (!WRAPPERS.has(word)) {
      return found;
    }
  }
  return found;
}

/** One line with what quotes hold written as `%`, which names no program, a command substitution
 * inside double quotes kept as a command of its own, since it runs. */
function unquoted(line: string): string {
  let out = "";
  let quote: "'" | '"' | undefined;
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at]!;
    if (quote === "'") {
      quote = char === "'" ? undefined : quote;
      out += char === "'" ? "'" : "";
      continue;
    }
    if (char === "\\") {
      out += quote === undefined ? line.slice(at, at + 2) : "";
      at += 1;
      continue;
    }
    if (quote === '"' && char === "$" && line[at + 1] === "(") {
      let depth = 0;
      let end = at + 1;
      for (; end < line.length; end += 1) {
        depth += line[end] === "(" ? 1 : line[end] === ")" ? -1 : 0;
        if (depth === 0) {
          break;
        }
      }
      out += `;${line.slice(at + 2, end)};`;
      at = end;
      continue;
    }
    if (char === "'" || char === '"') {
      const opening = quote === undefined;
      quote = opening ? char : quote === char ? undefined : quote;
      out += opening ? `${char}%` : quote === undefined ? char : "";
      continue;
    }
    out += quote === undefined ? char : "";
  }
  return out;
}

/** A `case` pattern ahead of the `)` that ends it, which names no program. */
const CASE_PATTERN = /^\s*\(?\s*[^\s();|]+(?:\s*\|\s*[^\s();|]+)*\s*\)/;

/** Pure: the first word of each command a shell script runs, through `timeout`, `env` and the
 * like, quoted text and `case` patterns skipped; a caller keeps those `PATH` holds. */
export function programsInScript(text: string): string[] {
  const names = new Set<string>();
  let hereEnd: string | undefined;
  let cases = 0;
  for (const line of text.split("\n")) {
    if (hereEnd !== undefined) {
      if (line.trim() === hereEnd) {
        hereEnd = undefined;
      }
      continue;
    }
    hereEnd = /<<-?\s*['"]?(\w+)['"]?/.exec(line.replace(/(^|\s)#.*$/, ""))?.[1];
    const code = unquoted(line)
      .replace(/(^|\s)#.*$/, "")
      .replace(/\$\{[^}]*\}/g, "$v");
    const pieces = code.split(";;");
    for (const raw of pieces) {
      let piece = raw;
      const opened = /(^|[\s;])case\s.*?\sin(\s|$)/.exec(piece);
      if (opened !== null) {
        cases += 1;
        piece = `${piece.slice(0, opened.index)};${piece.slice(opened.index + opened[0].length)}`;
      }
      if (cases > 0) {
        piece = piece.replace(CASE_PATTERN, ";");
      }
      if (/(^|[\s;])esac(\s|;|$)/.test(piece)) {
        cases = Math.max(0, cases - 1);
      }
      for (const segment of piece.split(COMMAND_BREAK)) {
        for (const name of leadingPrograms(segment)) {
          names.add(name);
        }
      }
    }
  }
  return [...names];
}

/** Pure: the script a command hands a shell, its path argument or its `-c` text, with the values
 * its positional parameters take from `$0` on; `undefined` where the command runs no shell. */
export function scriptOf(
  command: readonly string[],
): (({ readonly path: string } | { readonly text: string }) & { readonly positional: readonly string[] }) | undefined {
  const [program, ...args] = command;
  const name = program?.split("/").pop();
  if (name === undefined || !SHELLS.has(name)) {
    return undefined;
  }
  const inline = args.indexOf("-c");
  if (inline !== -1) {
    const text = args[inline + 1];
    return text === undefined ? undefined : { text, positional: args.slice(inline + 2) };
  }
  const at = args.findIndex((arg) => !arg.startsWith("-"));
  return at === -1 ? undefined : { path: args[at]!, positional: args.slice(at) };
}

/** What ends one command of a list: `;`, a newline, `&&` or a lone `&`, never a redirection's. */
const LIST_SEPARATOR = /;|\n|&&|(?<![<>&])&(?![>&])/;

/** Pure: the commands either side of a pipe in shell text whose exit is its last command's, since
 * nothing sets `pipefail`; `undefined` where the text pipes nothing or sets it. */
export function maskedPipe(text: string): { readonly first: string; readonly last: string } | undefined {
  if (/\bpipefail\b/.test(text)) {
    return undefined;
  }
  const cuts: number[] = [];
  let quote: string | undefined;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (char === "\\" && quote !== "'") {
      at += 1;
    } else if (quote !== undefined) {
      quote = char === quote ? undefined : quote;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === "|" && text[at + 1] !== "|" && text[at - 1] !== "|") {
      cuts.push(at);
    }
  }
  if (cuts.length === 0) {
    return undefined;
  }
  const head = text.slice(0, cuts[0]).split(LIST_SEPARATOR).pop()!.trim();
  const tail = text
    .slice(cuts.at(-1)! + 1)
    .replace(/^&/, "")
    .split(LIST_SEPARATOR)[0]!
    .trim();
  return { first: head, last: tail };
}

/** A parameter expansion: `${name}`, `${name:-word}` or `$name`, a bare positional one digit. */
const EXPANSION = /\$\{(\w+)(?::?-([^}$`]*))?\}|\$(\d|[A-Za-z_]\w*)/g;

/** An assignment of plain text, quoted or not, standing alone on its line. */
const PLAIN_ASSIGNMENT =
  /^\s*(?:(?:export|local|readonly)\s+)?([A-Za-z_]\w*)=("[^"`$]*"|'[^']*'|[^\s"'`$;|&()]*)\s*(?:;\s*)?(?:#.*)?$/;

/** Any assignment, after which a name holds what the text may not show. */
const ANY_ASSIGNMENT = /^\s*(?:(?:export|local|readonly)\s+)?([A-Za-z_]\w*)=/;

/** Pure: the shell text with each positional parameter `positional` fills, and each variable a
 * line assigns plain text to, written in; what the text cannot fill is left as written. */
export function filledScript(text: string, positional: readonly string[]): string {
  const known = new Map(positional.map((value, at) => [String(at), value]));
  const opaque = new Set<string>();
  return text
    .split("\n")
    .map((line) => {
      const filled = line.replace(EXPANSION, (whole, braced?: string, fallback?: string, bare?: string) => {
        const name = (braced ?? bare)!;
        const value = known.get(name);
        if (value !== undefined) {
          return value;
        }
        return fallback !== undefined && !opaque.has(name) ? fallback : whole;
      });
      const plain = PLAIN_ASSIGNMENT.exec(filled);
      const assigned = ANY_ASSIGNMENT.exec(filled)?.[1];
      if (plain !== null) {
        known.set(plain[1]!, plain[2]!.replace(/^(["'])(.*)\1$/, "$2"));
        opaque.delete(plain[1]!);
      } else if (assigned !== undefined) {
        known.delete(assigned);
        opaque.add(assigned);
      }
      return filled;
    })
    .join("\n");
}

/** An image a command runs, as `docker run` or `podman run` names it. */
export interface ImageRun {
  readonly engine: string;
  /** The reference with its quotes taken off, a parameter the text cannot fill kept as written. */
  readonly reference: string;
}

/** A word a container engine's `run` takes as an image named by tag or digest: no option, no
 * mount or port pair, no assignment. */
const RUN_IMAGE = /^[A-Za-z0-9][\w./-]*(?::[\w.${}-]+|@sha256:[0-9a-f]{64})$/;

/** Pure: each image a shell text runs with `docker run` or `podman run` by `name:tag` or
 * `name@digest`, an image with neither left out. */
export function imageRuns(text: string): ImageRun[] {
  const runs: ImageRun[] = [];
  const code = text
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, ""))
    .join("\n");
  for (const match of code.matchAll(/\b(docker|podman)\s+(?:container\s+)?run\b([^\n;|&]*)/g)) {
    const image = match[2]!
      .trim()
      .split(/\s+/)
      .map((word) => word.replace(/["']/g, ""))
      .find(
        (word) => !word.startsWith("-") && !word.includes("=") && !/^[\d.]+:\d+$/.test(word) && RUN_IMAGE.test(word),
      );
    if (image !== undefined) {
      runs.push({ engine: match[1]!, reference: image });
    }
  }
  return [...new Map(runs.map((run) => [run.reference, run])).values()];
}

/** Pure: each word a shell text hands `git` that could name a ref, a revision expression cut to
 * the refs it starts from: `main..origin/dev` gives both, `main~2` gives `main`. */
export function gitRefWords(text: string): string[] {
  const words: string[] = [];
  // A quoted word is one word: its separators are not the shell's; quotes around a bare name go.
  const code = text
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, ""))
    .join("\n")
    .replace(/(["'])(.*?)\1/g, (_quoted, _quote, inner: string) => (/^[\w./-]+$/.test(inner) ? inner : "_"));
  for (const match of code.matchAll(/(?:^|[\s;|&(!])git((?:[ \t]+[^\s;|&)]+)*)/g)) {
    for (const word of match[1]!.trim().split(/\s+/)) {
      if (word === "_" || word.startsWith("-") || word.includes("=") || word.includes("$")) {
        continue;
      }
      for (const side of word.split(/\.\.\.?/)) {
        const ref = side.replace(/[~^@:{].*$/, "");
        if (/^[A-Za-z][\w./-]*$/.test(ref) && !ref.endsWith("/")) {
          words.push(ref);
        }
      }
    }
  }
  return [...new Set(words)];
}

/** Pure: each reference a shell text builds an image under, as `docker build -t` or `podman build
 * --tag` names it. */
export function imagesBuilt(text: string): string[] {
  const built: string[] = [];
  for (const match of text.matchAll(/\b(?:docker|podman)\s+(?:image\s+|buildx\s+)?build\b([^\n;|&]*)/g)) {
    for (const tagged of match[1]!.matchAll(/(?:^|\s)(?:-t|--tag)(?:\s+|=)["']?([^\s"']+)/g)) {
      built.push(tagged[1]!);
    }
  }
  return built;
}

/** Pure: the parameters a reference still names, positional ones by their number. */
export function unfilledIn(reference: string): string[] {
  return [...new Set([...reference.matchAll(/\$\{?(\w+)/g)].map((match) => match[1]!))];
}
