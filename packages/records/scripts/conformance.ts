import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLOCK_SUBJECT,
  type ClaimTypeDeclaration,
  CURRENT_SCHEMA_VERSIONS,
  canonicalBytes,
  hexOfRecordId,
  inlineSubject,
  invarianceConditions,
  isRecordId,
  namedSubject,
  parseReceiptsSection,
  RECORD_KINDS,
  REFERENCE_TABLE,
  type RecordKind,
  RUNNER_VERSION,
  readEntryFor,
  recordId,
  sentenceBindingLine,
  sentenceChecks,
  sentenceDigest,
  slotFor,
} from "../src/index.js";

export const CONFORMANCE_DIR = fileURLToPath(new URL("../../../conformance", import.meta.url));

const VECTORS_PATH = fileURLToPath(new URL("../src/canonical/vectors.json", import.meta.url));

/** A concrete path with every array index written as `[*]`, the form the table's paths take. */
function normalise(path: string): string {
  return path.replace(/\[\d+\]/g, "[*]");
}

function isUnder(path: string, subtree: string): boolean {
  return path === subtree || path.startsWith(`${subtree}.`) || path.startsWith(`${subtree}[`);
}

/** What the table says a normalised path of a kind holds. */
export function classifyPath(
  kind: RecordKind,
  path: string,
): "reference" | "non-reference" | "blob" | "opaque" | "unlisted" {
  const table = REFERENCE_TABLE.kinds[kind];
  const at = normalise(path);
  if (table.references.some((reference) => reference.path === at && reference.grammar === undefined)) {
    return "reference";
  }
  if (table.nonReferences.some((entry) => entry.path === at)) {
    return "non-reference";
  }
  if (table.blobs.some((entry) => entry.path === at)) {
    return "blob";
  }
  if (table.opaque.some((entry) => isUnder(at, entry.path))) {
    return "opaque";
  }
  return "unlisted";
}

/**
 * Every string in a record that is a record id in its entirety, with its
 * normalised path and a copy of the record with that one string replaced.
 */
export function idShapedStrings(
  record: unknown,
): { path: string; replace: (value: string) => Record<string, unknown> }[] {
  const found: { path: string; replace: (value: string) => Record<string, unknown> }[] = [];
  function walk(value: unknown, path: string, rebuild: (next: unknown) => unknown): void {
    if (typeof value === "string") {
      if (isRecordId(value)) {
        found.push({ path: normalise(path), replace: (next) => rebuild(next) as Record<string, unknown> });
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((entry, index) => {
        walk(entry, `${path}[${index}]`, (next) => rebuild(value.map((item, at) => (at === index ? next : item))));
      });
      return;
    }
    if (value !== null && typeof value === "object") {
      for (const [key, entry] of Object.entries(value)) {
        walk(entry, `${path}.${key}`, (next) => rebuild({ ...(value as Record<string, unknown>), [key]: next }));
      }
    }
  }
  walk(record, "$", (next) => next);
  return found;
}

interface Vector {
  readonly name: string;
  readonly input: unknown;
}

/** The kernel's canonical vectors, each with its canonical text and id. */
export function canonicalCorpus(): { name: string; input: unknown; canonical: string; id: string }[] {
  const vectors = JSON.parse(readFileSync(VECTORS_PATH, "utf8")) as Vector[];
  return vectors.map((vector) => ({
    name: vector.name,
    input: vector.input,
    canonical: new TextDecoder().decode(canonicalBytes(vector.input)),
    id: recordId(vector.input),
  }));
}

/** A 32-bit generator with a fixed seed, so the corpus is the same on every machine. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const AWKWARD_NUMBERS = [
  0,
  -0,
  1,
  -1,
  0.1,
  0.2,
  0.30000000000000004,
  1e21,
  1e-7,
  1e-6,
  123456789012345680000,
  5e-324,
  -5e-324,
  1.7976931348623157e308,
  2 ** 53,
  2 ** 53 - 1,
  -(2 ** 53),
  2 ** 53 + 2,
  4.35,
  0.000001,
  333333333.3333333,
  1e-323,
  9.999999999999999e22,
  1e23,
];

/** Characters chosen for how differently escaping, encoding and UTF-16 ordering treat them. */
const AWKWARD_CHARACTERS = [
  "a",
  "Z",
  "0",
  " ",
  '"',
  "\\",
  "/",
  "\b",
  "\f",
  "\n",
  "\r",
  "\t",
  "\u0000",
  "\u0001",
  "\u001f",
  "\u007f",
  "\u0080",
  "é",
  "ß",
  "ÿ",
  "Ā",
  " ",
  " ",
  "﻿",
  "￿",
  "ﬀ",
  "中",
  "😀",
  "𝄞",
  "\u{10ffff}",
  "\u{1f600}",
  "€",
];

function randomNumber(next: () => number): number {
  const pick = next();
  if (pick < 0.3) {
    return AWKWARD_NUMBERS[Math.floor(next() * AWKWARD_NUMBERS.length)]!;
  }
  if (pick < 0.55) {
    return Math.floor((next() - 0.5) * 2 ** Math.floor(next() * 60));
  }
  const mantissa = (next() - 0.5) * 2;
  const exponent = Math.floor(next() * 630) - 320;
  const value = scaled(mantissa, exponent);
  return Number.isFinite(value) ? value : mantissa;
}

/** One correctly rounded parse: `**` is not correctly rounded on every platform, so the corpus
 * would differ by machine. A mantissa printed with its own exponent folds it in. */
function scaled(mantissa: number, exponent: number): number {
  const [digits, own = "0"] = String(mantissa).split("e");
  return Number(`${digits}e${Number(own) + exponent}`);
}

function randomString(next: () => number): string {
  const length = Math.floor(next() * 8);
  let text = "";
  for (let index = 0; index < length; index += 1) {
    text += AWKWARD_CHARACTERS[Math.floor(next() * AWKWARD_CHARACTERS.length)]!;
  }
  return text;
}

function randomValue(next: () => number, depth: number): unknown {
  const pick = next();
  if (depth > 3 || pick < 0.35) {
    const leaf = next();
    if (leaf < 0.4) {
      return randomNumber(next);
    }
    if (leaf < 0.8) {
      return randomString(next);
    }
    return leaf < 0.87 ? true : leaf < 0.93 ? false : null;
  }
  if (pick < 0.6) {
    return Array.from({ length: Math.floor(next() * 5) }, () => randomValue(next, depth + 1));
  }
  const object: Record<string, unknown> = {};
  const size = Math.floor(next() * 6);
  for (let index = 0; index < size; index += 1) {
    object[randomString(next)] = randomValue(next, depth + 1);
  }
  return object;
}

/** A spelling of a number other than the canonical one that parses to the same double. */
function spellNumber(value: number, next: () => number): string {
  const pick = next();
  if (Object.is(value, -0)) {
    return pick < 0.5 ? "-0" : "-0.0e0";
  }
  if (pick < 0.3) {
    return String(value);
  }
  if (pick < 0.6) {
    return value.toPrecision(17);
  }
  if (pick < 0.85) {
    return value.toExponential(16).replace("e+", pick < 0.7 ? "E+" : "e");
  }
  return Number.isInteger(value) && Math.abs(value) < 1e21 ? `${value}.000` : String(value);
}

function spellString(text: string, next: () => number): string {
  let spelled = '"';
  for (const character of text) {
    if (character === '"' || character === "\\") {
      spelled += `\\${character}`;
    } else if (character.charCodeAt(0) < 0x20 || next() < 0.2) {
      const upper = next() < 0.5;
      for (let index = 0; index < character.length; index += 1) {
        const hex = character.charCodeAt(index).toString(16).padStart(4, "0");
        spelled += `\\u${upper ? hex.toUpperCase() : hex}`;
      }
    } else if (character === "/" && next() < 0.5) {
      spelled += "\\/";
    } else {
      spelled += character;
    }
  }
  return `${spelled}"`;
}

/** Surrogate pairs are escaped as pairs or written whole, never split, since both sides refuse a
 * lone surrogate. */
function spell(value: unknown, next: () => number): string {
  const gap = next() < 0.3 ? " " : "";
  if (typeof value === "number") {
    return spellNumber(value, next);
  }
  if (typeof value === "string") {
    return spellString(value, next);
  }
  if (Array.isArray(value)) {
    return `[${gap}${value.map((entry) => spell(entry, next)).join(`,${gap}`)}${gap}]`;
  }
  if (value !== null && typeof value === "object") {
    const members = Object.entries(value).map(
      ([key, entry]) => `${spellString(key, next)}${gap}:${gap}${spell(entry, next)}`,
    );
    return `{${gap}${members.join(`,${gap}`)}${gap}}`;
  }
  return JSON.stringify(value);
}

export const DIFFERENTIAL_SEED = 20260929;
export const DIFFERENTIAL_COUNT = 3000;

/** Texts come from the value, never parsed back: V8's JSON.parse, warmed on a key `"\\"`, misreads
 * a later `"\u001f"`. */
export function differentialCorpus(
  seed: number,
  count: number,
): { seed: number; count: number; cases: { name?: string; text: string; canonical: string; id: string }[] } {
  const next = mulberry32(seed);
  const row = (value: unknown) => ({
    text: spell(value, next),
    canonical: new TextDecoder().decode(canonicalBytes(value)),
    id: recordId(value),
  });
  const random = Array.from({ length: count }, () => row(randomValue(next, 0)));
  const records = readingRecords().map(({ name, record }) => ({ name, ...row(record) }));
  return { seed, count, cases: [...random, ...records] };
}

/** The claim type the frozen claims are minted as, which a reader of the vectors registers. */
export const FROZEN_CLAIM_TYPE: ClaimTypeDeclaration = {
  type: "conformance.frozen/claim@1",
  identityDimensions: ["subject"],
};

const AT = "2026-01-01T00:00:00.000Z";
const KEY = "key:SHA256:Wvg1P7BiLh3uNN2N0Ujsg8lHAAxsPBdB0kxKgQlTuuE";

function frozenRecords(): { name: string; record: Record<string, unknown> }[] {
  const conditions = { subject: "the parser", platform: "linux" };
  const claim = {
    kind: "claim",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
    type: FROZEN_CLAIM_TYPE.type,
    about: ["urn:example:parser"],
    slot: slotFor(FROZEN_CLAIM_TYPE, conditions),
    conditions,
    canonical: { statement: "the parser accepts every caf\u00e9 it is given" },
    rendering: "The parser accepts every caf\u00e9 it is given.",
    evidence: [],
    exclusiveGroup: null,
    supersedes: [],
  };
  const run = {
    kind: "run",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "run",
    determinism: "nondeterministic",
    performer: { kind: "runner", version: RUNNER_VERSION },
    recipe: {
      command: ["node", "--test"],
      workingDirectory: "/work",
      environment: {},
      declared: [],
      substrates: [],
      isolation: "hygiene",
    },
    observation: {
      resolved: [],
      isolationHeld: "hygiene",
      binaries: [],
      bindings: [],
      output: "ok\n",
      outputLossy: false,
      exitCode: 0,
      scrubbed: [],
      startedAt: AT,
      finishedAt: AT,
      reads: [],
      cost: {},
    },
    supersedes: [],
  };
  const attestation = {
    kind: "attestation",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.attestation,
    subject: recordId(claim),
    principal: KEY,
    principalClass: "person",
    via: "tty",
    purpose: "made",
    at: AT,
    trust: "ab".repeat(20),
    supersedes: [],
  };
  return [
    { name: "claim", record: claim },
    { name: "claim-salted", record: { ...claim, salt: "5e".repeat(32) } },
    { name: "run", record: run },
    {
      name: "run-measured",
      record: {
        ...run,
        observation: {
          ...run.observation,
          cost: { cpuMs: "1200", tokens: "3", money: { amount: "0.25", currency: "EUR" } },
        },
      },
    },
    {
      name: "run-timed-out",
      record: {
        ...run,
        recipe: { ...run.recipe, deadlineSeconds: 30 },
        observation: { ...run.observation, exitCode: 265, timedOut: true },
      },
    },
    { name: "attestation-by-key", record: attestation },
    {
      name: "attestation-superseding",
      record: { ...attestation, supersedes: [recordId(attestation)] },
    },
  ];
}

function reading(fields: Record<string, unknown>): Record<string, unknown> {
  return { kind: "reading", schemaVersion: CURRENT_SCHEMA_VERSIONS.reading, ...fields };
}

/** The claim type the invariance claim is minted as, which a reader of the corpus registers. */
export const INVARIANCE_CLAIM_TYPE: ClaimTypeDeclaration = {
  type: "conformance.reading/invariance@1",
  identityDimensions: ["rule", "defends"],
};

/** A reading of each subject form, a later reading of one, the clock reading, a receipt and an
 * evaluation citing them by id, an invariance claim defending the receipt, a refusal, adoptions. */
export function readingRecords(): { name: string; record: Record<string, unknown> }[] {
  const readings = [
    {
      name: "reading of an image",
      record: reading({
        subject: namedSubject("conformance.probe", "image", ["python:3.12-slim"], "manifest-list-digest"),
        value: `sha256:${"9a".repeat(32)}`,
      }),
    },
    {
      name: "reading of a registry version",
      record: reading({
        subject: namedSubject("conformance.probe", "pypi", { name: "requests" }, "latest-version"),
        value: "2.32.3",
      }),
    },
    {
      name: "reading of an inline probe",
      record: reading({
        subject: inlineSubject(["uname", "-r"], "conformance.probe/line"),
        value: "6.18.44",
      }),
    },
    {
      name: "reading of a parsed file",
      record: reading({
        subject: namedSubject("conformance.probe", "file", ["pyproject.toml"], "requires-python"),
        value: { requires: ">=3.9", share: 0.875, wheels: ["cp312", "py3"] },
      }),
    },
    {
      name: "reading of an absent subject",
      record: reading({ subject: inlineSubject(["true"], "conformance.probe/line"), value: null }),
    },
  ];
  const clock = reading({ subject: CLOCK_SUBJECT, value: AT });
  const later = reading({ ...readings[2]!.record, value: "6.18.45" });
  const receipt = {
    kind: "run",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "run",
    determinism: "nondeterministic",
    performer: { kind: "runner", version: RUNNER_VERSION },
    recipe: {
      command: ["pytest", "-q"],
      workingDirectory: "/work",
      environment: {},
      declared: [],
      substrates: [],
      isolation: "container",
    },
    observation: {
      resolved: [],
      isolationHeld: "container",
      binaries: [],
      bindings: [],
      output: "1 passed\n",
      outputLossy: false,
      exitCode: 0,
      scrubbed: [],
      startedAt: AT,
      finishedAt: AT,
      reads: readings.map(({ record }) => readEntryFor(recordId(record))),
      cost: {},
    },
    supersedes: [],
  };
  const evaluation = {
    kind: "run",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.run,
    runKind: "evaluation",
    determinism: "deterministic",
    performer: { kind: "runner", version: RUNNER_VERSION },
    recipe: {
      command: ["evaluate", "conformance.probe/passes", recordId({ conformance: "a slot" })],
      substrates: [{ name: "rule", digest: { sha256: hexOfRecordId(recordId({ conformance: "a rule" })) } }],
    },
    observation: {
      output: '{"label":"holds"}',
      reads: [readEntryFor(recordId(receipt)), readEntryFor(recordId(clock))],
      cost: {},
    },
    supersedes: [],
  };
  const conditions = invarianceConditions({
    rule: "conformance.probe/docs-only",
    defends: recordId(receipt),
    covers: { moves: [{ from: recordId(readings[2]!.record), to: recordId(later) }] },
  });
  const invariance = {
    kind: "claim",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.claim,
    type: INVARIANCE_CLAIM_TYPE.type,
    about: ["urn:example:parser"],
    slot: slotFor(INVARIANCE_CLAIM_TYPE, conditions),
    conditions,
    canonical: { statement: "only the inline probes moved under the receipt" },
    rendering: "Only the inline probes moved under the receipt.",
    evidence: [],
    exclusiveGroup: null,
    supersedes: [],
  };
  const refusal = {
    kind: "refusal",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.refusal,
    action: "merge.floor@1",
    rule: "floor.refs",
    actor: KEY,
    target: { uri: "git:refs/pull/7/head", digest: { gitCommit: "7".repeat(40) } },
    reason: "the merge floor admits no claim resting on a reading another machine made",
    policy: { uri: "trust:policy/merge-floor.json", digest: { gitCommit: "c0ffee".padEnd(40, "0") } },
    supersedes: [],
  };
  const adopted = [readings[0]!.record, readings[1]!.record].map(({ subject }) => String(subject)).sort();
  const adoption = {
    kind: "adoption",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.adoption,
    claims: [{ claim: recordId(invariance), subjects: adopted, trace: recordId(readings[2]!.record) }],
    supersedes: [],
  };
  const withdrawal = {
    kind: "adoption",
    schemaVersion: CURRENT_SCHEMA_VERSIONS.adoption,
    claims: [],
    supersedes: [recordId(adoption)],
  };
  return [
    ...readings,
    { name: "later reading of the inline probe", record: later },
    { name: "clock reading", record: clock },
    { name: "receipt reading through readings", record: receipt },
    { name: "evaluation reading the clock", record: evaluation },
    { name: "invariance claim defending the receipt", record: invariance },
    { name: "refusal by policy", record: refusal },
    { name: "adoption of a claim's traced inputs", record: adoption },
    { name: "adoption withdrawing it", record: withdrawal },
  ];
}

/** One record of each kind whose bytes are frozen, at its current version, with its text and id. */
export function frozenCorpus(): {
  claimType: ClaimTypeDeclaration;
  cases: { name: string; kind: string; record: Record<string, unknown>; canonical: string; id: string }[];
} {
  const cases = frozenRecords().map(({ name, record }) => ({
    name,
    kind: String(record["kind"]),
    record,
    canonical: new TextDecoder().decode(canonicalBytes(record)),
    id: recordId(record),
  }));
  return { claimType: FROZEN_CLAIM_TYPE, cases };
}

const ANCHORED = recordId({ conformance: "an anchored receipt" });
const ANCHORED_LABEL = ANCHORED.slice("sha256:".length, "sha256:".length + 12);
const SELECTED_LABEL = `${ANCHORED_LABEL}:musai.core/numbers@1:exit code`;

function anchoredText(body: string, receipts: readonly string[]): string {
  return `${body}\n\n## Receipts\n\n${receipts.join("\n")}\n`;
}

const definition = (label: string): string => `[^${label}]: ${ANCHORED}`;
const binding = (label: string, sentence: string): string => sentenceBindingLine(label, sentenceDigest(sentence));

/** Artifact texts, each written to catch one way a second reading of the binding grammar drifts. */
function anchorTexts(): { name: string; text: string }[] {
  const label = ANCHORED_LABEL;
  return [
    {
      name: "bound and unchanged",
      text: anchoredText(`It reproduces on 6.4.1.[^${label}]`, [
        definition(label),
        binding(label, "It reproduces on 6.4.1."),
      ]),
    },
    {
      name: "bound, then rewritten",
      text: anchoredText(`It reproduces on 6.5.0.[^${label}]`, [
        definition(label),
        binding(label, "It reproduces on 6.4.1."),
      ]),
    },
    { name: "no binding line", text: anchoredText(`It reproduces.[^${label}]`, [definition(label)]) },
    { name: "no receipts section", text: `It reproduces.[^${label}]\n` },
    {
      name: "whitespace collapsed and references removed",
      text: anchoredText(`Intro.\n\n  It\treproduces[^${label}]   on\n6.4.1.[^${SELECTED_LABEL}]  `, [
        definition(label),
        definition(SELECTED_LABEL),
        binding(label, "It reproduces on 6.4.1."),
        binding(SELECTED_LABEL, "It reproduces on 6.4.1."),
      ]),
    },
    {
      name: "carriage returns",
      text: `It reproduces\r\non 6.4.1.[^${label}]\r\n \t\r\nAfter.\r\n\r\n## Receipts\r\n\r\n${definition(label)}\r\n${binding(label, "It reproduces on 6.4.1.")}\r\n`,
    },
    {
      name: "one label in two paragraphs",
      text: anchoredText(`First.[^${label}]\n\nSecond[^${label}] and again.[^${label}]`, [
        definition(label),
        binding(label, "First.\nSecond and again."),
      ]),
    },
    {
      name: "a label bound twice",
      text: anchoredText(`One.[^${label}]`, [definition(label), binding(label, "One."), binding(label, "One.")]),
    },
    {
      name: "binding lines read only as written",
      text: anchoredText(`One.[^${label}]`, [
        definition(label),
        ` ${binding(label, "One.")}`,
        binding(label, "One.").replace("sentence", "Sentence"),
      ]),
    },
    {
      name: "a binding line in the body",
      text: anchoredText(`${binding(label, "One.")}\n\nOne.[^${label}]`, [definition(label)]),
    },
    {
      name: "trailing blanks after a binding line",
      text: anchoredText(`One.[^${label}]`, [definition(label), `${binding(label, "One.")} \t`]),
    },
    {
      name: "decomposed text and spaces that are not blanks",
      text: anchoredText(`Cafe\u0301\u00a0au\u2028lait.[^${label}]`, [
        definition(label),
        binding(label, "Cafe\u0301\u00a0au\u2028lait."),
      ]),
    },
    {
      name: "a heading after a lone carriage return",
      text: `One.[^${label}]\r## Receipts\r\r${definition(label)}\r${binding(label, "One.")}\r`,
    },
    {
      name: "a heading after a line separator",
      text: `One.[^${label}]\u2028## Receipts\n\n${definition(label)}\n${binding(label, "One.")}\n`,
    },
    {
      name: "a definition after a paragraph separator",
      text: `One.[^${label}]\n\n## Receipts\u2029${definition(label)}\u2029\n${binding(label, "One.")}\n`,
    },
    {
      name: "unicode spaces around the heading and a definition",
      text: `One.[^${label}]\n\n## Receipts\u3000\u00a0\ufeff\n\n[^${label}]:\u00a0${ANCHORED}\u2003\n${binding(label, "One.")}\n`,
    },
    {
      name: "a heading with text after it on its line, then one alone",
      text: `One.[^${label}]\n\n## Receipts of a kind\n\n## Receipts\n\n${definition(label)}\n${binding(label, "One.")}\n`,
    },
    {
      name: "a next line is no line end",
      text: `One.[^${label}]\u0085## Receipts\n\n${definition(label)}\n`,
    },
    {
      name: "a definition's id on the next line",
      text: `One.[^${label}]\n\n## Receipts\n\n[^${label}]:\n${ANCHORED}\n${binding(label, "One.")}\n`,
    },
    {
      name: "a definition in the body is no reference",
      text: anchoredText(`[^${label}]: not a reference\n\nOne.[^${label}]`, [
        definition(label),
        binding(label, "One."),
      ]),
    },
  ];
}

/** Each anchor text with every footnote it references, its sentence, digest, binding and check. */
export function anchorCorpus(): {
  cases: {
    name: string;
    text: string;
    anchors: {
      label: string;
      fullId: string | null;
      sentence: string;
      digest: string;
      bound: string | null;
      checked: boolean;
    }[];
  }[];
} {
  return {
    cases: anchorTexts().map(({ name, text }) => {
      const cited = parseReceiptsSection(text);
      return {
        name,
        text,
        anchors: [...sentenceChecks(text)].map(([label, check]) => ({
          label,
          fullId: cited.get(label) ?? null,
          sentence: check.sentence,
          digest: check.digest,
          bound: check.bound,
          checked: check.checked,
        })),
      };
    }),
  };
}

/** Every file of the corpus by its name under conformance/, with the exact text written there. */
export function conformanceFiles(): Map<string, string> {
  const asFile = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
  return new Map([
    ["canonical.json", asFile(canonicalCorpus())],
    ["differential.json", asFile(differentialCorpus(DIFFERENTIAL_SEED, DIFFERENTIAL_COUNT))],
    ["references.json", asFile(REFERENCE_TABLE)],
    ["frozen.json", asFile(frozenCorpus())],
    ["anchors.json", asFile(anchorCorpus())],
  ]);
}

/** Writes the corpus under a directory, creating it where absent. */
export function writeConformance(dir: string): void {
  mkdirSync(dir, { recursive: true });
  for (const [name, text] of conformanceFiles()) {
    writeFileSync(join(dir, name), text);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeConformance(CONFORMANCE_DIR);
  process.stdout.write(`wrote ${RECORD_KINDS.length} kind tables and the corpus to ${CONFORMANCE_DIR}\n`);
}
