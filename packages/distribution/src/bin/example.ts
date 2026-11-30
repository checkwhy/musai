#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import { JS, PY, statesAResult } from "../stated.js";

/** One example as `docs` hands it to a runner. */
interface Example {
  readonly lang: string;
  readonly code: string;
  readonly before?: readonly { readonly lang: string; readonly code: string }[];
}

/** What a stated result came to: given as the page says, otherwise, or not seen here at all. */
type Outcome = { readonly line: number; readonly text: string } & (
  | { readonly state: "holds"; readonly got: string }
  | { readonly state: "fails" | "open"; readonly got: string; readonly want?: string }
);

const SECONDS = 15;
const MARK = "\u0000musai ";
/** Words every refusal of the seat belt carries, so an error it caused reads as not run. */
const OFF = "while musai runs an example unasked";

function expression(text: string): boolean {
  try {
    new vm.Script(`(async () => (\n${text}\n))`);
    return true;
  } catch {
    return false;
  }
}

const ARROW = /^(\s*)(.*?)\s*\/\/\s*(?:=>|→)\s?(.*)$/;
/** A result the machine, the moment or the arguments decide is no claim of the page's. */
const UNFIXED = /process\.(argv|env|platform)|Date\.now|new\s+Date\(\s*\)|Math\.random|performance\.now/;
/** A comment saying the result holds only somewhere, as "On a platform with tr-TR". */
const CONDITIONED = /^\s*\/\/\s*(on|if|when|assuming|given|in|with)\b/i;
const IMPORT =
  /^\s*import\s[^;]*?from\s*['"][^'"]+['"];?\s*$|^\s*(?:const|let|var)\s+[\w${}\s,:]+=\s*require\(['"][^'"]+['"]\);?\s*$/;

/** Whether call arguments are one expression: no comma outside brackets, strings and templates. */
function single(args: string): boolean {
  let depth = 0;
  let quote: string | undefined;
  for (let at = 0; at < args.length; at++) {
    const char = args[at]!;
    if (quote !== undefined) {
      if (char === "\\") {
        at++;
      } else if (char === quote) {
        quote = undefined;
      }
    } else if (char === "'" || char === '"' || char === "`") {
      quote = char;
    } else if ("([{".includes(char)) {
      depth++;
    } else if (")]}".includes(char)) {
      depth--;
    } else if (char === "," && depth === 0) {
      return false;
    }
  }
  return true;
}

/** The names an import or require line binds. */
function bound(line: string): string[] {
  const names = line
    .replace(/\bfrom\s*['"].*$|=\s*require\(.*$/, "")
    .replace(/^\s*(import|const|let|var)\s+/, "")
    .replace(/\*\s*as\s+/, "")
    .replace(/\b\w+\s+as\s+/g, "")
    .replace(/\w+\s*:\s*/g, "");
  return names.match(/[A-Za-z_$][\w$]*/g) ?? [];
}

/** The names a top-level declaration binds, which an import carried in would clash with. */
function declared(line: string): string[] {
  const named = /^(?:const|let|var|function\*?|class|async\s+function\*?)\s+([A-Za-z_$][\w$]*)/.exec(line);
  if (named !== null) {
    return [named[1]!];
  }
  const destructured = /^(?:const|let|var)\s*[{[]([^=]*)[}\]]\s*=/.exec(line);
  return destructured === null ? [] : bound(`const ${destructured[1]!} = require("")`);
}

/** Each `//=>` of a JavaScript example made a check of the expression it follows. */
function checkedSource(example: Example): { readonly source: string; readonly asserted: number } {
  // A page repeats a declaration from block to block, which one module refuses.
  const lines = example.code.split("\n").map((line) => line.replace(/^(const|let) /, "var "));
  for (let at = 1; at < lines.length; at++) {
    if (lines[at]!.trim() !== "/*") {
      continue;
    }
    const close = lines.findIndex((line, index) => index > at && line.trim() === "*/");
    const inner = close < 0 ? [] : lines.slice(at + 1, close);
    if (inner.length > 0 && expression(inner.join("\n"))) {
      lines.splice(at, close - at + 1, `//=> ${inner[0]}`, ...inner.slice(1).map((line) => `//${line}`));
    }
  }
  const out = [...lines];
  const taken = new Set<number>();
  let asserted = 0;
  for (let at = 0; at < lines.length; at++) {
    const arrow = ARROW.exec(lines[at]!);
    if (arrow === null) {
      continue;
    }
    const inline = arrow[2]!.replace(/;\s*$/, "");
    let expected = arrow[3]!.trim();
    let end = at;
    while (
      !expression(expected) &&
      end + 1 < lines.length &&
      /^\s*\/\//.test(lines[end + 1]!) &&
      !ARROW.test(lines[end + 1]!)
    ) {
      end++;
      expected += `\n${lines[end]!.replace(/^\s*\/\/\s?/, "")}`;
    }
    if (expected === "" || !expression(expected)) {
      continue;
    }
    let from = at;
    let body: string | undefined = inline.trim() === "" ? undefined : inline;
    if (body === undefined) {
      for (from = at - 1; from >= Math.max(0, at - 12) && !taken.has(from); from--) {
        const text = lines.slice(from, at).join("\n").replace(/;\s*$/, "");
        if (text.trim() !== "" && expression(text)) {
          body = text;
          break;
        }
      }
    }
    const declared = body === undefined ? /^\s*(?:var)\s+([A-Za-z_$][\w$]*)\s*=/.exec(lines[at - 1] ?? "") : null;
    const said = body ?? declared?.[1];
    if (said === undefined) {
      continue;
    }
    const near = lines.slice(Math.max(0, from - 3), from);
    if (UNFIXED.test(said) || near.some((line) => CONDITIONED.test(line))) {
      continue;
    }
    const logged = /^\s*console\.log\(([\s\S]*)\)\s*$/.exec(said);
    // `console.log(x)` prints x where it logs one value; several make a line no value holds.
    if (logged !== null && !single(logged[1]!)) {
      continue;
    }
    const shown = logged !== null && expression(logged[1]!) ? logged[1]! : said;
    const call = `await __musai.check(${body === undefined ? at : from + 1}, ${JSON.stringify(said.trim())}, async () => (${shown}), () => (${expected}));`;
    if (body === undefined) {
      out[at] = call;
    } else if (inline.trim() !== "") {
      out[at] = call;
    } else {
      for (let index = from; index < at; index++) {
        out[index] = "";
        taken.add(index);
      }
      out[from] = call;
    }
    for (let index = at + 1; index <= end; index++) {
      out[index] = "";
    }
    asserted++;
  }
  const own = new Set(example.code.split("\n").flatMap((line) => (IMPORT.test(line) ? bound(line) : declared(line))));
  const carried: string[] = [];
  for (const { lang, code } of [...(example.before ?? [])].reverse()) {
    if (!JS.test(lang.toLowerCase())) {
      continue;
    }
    for (const line of code.split("\n").filter((each) => IMPORT.test(each))) {
      const names = bound(line);
      if (names.length > 0 && names.every((name) => !own.has(name))) {
        carried.push(line.trim().replace(/^(const|let) /, "var "));
        for (const name of names) {
          own.add(name);
        }
      }
    }
  }
  const required = /\brequire\s*\(/.test(example.code) ? ["var require = globalThis.__musai.require;"] : [];
  return { source: [...required, ...carried, ...out, "await __musai.done();", ""].join("\n"), asserted };
}

/** The module loaded first: the seat belt, resolution from the repository, and the checks. */
function jsSeat(top: string): string {
  const manifest = join(top, "package.json");
  const pkg = existsSync(manifest) ? (JSON.parse(readFileSync(manifest, "utf8")) as Record<string, unknown>) : {};
  const name = typeof pkg["name"] === "string" ? pkg["name"] : "";
  const main = pathToFileURL(join(top, typeof pkg["main"] === "string" ? pkg["main"] : "index.js")).href;
  return `
import { registerHooks, createRequire } from "node:module";
import { isDeepStrictEqual, inspect, stripVTControlCharacters } from "node:util";
import net from "node:net";
const name = ${JSON.stringify(name)};
const parent = ${JSON.stringify(pathToFileURL(manifest).href)};
const off = (what) => Object.assign(new Error(what + " is off ${OFF}"), { code: "ERR_ACCESS_DENIED" });
net.Socket.prototype.connect = function () { throw off("the network"); };
globalThis.fetch = async () => { throw off("the network"); };
registerHooks({ resolve(spec, context, next) {
  if (/^[./]|^node:|^file:|^data:/.test(spec)) return next(spec, context);
  try { return next(spec, { ...context, parentURL: parent }); }
  catch (error) { if (spec === name) return next(${JSON.stringify(main)}, context); throw error; }
}});
const own = createRequire(parent);
const results = [];
const shown = (value) => inspect(value, { depth: 4, breakLength: Infinity });
const same = (got, want) => isDeepStrictEqual(got, want)
  || (typeof got === "string" && stripVTControlCharacters(got) === want)
  || (() => { try { const text = JSON.stringify(got); return text !== undefined && text === JSON.stringify(want); } catch { return false; } })();
globalThis.__musai = {
  require: (spec) => { try { return own(spec); } catch (error) { if (spec === name) return own(${JSON.stringify(top)}); throw error; } },
  async check(line, text, actual, expected) {
    let got;
    try { got = await actual(); }
    catch (error) {
      const said = String(error?.stack ?? error) + String(error?.cause?.message ?? "");
      results.push({ line, text, threw: { name: error?.constructor?.name ?? "Error", code: error?.code, message: String(error?.message ?? error).split("\\n")[0], off: said.includes(${JSON.stringify(OFF)}) } });
      return;
    }
    const want = expected();
    results.push({ line, text, same: same(got, want), got: shown(got), want: shown(want) });
  },
  async done() { process.stdout.write(${JSON.stringify(MARK)} + JSON.stringify(results) + "\\n"); },
};
`;
}

/** Errors that say the example could not run here, rather than that it gives something else. */
const NOT_RUN_CODES =
  /^(ERR_(ACCESS_DENIED|MODULE_NOT_FOUND|UNKNOWN_FILE_EXTENSION|REQUIRE_ESM|PACKAGE_PATH_NOT_EXPORTED)|ENOENT|EACCES)/;

interface Thrown {
  readonly name: string;
  readonly code?: string;
  readonly message: string;
  readonly off: boolean;
}

function runJs(example: Example, top: string, dir: string): Outcome[] | string {
  const { source, asserted } = checkedSource(example);
  if (asserted === 0) {
    return "no result the page states reads as a value";
  }
  const typed = /^(ts|typescript|mts)$/.test(example.lang.toLowerCase());
  const file = join(dir, typed ? "example.mts" : "example.mjs");
  const seat = join(dir, "seat.mjs");
  // An example stands where it may not read, so a result about the files around it is not run.
  const away = mkdtempSync(join(dir, "..", "cwd-"));
  writeFileSync(file, source);
  writeFileSync(seat, jsSeat(top));
  const ran = spawnSync(
    process.execPath,
    [
      "--permission",
      `--allow-fs-read=${top}`,
      `--allow-fs-read=${dir}`,
      "--disable-warning=ExperimentalWarning",
      "--import",
      pathToFileURL(seat).href,
      file,
    ],
    { cwd: away, encoding: "utf8", timeout: SECONDS * 1000, env: { PATH: process.env["PATH"] ?? "", NO_COLOR: "1" } },
  );
  const results = marked(ran.stdout + ran.stderr, ran.error);
  if (typeof results === "string") {
    return results;
  }
  let stopped = false;
  return (
    results as ({ line: number; text: string } & ({ threw: Thrown } | { same: boolean; got: string; want: string }))[]
  ).map((result): Outcome => {
    if (stopped && !("same" in result && result.same)) {
      return { line: result.line, text: result.text, state: "open", got: "an earlier line could not run here" };
    }
    if ("threw" in result) {
      const { threw } = result;
      const open = threw.off || threw.name === "ReferenceError" || NOT_RUN_CODES.test(threw.code ?? "");
      stopped = open;
      return {
        line: result.line,
        text: result.text,
        state: open ? "open" : "fails",
        got: `throws ${threw.name}: ${threw.message}`,
      };
    }
    return result.same
      ? { line: result.line, text: result.text, state: "holds", got: result.got }
      : { line: result.line, text: result.text, state: "fails", got: result.got, want: result.want };
  });
}

/** The seat belt and runner for an interactive Python session, as the doctest module runs one. */
const PY_SEAT = String.raw`
import sys, json, doctest, os, re
top = sys.argv[1]
sys.dont_write_bytecode = True
for path in (os.path.join(top, "src"), top):
    if os.path.isdir(path):
        sys.path.insert(0, path)
blocks = json.loads(sys.stdin.read())
OFF = "OFF_WORDS"
class Off(PermissionError):
    pass
WRITES = ("w", "a", "x", "+")
BLOCKED = ("subprocess.Popen", "os.system", "os.exec", "os.posix_spawn", "os.spawn", "os.fork", "os.forkpty",
    "pty.spawn", "socket.connect", "socket.bind", "socket.getaddrinfo", "socket.sendto", "os.remove", "os.rmdir",
    "os.rename", "os.mkdir", "os.chmod", "os.chown", "os.link", "os.symlink", "os.truncate", "os.utime",
    "shutil.rmtree", "shutil.move", "shutil.copyfile", "ctypes.", "os.kill", "webbrowser.open",
    "glob.glob")
armed = False
def hook(event, args):
    if not armed:
        return
    if event == "open":
        mode = args[1] if len(args) > 1 else "r"
        if isinstance(mode, str) and any(c in mode for c in WRITES):
            raise Off("writing files is off " + OFF)
        if isinstance(mode, int) and mode & (os.O_WRONLY | os.O_RDWR | os.O_CREAT):
            raise Off("writing files is off " + OFF)
    elif any(event.startswith(name) for name in BLOCKED):
        raise Off(event + " is off " + OFF)
sys.addaudithook(hook)
NOT_RUN = (Off, ImportError, NameError, FileNotFoundError, NotADirectoryError, IsADirectoryError)
ADDRESS = re.compile(r" at 0x[0-9a-fA-F]+")
QUALIFIED = re.compile(r"^(?:[A-Za-z_]\w*\.)+([A-Za-z_]\w*):", re.M)
def plain(text):
    return QUALIFIED.sub(r"\1:", ADDRESS.sub(" at 0x...", text)).replace("__main__.", "")
class Checker(doctest.OutputChecker):
    def check_output(self, want, got, optionflags):
        want = "".join(line for line in want.splitlines(True) if not line.lstrip().startswith("#"))
        return super().check_output(plain(want), plain(got), optionflags)
UNFIXED = re.compile(r"\b(now|utcnow|today|random|randint|choice|shuffle|uuid[14]|getcwd|time|monotonic|perf_counter)\(|os\.environ|sys\.argv|sys\.platform|platform\.")
ASSIGNED = re.compile(r"^\s*([A-Za-z_]\w*)\s*=[^=]")
class Runner(doctest.DocTestRunner):
    def __init__(self, **options):
        super().__init__(checker=Checker(), **options)
        self.results = []
        self.stopped = False
        self.unfixed = set()
    def varies(self, example):
        names = set(re.findall(r"[A-Za-z_]\w*", example.source))
        varies = UNFIXED.search(example.source) is not None or bool(names & self.unfixed)
        assigned = ASSIGNED.match(example.source)
        if varies and assigned:
            self.unfixed.add(assigned.group(1))
        return varies
    def note(self, example, state, got):
        self.results.append({"line": example.lineno + 1, "text": example.source.strip(), "state": state,
            "got": got.rstrip(), "want": example.want.rstrip()})
    def report_start(self, out, test, example):
        example.varies = self.varies(example)
    def report_success(self, out, test, example, got):
        self.note(example, "holds", got)
    def report_failure(self, out, test, example, got):
        stopped = self.stopped or example.varies or OFF in got or any(("%s:" % kind.__name__) in got for kind in NOT_RUN)
        self.note(example, "open" if stopped else "fails", got)
    def report_unexpected_exception(self, out, test, example, exc_info):
        kind, value = exc_info[0], exc_info[1]
        self.stopped = self.stopped or issubclass(kind, NOT_RUN) or OFF in str(value)
        self.note(example, "open" if self.stopped else "fails", "%s: %s" % (kind.__name__, value))
flags = doctest.ELLIPSIS | doctest.NORMALIZE_WHITESPACE | doctest.IGNORE_EXCEPTION_DETAIL
parser = doctest.DocTestParser()
globs = {"__name__": "__main__"}
armed = True
for code in blocks[:-1]:
    test = parser.get_doctest(code, globs, "earlier", None, 0)
    Runner(optionflags=flags).run(test, out=lambda text: None, clear_globs=False)
    globs = test.globs
runner = Runner(optionflags=flags)
runner.run(parser.get_doctest(blocks[-1], globs, "example", None, 0), out=lambda text: None, clear_globs=False)
armed = False
sys.stdout.write("MARK_WORDS" + json.dumps(runner.results) + "\n")
`
  .replace("OFF_WORDS", OFF)
  .replace("MARK_WORDS", "\\0musai ");

/** The interpreter a project keeps beside its code, else the one on the path. */
function python(top: string): string {
  for (const dir of [".venv", "venv"]) {
    for (const bin of ["bin/python", "Scripts/python.exe"]) {
      if (existsSync(join(top, dir, bin))) {
        return join(top, dir, bin);
      }
    }
  }
  return "python3";
}

function runPython(example: Example, top: string, dir: string): Outcome[] | string {
  const earlier = (example.before ?? [])
    .filter(({ lang, code }) => statesAResult(lang, code) && PY.test(lang.toLowerCase()))
    .map(({ code }) => code);
  const seat = join(dir, "seat.py");
  writeFileSync(seat, PY_SEAT);
  const away = mkdtempSync(join(dir, "..", "cwd-"));
  const ran = spawnSync(python(top), ["-I", seat, top], {
    input: JSON.stringify([...earlier, example.code]),
    cwd: away,
    encoding: "utf8",
    timeout: SECONDS * 1000,
    env: { PATH: process.env["PATH"] ?? "", PYTHONDONTWRITEBYTECODE: "1", NO_COLOR: "1" },
  });
  const results = marked(`${ran.stdout ?? ""}${ran.stderr ?? ""}`, ran.error);
  return typeof results === "string" ? results : (results as Outcome[]);
}

/** The results a run printed after its mark, or why it printed none. */
function marked(said: string, error: Error | undefined): unknown[] | string {
  const at = said.lastIndexOf(MARK);
  if (at < 0) {
    const line = said.split("\n").find((each) => /Error\b|error:/.test(each)) ?? said.trim().split("\n").at(-1);
    return `it did not run to its end: ${(line ?? "").trim() || (error?.message ?? "no output")}`;
  }
  return JSON.parse(said.slice(at + MARK.length).split("\n")[0]!) as unknown[];
}

/** A result naming the directory musai ran the example in is about that run, not the page. */
function placed(outcomes: readonly Outcome[], dir: string): Outcome[] {
  return outcomes.map((outcome) =>
    outcome.state === "fails" && outcome.got.includes(dirname(dir))
      ? { ...outcome, state: "open", got: "its result names where musai ran it" }
      : outcome,
  );
}

function describe(outcome: Outcome): string {
  const text = outcome.text.includes("\n") ? `${outcome.text.split("\n")[0]} …` : outcome.text;
  if (outcome.state === "holds") {
    return `line ${outcome.line}: ${text} gives ${outcome.got}, as the page says`;
  }
  if (outcome.state === "open") {
    return `line ${outcome.line}: ${text} could not run here: ${outcome.got.split("\n").at(-1)}`;
  }
  const got = outcome.got.split("\n").at(-1);
  return outcome.want === undefined
    ? `line ${outcome.line}: ${text} ${got}`
    : `line ${outcome.line}: ${text} gives ${got}, where the page says ${outcome.want.split("\n").join(" ")}`;
}

function main(): number {
  const example = JSON.parse(process.argv.at(-1) ?? "{}") as Example;
  const lang = example.lang.toLowerCase();
  if (!statesAResult(lang, example.code)) {
    process.stdout.write("the example states no result to check\n");
    return 2;
  }
  const dir = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "example-"));
  const ran = JS.test(lang) ? runJs(example, process.cwd(), dir) : runPython(example, process.cwd(), dir);
  if (typeof ran === "string") {
    process.stdout.write(`${ran}\n`);
    return 2;
  }
  const outcomes = placed(ran, dir);
  for (const outcome of outcomes) {
    process.stdout.write(`${describe(outcome)}\n`);
  }
  const failed = outcomes.filter(({ state }) => state === "fails");
  // The last line is the one a status screen shows, so the first failure goes there.
  if (failed.length > 0) {
    process.stdout.write(`${describe(failed[0]!)}\n`);
    return 1;
  }
  return outcomes.length > 0 && outcomes.every(({ state }) => state === "holds") ? 0 : 2;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
