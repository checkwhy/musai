import {
  type Asked,
  type Ctx,
  type Domain,
  type EvalFinding,
  type Finding,
  type PinRecord,
  Session,
  type Source,
  solve,
  tokenize,
} from "@musai/stave";
import { type Packs, proseDomain, worldDomain } from "../src/index.js";

export interface Case {
  readonly name: string;
  readonly partial: boolean;
  readonly vocabularies: Source[];
  readonly documents: Source[];
  readonly steps: { edits: string[]; expect: string[] }[];
  readonly file: string;
}

export interface Outcome {
  readonly name: string;
  readonly file: string;
  readonly passed: boolean;
  readonly failures: string[];
}

/** Reads the cases of one `.case` file. */
export function parseCases(file: string, text: string): Case[] {
  const cases: Case[] = [];
  const lines = text.split("\n");
  let current: Case | undefined;
  let section: { kind: string; path?: string; body: string[] } | undefined;
  const close = (): void => {
    if (current === undefined || section === undefined) {
      return;
    }
    const body = section.body.join("\n").replace(/\n+$/, "") + "\n";
    if (section.kind === "vocabulary") {
      current.vocabularies.push({ file: section.path as string, text: body });
    } else if (section.kind === "document") {
      current.documents.push({ file: section.path as string, text: body });
    } else if (section.kind === "expect") {
      const step = current.steps.at(-1);
      if (step !== undefined && step.expect.length === 0) {
        step.expect.push(...section.body.filter((l) => l.trim() !== ""));
      } else {
        current.steps.push({ edits: [], expect: section.body.filter((l) => l.trim() !== "") });
      }
    } else if (section.kind === "after") {
      current.steps.push({ edits: section.body.filter((l) => l.trim() !== ""), expect: [] });
    }
    section = undefined;
  };
  for (const line of lines) {
    const head = /^=== case (\S+)( partial)?\s*$/.exec(line);
    if (head !== null) {
      close();
      current = {
        name: head[1] as string,
        partial: head[2] !== undefined,
        vocabularies: [],
        documents: [],
        steps: [],
        file,
      };
      cases.push(current);
      continue;
    }
    const sec = /^--- (vocabulary|document|expect|after edit)\s*(\S+)?\s*$/.exec(line);
    if (sec !== null) {
      close();
      section = {
        kind: (sec[1] as string).split(" ")[0] as string,
        ...(sec[2] === undefined ? {} : { path: sec[2] }),
        body: [],
      };
      continue;
    }
    section?.body.push(line);
  }
  close();
  return cases;
}

function vocabulariesFor(packs: Packs, texts: readonly Source[], own: readonly Source[]): Source[] {
  const all = texts.map((t) => t.text).join("\n");
  const out: Source[] = [packs.kernel];
  if (/musai\.world/.test(all) || texts.some((t) => t.file.endsWith(".canon"))) {
    out.push(packs.world, packs.story);
  }
  if (/musai\.prose|musai\.tickets/.test(all)) {
    out.push(packs.prose);
  }
  for (const o of packs.others) {
    const name = /^vocabulary\s+(\S+)@/m.exec(o.text)?.[1];
    if (name !== undefined && all.includes(name + "@")) {
      out.push(o);
    }
  }
  return [...out, ...own];
}

/** The domain a case reads under: the world's and the prose functions as their packs are used. */
function domainFor(packs: Packs, vocabularies: readonly Source[]): Domain {
  const base: Domain = vocabularies.includes(packs.world) ? worldDomain : {};
  if (!vocabularies.includes(packs.prose)) {
    return base;
  }
  const functions = new Map([...(base.functions ?? []), ...(proseDomain.functions ?? [])]);
  return { ...proseDomain, ...base, functions };
}

/** A quoted text as Stave reads one, so a case's edit lines escape as its documents do. */
function quoted(text: string): string {
  return (tokenize(text)[0] as { value: string }).value;
}

export function runCase(c: Case, packs: Packs): Outcome {
  const failures: string[] = [];
  let docs = c.documents.map((d) => ({ ...d }));
  let pinned = new Map<string, PinRecord>();
  for (const [index, step] of c.steps.entries()) {
    docs = applyEdits(docs, step.edits);
    let session: Session;
    try {
      const vocabularies = vocabulariesFor(packs, [...docs, ...c.vocabularies], c.vocabularies);
      const domain = domainFor(packs, vocabularies);
      session = new Session(vocabularies, docs, domain, pinned);
      pinned = new Map(session.pinRecords);
    } catch (e) {
      failures.push("step " + (index + 1) + ": the case does not load: " + (e as Error).stack);
      break;
    }
    failures.push(
      ...check(session, step.expect, c.partial).map(
        (f) => (c.steps.length > 1 ? "step " + (index + 1) + ": " : "") + f,
      ),
    );
  }
  return { name: c.name, file: c.file, passed: failures.length === 0, failures };
}

function applyEdits(docs: Source[], edits: readonly string[]): Source[] {
  const out = docs.map((d) => ({ ...d, lines: d.text.replace(/\n$/, "").split("\n") }));
  for (const edit of edits) {
    const m = /^([-+])\s*([^:\s]+):(\d+)(?:\s+(".*"))?\s*$/.exec(edit.trim());
    if (m === null) {
      continue;
    }
    const doc = out.find((d) => d.file === m[2]);
    if (doc === undefined) {
      continue;
    }
    const at = Number(m[3]) - 1;
    if (m[1] === "-") {
      doc.lines.splice(at, 1);
    } else {
      doc.lines.splice(at, 0, quoted(m[4] as string));
    }
  }
  return out.map((d) => ({ file: d.file, text: d.lines.join("\n") + "\n" }));
}

/** An answer as a case writes it: each row, each open row, the lines a closed question rests
 * on, and each slot left undecided. */
function askedLines(a: Asked): string[] {
  const at = (rests: readonly { file: string; line: number }[]): string =>
    rests.length === 0 ? "" : " rests " + rests.map((r) => r.file + ":" + r.line).join(", ");
  return [
    ...a.rows.map((r) => "row " + r.values.join(", ") + at(r.rests)),
    ...a.open.map((r) => "open " + r.values.join(", ") + at(r.rests)),
    ...(a.rests.length === 0 ? [] : [at(a.rests).trim()]),
    ...a.unsettled.map(
      (u) =>
        "unsettled " +
        u.state +
        " " +
        u.slot +
        (u.values.length === 0 ? "" : " = " + u.values.join(" | ")) +
        (u.fillers.length === 0 ? "" : " by " + u.fillers.join(", ")) +
        at(u.rests),
    ),
  ];
}

function refusedQuestion(session: Session, question: string): boolean {
  try {
    session.ask(question);
    return false;
  } catch {
    return true;
  }
}

const UNSUPPORTED = /^(affected|canonical)\b/;

/** Each expectation that does not hold, as a sentence. */
export function check(session: Session, expect: readonly string[], partial: boolean, homeHint?: Ctx): string[] {
  const failures: string[] = [];
  let evaluated: EvalFinding[] | undefined;
  const all = (): EvalFinding[] => {
    evaluated ??= session.findings({ possible: true });
    return evaluated;
  };
  const expectedCodes: string[] = [];
  for (const [index, raw] of expect.entries()) {
    const line = raw.trim();
    if (
      line === "" ||
      line.startsWith("#") ||
      /^(edit|witness|lines|at|candidate|row|open|rests|unsettled)\b/.test(line) ||
      raw.startsWith("  ")
    ) {
      continue;
    }
    if (UNSUPPORTED.test(line)) {
      failures.push("not built: " + line);
      continue;
    }
    try {
      const solver = /^solver\s+(.*)\s+is\s+(holds|fails|open)\s*$/.exec(line);
      if (solver !== null) {
        const got = solve(session, solver[1] as string);
        const lines: string[] = [];
        for (const next of expect.slice(index + 1)) {
          if (!next.startsWith("  ")) {
            break;
          }
          lines.push(next.trim());
        }
        if (got.answer !== solver[2] || got.lines.join("\n") !== lines.join("\n")) {
          failures.push(line + ": got " + got.answer + (got.lines.length === 0 ? "" : ", " + got.lines.join("; ")));
        }
        continue;
      }
      const asked = /^ask\s+(.*)\s+is\s+(holds|fails|open|stale|refused)\s*$/.exec(line);
      if (asked !== null && asked[2] === "refused") {
        if (!refusedQuestion(session, asked[1] as string)) {
          failures.push(line + ": answered");
        }
        continue;
      }
      if (asked !== null) {
        const got = session.ask(asked[1] as string);
        const lines: string[] = [];
        for (const next of expect.slice(index + 1)) {
          if (!next.startsWith("  ")) {
            break;
          }
          lines.push(next.trim());
        }
        const shownLines = askedLines(got);
        if (got.answer !== asked[2] || shownLines.join("\n") !== lines.join("\n")) {
          failures.push(line + ": got " + got.answer + (shownLines.length === 0 ? "" : ", " + shownLines.join("; ")));
        }
        continue;
      }
      const shown = /^shown to (\S+) finding ([\w-]+)(?:\((.*)\)| count (\d+))$/.exec(line);
      if (shown !== null) {
        const [, party, name, argText, count] = shown as unknown as string[];
        const rows = all().filter((f) => f.name === name && !f.possible);
        const hidden = rows.filter((f) => session.withheld(f, party as string));
        if (count !== undefined && hidden.length !== Number(count)) {
          failures.push(line + ": " + party + " is shown " + hidden.length + " withheld");
        }
        if (argText !== undefined) {
          const args = splitArgs(argText);
          const seen = rows.filter(
            (f) => !session.withheld(f, party as string) && args.every((a, i) => same(a, f.args[i])),
          );
          if (seen.length === 0) {
            failures.push("expected " + line);
          }
        }
        continue;
      }
      const parse = /^parse\s+(\S+):(\d+)\s+unread$/.exec(line);
      if (parse !== null) {
        const found = session.types.some(
          (f) => f.code === "parse/unread" && f.file === parse[1] && f.line === Number(parse[2]),
        );
        expectedCodes.push("parse/unread@" + parse[1] + ":" + parse[2]);
        if (!found) {
          failures.push("expected " + line);
        }
        continue;
      }
      const fm =
        /^(no |possible )?finding\s+([\w/-]+)(\((.*?)\))?(?:\s+at\s+(\S+?):?(\d+)?)?((?:\s+edit\s+\S+\s+".*?")*)\s*$/.exec(
          line,
        );
      if (fm !== null) {
        const [, modifier, name, , argText, file, lineNo, editText] = fm as unknown as string[];
        const args = argText === undefined ? undefined : splitArgs(argText);
        const isType = /^(type|lex|parse)\//.test(name as string);
        if (isType) {
          const atFile = lineNo === undefined ? undefined : (file as string);
          const atLine = lineNo === undefined ? (file === undefined ? undefined : Number(file)) : Number(lineNo);
          const matches = session.types.filter(
            (f) =>
              f.code === name &&
              (atLine === undefined || f.line === atLine) &&
              (atFile === undefined || f.file === atFile),
          );
          expectedCodes.push(...matches.map((f) => f.code + "@" + f.file + ":" + f.line));
          if (modifier === "no ") {
            if (matches.length > 0) {
              failures.push("unexpected " + name + " at " + matches.map((f) => f.file + ":" + f.line).join(", "));
            }
            continue;
          }
          if (matches.length === 0) {
            failures.push("expected " + line + "; type findings are " + describe(session.types));
            continue;
          }
          const wanted = [...(editText ?? "").matchAll(/edit\s+(\S+)\s+(".*?")(?=\s+edit|\s*$)/g)].map((m) => ({
            at: m[1] as string,
            replacement: quoted(m[2] as string),
          }));
          const got = (matches[0] as Finding).edits ?? [];
          if (wanted.length > 0 || got.length > 0) {
            const shown = got.map((e) => editText2(e, atFile !== undefined));
            const want = wanted.map((w) => w.at + " " + JSON.stringify(w.replacement));
            if (JSON.stringify(shown.sort()) !== JSON.stringify(want.sort())) {
              failures.push("edits of " + line + " are " + JSON.stringify(shown));
            }
          }
          continue;
        }
        const rows = all().filter(
          (f) =>
            f.name === name &&
            (modifier === "possible " ? f.possible : !f.possible) &&
            (args === undefined || args.every((a, i) => same(a, f.args[i]))) &&
            (lineNo === undefined || (f.file === file && f.line === Number(lineNo))),
        );
        if (modifier === "no ") {
          if (rows.length > 0) {
            failures.push("unexpected " + rows.map((r) => r.name + "(" + r.args.join(", ") + ")").join("; "));
          }
          continue;
        }
        if (rows.length === 0) {
          const near = all().filter((f) => f.name === name);
          failures.push(
            "expected " +
              line +
              (near.length === 0
                ? ""
                : "; found " +
                  near.map((r) => (r.possible ? "possible " : "") + r.name + "(" + r.args.join(", ") + ")").join("; ")),
          );
        }
        continue;
      }
      const vm = /^(.*)\s+is\s+(holds|fails|open|stale)(?:\s+because\s+([\w-]+))?\s*$/.exec(line);
      if (vm !== null) {
        const got = session.truth(vm[1] as string, homeHint);
        if (got !== vm[2]) {
          failures.push(line + ": got " + got);
        }
        continue;
      }
      failures.push("unread expectation: " + line);
    } catch (e) {
      failures.push(line + ": " + (e as Error).message);
    }
  }
  if (!partial) {
    for (const f of session.types) {
      if (f.severity === "lint") {
        continue;
      }
      const k = f.code + "@" + f.file + ":" + f.line;
      if (!expectedCodes.includes(k)) {
        failures.push("unexpected " + f.code + " at " + f.file + ":" + f.line + ": " + f.text);
      }
    }
    const named = new Set(
      expect.map((l) => /finding\s+([\w/-]+)/.exec(l)?.[1]).filter((x): x is string => x !== undefined),
    );
    for (const f of all()) {
      if (!f.possible && f.severity !== "lint" && !named.has(f.name)) {
        failures.push("unexpected finding " + f.name + "(" + f.args.join(", ") + ")");
      }
    }
  }
  return failures;
}

function editText2(
  e: { file: string; line: number; from: number; to: number; endLine?: number; replacement: string },
  withFile: boolean,
): string {
  const place =
    e.endLine === undefined ? e.line + ":" + e.from + "-" + e.to : e.line + ":" + e.from + "-" + e.endLine + ":" + e.to;
  return (withFile ? e.file + ":" : "") + place + " " + JSON.stringify(e.replacement);
}

function describe(findings: readonly Finding[]): string {
  return findings.length === 0 ? "none" : findings.map((f) => f.code + "@" + f.file + ":" + f.line).join(", ");
}

function splitArgs(text: string): string[] {
  if (text.trim() === "") {
    return [];
  }
  try {
    const out: string[] = [];
    let depth = 0;
    let cur = "";
    for (const t of tokenize(text)) {
      if (t.value === "(" || t.value === "[") {
        depth++;
      }
      if (t.value === ")" || t.value === "]") {
        depth--;
      }
      if (t.value === "," && depth === 0 && t.kind === "punct") {
        out.push(cur.trim());
        cur = "";
        continue;
      }
      cur += (t.spaced && cur !== "" ? " " : "") + (t.kind === "text" ? JSON.stringify(t.value) : t.value);
    }
    out.push(cur.trim());
    return out;
  } catch {
    return text.split(",").map((s) => s.trim());
  }
}

function same(expected: string, got: string | undefined): boolean {
  if (got === undefined) {
    return false;
  }
  const norm = (s: string): string => (s.startsWith('"') && s.endsWith('"') ? (JSON.parse(s) as string) : s);
  return norm(expected) === norm(got) || norm(expected).replace(/\s+/g, "") === norm(got).replace(/\s+/g, "");
}

/** A vocabulary's examples as cases. */
export function exampleCases(pack: Source, packs: Packs): { name: string; run: () => Outcome }[] {
  const vocabularies = usedBy(pack, packs);
  const probe = new Session(vocabularies, []);
  return probe.program.examples
    .filter((ex) => ex.file === pack.file)
    .map((ex) => ({
      name: ex.vocabulary + "/" + ex.name,
      run: (): Outcome => {
        const base = ex.body[0]?.indent ?? 0;
        const lines: string[] = [];
        const expect: string[] = [];
        let last = ex.line;
        for (const l of ex.body) {
          while (last + 1 < l.no) {
            lines.push("");
            last++;
          }
          last = l.no;
          const text = l.raw.slice(Math.min(base, l.indent));
          if (/^\s*expect\s/.test(text)) {
            expect.push(text.trim().replace(/^expect\s+/, ""));
            lines.push("");
          } else {
            lines.push(text);
          }
        }
        const doc: Source = { file: "example", text: lines.join("\n") + "\n" };
        const failures: string[] = [];
        try {
          const example: Ctx = { t: "ctx", kind: "example", args: [ex.name] };
          const domain = domainFor(packs, vocabularies);
          const named = lines.some((l) => /^in\s/.test(l));
          const home = (d: Source): Ctx | undefined => domain.home?.(d, [d]) ?? (named ? undefined : example);
          const session = new Session(vocabularies, [doc], { ...domain, home }, new Map());
          failures.push(...check(session, expect, true));
        } catch (e) {
          failures.push("the example does not load: " + (e as Error).stack);
        }
        return { name: ex.name, file: pack.file, passed: failures.length === 0, failures };
      },
    }));
}

/** A pack after every pack it uses, each once, the kernel first. */
function usedBy(pack: Source, packs: Packs): Source[] {
  const all = [packs.kernel, packs.world, packs.story, packs.prose, ...packs.others];
  const named = (name: string): Source | undefined =>
    all.find((p) => new RegExp("^vocabulary\\s+" + name.replace(/\./g, "\\.") + "@", "m").test(p.text));
  const out: Source[] = [];
  const visit = (p: Source): void => {
    if (out.includes(p)) {
      return;
    }
    const uses = /^uses\s+(.+)$/m.exec(p.text)?.[1] ?? "";
    for (const name of uses.split(",").map((u) => u.trim().split("@")[0] as string)) {
      const used = named(name);
      if (used !== undefined && used !== p) {
        visit(used);
      }
    }
    out.push(p);
  };
  visit(packs.kernel);
  visit(pack);
  return out;
}
