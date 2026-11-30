import { answerAsk, answerSolve, recordLines } from "./asking.ts";
import {
  answerBranches,
  answerCompare,
  answerReview,
  intoOf,
  refuseBlockedMerge,
  refuseStrayReserve,
  siblingsOf,
} from "./branches.ts";
import { answerBuild, answerSchedule, problemLine } from "./build.ts";
import { compileSource } from "./canon.ts";
import { answerPlot, answerProbes, answerWhy } from "./causes.ts";
import { answerContract } from "./contract.ts";
import {
  CANON_SUFFIXES,
  compileWorld,
  declaredWorlds,
  declarePlan,
  restatePlan,
  rowSignature,
  type SourcedCall,
  type SourceFile,
  type Testifies,
} from "./declare.ts";
import { ReaderRefusal, respond, respondError, VerbRefusal } from "./errors.ts";
import type {
  CauseInput,
  EnvelopeRequest,
  FactInput,
  FoldInput,
  LawInput,
  MergeInput,
  MomentInput,
  PlayInput,
  PredicateInput,
  ProbesInput,
  ReserveInput,
  ReviewInput,
  SetupInput,
} from "./inputs.ts";
import {
  answerGaps,
  answerKnows,
  answerMind,
  answerReading,
  answerReveals,
  answerSaid,
  answerStage,
  answerWall,
} from "./knowing.ts";
import { answerLaws, lawPlan, lawRefusal, momentRefusal } from "./laws.ts";
import { answerCut, answerLint, answerMove } from "./lint.ts";
import {
  causePlan,
  contributions,
  dropPlan,
  factPlan,
  forkPlan,
  importPlan,
  learnPlan,
  mergePlan,
  momentPlan,
  playPlan,
  predicatePlan,
  reservePlan,
  reserveRefusal,
  samePlan,
  scenePlan,
  setupPlan,
} from "./plans.ts";
import {
  answerAt,
  answerBrief,
  answerCheck,
  answerContradictions,
  answerHoles,
  answerOverview,
  answerStale,
  answerTimeline,
} from "./readers.ts";
import {
  causeRefusal,
  factRefusal,
  forkRefusal,
  importRefusal,
  learnRefusal,
  playRefusal,
  refuseBrokenPlay,
  refuseContradiction,
  refuseMomentLoop,
  refuseRespelledLaw,
  refuseRespelledPredicate,
  refuseStrayCause,
  sameRefusal,
  sceneRefusal,
} from "./refusals.ts";
import { ids, type ReaderCall, storedRows, type ViewRow } from "./rows.ts";
import { type Brought, readRecords, sourceSession } from "./stave.ts";
import { answerViewpoint } from "./viewpoint.ts";
import { Worlds, worldsListed } from "./worlds.ts";

type Readers = Record<string, (call: ReaderCall<never>, worlds: Worlds) => unknown>;

type Plan = (name: string, input: never) => unknown;

/** The envelope's one export for a world module named `name`. */
export function worldModule(name: string): (requestBytes: Uint8Array) => Uint8Array {
  const id = ids(name);
  const declared = contributions(name);
  const readers: Readers = {
    [id.at]: answerAt as Readers[string],
    [id.brief]: answerBrief as Readers[string],
    [id.stale]: answerStale as Readers[string],
    [id.overview]: answerOverview as Readers[string],
    [id.contradictions]: answerContradictions as Readers[string],
    [id.check]: answerCheck as Readers[string],
    [id.compare]: answerCompare as Readers[string],
    [id.knows]: answerKnows as Readers[string],
    [id.gaps]: answerGaps as Readers[string],
    [id.reveals]: answerReveals as Readers[string],
    [id.reading]: answerReading as Readers[string],
    [id.timeline]: answerTimeline as Readers[string],
    [id.holes]: answerHoles as Readers[string],
    [id.why]: answerWhy as Readers[string],
    [id.plot]: answerPlot as Readers[string],
    [id.probes]: ((call: ReaderCall<ProbesInput>, worlds: Worlds) => answerProbes(call, worlds, id)) as Readers[string],
    [id.mind]: answerMind as Readers[string],
    [id.stage]: answerStage as Readers[string],
    [id.wall]: answerWall as Readers[string],
    [id.said]: answerSaid as Readers[string],
    [id.laws]: answerLaws as Readers[string],
    [id.viewpoint]: answerViewpoint as Readers[string],
    [id.contract]: answerContract as Readers[string],
    [id.cut]: answerCut as Readers[string],
    [id.move]: answerMove as Readers[string],
    [id.lint]: answerLint as Readers[string],
  };
  const plans: Record<string, [Plan, (input: never) => string | null]> = {
    [id.momentVerb]: [momentPlan as Plan, momentRefusal as (input: never) => string | null],
    [id.lawVerb]: [lawPlan as Plan, lawRefusal as (input: never) => string | null],
    [id.factVerb]: [factPlan as Plan, factRefusal as (input: never) => string | null],
    [id.sceneVerb]: [scenePlan as Plan, sceneRefusal as (input: never) => string | null],
    [id.forkVerb]: [forkPlan as Plan, forkRefusal as (input: never) => string | null],
    [id.mergeVerb]: [mergePlan as Plan, () => null],
    [id.dropVerb]: [dropPlan as Plan, () => null],
    [id.learnVerb]: [learnPlan as Plan, learnRefusal as (input: never) => string | null],
    [id.importVerb]: [importPlan as Plan, importRefusal as (input: never) => string | null],
    [id.playVerb]: [playPlan as Plan, playRefusal as (input: never) => string | null],
    [id.sameVerb]: [samePlan as Plan, sameRefusal as (input: never) => string | null],
    [id.predicateVerb]: [predicatePlan as Plan, () => null],
    [id.causeVerb]: [causePlan as Plan, causeRefusal as (input: never) => string | null],
    [id.setupVerb]: [setupPlan as Plan, () => null],
    [id.reserveVerb]: [reservePlan as Plan, reserveRefusal as (input: never) => string | null],
  };
  type Check = (worlds: Worlds, input: never) => void;
  const checks: Record<string, Check> = {
    [id.factVerb]: ((worlds, input: FactInput) =>
      refuseContradiction(worlds.view(input.world, null), worlds.mine(input.world, null), input, id.factVerb)) as Check,
    [id.momentVerb]: ((worlds, input: MomentInput) => refuseMomentLoop(worlds.view(input.world, null), input)) as Check,
    [id.predicateVerb]: ((worlds, input: PredicateInput) =>
      refuseRespelledPredicate(worlds.view(input.world, null), input, id.predicateVerb)) as Check,
    [id.lawVerb]: ((worlds, input: LawInput) =>
      refuseRespelledLaw(worlds.view(input.world, null), input, id.lawVerb)) as Check,
    [id.causeVerb]: ((worlds, input: CauseInput) =>
      refuseStrayCause(worlds.view(input.world, null), input, id.causeVerb)) as Check,
    [id.setupVerb]: ((worlds, input: SetupInput) =>
      refuseStrayCause(worlds.view(input.world, null), input, id.setupVerb)) as Check,
    [id.mergeVerb]: ((worlds, input: MergeInput) => refuseBlockedMerge(worlds, input)) as Check,
    [id.reserveVerb]: ((worlds, input: ReserveInput) => refuseStrayReserve(worlds, input)) as Check,
    [id.playVerb]: ((worlds, input: PlayInput) => refuseBrokenPlay(worlds, input, id.factVerb)) as Check,
  };
  return (requestBytes) => {
    const request = JSON.parse(new TextDecoder().decode(requestBytes)) as EnvelopeRequest;
    if (request.contribution === "describe") {
      return respond(declared);
    }
    const scheduling = request.contribution === "reader" && request.id === id.schedule;
    const compiling =
      scheduling ||
      (request.contribution === "reader" && request.id === id.build) ||
      (request.contribution === "operation" && request.id === id.declareVerb);
    if (compiling) {
      const call = request.input as SourcedCall;
      const { sources } = call.arguments;
      if (sources.length === 0) {
        return respondError("invalid-input", call.arguments, "name the canon files or folders to read with --sources");
      }
      if (call.files === undefined && scheduling) {
        return respond({
          kind: "request",
          reads: sources.map((path) => ({ path, suffixes: CANON_SUFFIXES })),
        });
      }
      if (scheduling && call.files !== undefined) {
        const world =
          call.files.map((file) => compileSource(file.path, file.text).world).find((each) => each !== null) ??
          "timeline";
        const worlds = Worlds.of([{ id: id.query, input: { world }, rows: [] }]);
        return respond(answerSchedule(name, compileWorld(name, world, sources, call.files, worlds), worlds));
      }
      const { world } = call.arguments;
      try {
        const worlds = Worlds.of(call.answers);
        const missing = worlds.missing([world]);
        // A declare reads only the files it names, so it asks for them with the records.
        const own = request.contribution === "reader" || call.files !== undefined ? {} : { reads: sources.map(canon) };
        if (missing.length > 0) {
          return respond({
            kind: "request",
            queries: missing.map((each) => ({ id: id.query, input: { world: each } })),
            ...own,
          });
        }
        const view = worlds.view(world, null);
        if (call.files === undefined) {
          // A build places its findings in every file the world was read from.
          return respond(
            request.contribution === "reader"
              ? { kind: "request", reads: readsFor(sources, view), fills: [{ point: id.vocabulary, input: {} }] }
              : { kind: "request", ...own },
          );
        }
        const named = call.files.filter((file) => namedBy(sources, file.path));
        const { restate, over, of, testifies, at } = call.arguments as {
          readonly restate?: boolean;
          readonly over?: readonly string[];
          readonly of?: readonly string[];
          readonly testifies?: Testifies;
          readonly at?: readonly string[];
        };
        const restating = restate === true;
        const compile = () => compileWorld(name, world, sources, named, worlds, restating, over, of, testifies, at);
        if (request.contribution === "reader") {
          if (call.filled === undefined) {
            return respond({ kind: "request", fills: [{ point: id.vocabulary, input: {} }] });
          }
          const compilation = compile();
          const read = call.files;
          const placesOf = () => recordPlaces(name, world, view, read, named, worlds);
          const { checks } = call.arguments as { readonly checks?: readonly string[] };
          // A command line passes an option it was not given as an empty list.
          const only = checks === undefined || checks.length === 0 ? undefined : checks;
          return respond(answerBuild(name, compilation, worlds, named, call.filled, placesOf, only));
        }
        const compilation = compile();
        if (restating) {
          const plan = restatePlan(name, compilation) as { readonly attest: readonly unknown[] };
          return plan.attest.length === 0
            ? respondError(
                "invalid-input",
                { world },
                "no line of the files is new, held alike or read otherwise: nothing to restate",
              )
            : respond(plan);
        }
        if (compilation.problems.length > 0) {
          return respondError(
            "invalid-input",
            { world, problems: compilation.problems, next: [{ operation: id.build, input: { world, sources } }] },
            compilation.problems.length +
              " line(s) of the canon cannot be read, so nothing lands:\n" +
              compilation.problems.map(problemLine).join("\n"),
          );
        }
        if (compilation.landings.length === 0 && compilation.held.length === 0) {
          return respondError("invalid-input", { world }, "the files declare no statement: nothing to land");
        }
        return respond(declarePlan(name, compilation));
      } catch (error) {
        if (error instanceof ReaderRefusal) {
          return respondError("invalid-input", error.data, error.message);
        }
        throw error;
      }
    }
    const planned = request.contribution === "operation" ? plans[request.id] : undefined;
    if (planned !== undefined) {
      const [plan, refuse] = planned;
      const call = request.input as ReaderCall<{ readonly world: string }>;
      const input = call.arguments as never;
      const refused = refuse(input);
      if (refused !== null) {
        return respondError("invalid-input", input, refused);
      }
      const check = checks[request.id];
      if (check === undefined) {
        return respond(plan(name, input));
      }
      try {
        const worlds = Worlds.of(call.answers);
        const branch = (call.arguments as { readonly branch?: string }).branch;
        const missing = worlds.missing([call.arguments.world, ...(branch === undefined ? [] : [branch])]);
        if (missing.length > 0) {
          return respond({ kind: "request", queries: missing.map((world) => ({ id: id.query, input: { world } })) });
        }
        check(worlds, input);
        return respond(plan(name, input));
      } catch (error) {
        if (error instanceof VerbRefusal) {
          return respondError("invalid-input", { ...call.arguments, next: error.next }, error.message);
        }
        if (error instanceof ReaderRefusal) {
          return respondError("invalid-input", error.data, error.message);
        }
        throw error;
      }
    }
    if (request.contribution === "fold" && request.id === id.fold) {
      const { records } = request.input as { readonly records: readonly FoldInput[] };
      return respond({ answers: records.map((record) => storedRows(name, record)) });
    }
    if (request.contribution === "reader" && request.id === id.review) {
      const call = request.input as ReaderCall<ReviewInput>;
      const listing = call.answers.find((answer) => answer.id === id.forks);
      if (listing === undefined) {
        return respond({
          kind: "request",
          queries: [
            { id: id.forks, input: {} },
            { id: id.query, input: { world: call.arguments.world } },
          ],
        });
      }
      try {
        const worlds = Worlds.of(call.answers);
        const into = intoOf(worlds, call.arguments.world, call.arguments.into);
        const plans = call.arguments.plans === undefined ? [] : [call.arguments.plans];
        const missing = worlds.missing([call.arguments.world, into, ...plans, ...worldsListed(listing.rows)]);
        if (missing.length > 0) {
          return respond({ kind: "request", queries: missing.map((world) => ({ id: id.query, input: { world } })) });
        }
        const siblings = siblingsOf(worlds, into, call.arguments.world).filter((world) => !plans.includes(world));
        return respond(answerReview(call, worlds, siblings));
      } catch (error) {
        if (error instanceof ReaderRefusal) {
          return respondError("invalid-input", error.data, error.message);
        }
        throw error;
      }
    }
    if (request.contribution === "reader" && request.id === id.branches) {
      const call = request.input as ReaderCall<Record<string, never>>;
      const listing = call.answers.find((answer) => answer.id === id.forks);
      if (listing === undefined) {
        return respond({ kind: "request", queries: [{ id: id.forks, input: {} }] });
      }
      const worlds = Worlds.of(call.answers);
      const missing = worlds.missing(worldsListed(listing.rows));
      return missing.length > 0
        ? respond({ kind: "request", queries: missing.map((world) => ({ id: id.query, input: { world } })) })
        : respond(answerBranches(call, worlds));
    }
    if (request.contribution === "reader" && (request.id === id.ask || request.id === id.solve)) {
      return answerQuestion(name, request.id === id.ask, request.input as QuestionCall);
    }
    const answer = request.contribution === "reader" ? readers[request.id] : undefined;
    if (answer !== undefined) {
      const call = request.input as SourcedCall & {
        readonly arguments: { readonly against?: string; readonly sources?: readonly string[] };
      };
      const { sources = [], ...asked } = call.arguments;
      if (sources.length > 0 && call.files === undefined) {
        return respond({ kind: "request", reads: sources.map((path) => ({ path, suffixes: CANON_SUFFIXES })) });
      }
      try {
        const worlds = Worlds.of(call.answers);
        const named = [asked.world, ...(asked.against === undefined ? [] : [asked.against])];
        const missing = worlds.missing(named);
        if (missing.length > 0) {
          return respond({ kind: "request", queries: missing.map((world) => ({ id: id.query, input: { world } })) });
        }
        if (sources.length === 0) {
          return respond(answer(call as ReaderCall<never>, worlds));
        }
        const compilation = compileWorld(name, asked.world, sources, call.files ?? [], worlds);
        if (compilation.problems.length > 0) {
          return respondError(
            "invalid-input",
            {
              world: asked.world,
              problems: compilation.problems,
              next: [{ operation: id.build, input: { world: asked.world, sources } }],
            },
            compilation.problems.length +
              " line(s) of the canon cannot be read, so nothing is read from it:\n" +
              compilation.problems.map(problemLine).join("\n"),
          );
        }
        const declared = declaredWorlds(name, compilation, worlds);
        return respond(answer({ ...call, arguments: asked } as ReaderCall<never>, declared));
      } catch (error) {
        if (error instanceof ReaderRefusal) {
          return respondError("invalid-input", error.data, error.message);
        }
        throw error;
      }
    }
    return respondError(
      "unknown-contribution",
      { id: request.id, contribution: request.contribution },
      request.id + " names a contribution this module does not answer",
    );
  };
}

/** The canon a reader asks for: the files named, and the folders of the files that declared the
 * world's records, read whole so a file since removed is no refusal. */
function readsFor(sources: readonly string[], view: readonly ViewRow[]): { path: string; suffixes: string[] }[] {
  const folders = view.flatMap((row) => {
    if (row.declared === null) {
      return [];
    }
    const slash = row.declared.lastIndexOf("/");
    return [slash === -1 ? "." : row.declared.slice(0, slash)];
  });
  return [...new Set([...sources, ...folders])].map(canon);
}

function canon(path: string): { path: string; suffixes: string[] } {
  return { path, suffixes: CANON_SUFFIXES };
}

/** Whether a file read lies in a source named, as the folder read spells its path. */
function namedBy(sources: readonly string[], path: string): boolean {
  return sources.some((source) => {
    const s = source.replace(/^\.\/+/, "").replace(/\/+$/, "");
    return s === "" || s === "." || path === s || path.startsWith(s + "/");
  });
}

/** Each record of a view by where it stands in the files read beside the named ones: its line
 * while the file still says it, else the file that declared it. */
function recordPlaces(
  name: string,
  world: string,
  view: readonly ViewRow[],
  read: readonly SourceFile[],
  named: readonly SourceFile[],
  worlds: Worlds,
): Map<string, string> {
  const others = read.filter((file) => !named.includes(file));
  const places = others.length === 0 ? new Map<string, string>() : compileWorld(name, world, [], others, worlds).places;
  return new Map(
    view.flatMap((row) =>
      row.declared === null
        ? []
        : [[row.record, places.get(row.declared + "\u0000" + rowSignature(row)) ?? row.declared] as const],
    ),
  );
}

type QuestionCall = SourcedCall & {
  readonly arguments: {
    readonly world: string;
    readonly question: string;
    readonly limit?: number;
    readonly reads?: boolean;
  };
};

/** A question asked of the declared world's records, or of canon files as they would land. */
function answerQuestion(name: string, asking: boolean, call: QuestionCall): Uint8Array {
  const id = ids(name);
  const { sources = [], ...asked } = call.arguments;
  try {
    const worlds = Worlds.of(call.answers);
    const missing = worlds.missing([asked.world]);
    if (missing.length > 0) {
      return respond({ kind: "request", queries: missing.map((world) => ({ id: id.query, input: { world } })) });
    }
    const answer = asking ? answerAsk : answerSolve;
    if (sources.length === 0) {
      const view = worlds.view(asked.world, null);
      // Which predicates a question reads rests on no line, so it reads no file to place one.
      const placed = !(asking && asked.reads === true);
      if (placed && call.files === undefined && view.some((row) => row.declared !== null)) {
        return respond({ kind: "request", reads: readsFor([], view) });
      }
      const { session, printed } = readRecords(view, asked.world);
      const places = placed ? recordPlaces(name, asked.world, view, call.files ?? [], [], worlds) : new Map();
      return respond(answer(session, recordLines(printed, places), asked));
    }
    if (call.files === undefined) {
      return respond({ kind: "request", reads: readsFor(sources, worlds.view(asked.world, null)) });
    }
    const files = call.files.filter((file) => namedBy(sources, file.path));
    const compilation = compileWorld(name, asked.world, sources, files, worlds);
    if (compilation.problems.length > 0) {
      return respondError(
        "invalid-input",
        {
          world: asked.world,
          problems: compilation.problems,
          next: [{ operation: id.build, input: { world: asked.world, sources } }],
        },
        compilation.problems.length +
          " line(s) of the canon cannot be read, so nothing is asked of it:\n" +
          compilation.problems.map(problemLine).join("\n"),
      );
    }
    if (call.filled === undefined) {
      return respond({ kind: "request", fills: [{ point: id.vocabulary, input: {} }] });
    }
    const brought = call.filled.flatMap((fill) => fill.answers.map((each) => each.output as Brought));
    const view = worlds.view(asked.world, null);
    const places = recordPlaces(name, asked.world, view, call.files, files, worlds);
    const { session, lines } = sourceSession(compilation, files, brought, view, places);
    return respond(answer(session, lines, asked));
  } catch (error) {
    if (error instanceof ReaderRefusal) {
      return respondError("invalid-input", error.data, error.message);
    }
    throw error;
  }
}
