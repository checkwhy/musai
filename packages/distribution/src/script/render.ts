import { type PinnedImage, shellWord } from "@musai/run";

/** A file the script writes before it runs: its path in the tree, git's mode for it, its bytes. */
export interface ScriptFile {
  readonly path: string;
  readonly mode: string;
  readonly bytes: Uint8Array;
}

/** How a run answers: by its exit code, or by the value its last printed line reads. */
export type ScriptAnswer =
  | { readonly kind: "exit"; readonly yes: number; readonly no: readonly number[] }
  | { readonly kind: "value"; readonly expect: string; readonly within?: string };

/** One recipe as the script runs it. `tree` indexes the plan's trees; `null` runs in the
 * receiver's own checkout of the repository the check ran in. */
export interface ScriptRun {
  readonly command: readonly string[];
  readonly workingDirectory: string;
  readonly environment: Readonly<Record<string, string>>;
  /** Bound names the run was handed, each with its value as recorded. */
  readonly plain: readonly { readonly name: string; readonly value: string }[];
  /** Secret names, whose value only the receiver's environment can hand. */
  readonly secrets: readonly string[];
  readonly tree: number | null;
  readonly images: readonly PinnedImage[];
  readonly deadlineSeconds: number;
  readonly answer: ScriptAnswer;
}

export interface ScriptMember {
  readonly target: string | null;
  readonly check: ScriptRun;
  readonly control?: { readonly target: string; readonly run: ScriptRun; readonly expects: "holds" | "fails" };
  /** What the claim read when the script was made. */
  readonly recorded: "holds" | "fails" | "open";
}

export interface ScriptPlan {
  readonly statement: string;
  readonly checkedAt: string;
  /** Who made the script, named in its header; `null` leaves it unsaid. */
  readonly made: string | null;
  readonly members: readonly ScriptMember[];
  readonly trees: readonly (readonly ScriptFile[])[];
  /** The commit a run in the receiver's checkout was recorded at, where one runs there. */
  readonly checkout?: { readonly commit: string; readonly clean: boolean };
  readonly programs: readonly string[];
  readonly engine: "docker" | "podman" | null;
  /** What the check read beyond its files and images, as read; the script reads none again. */
  readonly readings: readonly string[];
}

/** Variables an engine finds its daemon by, handed through since they choose no answer. */
const ENGINE_PASSED = [
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_CONFIG",
  "DOCKER_CERT_PATH",
  "DOCKER_TLS_VERIFY",
  "CONTAINER_HOST",
  "CONTAINERS_CONF",
  "XDG_RUNTIME_DIR",
];

const DECODER = new TextDecoder("utf-8", { fatal: true });

/** The text a heredoc reproduces byte for byte, or `null` where only base64 does. */
function heredocText(bytes: Uint8Array): string | null {
  if (bytes.length === 0 || bytes[bytes.length - 1] !== 0x0a || bytes.includes(0)) {
    return null;
  }
  try {
    return DECODER.decode(bytes);
  } catch {
    return null;
  }
}

/** A delimiter no line of `text` equals. */
function delimiterFor(text: string): string {
  const lines = new Set(text.split("\n"));
  let delimiter = "END_OF_FILE";
  for (let n = 1; lines.has(delimiter); n += 1) {
    delimiter = `END_OF_FILE_${n}`;
  }
  return delimiter;
}

function parentsOf(paths: readonly string[]): string[] {
  const parents = new Set<string>();
  for (const path of paths) {
    const at = path.lastIndexOf("/");
    if (at > 0) {
      parents.add(path.slice(0, at));
    }
  }
  return [...parents].sort();
}

/** Base64 in lines a shell word holds comfortably. */
function base64Lines(bytes: Uint8Array): string[] {
  const text = Buffer.from(bytes).toString("base64");
  const lines: string[] = [];
  for (let at = 0; at < text.length; at += 76) {
    lines.push(text.slice(at, at + 76));
  }
  return lines;
}

function fileLines(file: ScriptFile): string[] {
  const at = `"$1"/${shellWord(file.path)}`;
  if (file.mode === "120000") {
    return [`  ln -s ${shellWord(new TextDecoder().decode(file.bytes))} ${at}`];
  }
  const mode = file.mode === "100755" ? [`  chmod 755 ${at}`] : [];
  if (file.bytes.length === 0) {
    return [`  : > ${at}`, ...mode];
  }
  const text = heredocText(file.bytes);
  if (text === null) {
    return [`  unbase64 > ${at} <<'END_OF_FILE'`, ...base64Lines(file.bytes), "END_OF_FILE", ...mode];
  }
  const delimiter = delimiterFor(text);
  return [`  cat > ${at} <<'${delimiter}'`, ...text.slice(0, -1).split("\n"), delimiter, ...mode];
}

function treeFunction(files: readonly ScriptFile[], index: number): string[] {
  const parents = parentsOf(files.map(({ path }) => path));
  return [
    `tree_${index + 1}() {`,
    `  mkdir -p "$1"${parents.map((parent) => ` "$1"/${shellWord(parent)}`).join("")}`,
    ...files.flatMap(fileLines),
    "}",
  ];
}

/** The words a run's answer is said in: a check holds or not, a control answers as it must. */
const CHECK_WORDS = "holds 'does not hold'";
const CONTROL_WORDS = "'as the control must' 'not as the control must'";

function answerLine(answer: ScriptAnswer, words: string): string {
  return answer.kind === "exit"
    ? `  answer_exit ${answer.yes} ${shellWord(answer.no.join(" "))} ${words}`
    : `  answer_value ${shellWord(answer.expect)} ${shellWord(answer.within ?? "")} ${words}`;
}

function assignment(name: string, value: string): string {
  return shellWord(`${name}=${value}`);
}

/** The function that runs one recipe and leaves its answer in `answered`: yes, no or undecided. */
function runFunction(run: ScriptRun, index: number, engine: ScriptPlan["engine"], control: boolean): string[] {
  const where =
    run.tree === null
      ? ["  checkout_top || { answered=undecided; return; }", '  tree="$top"']
      : [`  tree="$dir/tree"`, `  tree_${run.tree + 1} "$tree"`];
  const pins = run.images.map(
    ({ tagged, reference, pulled }) =>
      `  pin_image ${shellWord(tagged)} ${shellWord(reference)} ${pulled ? 1 : 0} || { answered=undecided; return; }`,
  );
  const secrets = run.secrets.map((name) => `  needs_secret ${name} || { answered=undecided; return; }`);
  const handed = [
    ...Object.entries(run.environment).map(([name, value]) => assignment(name, value)),
    ...run.plain.map(({ name, value }) => assignment(name, value)),
    ...(run.images.length === 1 ? [assignment("MUSAI_IMAGE", run.images[0]!.reference)] : []),
    ...run.images.map(({ variable, reference }) => assignment(variable, reference)),
  ];
  const secretsHanded = run.secrets.map((name) => `"${name}=$${name}"`);
  const passed =
    engine === null
      ? []
      : [
          `    for name in ${ENGINE_PASSED.join(" ")}; do`,
          // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template
          '      if eval "[ -n \\"\\${$name+x}\\" ]"; then eval "set -- \\"\\$@\\" \\"$name=\\${$name}\\""; fi',
          "    done",
          // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template
          '    [ -z "${DOCKER_CONFIG+x}" ] && [ -d "${HOME-}/.docker" ] && set -- "$@" DOCKER_CONFIG="$HOME/.docker"',
        ];
  return [
    `run_${index + 1}() {`,
    `  say "\\$ ${quotedText(run.command.map(shellWord).join(" "))}"`,
    `  dir="$scratch/run_${index + 1}"`,
    '  mkdir -p "$dir/home" "$dir/tmp" "$dir/xdg-config" "$dir/xdg-cache" "$dir/xdg-data" "$dir/xdg-state"',
    ...where,
    ...pins,
    ...secrets,
    "  (",
    `    cd "$tree"/${shellWord(run.workingDirectory)} || exit 127`,
    '    set -- PATH="$PATH" HOME="$dir/home" TMPDIR="$dir/tmp" TEMP="$dir/tmp" TMP="$dir/tmp" \\',
    '      XDG_CONFIG_HOME="$dir/xdg-config" XDG_CACHE_HOME="$dir/xdg-cache" XDG_DATA_HOME="$dir/xdg-data" \\',
    '      XDG_STATE_HOME="$dir/xdg-state" SSH_AUTH_SOCK= GIT_CONFIG_NOSYSTEM=1 \\',
    '      GIT_CONFIG_GLOBAL="$dir/unwritten-global-config" LANG=C LC_ALL=C TZ=UTC',
    ...passed,
    `    exec env -i "$@"${[...handed, ...secretsHanded].map((word) => ` ${word}`).join("")} ${run.command.map(shellWord).join(" ")}`,
    '  ) >"$dir/out" 2>"$dir/err" </dev/null &',
    `  await $! ${run.deadlineSeconds}`,
    '  cat "$dir/out" "$dir/err"',
    answerLine(run.answer, control ? CONTROL_WORDS : CHECK_WORDS),
    "}",
  ];
}

/** Text a double-quoted shell word holds as it reads, nothing in it expanded. */
function quotedText(text: string): string {
  return text.replace(/[\\"$`]/g, (character) => `\\${character}`);
}

/** The utilities every script runs with, whatever its check declared: a receiver lacking one would
 * read a deadline or an answer that never happened. */
const SCRIPT_UTILITIES = ["awk", "cat", "env", "mkdir", "mktemp", "rm", "sleep"];

const HELPERS = `say() { printf '%s\\n' "$*" >&2; }

unbase64() {
  if printf 'eA==' | base64 -d >/dev/null 2>&1; then base64 -d; else base64 -D; fi
}

# Ends a process and every process under it, as far as ps can list them.
end_tree() {
  for child in $(ps -A -o pid= -o ppid= 2>/dev/null | awk -v parent="$1" '$2 == parent { print $1 }'); do
    end_tree "$child"
  done
  kill -TERM "$1" 2>/dev/null
}

# Waits for the run $1 at most $2 seconds; sets code, and timed where the deadline ended it.
await() {
  rm -f "$scratch/timed-out"
  ( sleep "$2"; : > "$scratch/timed-out"; end_tree "$1" ) >/dev/null 2>&1 &
  watcher=$!
  wait "$1"
  code=$?
  kill "$watcher" 2>/dev/null
  timed=
  [ -e "$scratch/timed-out" ] && timed=1
  return 0
}

# Reads the exit code: $1 answers yes, said as $3, each of $2 no, said as $4, anything else nothing.
answer_exit() {
  if [ -n "$timed" ]; then
    say "-- outlived its deadline: undecided"
    answered=undecided
    return
  fi
  if [ "$code" -eq "$1" ]; then
    say "-- exit $code: $3"
    answered=yes
    return
  fi
  for no in $2; do
    if [ "$code" -eq "$no" ]; then
      say "-- exit $code: $4"
      answered=no
      return
    fi
  done
  say "-- exit $code: neither yes ($1) nor no (\${2:-none}), so undecided"
  answered=undecided
}

# Reads the last non-blank line printed, out then err, against $1, within $2 where a decimal.
answer_value() {
  answer_exit 0 "" "its value is read" ""
  [ "$answered" = yes ] || { answered=undecided; return; }
  line=$(cat "$dir/out" "$dir/err" | awk 'NF { gsub(/^[ \\t\\r]+|[ \\t\\r]+$/, ""); last = $0 } END { print last }')
  awk -v x="$line" -v v="$1" -v w="$2" '
    function decimal(s) { return s ~ /^-?[0-9]+(\\.[0-9]+)?$/ }
    function plain(s,  sign) {
      sign = ""
      if (substr(s, 1, 1) == "-") { sign = "-"; s = substr(s, 2) }
      if (s ~ /\\./) { sub(/0+$/, "", s); sub(/\\.$/, "", s) }
      sub(/^0+/, "", s)
      if (s == "" || s ~ /^\\./) s = "0" s
      return s == "0" ? "0" : sign s
    }
    BEGIN {
      if (x == "") exit 2
      if (w != "" && !decimal(x)) exit 2
      if (!decimal(x) || !decimal(v)) exit (x == v ? 0 : 1)
      if (w == "") exit (plain(x) == plain(v) ? 0 : 1)
      gap = x - v; if (gap < 0) gap = -gap
      if (w ~ /%$/) { share = substr(w, 1, length(w) - 1); size = v < 0 ? -v : v; exit (gap * 100 <= share * size ? 0 : 1) }
      exit (gap <= w + 0 ? 0 : 1)
    }'
  case $? in
    0) say "-- read $line, which is $1\${2:+ within $2}: $3"; answered=yes ;;
    1) say "-- read $line, which is not $1\${2:+ within $2}: $4"; answered=no ;;
    *) say "-- read \${line:-nothing}, no value to compare with $1: undecided"; answered=undecided ;;
  esac
}

needs_secret() {
  if eval "[ -n \\"\\\${$1+x}\\" ]"; then return 0; fi
  say "the check reads $1, a secret: set it in your environment and run this again"
  return 1
}

checkout_top() {
  top=$(git rev-parse --show-toplevel 2>/dev/null) || {
    say "run this from inside a checkout of the repository the check ran in"
    return 1
  }
  if [ "$(git -C "$top" rev-parse HEAD 2>/dev/null)" != "$recorded_commit" ]; then
    say "note: the check ran at commit $recorded_commit; this checkout is at $(git -C "$top" rev-parse --short HEAD 2>/dev/null)"
  fi
  if [ -n "$(git -C "$top" status --porcelain 2>/dev/null)" ]; then
    say "note: this checkout has changes beyond its commit, and the run reads them"
  fi
}`;

const ENGINE_HELPERS = (engine: "docker" | "podman") => `
# Has the image $2 the check read here under the tag $1: pulled by digest where $3 is 1, and the
# tag made where absent; a tag naming another image leaves the run undecided unless --as-tagged.
pin_image() {
  if ! ${engine} image inspect "$2" >/dev/null 2>&1; then
    if [ "$3" = 1 ]; then
      ${engine} pull -q "$2" >&2 || { say "could not pull $2, the image the check read as $1"; return 1; }
    else
      say "the check read $1 as $2, an image built where it ran and pulled from no registry: load or build it here as $1"
      return 1
    fi
  fi
  want=$(${engine} image inspect --format '{{.Id}}' "$2") || return 1
  have=$(${engine} image inspect --format '{{.Id}}' "$1" 2>/dev/null) || have=
  if [ -z "$have" ]; then
    ${engine} tag "$2" "$1" || return 1
    return 0
  fi
  [ "$have" = "$want" ] && return 0
  if [ -n "$as_tagged" ]; then
    say "note: $1 here is $have, not $want, the image the check read; running on it as tagged"
    return 0
  fi
  say "$1 here is $have, not $want, the image the check read: run this with --as-tagged to check the image the tag names here, or"
  say "  ${engine} tag $2 $1"
  return 1
}`;

function quotedComment(text: string): string[] {
  return text.split("\n").map((line) => `# ${line}`.trimEnd());
}

/** How the summary names a member: its target, or `it` for a claim over none. */
function targetName(member: ScriptMember): string {
  return member.target ?? "it";
}

function header(plan: ScriptPlan, file: string): string[] {
  const targets = plan.members.flatMap(({ target }) => (target === null ? [] : [target]));
  const recorded = plan.members.map(({ target, recorded }) =>
    target === null ? recorded : `${recorded} on ${target}`,
  );
  const images = [
    ...new Map(
      plan.members.flatMap(({ check, control }) =>
        [...check.images, ...(control?.run.images ?? [])].map((image) => [image.tagged, image] as const),
      ),
    ).values(),
  ];
  return [
    "#!/bin/sh",
    ...quotedComment(plan.statement),
    "#",
    plan.made === null
      ? `# A plain script, from the check last run at ${plan.checkedAt}.`
      : `# A plain script, made by ${plan.made} from the check it last ran at ${plan.checkedAt}. It needs no ${plan.made}.`,
    `# It answers by its exit code: 0 the sentence holds, 1 it does not, 2 it could not decide.`,
    `# When it was made: ${recorded.join(", ")}.`,
    targets.length === 0
      ? `# Run it as: sh ${file}`
      : `# Run it as: sh ${file} [target...]; with none it runs every one of: ${targets.join(" ")}`,
    `# Needs on PATH: ${plan.programs.join(" ")}`,
    ...(images.length === 0
      ? []
      : [
          "# Each image is pinned to what the check read; a tag here naming another image leaves the",
          "# answer undecided, unless --as-tagged runs on the image the tag names here:",
          ...images.map(({ tagged, reference }) => `#   ${tagged} = ${reference}`),
        ]),
    ...(plan.readings.length === 0
      ? []
      : ["# Read when it was checked, and not read again here:", ...plan.readings.map((line) => `#   ${line}`)]),
    ...(plan.checkout === undefined
      ? ["# The files the check read are written below into a scratch directory, and run there."]
      : [
          `# Run it from inside a checkout of the repository; the check ran at commit ${plan.checkout.commit}${plan.checkout.clean ? "" : " with changes beyond it"}.`,
        ]),
    "",
  ];
}

/** Calls the member's runs, its control's once a script, and says what it answered. */
function memberFunction(member: ScriptMember, index: number, runs: ReadonlyMap<ScriptRun, number>): string[] {
  const check = runs.get(member.check)!;
  const control = member.control === undefined ? undefined : runs.get(member.control.run)!;
  const label = member.target === null ? "" : ` on ${quotedText(member.target)}`;
  const must = member.control?.expects === "holds" ? "hold" : "not hold";
  return [
    `member_${index + 1}() {`,
    ...(member.target === null ? [] : [`  say "== ${quotedText(member.target)}"`]),
    `  run_${check}`,
    "  checked=$answered",
    ...(control === undefined
      ? []
      : [
          `  if [ -z "$control_${control}" ]; then`,
          `    say "== the control, ${quotedText(member.control!.target)}, where the sentence must be found to ${must}"`,
          `    run_${control}`,
          `    control_${control}=$answered`,
          "  fi",
          `  if [ "$checked" != undecided ] && [ "$control_${control}" != yes ]; then`,
          `    say "the control did not answer as it must, so nothing is decided${label}"`,
          "    checked=undecided",
          "  fi",
        ]),
    "  case $checked in",
    `    yes) holds="$holds "${shellWord(targetName(member))} ;;`,
    `    no) fails="$fails "${shellWord(targetName(member))} ;;`,
    `    *) undecided="$undecided "${shellWord(targetName(member))} ;;`,
    "  esac",
    "}",
  ];
}

/** The script as text: POSIX sh, reading nothing of musai's, writing only a scratch directory and
 * the tags of images it pins. */
export function scriptText(plan: ScriptPlan, file: string): string {
  const runs = new Map<ScriptRun, number>();
  for (const member of plan.members) {
    for (const run of [member.check, ...(member.control === undefined ? [] : [member.control.run])]) {
      if (!runs.has(run)) {
        runs.set(run, runs.size + 1);
      }
    }
  }
  const controls = [...new Set(plan.members.flatMap(({ control }) => (control === undefined ? [] : [control.run])))];
  const targets = plan.members.map(targetName);
  const single = plan.members[0]!.target === null;
  const dispatch = single
    ? ["member_1"]
    : [
        'if [ -z "$picked" ]; then',
        ...plan.members.map((_, index) => `  member_${index + 1}`),
        "else",
        '  for target in "$@"; do',
        "    case $target in",
        "      --as-tagged) ;;",
        ...plan.members.map((member, index) => `      ${shellWord(targetName(member))}) member_${index + 1} ;;`),
        `      *) say "no target $target here; the targets are: ${quotedText(targets.join(" "))}"; exit 2 ;;`,
        "    esac",
        "  done",
        "fi",
      ];
  const summary = single
    ? [
        '[ -n "$holds" ] && say "it holds"',
        '[ -n "$fails" ] && say "it does not hold"',
        '[ -n "$undecided" ] && say "undecided"',
      ]
    : [
        '[ -n "$holds" ] && say "holds on:$holds"',
        '[ -n "$fails" ] && say "does not hold on:$fails"',
        '[ -n "$undecided" ] && say "undecided on:$undecided"',
      ];
  const lines = [
    ...header(plan, file),
    "set -u",
    "as_tagged=",
    "picked=",
    'for word in "$@"; do',
    "  case $word in",
    "    --as-tagged) as_tagged=1 ;;",
    "    -h|--help) sed -n '2,/^$/s/^# \\{0,1\\}//p' \"$0\"; exit 0 ;;",
    "    *) picked=1 ;;",
    "  esac",
    "done",
    ...(plan.checkout === undefined ? [] : [`recorded_commit=${plan.checkout.commit}`]),
    `for program in ${SCRIPT_UTILITIES.join(" ")}; do`,
    '  command -v "$program" >/dev/null 2>&1 && continue',
    "  printf '%s\\n' \"this needs on PATH: $program, which it runs with as every POSIX system has it\" >&2",
    "  exit 2",
    "done",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell parameter expansion, not a template
    'scratch=$(mktemp -d "${TMPDIR:-/tmp}/check.XXXXXX") || exit 2',
    "trap 'rm -rf \"$scratch\"' EXIT",
    "trap 'exit 2' HUP INT TERM",
    "holds= fails= undecided=",
    ...controls.map((run) => `control_${runs.get(run)!}=`),
    "",
    HELPERS,
    ...(plan.engine === null ? [] : [ENGINE_HELPERS(plan.engine)]),
    "",
    "missing=",
    `for program in ${plan.programs.map(shellWord).join(" ")}; do`,
    '  command -v "$program" >/dev/null 2>&1 || missing="$missing $program"',
    "done",
    'if [ -n "$missing" ]; then',
    '  say "this needs on PATH:$missing"',
    "  exit 2",
    "fi",
    "",
    ...plan.trees.flatMap((files, index) => [...treeFunction(files, index), ""]),
    ...[...runs].flatMap(([run, index]) => [...runFunction(run, index - 1, plan.engine, controls.includes(run)), ""]),
    ...plan.members.flatMap((member, index) => [...memberFunction(member, index, runs), ""]),
    ...dispatch,
    "",
    ...summary,
    '[ -n "$undecided" ] && exit 2',
    '[ -n "$fails" ] && exit 1',
    "exit 0",
    "",
  ];
  return lines.join("\n");
}
