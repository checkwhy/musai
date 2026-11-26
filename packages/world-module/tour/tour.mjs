#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const checkout = resolve(here, "..", "..", "..");
const cli = join(checkout, "packages", "distribution", "dist", "bin", "cli.js");
const moduleDir = join(checkout, "packages", "world-module");
const WORLD = "ferrow";
const FILE = "canon/ferrow.canon";

const bold = (text) => (process.stdout.isTTY ? "\u001b[1m" + text + "\u001b[0m" : text);
const dim = (text) => (process.stdout.isTTY ? "\u001b[2m" + text + "\u001b[0m" : text);

function usage() {
  return [
    "usage: node packages/world-module/tour/tour.mjs [--dir <empty folder>] [--no-pause]",
    "",
    "Copies a small invented world into a folder of its own, gives it a musai workspace, and walks",
    "through what the world module does with it: about ten minutes, offline, no model called.",
    "  --dir <folder>  where the tour's world goes; else a new folder under the system's temp folder",
    "  --no-pause      run every step without waiting for Enter (as it does when not in a terminal)",
  ].join("\n");
}

function argsOf(argv) {
  const options = { dir: null, pause: process.stdin.isTTY === true };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--no-pause") {
      options.pause = false;
    } else if (arg === "--dir" && argv[index + 1] !== undefined) {
      options.dir = resolve(argv[++index]);
    } else {
      console.error(usage());
      process.exit(arg === "--help" || arg === "-h" ? 0 : 2);
    }
  }
  return options;
}

function quoted(arg) {
  return /^[\w./:=@,+-]+$/.test(arg) ? arg : "'" + arg.replace(/'/g, "'\\''") + "'";
}

function shown(text, limit) {
  const lines = text.replace(/\s+$/, "").split("\n");
  if (limit === undefined || lines.length <= limit) {
    return lines;
  }
  return [...lines.slice(0, limit), dim("… " + (lines.length - limit) + " more line(s), cut here by the tour")];
}

class Stop extends Error {}

/** Runs one musai command in the tour's folder and prints it as typed and as it answered. */
function musai(dir, args, { exit = 0, expect = [], limit, quiet = false } = {}) {
  const print = quiet ? () => {} : console.log;
  print(bold("$ musai " + args.map(quoted).join(" ")));
  const env = { ...process.env };
  delete env.MUSAI_WORKSPACE;
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: dir, env, encoding: "utf8" });
  const output = (result.stdout ?? "") + (result.stderr ?? "");
  for (const line of shown(output, limit)) {
    print("  " + line);
  }
  if (exit === 0 && result.status !== 0) {
    print(dim("  (exit " + result.status + ")"));
  }
  const missing = expect.filter((words) => !output.includes(words));
  if (result.status !== exit || missing.length > 0) {
    throw new Stop(
      "the tour expected exit " +
        exit +
        (missing.length > 0 ? " and the words: " + missing.join(" | ") : "") +
        ", and musai answered exit " +
        result.status +
        (quiet ? ":\n" + output : " with the output above"),
    );
  }
  return output;
}

/** Changes one line of the world file as an editor would, and prints the change as a diff. */
function edit(dir, from, to, { quiet = false } = {}) {
  const path = join(dir, FILE);
  const lines = readFileSync(path, "utf8").split("\n");
  const index = lines.indexOf(from);
  if (index < 0) {
    throw new Stop("the tour could not find this line in " + FILE + ": " + from);
  }
  lines.splice(index, 1, ...to.split("\n"));
  writeFileSync(path, lines.join("\n"));
  if (!quiet) {
    console.log(bold("edit " + FILE + ":" + (index + 1)));
    console.log("  - " + from);
    for (const line of to.split("\n")) {
      console.log("  + " + line);
    }
  }
}

function say(...paragraphs) {
  for (const paragraph of paragraphs) {
    console.log(paragraph);
  }
  console.log("");
}

const build = ["musai.world", "build", "--world", WORLD, "--sources", "canon"];
const declare = ["musai.world", "declare", "--world", WORLD, "--sources", "canon"];
const world = (verb, ...rest) => ["musai.world", verb, "--world", WORLD, ...rest];

/** One claim a character's words make, by the world's own subject and predicate names. */
const claim = (sentence, subject, predicate, value) => [
  "--states",
  JSON.stringify({ sentence, subject, predicate, value }),
];

const COIN = "  the box.coin - 10 ; note Tobiah";
const QUARRY = "moment quarry      on 1888-10-04T15:00  after morning";
const MARKET = "  margit.in = Ferrow";

const steps = [
  {
    title: "A world is a text file",
    run(dir) {
      say(
        "Ferrow is an invented valley in October 1888: a wage box goes up the pass to a quarry and",
        "arrives ten marks short. Six people, three places, two and a half days. This is all of it:",
      );
      const text = readFileSync(join(dir, FILE), "utf8").replace(/\s+$/, "");
      text.split("\n").forEach((line, index) => {
        console.log(dim(String(index + 1).padStart(3)) + "  " + line);
      });
      say(
        "",
        "Predicates say how a slot may change (born is fixed for all time, coin is a running sum).",
        "Laws are arithmetic the world must obey. Moments are story time; @moment lines are what",
        "holds from then on. `learns` is how a character comes to know something, by seeing or from",
        "someone. `; because` records why something happens. The file is the canon: you edit it.",
      );
    },
  },
  {
    title: "Build reads the file and checks it, writing nothing",
    run(dir) {
      musai(dir, build, { expect: ["0 line(s) unread", "[unknown] ada acts"] });
      say(
        "",
        "Every line parsed, nothing has landed yet, and build already found one thing: Ada, in",
        "Ferrow, writes that the inn boy took the coin, and nothing in the file tells her so. Hold",
        "that thought; step 9 fixes it.",
      );
    },
  },
  {
    title: "Declare lands the file as records",
    run(dir) {
      musai(dir, declare, { limit: 4 });
      say(
        "",
        "Each statement is now a signed record in the workspace's git store, citing the file and",
        "line it came from. Declaring again after an edit lands only the difference.",
      );
      musai(dir, world("overview"), { expect: ["Story order: dispatch, inn, night, morning"] });
      say("");
      musai(dir, world("at", "--at", "night"), { expect: ["the box coin 50"] });
      say("", "`at` is what holds at a moment: the coin is a sum, 60 then 10 out.");
    },
  },
  {
    title: "Change one fact, see what it moves",
    run(dir) {
      say("Say you decide Tobiah took fifteen marks, not ten. Edit one number:");
      edit(dir, COIN, COIN.replace("- 10", "- 15"));
      say("");
      musai(dir, build, { expect: ["1 changed", "[otherwise] hale acts = docks Felix ten marks"] });
      say(
        "",
        "Build names the changed line, and what it breaks: Hale docks Felix ten marks because he",
        "counted 50, and the box now holds 45 when he counts it. Nobody wrote that consequence",
        "down; it follows from the causes. Land it and ask the one scene what it was written from:",
      );
      musai(dir, declare, { limit: 3 });
      musai(dir, world("brief", "--scene", "the-count"), { expect: ["STALE", "was 50, now 45"] });
      say(
        "",
        "The scene the-count went stale: a fact it was written from moved. Its last line is how a",
        "revised scene is marked rewritten. Put the number back instead:",
      );
      edit(dir, COIN.replace("- 10", "- 15"), COIN);
      musai(dir, declare, { limit: 3 });
      musai(dir, build, { expect: ["0 changed", "0 unsaid"], limit: 2 });
      say("");
    },
  },
  {
    title: "Break the timeline, read the proof",
    run(dir) {
      say("Now move Felix's arrival at the quarry four hours earlier:");
      edit(dir, QUARRY, QUARRY.replace("T15:00", "T11:00"));
      say("");
      musai(dir, build, { expect: ["law road breaks at quarry", "6h, in 4h", "rests on"] });
      say(
        "",
        "Felix is at the inn at 07:00 and the road to the quarry takes six hours. The finding lands",
        "on the line that breaks the law and names every line it rests on, so you can check it by",
        "hand. Build lands nothing; undo the edit:",
      );
      edit(dir, QUARRY.replace("T15:00", "T11:00"), QUARRY);
      say("");
    },
  },
  {
    title: "Who knows what, and when",
    run(dir) {
      musai(dir, world("knows", "--knower", "felix", "--at", "quarry"), { expect: ["OUTDATED", "WRONG"] });
      say(
        "",
        "Felix saw sixty marks sealed, so his count is outdated rather than wrong. The seal is",
        "wrong: Tobiah told him it was whole. The world tracks beliefs, not just facts.",
      );
    },
  },
  {
    title: "Question a character",
    run(dir) {
      say("This is what you would hand a model playing Felix at the quarry, and nothing more:");
      musai(dir, world("mind", "--knower", "felix", "--at", "quarry"), { expect: ["This is all of the world"] });
      say(
        "",
        "Here is an answer Felix might give, written for the tour; in use, the model playing him",
        "writes it, which is the one place a model comes in. `said` checks each claim in it",
        "against his mind, offline:",
      );
      musai(
        dir,
        world(
          "said",
          "--knower",
          "felix",
          "--at",
          "quarry",
          ...claim("Nobody touched the seal.", "the box", "seal", "whole"),
          ...claim("Sixty marks went in.", "the box", "coin", "60"),
          ...claim("The boy took ten of them.", "tobiah", "acts", "takes ten marks from the box"),
        ),
        { expect: ["2 believed, 1 LEAK"] },
      );
      say("", "Two sincere claims, one wrong and one outdated, and one leak: Felix cannot know who took it.");
      musai(
        dir,
        world(
          "said",
          "--knower",
          "tobiah",
          "--at",
          "morning",
          ...claim("Nobody touched the seal.", "the box", "seal", "whole"),
        ),
        { expect: ["LIE"] },
      );
      say("", "The same sentence from Tobiah is a lie: he cut it.");
    },
  },
  {
    title: "Find the plot hole, then fix it",
    run(dir) {
      musai(dir, world("plot"), { expect: ["1 unknown"] });
      say(
        "",
        "Back to step 2. Margit saw Tobiah at the box, and she walks down to Ferrow on market day.",
        "One line closes the hole:",
      );
      edit(dir, MARKET, MARKET + "\n  ada learns tobiah.acts = takes ten marks from the box ; from margit");
      say("");
      musai(dir, build, { expect: ["1 new"] });
      musai(dir, declare, { limit: 3 });
      musai(dir, world("plot"), { expect: ["No plot hole"] });
      say("", "What build still lists under lint is about the telling, read beside a reread, not the world.");
      musai(dir, world("why", "--subject", "hale", "--predicate", "acts"), { expect: ["because tobiah acts"] });
      say("", "`why` walks a fact back through its causes: Hale's act rests on a seal Tobiah cut.");
    },
  },
  {
    title: "Fork a what-if",
    run(dir) {
      say("What if Ada had sealed only five marks? Fork the world, change that, compare:");
      musai(dir, [
        "musai.world",
        "fork",
        "--world",
        "short-box",
        "--base",
        WORLD,
        "--question",
        "what if Ada sealed only five marks",
      ]);
      musai(dir, [
        "musai.world",
        "fact",
        "--world",
        "short-box",
        "--subject",
        "the box",
        "--predicate",
        "coin",
        "--add",
        "5",
        "--note",
        "the quarry's wages",
        "--at",
        "dispatch",
      ]);
      musai(dir, ["musai.world", "compare", "--world", "short-box"], { expect: ["short-box -5"] });
      musai(dir, ["musai.world", "laws", "--world", "short-box"], { expect: ["law no-debt breaks at night"] });
      musai(dir, world("laws"), { expect: ["0 break(s)"] });
      say(
        "",
        "In the fork Tobiah takes ten from a box of five, and the no-debt law says so; the base",
        "world is untouched. `merge` adopts a fork into its base, `drop` abandons it.",
      );
    },
  },
];

/** The edits the closing suggests, each with the finding build gives for it. */
const TRIES = [
  ["  tobiah.born = 1873-02-11", "  tobiah.born = 1874-02-11", "law age breaks at dispatch"],
  [COIN, COIN.replace("- 10", "- 70"), "law no-debt breaks at night"],
  ["  Ferrow -- Lantern Inn 5h", "  Ferrow -- Lantern Inn 2d", "law road breaks at inn"],
];

/** Holds the closing to what it promises: each suggested edit is made, built and undone first. */
function closing(dir) {
  for (const [from, to, finding] of TRIES) {
    edit(dir, from, to, { quiet: true });
    musai(dir, build, { expect: [finding], quiet: true });
    edit(dir, to, from, { quiet: true });
  }
  const alias = 'alias musai="node ' + cli + '"';
  say(
    bold("That is the tour."),
    "",
    "The world, its workspace and your edits are in " + dir,
    "To keep going by hand:",
    "",
    "  cd " + quoted(dir),
    "  " + alias,
    "  musai musai.world --help              every verb of the world module",
    "  musai musai.world build --world ferrow --sources canon",
    "",
    "The file holds the line step 8 added, so from line 70 on its numbers run one past the",
    "listing in step 1. The fork was written with verbs (fork, fact), which land records",
    "directly; build and declare read only the files, so canon you mean to keep goes in the file.",
    "",
    "Edit canon/ferrow.canon in any editor and build again. Each of these is one line, and build",
    "names what it breaks; change the line back to undo it:",
    "",
    "  " + TRIES.map(([from, to, finding]) => "- " + from + "\n  + " + to + "\n    " + finding).join("\n\n  "),
    "",
    "and `musai musai.world wall --world ferrow --knower felix --at quarry` shows what is sealed",
    "from Felix. Delete the folder when you are done; nothing outside it was touched.",
  );
}

function prepared(dir) {
  if (!existsSync(cli)) {
    throw new Stop("musai is not built in " + checkout + ": run pnpm install && pnpm build there first");
  }
  const target = dir ?? mkdtempSync(join(tmpdir(), "musai-tour-"));
  mkdirSync(target, { recursive: true });
  if (readdirSync(target).length > 0) {
    throw new Stop("the tour writes its world into an empty folder, and " + target + " is not empty");
  }
  cpSync(join(here, "canon"), join(target, "canon"), { recursive: true });
  return target;
}

async function main() {
  const options = argsOf(process.argv.slice(2));
  const prompt = options.pause ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    const dir = prepared(options.dir);
    say(
      bold("musai's world module, a ten-minute tour"),
      "Every command below is real and runs now, in " + dir + ", with its real output.",
      "Nothing calls a model and nothing leaves this machine. Setup first: a workspace for the",
      "folder, and the world module built from this checkout and installed into it.",
    );
    musai(dir, ["init", "."], { limit: 1 });
    musai(dir, ["lab", "module", "build", moduleDir, "--source-git-dir", join(checkout, ".git")]);
    say("");
    for (const [index, step] of steps.entries()) {
      if (prompt !== null) {
        const answer = await prompt.question(dim("[Enter] step " + (index + 1) + ", q to stop "));
        if (answer.trim().toLowerCase() === "q") {
          say("", "Stopped. The world is in " + dir);
          return;
        }
      }
      say("", bold(index + 1 + "/" + steps.length + "  " + step.title), "");
      step.run(dir);
    }
    closing(dir);
  } catch (error) {
    if (!(error instanceof Stop)) {
      throw error;
    }
    console.error("\ntour stopped: " + error.message);
    process.exitCode = 1;
  } finally {
    prompt?.close();
  }
}

await main();
