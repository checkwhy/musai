import { readFile } from "node:fs/promises";
import { IndexDb } from "@musai/fold";
import { type HostFactory, installModule, type ModuleHost, recordRead } from "@musai/modules";
import { type ContributionEntry, recordId, versionString } from "@musai/records";
import { Store } from "@musai/store";
import {
  blobStoreOf,
  FIXTURE_CORE,
  type FixtureRepo,
  makeFixtureRepo,
  manifestWithContributions,
  vouchInstall,
} from "@musai/test-support";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { OperationError } from "../src/errors.js";
import { openWorkspace } from "../src/open-workspace.js";
import { answerReader } from "../src/reader.js";

const POINT = "model/check";

const entry = (kind: string, id: string, input: unknown = true): ContributionEntry => ({
  kind,
  id,
  version: versionString("1"),
  input,
  output: true,
  documentation: id,
});

const OWNER = [
  entry("point", POINT, { input: true, output: true, role: "invoke" }),
  entry("point", "model/kinds", { input: true, output: true, role: "data" }),
  entry("reader", "model/report", { type: "object" }),
];

/** Each module's bundle names it, so a host that reads the bundle knows whose code it runs. */
function fillingHost(): HostFactory {
  const host: ModuleHost<string> = {
    async load(modulePath) {
      return (await readFile(modulePath, "utf8")).replace("bundle for ", "");
    },
    async invoke(module, request) {
      const input = request.input as {
        readonly arguments: { readonly ask: string; readonly asks?: unknown };
        readonly filled?: unknown;
      };
      const answer = (output: unknown) => ({
        response: { ok: true as const, output, diagnostics: [] },
        readLog: recordRead(request.id, []),
      });
      if (module !== "model") {
        return request.id.endsWith("/refuses")
          ? {
              response: {
                ok: false as const,
                error: { code: "invalid-input", message: "no", data: null },
                diagnostics: [],
              },
              readLog: recordRead(request.id, []),
            }
          : answer({ found: `${request.id} saw ${JSON.stringify(request.input)}` });
      }
      return input.filled === undefined
        ? answer({ kind: "request", fills: [{ point: input.arguments.ask, input: { world: "w" } }] })
        : answer({ text: "filled", data: input.filled });
    },
  };
  return () => host;
}

describe("a reader filling a point other modules contribute to", () => {
  let repo: FixtureRepo;

  async function install(name: string, contributions: readonly ContributionEntry[]): Promise<void> {
    const store = new Store({ ctx: repo.ctx, scope: repo.scope, now: repo.now });
    using index = new IndexDb(":memory:");
    await index.fold(store);
    const { moduleRecordId } = await installModule(
      name,
      versionString("1.0.0"),
      manifestWithContributions(contributions),
      new TextEncoder().encode(`bundle for ${name}`),
      recordId({ marker: `build-for-${name}` }),
      store,
      blobStoreOf(repo.workspace),
      index,
    );
    await vouchInstall(store, moduleRecordId);
  }

  const report = async (ask: string) => {
    const opened = repo.keep(
      await openWorkspace({
        core: FIXTURE_CORE,
        workspace: repo.workspace,
        scope: repo.scope,
        now: repo.now,
        moduleHost: fillingHost(),
      }),
    );
    return answerReader(opened, "model", OWNER[2]!, { ask });
  };

  beforeEach(async () => {
    repo = await makeFixtureRepo("point-fill");
    await install("model", OWNER);
  });

  afterEach(async () => {
    await repo.cleanup();
  });

  test("hands it every installed module's answer at the point, each named by its module", async () => {
    await install("story", [entry(POINT, "story/lies"), entry(POINT, "story/secrets")]);
    await install("drill", [entry(POINT, "drill/injects")]);

    const answered = await report(POINT);

    expect(answered.data).toEqual([
      {
        point: POINT,
        input: { world: "w" },
        answers: [
          { module: "drill", id: "drill/injects", output: { found: 'drill/injects saw {"world":"w"}' } },
          { module: "story", id: "story/lies", output: { found: 'story/lies saw {"world":"w"}' } },
          { module: "story", id: "story/secrets", output: { found: 'story/secrets saw {"world":"w"}' } },
        ],
      },
    ]);
  });

  test("answers a point nobody fills with no answers, so the owning module runs alone", async () => {
    expect((await report(POINT)).data).toEqual([{ point: POINT, input: { world: "w" }, answers: [] }]);
  });

  test("answers a data point with each declaration, invoking nothing", async () => {
    await install("story", [entry("model/kinds", "story/event", { keyword: "event" })]);

    expect((await report("model/kinds")).data).toEqual([
      {
        point: "model/kinds",
        input: { world: "w" },
        answers: [{ module: "story", id: "story/event", output: { keyword: "event" } }],
      },
    ]);
  });

  test("refuses a point no module declares, naming it", async () => {
    const refusal = await report("nobody/declares").catch((error: unknown) => error);

    expect(refusal instanceof OperationError && refusal.detail).toContain("nobody/declares");
  });

  test("refuses with the filler's own words when a contribution at the point refuses", async () => {
    await install("story", [entry(POINT, "story/refuses")]);

    const refusal = await report(POINT).catch((error: unknown) => error);

    expect(refusal instanceof OperationError && refusal.detail).toContain(
      "story/refuses, filling model/check for model/report, refused: no",
    );
  });
});
