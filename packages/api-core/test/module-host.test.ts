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
import { invokeContribution } from "../src/contribution.js";
import { openWorkspace } from "../src/open-workspace.js";

const MODULE = "fixture-echo";

const ECHO: ContributionEntry = {
  kind: "parser",
  id: `${MODULE}/echo`,
  version: versionString("1"),
  input: true,
  output: true,
  documentation: "answers with its input",
};

/** A host that answers every request with its input and counts the modules it was asked to load. */
function recordingHost(): { readonly factory: HostFactory; readonly loads: string[] } {
  const loads: string[] = [];
  const host: ModuleHost<string> = {
    async load(modulePath) {
      loads.push(modulePath);
      return modulePath;
    },
    async invoke(_loaded, request) {
      return { response: { ok: true, output: request.input, diagnostics: [] }, readLog: recordRead(request.id, []) };
    },
  };
  return { factory: () => host, loads };
}

describe("a workspace opened with a module host", () => {
  let repo: FixtureRepo;

  beforeEach(async () => {
    repo = await makeFixtureRepo("module-hosts");
    const store = new Store({ ctx: repo.ctx, scope: repo.scope, now: repo.now });
    using index = new IndexDb(":memory:");
    await index.fold(store);
    const { moduleRecordId } = await installModule(
      MODULE,
      versionString("1.0.0"),
      manifestWithContributions([ECHO]),
      new TextEncoder().encode(`bundle for ${MODULE}`),
      recordId({ marker: `build-for-${MODULE}` }),
      store,
      blobStoreOf(repo.workspace),
      index,
    );
    await vouchInstall(store, moduleRecordId);
  });

  afterEach(async () => {
    await repo.cleanup();
  });

  test("invokes a contribution through the host it was opened with", async () => {
    const chosen = recordingHost();
    const opened = repo.keep(
      await openWorkspace({
        core: FIXTURE_CORE,
        workspace: repo.workspace,
        scope: repo.scope,
        now: repo.now,
        moduleHost: chosen.factory,
      }),
    );

    const answered = await invokeContribution(opened, MODULE, ECHO, { said: "hello" });

    expect(answered).toMatchObject({ ok: true, output: { said: "hello" } });
    expect(chosen.loads).toHaveLength(1);
  });
});
