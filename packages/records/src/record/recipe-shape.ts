export interface RecipeProblem {
  readonly code: "recipe.program" | "recipe.environment";
  readonly detail: string;
}

/** A program a recipe names is found by name among the tools it declares, never by a path, so a
 * receiver's `PATH` decides what runs and the shown command is the one that runs. */
const PROGRAM_NAME = /^[A-Za-z0-9_][A-Za-z0-9._+-]*$/;

/** What decides whether a recipe may set a variable, one table both verifiers read: a portable
 * name, none the kernel sets, and no prefix a steering family starts with. */
export const RECIPE_ENVIRONMENT_RULE = {
  /** POSIX's portable form, so a lower-case setting or an exported shell function never passes. */
  settable: "^[A-Z_][A-Z0-9_]*$",
  kernelSet: ["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "LANG", "LC_ALL", "TZ"],
  /** What a loader, shell, interpreter, package manager, toolchain or TLS stack reads to choose
   * what runs, loads or is trusted, as prefixes, so a member invented later is refused too. */
  steering: [
    "LD_",
    "DYLD_",
    "BASH_",
    "ZSH",
    "SHELL",
    "PS[0-9]",
    "IFS$",
    "ENV$",
    "CDPATH$",
    "PROMPT_COMMAND$",
    "GCONV_",
    "LOCPATH$",
    "NLSPATH$",
    "LC_",
    "MALLOC_",
    "GLIBC_",
    "XDG_",
    "GIT_",
    "SSH_",
    "GNUPG",
    "GPG_",
    "NODE_",
    "NPM_",
    "YARN_",
    "PNPM_",
    "COREPACK_",
    "BUN_",
    "DENO_",
    "PYTHON",
    "PIP_",
    "UV_",
    "PYTEST_",
    "VIRTUAL_ENV$",
    "CONDA",
    "PERL",
    "RUBY",
    "GEM_",
    "BUNDLE_",
    "JAVA_",
    "_JAVA_",
    "JDK_",
    "CLASSPATH$",
    "MAVEN_",
    "GRADLE_",
    "GO[A-Z]",
    "CGO_",
    "CARGO_",
    "RUSTC",
    "RUSTUP_",
    "RUSTDOC",
    "CC$",
    "CXX$",
    "CPP$",
    "LD$",
    "AR$",
    "AS$",
    "MAKE",
    "[A-Z_]*FLAGS$",
    "PKG_CONFIG",
    "DOCKER_",
    "CONTAINER",
    "PODMAN_",
    "BUILDAH_",
    "HOSTALIASES$",
    "RESOLV_",
    "SSL_",
    "OPENSSL_",
    "CURL_",
    "[A-Z_]*PROXY$",
    "EDITOR$",
    "VISUAL$",
    "PAGER$",
    "LESS",
    "MANPATH$",
    "HIST",
    "LUA_",
    "TCL",
    "R_",
    "JULIA_",
    "DOTNET_",
    "COMPlus_",
  ],
} as const;

const SETTABLE_NAME = new RegExp(RECIPE_ENVIRONMENT_RULE.settable);
const KERNEL_SET = new Set<string>(RECIPE_ENVIRONMENT_RULE.kernelSet);
const STEERING_FAMILIES = new RegExp(`^(?:${RECIPE_ENVIRONMENT_RULE.steering.join("|")})`);

/** Why a recipe may not set `name`, or `null` where it may: what the receiver checks of each
 * variable a received recipe sets, whatever the sender's workspace allowed. */
export function unsettableName(name: string): string | null {
  if (!SETTABLE_NAME.test(name)) {
    return "is no portable name of upper-case letters, digits and underscores";
  }
  if (KERNEL_SET.has(name)) {
    return "is set by the kernel for every run";
  }
  return STEERING_FAMILIES.test(name) ? "steers what a runtime loads or which program runs" : null;
}

/** What in a recipe's own words would run something other than the command it shows: a program
 * named by a path or holding what a shell reads, or a variable it may not set. */
export function recipeProblems(recipe: unknown): RecipeProblem[] {
  const shape = typeof recipe === "object" && recipe !== null ? (recipe as Record<string, unknown>) : {};
  const problems: RecipeProblem[] = [];
  const program = Array.isArray(shape["command"]) ? shape["command"][0] : undefined;
  if (typeof program !== "string" || !PROGRAM_NAME.test(program)) {
    problems.push({ code: "recipe.program", detail: "its program is no bare name a declared tool answers to" });
  }
  const environment =
    typeof shape["environment"] === "object" && shape["environment"] !== null ? Object.keys(shape["environment"]) : [];
  const declared = Array.isArray(shape["declared"])
    ? shape["declared"].flatMap((entry: unknown) => {
        const name =
          typeof entry === "object" && entry !== null ? (entry as Record<string, unknown>)["name"] : undefined;
        return typeof name === "string" ? [name] : [];
      })
    : [];
  const refused = [...new Set([...environment, ...declared])].sort().flatMap((name) => {
    const why = unsettableName(name);
    return why === null ? [] : [`${name}, which ${why}`];
  });
  if (refused.length > 0) {
    problems.push({ code: "recipe.environment", detail: `it sets ${refused.join("; ")}` });
  }
  return problems;
}
