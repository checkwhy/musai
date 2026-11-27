import type { Declared, DeclaredKind, Problem, Statement } from "./canon.ts";
import { appendTo } from "./rows.ts";

/** The predicates a reified thing's own facts are stated by, and the kind each reads as. */
const OWN: Readonly<Record<string, DeclaredKind>> = {
  happens: "once",
  "takes-part": "many",
  witness: "many",
  misses: "many",
  covers: "many",
  keeper: "many",
  "closes-at": "fixed",
  clue: "many",
  "lie-of": "fixed",
  "lie-value": "fixed",
  teller: "many",
  "rule-when": "fixed",
  "rule-require": "fixed",
  "wanted-by": "fixed",
  "aims-at": "fixed",
  "wanted-until": "fixed",
  "given-up": "once",
};

/** A relation's subject as one name however its pair is ordered: `tom+ana` is `ana+tom`. */
function pairOf(subject: string): string {
  return subject.includes("+") ? subject.split("+").sort().join("+") : subject;
}

type Fact = Statement & { readonly kind: "fact" };

/** What the compiler hands on: statements the verbs land, and lines naming what is missing. */
export interface Lowered {
  readonly declared: Declared[];
  readonly problems: Problem[];
}

/** A clue's fact on its secret names its holder and the fragment held, in that order. */
export function clueValue(holder: string, fragment: string): string {
  return holder + ": " + fragment;
}

/** A clue fact's holder and fragment. */
export function clueOfValue(value: string): { readonly holder: string; readonly fragment: string } {
  const colon = value.indexOf(": ");
  return { holder: value.slice(0, colon), fragment: value.slice(colon + 2) };
}

/** Events, secrets and their clues, lies, rules, wants, relations' faces and named facts, written
 * as the facts, causes and learnings the verbs land: each such thing is a subject. */
export function lowered(declared: readonly Declared[]): Lowered {
  const problems: Problem[] = [];
  const out: Declared[] = [];
  const firstMoment = declared.find((at) => at.statement.kind === "moment")?.statement;
  const labels = new Map<string, Fact>();
  for (const at of declared) {
    const said = at.statement;
    if (said.kind === "fact" && said.label !== undefined) {
      if (labels.has(said.label)) {
        problems.push({ ...at, problem: "a fact is already named " + said.label });
      }
      labels.set(said.label, { ...said, subject: pairOf(said.subject) });
    }
  }
  const named = (at: Declared, label: string): Fact | null => {
    const fact = labels.get(label.slice(1));
    if (fact === undefined) {
      problems.push({ ...at, problem: "no fact is named " + label.slice(1) + ": give one ; name " + label.slice(1) });
      return null;
    }
    return fact;
  };
  const used = new Map<string, Declared>();
  const own = (at: Declared, subject: string, predicate: string, moment: string, value?: string): Declared => {
    if (!used.has(predicate)) {
      used.set(predicate, at);
    }
    return {
      ...at,
      statement: { kind: "fact", subject, predicate, at: moment, ...(value === undefined ? {} : { value }) },
    };
  };
  // The learning names the fact's value, so a predicate of many teaches that value, not the slot.
  const learns = (at: Declared, knower: string, fact: Fact, moment: string): Declared => ({
    ...at,
    statement: {
      kind: "learn",
      knower,
      subject: fact.subject,
      predicate: fact.predicate,
      at: moment,
      ...(fact.value === undefined ? {} : { value: fact.value }),
    },
  });
  const effects = new Map<string, Fact[]>();
  for (const at of declared) {
    const said = at.statement;
    if (said.kind === "fact" && said.by !== undefined) {
      appendTo(effects, said.by, said);
    }
  }
  for (const at of declared) {
    const said = at.statement;
    switch (said.kind) {
      case "fact": {
        const { label: _label, face, by, ...fact } = said;
        const subject = pairOf(fact.subject);
        out.push({ ...at, statement: { ...fact, subject, ...(face === "public" ? { voice: subject } : {}) } });
        if (face === "private") {
          const covered = subject + "/" + fact.predicate + (fact.value === undefined ? "" : "=" + fact.value);
          out.push(own(at, subject, "covers", fact.at, covered));
          out.push(...subject.split("+").map((member) => own(at, subject, "keeper", fact.at, member)));
        }
        if (by !== undefined && !declared.some((other) => isCauseOf(other.statement, fact))) {
          out.push({
            ...at,
            statement: {
              kind: "cause",
              subject,
              predicate: fact.predicate,
              at: fact.at,
              ...(fact.value === undefined ? {} : { value: fact.value }),
              because: [by + "/happens"],
              chance: false,
            },
          });
        }
        break;
      }
      case "learn": {
        const fact = said.value?.startsWith("@") ? named(at, said.value) : null;
        if (said.value?.startsWith("@") && fact === null) {
          break;
        }
        out.push({
          ...at,
          statement:
            fact === null
              ? { ...said, subject: pairOf(said.subject) }
              : {
                  ...said,
                  subject: fact.subject,
                  predicate: fact.predicate,
                  ...(fact.value === undefined ? {} : { value: fact.value }),
                },
        });
        break;
      }
      case "cause": {
        const because = said.because.flatMap((item) => {
          const at_ = item.lastIndexOf("@");
          if (at_ < 0 || (at_ > 0 && item[at_ - 1] !== ":")) {
            return [item];
          }
          const fact = named(at, item.slice(at_));
          return fact === null
            ? []
            : [
                item.slice(0, at_) +
                  fact.subject +
                  "/" +
                  fact.predicate +
                  (fact.value === undefined ? "" : "=" + fact.value),
              ];
        });
        out.push({ ...at, statement: { ...said, subject: pairOf(said.subject), because } });
        break;
      }
      case "event": {
        out.push(own(at, said.name, "happens", said.at));
        if (said.place !== undefined) {
          out.push({
            ...at,
            statement: { kind: "fact", subject: said.name, predicate: "in", at: said.at, value: said.place },
          });
        }
        out.push(...said.with.map((who) => own(at, said.name, "takes-part", said.at, who)));
        out.push(...said.sees.map((who) => own(at, said.name, "witness", said.at, who)));
        out.push(...said.misses.map((who) => own(at, said.name, "misses", said.at, who)));
        const happened: Fact = { kind: "fact", subject: said.name, predicate: "happens", at: said.at };
        for (const who of [...said.with, ...said.sees].filter((each) => !said.misses.includes(each))) {
          out.push(learns(at, who, happened, said.at));
          for (const fact of effects.get(said.name) ?? []) {
            out.push(learns(at, who, { ...fact, subject: pairOf(fact.subject) }, said.at));
          }
        }
        break;
      }
      case "secret":
        out.push(...said.covers.map((covered) => own(at, said.name, "covers", said.at, covered)));
        out.push(...said.keepers.map((who) => own(at, said.name, "keeper", said.at, who)));
        if (said.closesAt !== undefined) {
          out.push(own(at, said.name, "closes-at", said.at, said.closesAt));
        }
        break;
      case "clue":
        out.push(own(at, said.secret, "clue", said.at, clueValue(said.holder, said.fragment)));
        break;
      case "lie": {
        const subject = pairOf(said.subject);
        out.push(own(at, said.name, "lie-of", said.at, subject + "/" + said.predicate));
        out.push(own(at, said.name, "lie-value", said.at, said.value));
        out.push(...said.tellers.map((who) => own(at, said.name, "teller", said.at, who)));
        for (const who of said.audience) {
          out.push({
            ...at,
            statement: {
              kind: "learn",
              knower: who,
              subject,
              predicate: said.predicate,
              at: said.at,
              value: said.value,
              from: said.tellers[0] as string,
            },
          });
        }
        break;
      }
      case "rule": {
        const wrong = ruleProblem(said.when) ?? ruleProblem(said.require);
        if (wrong !== null) {
          problems.push({ ...at, problem: wrong });
          break;
        }
        if (firstMoment?.kind !== "moment") {
          problems.push({ ...at, problem: "a rule needs a moment declared first, to stand from" });
          break;
        }
        out.push(own(at, said.name, "rule-when", firstMoment.name, said.when));
        out.push(own(at, said.name, "rule-require", firstMoment.name, said.require));
        break;
      }
      case "want":
        out.push(own(at, said.name, "wanted-by", said.at, said.wanter));
        out.push(
          own(
            at,
            said.name,
            "aims-at",
            said.at,
            pairOf(said.subject) + "/" + said.predicate + (said.value === undefined ? "" : "=" + said.value),
          ),
        );
        if (said.by !== undefined) {
          out.push(own(at, said.name, "wanted-until", said.at, said.by));
        }
        if (!used.has("given-up")) {
          used.set("given-up", at);
        }
        break;
      default:
        out.push(at);
    }
  }
  const declaredPredicates = new Set(
    declared.flatMap((at) => (at.statement.kind === "predicate" ? [at.statement.name] : [])),
  );
  const synthesized = [...used]
    .filter(([predicate]) => !declaredPredicates.has(predicate))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([predicate, at]) => ({
      ...at,
      statement: { kind: "predicate" as const, name: predicate, shape: OWN[predicate] as DeclaredKind },
    }));
  return { declared: [...synthesized, ...out], problems };
}

function isCauseOf(
  statement: Statement,
  fact: { readonly subject: string; readonly predicate: string; readonly at: string },
): boolean {
  return (
    statement.kind === "cause" &&
    statement.subject === fact.subject &&
    statement.predicate === fact.predicate &&
    statement.at === fact.at
  );
}

/** One condition of a rule: a fact holding, a belief held, two subjects in one place, or not. */
type Condition =
  | {
      readonly form: "fact";
      readonly subject: string;
      readonly predicate: string;
      readonly value: string | null;
      readonly not: boolean;
    }
  | {
      readonly form: "knows";
      readonly knower: string;
      readonly subject: string;
      readonly predicate: string;
      readonly not: boolean;
    }
  | { readonly form: "with"; readonly a: string; readonly b: string; readonly not: boolean };

function conditionsOf(text: string): Condition[] {
  return text
    .split(/\s+and\s+/)
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .map((part) => {
      const not = part.startsWith("not ");
      const body = not ? part.slice(4).trim() : part;
      const knows = /^(\S+)\s+knows\s+(.+)\.([^.\s]+)$/.exec(body);
      if (knows !== null) {
        return {
          form: "knows",
          knower: knows[1] as string,
          subject: knows[2] as string,
          predicate: knows[3] as string,
          not,
        };
      }
      const together = /^(\S+)\s+with\s+(\S+)$/.exec(body);
      if (together !== null) {
        return { form: "with", a: together[1] as string, b: together[2] as string, not };
      }
      const equals = body.indexOf("=");
      const slot = (equals < 0 ? body : body.slice(0, equals)).trim();
      const dot = slot.lastIndexOf(".");
      return {
        form: "fact",
        subject: slot.slice(0, dot),
        predicate: slot.slice(dot + 1),
        value: equals < 0 ? null : body.slice(equals + 1).trim(),
        not,
      };
    });
}

/** Where a rule's text is wrong, the reason. */
function ruleProblem(text: string): string | null {
  for (const condition of conditionsOf(text)) {
    if (condition.form === "fact" && (condition.subject === "" || condition.predicate === "")) {
      return "a condition reads s.p = v, s.p, k knows s.p, a with b, or not before any of them";
    }
  }
  return null;
}
