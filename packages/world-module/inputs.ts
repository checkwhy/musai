import type { Readings } from "./canon.ts";

export interface EnvelopeRequest {
  readonly contribution: string;
  readonly id: string;
  readonly input: unknown;
}

export interface FoldInput {
  readonly kind: string;
  readonly record: Readonly<Record<string, unknown>>;
}

export interface MomentInput {
  readonly world: string;
  readonly name: string;
  readonly after?: readonly string[];
  readonly within?: string;
  readonly telling?: boolean;
  readonly on?: string;
  readonly gap?: string;
  readonly gaps?: Readonly<Record<string, string>>;
  readonly lasts?: string;
  readonly retract?: boolean;
  readonly declared?: string;
}

export interface FactInput {
  readonly world: string;
  readonly subject: string;
  readonly predicate: string;
  readonly at: string;
  readonly value?: string;
  readonly multi?: boolean;
  readonly add?: string;
  readonly note?: string;
  readonly until?: string;
  readonly correct?: boolean;
  readonly retract?: boolean;
  readonly source?: string;
  readonly voice?: string;
  readonly cites?: string;
  readonly declared?: string;
}

/** One claim a sentence of prose makes about the world, as a model extracted it. */
export interface StatedInput {
  readonly sentence: string;
  readonly subject: string;
  readonly predicate: string;
  readonly value?: string;
  readonly voice?: string;
  readonly denies?: boolean;
  readonly change?: boolean;
  readonly actor?: string;
  readonly implied?: boolean;
  readonly at?: string;
}

/** A claim of prose as a scene records it: every field present. */
export interface Stated {
  readonly sentence: string;
  readonly subject: string;
  readonly predicate: string;
  readonly value: string | null;
  readonly voice: string | null;
  readonly denies: boolean;
  readonly change: boolean;
  readonly actor: string | null;
  readonly implied: boolean;
  readonly at: string | null;
}

export interface ForkInput {
  readonly world: string;
  readonly base: readonly string[];
  readonly question?: string;
}

export interface MergeInput {
  readonly world: string;
  readonly branch: string;
  readonly only?: readonly string[];
  readonly keep?: readonly string[];
  readonly yield?: readonly string[];
  readonly allow?: readonly string[];
  readonly over?: string;
}

export interface ReviewInput {
  readonly world: string;
  readonly into?: string;
  readonly only?: readonly string[];
  readonly keep?: readonly string[];
  readonly yield?: readonly string[];
  readonly allow?: readonly string[];
  readonly plans?: string;
  readonly report?: boolean;
}

export interface ReserveInput {
  readonly world: string;
  readonly slot: string;
  readonly from?: string;
  readonly note?: string;
  readonly lift?: boolean;
}

export interface DropInput {
  readonly world: string;
}

export interface CompareInput {
  readonly world: string;
  readonly against?: string;
  readonly at?: string;
}

/** How a predicate may move through story time; one never declared changes freely. */
export type PredicateKind = "changes" | "moves" | "fixed" | "once" | "many" | "amount";

/** Two names for one subject, or one predicate, of a world: every read takes the alias as `as`. */
export interface SameInput {
  readonly world: string;
  readonly subject?: string;
  readonly predicate?: string;
  readonly as: string;
  readonly note?: string;
  readonly declared?: string;
}

export interface PredicateInput {
  readonly world: string;
  readonly name: string;
  readonly kind: PredicateKind;
  readonly means?: string;
  readonly assume?: "open";
  readonly covered?: string;
  readonly readings?: Readings;
  readonly retract?: boolean;
  readonly declared?: string;
}

/** How a law binds the world: travel between places, time kept since an origin, a bound on a
 * number, or one holding requiring others. */
export type LawForm = "travel" | "elapsed" | "bound" | "requires";

export interface Route {
  readonly from: string;
  readonly to: string;
  readonly takes: string;
  readonly oneway?: boolean;
}

export interface LawInput {
  readonly world: string;
  readonly name: string;
  readonly form: LawForm;
  readonly predicate: string;
  readonly routes?: readonly Route[];
  readonly apart?: string;
  readonly since?: string;
  readonly unit?: string;
  readonly least?: string;
  readonly most?: string;
  readonly value?: string;
  readonly needs?: readonly string[];
  readonly excludes?: readonly string[];
  readonly where?: readonly string[];
  readonly means?: string;
  readonly retract?: boolean;
  readonly declared?: string;
}

export interface LawsInput {
  readonly world: string;
  readonly law?: string;
  readonly scene?: string;
  readonly at?: string;
  readonly states?: readonly StatedInput[];
}

export interface ReadingInput {
  readonly world: string;
  readonly knower?: readonly string[];
}

export interface SceneInput {
  readonly world: string;
  readonly name: string;
  readonly at: string;
  readonly order?: string;
  readonly reads?: readonly string[];
  readonly states?: readonly StatedInput[];
  readonly source?: string;
  readonly asOf?: number;
  readonly relies?: readonly string[];
  readonly asks?: readonly string[];
  readonly hints?: readonly string[];
  readonly reveals?: readonly string[];
  readonly declared?: string;
  readonly before?: readonly string[];
  readonly after?: readonly string[];
  readonly keeps?: readonly string[];
  readonly pov?: string;
  readonly retract?: boolean;
}

/** Why a fact comes to hold at a moment: the facts and the beliefs acted on that bring it about. */
export interface CauseInput {
  readonly world: string;
  readonly subject: string;
  readonly predicate: string;
  readonly at: string;
  readonly value?: string;
  readonly because?: readonly string[];
  readonly chance?: boolean;
  readonly note?: string;
  readonly source?: string;
  readonly retract?: boolean;
  readonly declared?: string;
}

/** A fact the telling plants for later, which some later cause or action is owed to use. */
export interface SetupInput {
  readonly world: string;
  readonly subject: string;
  readonly predicate: string;
  readonly at: string;
  readonly value?: string;
  readonly note?: string;
  readonly source?: string;
  readonly retract?: boolean;
  readonly declared?: string;
}

/** A book's worth of moments, facts and scenes for one world, landed in one plan or not at all. */
export interface ImportInput {
  readonly world: string;
  readonly moments?: readonly Omit<MomentInput, "world">[];
  readonly facts?: readonly (Omit<FactInput, "world"> & { readonly readFrom?: readonly string[] })[];
  readonly scenes?: readonly Omit<SceneInput, "world">[];
  readonly causes?: readonly (Omit<CauseInput, "world"> & { readonly readFrom?: readonly string[] })[];
  readonly setups?: readonly (Omit<SetupInput, "world"> & { readonly readFrom?: readonly string[] })[];
  readonly learns?: readonly (Omit<LearnInput, "world"> & { readonly readFrom?: readonly string[] })[];
  readonly same?: readonly (Omit<SameInput, "world"> & { readonly readFrom?: readonly string[] })[];
}

/** One move of play: what it makes hold and who learns what, all at one moment. */
export interface PlayInput {
  readonly world: string;
  readonly at: string;
  readonly facts: readonly Omit<FactInput, "world" | "at">[];
  readonly learns?: readonly Omit<LearnInput, "world" | "at">[];
}

export interface LearnInput {
  readonly world: string;
  readonly knower: string;
  readonly subject: string;
  readonly predicate: string;
  readonly at: string;
  readonly value?: string;
  readonly from?: string;
  readonly source?: string;
  readonly retract?: boolean;
  readonly declared?: string;
}

export interface KnowsInput {
  readonly world: string;
  readonly knower: string;
  readonly at?: string;
  readonly told?: string;
  readonly scene?: string;
  readonly full?: boolean;
}

/** Where a character is asked from: a moment, or a landed scene's. */
export interface MindInput {
  readonly world: string;
  readonly knower: string;
  readonly at?: string;
  readonly scene?: string;
  readonly full?: boolean;
}

export interface StageInput extends MindInput {
  readonly commons?: readonly string[];
}

export interface SaidInput extends MindInput {
  readonly text?: string;
  readonly states?: readonly StatedInput[];
}

export interface GapsInput {
  readonly world: string;
  readonly scene?: string;
  readonly at?: string;
  readonly told?: string;
  readonly knower?: readonly string[];
}

export interface RevealsInput {
  readonly world: string;
  readonly subject?: string;
  readonly predicate?: string;
}

export interface TimelineInput {
  readonly world: string;
  readonly subject?: string;
  readonly knower?: string;
  readonly at?: string;
  readonly full?: boolean;
}

export interface HolesInput {
  readonly world: string;
  readonly knower?: string;
}

export interface WhyInput {
  readonly world: string;
  readonly subject: string;
  readonly predicate: string;
  readonly at?: string;
}

export interface PlotInput {
  readonly world: string;
  readonly kind?: readonly string[];
}

export interface ProbesInput {
  readonly world: string;
  readonly from?: readonly string[];
}

export interface ViewpointInput {
  readonly world: string;
  readonly knower: string;
}

export interface CheckInput {
  readonly world: string;
  readonly knower?: string;
  readonly hindsight?: string;
  readonly strict?: boolean;
  readonly scene?: string;
  readonly from?: string;
  readonly at?: string;
  readonly text?: string;
  readonly states?: readonly StatedInput[];
}

export interface AtInput {
  readonly world: string;
  readonly at: string;
  readonly subject?: string;
  readonly full?: boolean;
}

export interface BriefInput {
  readonly world: string;
  readonly at?: string;
  readonly scene?: string;
  readonly reads?: readonly string[];
  readonly full?: boolean;
}

export interface ContractInput {
  readonly world: string;
  readonly scene?: string;
}

export interface StaleInput {
  readonly world: string;
  readonly subject?: string;
  readonly predicate?: string;
  readonly contradicted?: boolean;
}

export interface OverviewInput {
  readonly world: string;
}

export interface ContradictionsInput {
  readonly world: string;
  readonly subject?: string;
}
