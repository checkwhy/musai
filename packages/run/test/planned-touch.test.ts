import { FIXTURE_CORE } from "@musai/test-support";
import { describe, expect, test } from "vitest";
import { inputKindOf, inputMovesWith, inputSubject } from "../src/probe.js";

const subject = (spec: string) => inputSubject(spec, FIXTURE_CORE.module);

describe("an input reading moves with a planned change to what its template reads", () => {
  test.each([
    ["a lockfile, by its own path", "lockfile:pkg.lock", { path: "pkg.lock" }, true],
    ["a lockfile, by a directory holding it", "lockfile:app/pkg.lock", { path: "app" }, true],
    ["a subtree, by a file inside it", "subtree:src", { path: "src/a.ts" }, true],
    ["a subtree, by a sibling", "subtree:src", { path: "srcs/a.ts" }, false],
    ["a file URL, by its path", "http:file:spec.json", { path: "spec.json" }, true],
    ["an image, by no path", "image:python:3.12", { path: "python" }, false],
    ["a ref, by no path", "ref:main", { path: "main" }, false],
  ])("%s", (_what, spec, touch, moves) => {
    expect(inputMovesWith(subject(spec), touch)).toBe(moves);
  });

  test.each([
    [
      "the same image tag, spelled through Docker Hub's library",
      "image:python:3.12",
      "image:library/python:3.12",
      true,
    ],
    ["another tag of the image", "image:python:3.12", "image:python:3.13", false],
    ["the same URL", "http:https://example.com/a.json", "http:https://example.com/a.json", true],
    ["another URL", "http:https://example.com/a.json", "http:https://example.com/b.json", false],
    ["the same project's latest release", "pypi:requests", "pypi:requests", true],
    ["a lockfile, by the subtree holding it", "lockfile:app/pkg.lock", "subtree:app", true],
    ["an image, by a URL", "image:python:3.12", "http:https://example.com/a.json", false],
    ["the same ref", "ref:origin/main", "ref:origin/main", true],
    ["another ref", "ref:origin/main", "ref:main", false],
  ])("%s", (_what, read, touched, moves) => {
    expect(inputMovesWith(subject(read), { subject: subject(touched) })).toBe(moves);
  });
});

describe("an input kind is read only from a spelling that names one", () => {
  test.each([
    ["image:python:3.12", "image"],
    ["pkg.lock", undefined],
    ["notes:today.md", undefined],
  ])("%s", (spec, kind) => {
    expect(inputKindOf(spec)).toBe(kind);
  });
});
