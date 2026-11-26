import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { KERNEL_POINT_TABLE } from "@musai/modules";
import { type ModuleManifest, versionString } from "@musai/records";
import { describe, expect, test } from "vitest";
import { architectureMap, PLACEMENT, POINT_PURPOSES, renderMap } from "../src/map.js";
import { MUSAI } from "../src/musai.js";

const flat = (text: string) => text.replace(/\s+/g, " ");

const repoFile = (path: string) => readFile(fileURLToPath(new URL("../../../" + path, import.meta.url)), "utf8");

describe("the architecture map", () => {
  test("gives every kernel point a purpose, and no point the kernel lacks", () => {
    expect(Object.keys(POINT_PURPOSES).sort()).toEqual(KERNEL_POINT_TABLE.map((point) => point.name).sort());
  });

  test("asks the placement questions the design asks", async () => {
    const design = await repoFile("DESIGN.md");
    for (const step of PLACEMENT) {
      expect(flat(design)).toContain(flat(step.ask + " " + step.answer));
    }
  });

  test("lists a point a module declares with the modules filling it", async () => {
    const manifest = (contributions: ModuleManifest["contributions"]) => ({ contributions }) as ModuleManifest;
    const map = await architectureMap(MUSAI, [
      {
        moduleName: "acme.model",
        manifest: manifest([
          {
            kind: "point",
            id: "acme.model/check",
            version: versionString("1"),
            input: { input: true, output: true, role: "invoke" },
            output: true,
            documentation: "findings over the model",
          },
        ]),
      },
      {
        moduleName: "acme.domain",
        manifest: manifest([
          {
            kind: "acme.model/check",
            id: "acme.domain/a",
            version: versionString("1"),
            input: true,
            output: true,
            documentation: "",
          },
          {
            kind: "acme.model/check",
            id: "acme.domain/b",
            version: versionString("1"),
            input: true,
            output: true,
            documentation: "",
          },
        ]),
      },
    ]);
    expect(map.points.find((point) => point.name === "acme.model/check")).toEqual({
      name: "acme.model/check",
      role: "declared",
      purpose: "findings over the model",
      declaredBy: "acme.model",
      filledBy: [{ module: "acme.domain", count: 2 }],
    });
    expect(renderMap(map, "musai")).toContain("acme.model/check");
  });

  test("names every kernel package and the module packages with what they contribute", async () => {
    const map = await architectureMap(MUSAI, []);
    expect(map.parts.filter((part) => part.role === "kernel-side").map((part) => part.dir)).toContain("stave");
    expect(map.parts.every((part) => part.holds !== "")).toBe(true);
    expect(map.modules.find((module) => module.name === "musai.world")?.contributions.length).toBeGreaterThan(0);
  });
});
