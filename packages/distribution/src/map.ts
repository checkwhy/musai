import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Distribution, flagSpelling, type NamedManifest } from "@musai/api-core";
import { openIndexProvider } from "@musai/fold";
import { KERNEL_POINT_TABLE } from "@musai/modules";
import { GIT_STORE, packageRootFrom } from "@musai/store";

/** Where a new thing belongs: asked in order, the first yes decides. */
export const PLACEMENT: readonly { readonly ask: string; readonly answer: string }[] = [
  {
    ask: "Does a kernel part, a point or a module's contribution already do it?",
    answer: "Use it. A gap in it is a change to that part, never a second thing beside it.",
  },
  {
    ask: "Is it machinery that claims, evidence, records, runs or modules need in any domain, or a way for modules to compose?",
    answer: "Kernel: a part or a kernel point, named for what it does everywhere. A lint refuses a domain word in it.",
  },
  {
    ask: "Must it exist before a workspace opens, or perform I/O that no module may?",
    answer:
      "A driver: one implementation of a kernel interface (a store, an index), chosen before the workspace opens. It is never stored as a record.",
  },
  {
    ask: "Is it a model that two named domains would share unchanged, as facts over time and who knows them serve fiction and incident drills alike?",
    answer: "A shared module the distribution ships, which declares the points its domains fill.",
  },
  {
    ask: "Does it name one domain's things?",
    answer:
      "That domain's module, at a point that exists; where none fits, the module that owns the model declares one.",
  },
  {
    ask: "Is it how an agent works: a procedure, a loop, when to stop and ask?",
    answer: "A skill shipped beside the module, never code.",
  },
  {
    ask: "Is it one author's taste or one project's content?",
    answer: "That project's own files, never musai.",
  },
];

/** What each kernel point lets a module add, one entry for every point the kernel ships. */
export const POINT_PURPOSES: Readonly<Record<string, string>> = {
  rule: "settles a claim that names it, from the runs it describes and their outputs",
  parser: "turns a run's output into what a rule or an expectation reads",
  slot: "a setting: a schema and a default, which the project's configuration may assign",
  subscription: "answers an event the kernel fires, such as a claim put or a run recorded, with needs",
  requirement: "a binary the module's runs need, which `doctor` checks",
  operation: "a verb that writes: it plans, and the kernel performs the plan",
  reader: "a verb that writes nothing: a sentence and its data over the module's queries",
  point: "a point of the module's own, which other modules fill",
  "claim-type": "a claim type, its identity dimensions and the schema its payload satisfies",
  dimension: "a dimension of conditions: its ordering, hierarchy and expansion",
  fold: "a table and the pure row function the kernel folds every record through",
  query: "a read-only statement over the module's tables, answered from the fold",
  expectation: "a named predicate over evidence the declarative rule may invoke",
  "claim-template": "one claim drafted for every item of a set: a glob, a query's rows or a list",
};

export interface MapPart {
  readonly dir: string;
  readonly name: string;
  readonly role: string;
  readonly holds: string;
}

export interface MapContribution {
  readonly kind: string;
  readonly id: string;
  readonly documentation: string;
}

export interface MapModule {
  readonly name: string;
  /** The repository package that builds it; absent for a module only this workspace holds. */
  readonly dir?: string;
  readonly from: "shipped" | "in the repository" | "installed";
  readonly contributions: readonly MapContribution[];
}

export interface MapPoint {
  readonly name: string;
  readonly role: string;
  readonly purpose: string;
  /** The module declaring it; absent for a kernel point. */
  readonly declaredBy?: string;
  readonly filledBy: readonly { readonly module: string; readonly count: number }[];
}

export interface ArchitectureMap {
  readonly distribution: string;
  readonly version: string;
  readonly placement: typeof PLACEMENT;
  readonly parts: readonly MapPart[];
  readonly points: readonly MapPoint[];
  readonly modules: readonly MapModule[];
  readonly drivers: readonly { readonly seam: string; readonly options: readonly string[] }[];
  readonly verbs: { readonly top: readonly string[]; readonly lab: readonly string[] };
}

interface BuiltMap {
  readonly parts: readonly MapPart[];
  readonly modules: readonly (Omit<MapModule, "from"> & { readonly dir: string; readonly shipped: boolean })[];
}

async function builtMap(): Promise<BuiltMap> {
  const path = join(packageRootFrom(import.meta.url), "dist", "artefacts", "map.json");
  return JSON.parse(await readFile(path, "utf8")) as BuiltMap;
}

/** The map of this build, and of the modules a workspace has installed where one stands. */
export async function architectureMap(
  distribution: Distribution,
  installed: readonly NamedManifest[],
): Promise<ArchitectureMap> {
  const built = await builtMap();
  const modules = new Map<string, MapModule>();
  for (const each of built.modules) {
    modules.set(each.name, {
      name: each.name,
      dir: each.dir,
      from: each.shipped ? "shipped" : "in the repository",
      contributions: each.contributions,
    });
  }
  for (const { moduleName, manifest } of installed) {
    const known = modules.get(moduleName);
    modules.set(moduleName, {
      name: moduleName,
      ...(known?.dir === undefined ? {} : { dir: known.dir }),
      from: "installed",
      contributions: manifest.contributions.map(({ kind, id, documentation }) => ({ kind, id, documentation })),
    });
  }
  const listed = [...modules.values()];
  const filling = (point: string) =>
    listed
      .map((module) => ({
        module: module.name,
        count: module.contributions.filter((each) => each.kind === point).length,
      }))
      .filter((each) => each.count > 0);
  const kernelPoints: MapPoint[] = KERNEL_POINT_TABLE.map((point) => ({
    name: point.name,
    role: point.role,
    purpose: POINT_PURPOSES[point.name] as string,
    filledBy: filling(point.name),
  }));
  const declaredPoints: MapPoint[] = listed.flatMap((module) =>
    module.contributions
      .filter((each) => each.kind === "point")
      .map((each) => ({
        name: each.id,
        role: "declared",
        purpose: each.documentation,
        declaredBy: module.name,
        filledBy: filling(each.id),
      })),
  );
  const verbs = [...distribution.registry.entries()].map(([key, descriptor]) => ({
    key,
    spelled: [
      descriptor.cli.group,
      descriptor.cli.verb,
      descriptor.cli.selectedBy?.map((flag) => `--${flagSpelling(descriptor.cli, flag)}`).join("|"),
    ]
      .filter((each) => each !== undefined)
      .join(" "),
  }));
  const isPublic = (key: string) => distribution.publicOperations?.has(key) ?? true;
  return {
    distribution: distribution.name,
    version: distribution.version,
    placement: PLACEMENT,
    parts: built.parts,
    points: [...kernelPoints, ...declaredPoints],
    modules: listed,
    drivers: [
      { seam: "store", options: [(distribution.store ?? GIT_STORE).name] },
      { seam: "index", options: [openIndexProvider().name] },
    ],
    verbs: {
      top: verbs.filter((each) => isPublic(each.key)).map((each) => each.spelled),
      lab: verbs.filter((each) => !isPublic(each.key)).map((each) => each.spelled),
    },
  };
}

const ROLE_HEADINGS: readonly [string, string][] = [
  ["kernel-side", "Kernel: generic, names no domain (a lint refuses a domain word in it)"],
  ["distribution", "Distribution: the verbs and semantics of one product on the kernel"],
  ["surface", "Surfaces: generic over any distribution"],
  ["content", "Modules: every domain's things, through the points below"],
];

function counted(contributions: readonly MapContribution[]): string {
  const counts = new Map<string, number>();
  for (const each of contributions) {
    counts.set(each.kind, (counts.get(each.kind) ?? 0) + 1);
  }
  return [...counts].map(([kind, count]) => count + " " + kind).join(", ");
}

/** The map as a person or a model reads it top to bottom. */
export function renderMap(map: ArchitectureMap, command: string): string {
  const lines: string[] = [];
  lines.push(`${map.distribution} ${map.version}: its architecture, read from this build`);
  lines.push("");
  lines.push("Where a new thing belongs. Ask in order; the first yes decides:");
  map.placement.forEach((step, index) => {
    lines.push(`  ${index + 1}. ${step.ask}`);
    lines.push(`     ${step.answer}`);
  });
  for (const [role, heading] of ROLE_HEADINGS) {
    const parts = map.parts.filter((part) => part.role === role);
    lines.push("");
    lines.push(heading + ":");
    const width = Math.max(...parts.map((part) => part.dir.length));
    for (const part of parts) {
      lines.push(`  ${part.dir.padEnd(width)}  ${part.holds}`);
    }
  }
  lines.push("");
  lines.push("Contribution points: what a module can add. data is read from the fold, invoke is called:");
  const width = Math.max(...map.points.map((point) => point.name.length));
  for (const point of map.points) {
    const filled =
      point.filledBy.length === 0
        ? "filled by none yet"
        : "filled by " + point.filledBy.map((each) => `${each.module} (${each.count})`).join(", ");
    const declared = point.declaredBy === undefined ? point.role : "declared by " + point.declaredBy;
    lines.push(`  ${point.name.padEnd(width)}  ${declared}: ${point.purpose}; ${filled}`);
  }
  lines.push("");
  lines.push("Modules, and what each contributes:");
  for (const module of map.modules) {
    const where = module.dir === undefined ? module.from : `${module.from}, packages/${module.dir}`;
    lines.push(`  ${module.name} (${where}): ${counted(module.contributions) || "nothing"}`);
  }
  lines.push("");
  lines.push("Drivers: implementations of a kernel interface, chosen before a workspace opens (a store or index");
  lines.push("is the one this process uses; a host is any it may use):");
  for (const driver of map.drivers) {
    lines.push(`  ${driver.seam}: ${driver.options.join(", ")}`);
  }
  lines.push("");
  lines.push(`Verbs: ${map.verbs.top.length} at the top (${command} --help), ${map.verbs.lab.length} under lab`);
  lines.push(`(${command} lab --help); a module's own verbs are ${command} <module> <verb>, once installed.`);
  lines.push("");
  lines.push(`${command} map --json gives all of it as data, every contribution with its documentation.`);
  return lines.join("\n");
}
