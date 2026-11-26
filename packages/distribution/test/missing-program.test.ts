import type { RunRecipe } from "@musai/records";
import { describe, expect, test } from "vitest";
import { missingProgramHint, programHolderOf } from "../src/missing-program.js";

const TAIL = "Name it with --tool (tool over MCP), which the claim's recipe declares.";

const IMAGE = "registry.example/station";

const IMAGE_TAIL =
  "A run in a container keeps its image's own PATH, which --tool and tools.json do not reach: use an image that holds it.";

function declared(...names: string[]) {
  return { declared: new Set(names) };
}

describe("a failed check's hint names the program its PATH seems to have missed", () => {
  test("names the program env could not find", () => {
    const hint = missingProgramHint(127, "/usr/bin/env: 'musai-nope': No such file or directory\n", declared("env"));
    expect(hint).toBe(`exit 127 and its output suggest a program missing from the declared PATH: musai-nope? ${TAIL}`);
  });

  test("names the program a shell or a spawn could not find", () => {
    expect(missingProgramHint(127, "sh: 1: make: not found\n", declared("sh"))).toContain(": make?");
    expect(missingProgramHint(127, "bash: line 1: make: command not found\n", declared())).toContain(": make?");
    expect(missingProgramHint(1, "Error: spawn git ENOENT\n", declared())).toContain(": git?");
  });

  test("names the program whatever exit the run ended with, in zsh's, fish's, PowerShell's and Python's words", () => {
    const python = "FileNotFoundError: [Errno 2] No such file or directory: 'timeout'\n";
    expect(missingProgramHint(1, python, declared("python3"))).toContain(": timeout?");
    expect(missingProgramHint(2, "zsh: command not found: timeout\n", declared())).toContain(": timeout?");
    expect(missingProgramHint(2, "fish: Unknown command: timeout\n", declared())).toContain(": timeout?");
    const powershell = "timeout: The term 'timeout' is not recognized as a name of a cmdlet\n";
    expect(missingProgramHint(1, powershell, declared())).toContain(": timeout?");
  });

  test("takes no program from a Python error naming a file by path or extension", () => {
    const data = "FileNotFoundError: [Errno 2] No such file or directory: 'canon.json'\n";
    const path = "FileNotFoundError: [Errno 2] No such file or directory: 'data/canon'\n";
    expect(missingProgramHint(1, data, declared("python3"))).toBeNull();
    expect(missingProgramHint(1, path, declared("python3"))).toBeNull();
  });

  test("names sh for a package script that failed with no word of why, unless sh was declared", () => {
    const output = "$ vitest run\n[ELIFECYCLE] Test failed. See above for more details.\n";
    expect(missingProgramHint(254, output, declared("pnpm"))).toContain(": sh?");
    expect(missingProgramHint(254, output, declared("pnpm", "sh"))).toBeNull();
  });

  test("exit 127 with no name parsed still hints, naming nothing", () => {
    expect(missingProgramHint(127, "", declared())).toBe(
      `exit 127 and its output suggest a program missing from the declared PATH. ${TAIL}`,
    );
  });

  test("a failure that names no missing program, or one the recipe declared, carries no hint", () => {
    expect(missingProgramHint(1, "expected 2, got 3\n", declared())).toBeNull();
    expect(missingProgramHint(1, "Error: spawn git ENOENT\n", declared("git"))).toBeNull();
  });
});

describe("a missing program's hint says whether this machine holds it and the argument that hands it over", () => {
  test("names where the program is on this machine and the tool argument, for any exit", () => {
    const here = (program: string) => (program === "docker" ? "/usr/bin/docker" : undefined);
    for (const exit of [1, 2, 126, 127]) {
      const hint = missingProgramHint(exit, "bugs/003/proof.sh: 3: docker: not found\n", declared("sh"), here);
      expect(hint).toContain(`exit ${exit} and its output suggest`);
      expect(hint).toContain("docker is on this machine, at /usr/bin/docker");
      expect(hint).toContain('tool: ["docker"]');
    }
  });

  test("says no directory on this machine's PATH holds a program it found nowhere", () => {
    const hint = missingProgramHint(127, "sh: 1: docker: not found\n", declared("sh"), () => null);
    expect(hint).toContain("No directory on this machine's PATH holds docker either");
  });

  test("reads a program exit 126 names, a shell's no such file, and an engine's executable not found", () => {
    expect(missingProgramHint(126, "", declared())).toContain("exit 126");
    expect(missingProgramHint(2, "bash: line 3: docker: No such file or directory\n", declared())).toContain(
      ": docker?",
    );
    const go = 'exec: "docker": executable file not found in $PATH\n';
    expect(missingProgramHint(1, go, declared())).toContain(": docker?");
  });

  test("takes no program from a tool's own no such file about a data file", () => {
    expect(missingProgramHint(1, "cat: canon: No such file or directory\n", declared("cat"))).toBeNull();
  });
});

describe("a run that exited 0 while its output names a missing program says both", () => {
  test("names the program a negated shell command could not find, and that the run exited 0", () => {
    expect(missingProgramHint(0, "sh: 1: grep: not found\n", declared("sh"))).toBe(
      `the run exited 0, but its output suggests a program missing from the declared PATH: grep? ${TAIL}`,
    );
    expect(missingProgramHint(0, "sh: grep: command not found\n", declared("sh"))).toContain(": grep?");
  });

  test("an exit of 0 whose output names no missing program, or one the recipe declared, carries no hint", () => {
    expect(missingProgramHint(0, "ℹ pass 2\nℹ fail 0\n", declared())).toBeNull();
    expect(missingProgramHint(0, "sh: 1: grep: not found\n", declared("sh", "grep"))).toBeNull();
  });
});

describe("a failed run held in a container names its image as what lacks the program", () => {
  test("names the program the engine could not execute, and the image, never --tool as the way out", () => {
    const output = 'docker: Error response from daemon: exec: "make": executable file not found in $PATH: unknown.\n';
    expect(missingProgramHint(127, output, { image: IMAGE })).toBe(
      `exit 127 and its output suggest a program missing from the image ${IMAGE}: make? ${IMAGE_TAIL}`,
    );
  });

  test("hints for a program the recipe declared too, since the image's PATH is not the recipe's", () => {
    expect(missingProgramHint(1, "Error: spawn git ENOENT\n", { image: IMAGE })).toContain(`image ${IMAGE}: git?`);
  });

  test("exit 127 with no name parsed still names the image", () => {
    expect(missingProgramHint(127, "", { image: IMAGE })).toBe(
      `exit 127 and its output suggest a program missing from the image ${IMAGE}. ${IMAGE_TAIL}`,
    );
  });

  test("a failure that names no missing program carries no hint", () => {
    expect(missingProgramHint(1, "expected 2, got 3\n", { image: IMAGE })).toBeNull();
  });

  test("a failing package script carries no hint, since the image holds the sh it ran in", () => {
    const output = "$ vitest run\n[ELIFECYCLE] Test failed. See above for more details.\n";
    expect(missingProgramHint(254, output, { image: IMAGE })).toBeNull();
  });

  test("names the program podman could not execute", () => {
    const output = "Error: crun: executable file `make` not found in $PATH: No such file or directory\n";
    expect(missingProgramHint(127, output, { image: IMAGE })).toContain(`image ${IMAGE}: make?`);
  });
});

describe("who holds a failed run's programs", () => {
  const recipe: RunRecipe = {
    command: ["make"],
    workingDirectory: ".",
    environment: {},
    declared: [],
    substrates: [],
    isolation: "hygiene",
  };
  const declaringAnImage: RunRecipe = {
    ...recipe,
    substrates: [
      {
        uri: IMAGE,
        digest: { sha256: "a".repeat(64) },
        mediaType: "application/vnd.oci.image.manifest.v1+json",
      },
    ],
    isolation: "container",
  };
  const ranIn = (held: "container" | "hygiene", of: RunRecipe) => ({
    recipe: of,
    observation: { isolationHeld: held, binaries: [{ name: "make", digest: "b".repeat(64) }] },
  });

  test("is the image for a run held in a container, whatever programs it resolved", () => {
    expect(programHolderOf(ranIn("container", declaringAnImage))).toEqual({ image: IMAGE });
  });

  test("is the resolved programs for a run that declared an image and ran on the host", () => {
    expect(programHolderOf(ranIn("hygiene", declaringAnImage))).toEqual({ declared: new Set(["make"]) });
  });

  test("is the resolved programs for a run on the host", () => {
    expect(programHolderOf(ranIn("hygiene", recipe))).toEqual({ declared: new Set(["make"]) });
  });
});
