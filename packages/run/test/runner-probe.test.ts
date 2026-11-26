import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hexOfRecordId, parseSubject, type ResourceDescriptor, readEntryFor, recordId } from "@musai/records";
import { FIXTURE_CORE, makeCheckout } from "@musai/test-support";
import { execa } from "execa";
import { describe, expect, test } from "vitest";
import { RunRefusedError } from "../src/hygiene.js";
import { inspectedImage, localImage } from "../src/image-engine.js";
import {
  imageEnvironment,
  inputSubject,
  type ProbeAnswer,
  parseEntityTag,
  parseFileDigest,
  parseImageIdentity,
  parsePypiRelease,
  probeSubstrate,
  readingLifetimeMs,
  readingOf,
  resolveProbe,
  subjectText,
} from "../src/probe.js";
import { performRecipe } from "../src/spawn.js";
import { readingsOfResolved, resolveSubstrates, scratchObjects } from "../src/substrate.js";

const TREE = { name: "tree", uri: "musai:tree" } as const;

const daemon = await execa("docker", ["info"], { reject: false, timeout: 5000 }).catch(() => undefined);

function http(status: number, body: string, headers: Record<string, string> = {}): ProbeAnswer {
  return { kind: "http", response: { status, headers, body: new TextEncoder().encode(body) } };
}

async function serve(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ readonly host: string; readonly close: () => Promise<void> }> {
  const server = createServer(handler);
  await new Promise<void>((done) => server.listen(0, "localhost", done));
  const { port } = server.address() as AddressInfo;
  return { host: `localhost:${port}`, close: () => new Promise((done) => server.close(() => done())) };
}

describe("an input names its subject by template, arguments and parser", () => {
  test("each kind spells one subject in the module's canonical form", () => {
    expect(inputSubject("subtree:src/", FIXTURE_CORE.module)).toBe('fixture.core/subtree({"path":"src"})#git-tree');
    expect(inputSubject("lockfile:uv.lock", FIXTURE_CORE.module)).toBe(
      'fixture.core/lockfile({"path":"uv.lock"})#sha256',
    );
    expect(inputSubject("image:redis:7.4.1", FIXTURE_CORE.module)).toBe(
      'fixture.core/image({"name":"library/redis","registry":"registry-1.docker.io","tag":"7.4.1"})#identity',
    );
    expect(inputSubject("image:localhost:5000/team/app:1", FIXTURE_CORE.module)).toBe(
      'fixture.core/image({"name":"team/app","registry":"localhost:5000","tag":"1"})#identity',
    );
    expect(inputSubject("pypi:requests==2.32.3", FIXTURE_CORE.module)).toBe(
      'fixture.core/pypi({"index":"https://pypi.org","name":"requests","version":"2.32.3"})#release',
    );
    expect(inputSubject("http:https://example.org/a", FIXTURE_CORE.module)).toBe(
      'fixture.core/http({"url":"https://example.org/a"})#etag',
    );
    expect(inputSubject("ref:origin/main", FIXTURE_CORE.module)).toBe(
      'fixture.core/ref({"name":"origin/main"})#object',
    );
    for (const spec of ["subtree:src", "pypi:demo", "image:redis:1"]) {
      expect(parseSubject(inputSubject(spec, FIXTURE_CORE.module)).ok, spec).toBe(true);
    }
  });

  test("refuses a locator that is no http, https or file URL before anything is read", () => {
    expect(() => inputSubject("http:example.com", FIXTURE_CORE.module)).toThrow(
      /example.com is no http, https or file locator/,
    );
    expect(() => inputSubject("pypi:demo@notaurl", FIXTURE_CORE.module)).toThrow(
      /notaurl is no http, https or file locator/,
    );
    expect(() => inputSubject("http:ftp://example.com/a", FIXTURE_CORE.module)).toThrow(RunRefusedError);
  });

  test("names a recorded file relative to the tree and refuses one outside it", () => {
    expect(inputSubject("pypi:demo@file:fixtures/pypi/", FIXTURE_CORE.module)).toBe(
      'fixture.core/pypi({"index":"file:fixtures/pypi","name":"demo"})#release',
    );
    for (const [spec, refusal] of [
      ["pypi:demo@file:///srv/pypi", /names a file by an absolute path/],
      ["http:file:/etc/hostname", /names a file by an absolute path/],
      ["pypi:demo@file:../pypi", /stays inside the tree/],
    ] as const) {
      expect(() => inputSubject(spec, FIXTURE_CORE.module), spec).toThrow(refusal);
    }
  });

  test("refuses an unknown kind, a path leaving the tree and an image without a tag", () => {
    expect(() => inputSubject("docker:redis", FIXTURE_CORE.module)).toThrow(
      /docker is no input kind; an input is one of http:, image:/,
    );
    expect(() => inputSubject("subtree:../elsewhere", FIXTURE_CORE.module)).toThrow(RunRefusedError);
    expect(() => inputSubject("lockfile:/etc/passwd", FIXTURE_CORE.module)).toThrow(/stays inside the tree/);
    expect(() => inputSubject("image:redis", FIXTURE_CORE.module)).toThrow(/\[<registry>\/\]<name>:<tag>/);
    expect(() => inputSubject("pypi:", FIXTURE_CORE.module)).toThrow(/names nothing to read/);
  });

  test("a ref reads in prose by the name git spells it", () => {
    expect(subjectText(inputSubject("ref:origin/main", FIXTURE_CORE.module))).toBe("the ref origin/main");
  });

  test("refuses a ref spelled as a revision expression or an option, which no single ref names", () => {
    for (const spec of ["ref:main..dev", "ref:main~1", "ref:-x", "ref:main^", "ref:a b", "ref:refs/heads/"]) {
      expect(() => inputSubject(spec, FIXTURE_CORE.module), spec).toThrow(/a ref is named as git spells/);
    }
  });

  test("refuses the whole tree as a subtree input, since the kernel reads it under its own subject", () => {
    for (const spec of ["subtree:.", "subtree:./", "subtree:src/.."]) {
      expect(() => inputSubject(spec, FIXTURE_CORE.module), spec).toThrow(
        /the whole tree is always read, as musai:tree#git-tree/,
      );
    }
  });
});

describe("a parser reads an answer and nothing else", () => {
  test("a manifest is named by the registry's digest, else by its body's", () => {
    expect(parseImageIdentity(http(200, "{}", { "docker-content-digest": "sha256:aa" }))).toStrictEqual({
      digest: "sha256:aa",
    });
    expect(parseImageIdentity(http(200, "{}"))).toStrictEqual({
      digest: "sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
    });
    expect(parseImageIdentity(http(404, ""))).toBeNull();
    expect(() => parseImageIdentity(http(500, ""))).toThrow(/HTTP 500/);
  });

  test("an engine's image reads as the digest it pulled the tag's repository by, else as its id", () => {
    const reference = { registry: "registry-1.docker.io", name: "library/ministore", tag: "6.5.1" };
    const id = `sha256:${"1".repeat(64)}`;
    const pulled = (repoDigests: string[]): ProbeAnswer => ({ kind: "image", local: { id, repoDigests }, reference });

    expect(parseImageIdentity(pulled([`ministore@sha256:${"2".repeat(64)}`]))).toStrictEqual({
      digest: `sha256:${"2".repeat(64)}`,
    });
    expect(parseImageIdentity(pulled([`docker.io/library/ministore@sha256:${"3".repeat(64)}`]))).toStrictEqual({
      digest: `sha256:${"3".repeat(64)}`,
    });
    expect(parseImageIdentity(pulled([`other/ministore@sha256:${"4".repeat(64)}`]))).toStrictEqual({ id });
    expect(parseImageIdentity(pulled([]))).toStrictEqual({ id });
  });

  test("a PyPI project reads as its version and its files' digests in code-unit order", () => {
    const body = JSON.stringify({
      info: { version: "1.0" },
      urls: [{ digests: { sha256: "bb" } }, { digests: { sha256: "aa" } }],
    });
    expect(parsePypiRelease(http(200, body))).toStrictEqual({ version: "1.0", files: ["sha256:aa", "sha256:bb"] });
    expect(() => parsePypiRelease(http(200, "{}"))).toThrow(/no info.version/);
  });

  test("a URL reads as its entity tag, else its body's digest; a file as its digest or absent", () => {
    expect(parseEntityTag(http(200, "x", { etag: 'W/"1"' }))).toBe('etag:W/"1"');
    expect(parseEntityTag(http(200, ""))).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(parseFileDigest({ kind: "file", bytes: null })).toBeNull();
    expect(() => parseFileDigest(http(200, ""))).toThrow(RunRefusedError);
  });

  test("a reading holds its value under its subject and nothing about when or where it was read", () => {
    const reading = readingOf(inputSubject("lockfile:uv.lock", FIXTURE_CORE.module), "sha256:00");
    expect(reading).toStrictEqual({
      kind: "reading",
      schemaVersion: 2,
      subject: 'fixture.core/lockfile({"path":"uv.lock"})#sha256',
      value: "sha256:00",
    });
  });
});

describe("a reading's lifetime is its template's", () => {
  test("a template reaching the network ends a reading a day after the citing run starts, and a tree read never", () => {
    expect(readingLifetimeMs(inputSubject("pypi:requests", FIXTURE_CORE.module))).toBe(24 * 60 * 60 * 1000);
    expect(readingLifetimeMs(inputSubject("lockfile:uv.lock", FIXTURE_CORE.module))).toBeUndefined();
    expect(readingLifetimeMs(inputSubject("subtree:src", FIXTURE_CORE.module))).toBeUndefined();
    expect(readingLifetimeMs(inputSubject("ref:origin/main", FIXTURE_CORE.module))).toBeUndefined();
  });
});

describe("an input resolves to the reading it makes", () => {
  test("a subtree, a lockfile and a recorded index answer in the tree the run stands on", async () => {
    const checkout = await makeCheckout();
    const index = join(checkout.dir, "index");
    try {
      await mkdir(join(checkout.dir, "src"));
      await writeFile(join(checkout.dir, "src", "a.py"), "x = 1\n");
      await writeFile(join(checkout.dir, "uv.lock"), "locked\n");
      await mkdir(join(index, "pypi", "demo"), { recursive: true });
      await writeFile(join(index, "pypi", "demo", "json"), JSON.stringify({ info: { version: "2.0" } }));
      const declared: ResourceDescriptor[] = [
        TREE,
        probeSubstrate("subtree:src", "tree", FIXTURE_CORE.module),
        probeSubstrate("lockfile:uv.lock", "tree", FIXTURE_CORE.module),
        probeSubstrate("lockfile:absent.lock", "tree", FIXTURE_CORE.module),
        probeSubstrate("pypi:demo@file:index", "tree", FIXTURE_CORE.module),
      ];
      const resolved = await resolveSubstrates(declared, { tree: { directory: checkout.dir } });
      const readings = readingsOfResolved(declared, resolved);
      const tree = resolved[0]!.digest!.gitTree!;
      // The measured tree's objects sit in the operator's scratch store, never in the checkout.
      const { stdout: subtree } = await execa("git", ["-C", checkout.dir, "rev-parse", `${tree}:src`], {
        env: { GIT_ALTERNATE_OBJECT_DIRECTORIES: scratchObjects() },
      });
      expect(readings.map(({ reading }) => [reading.subject, reading.value])).toStrictEqual([
        [inputSubject("subtree:src", FIXTURE_CORE.module), subtree],
        [
          inputSubject("lockfile:uv.lock", FIXTURE_CORE.module),
          `sha256:${createHash("sha256").update("locked\n").digest("hex")}`,
        ],
        [inputSubject("lockfile:absent.lock", FIXTURE_CORE.module), null],
        [inputSubject("pypi:demo@file:index", FIXTURE_CORE.module), { version: "2.0", files: [] }],
      ]);
      for (const [position, { id, reading }] of readings.entries()) {
        expect(resolved[position + 1]!.digest).toStrictEqual({ sha256: hexOfRecordId(id) });
        expect(id).toBe(recordId(reading));
      }
    } finally {
      await checkout.cleanup();
    }
  });

  test("a ref answers the object its repository holds under it, and null where it holds none", async () => {
    const checkout = await makeCheckout();
    try {
      const who = ["-c", "user.name=t", "-c", "user.email=t@t"];
      await execa("git", ["-C", checkout.dir, "branch", "side"]);
      await execa("git", ["-C", checkout.dir, ...who, "commit", "-q", "--allow-empty", "-m", "second"]);
      const head = (await execa("git", ["-C", checkout.dir, "rev-parse", "HEAD"])).stdout;
      const side = (await execa("git", ["-C", checkout.dir, "rev-parse", "side"])).stdout;
      const declared: ResourceDescriptor[] = [
        TREE,
        probeSubstrate("ref:side", "tree", FIXTURE_CORE.module),
        probeSubstrate("ref:HEAD", "tree", FIXTURE_CORE.module),
        probeSubstrate("ref:gone", "tree", FIXTURE_CORE.module),
      ];
      const resolved = await resolveSubstrates(declared, { tree: { directory: checkout.dir } });
      expect(readingsOfResolved(declared, resolved).map(({ reading }) => reading.value)).toStrictEqual([
        side,
        head,
        null,
      ]);
    } finally {
      await checkout.cleanup();
    }
  });

  test.skipIf(process.platform === "win32")(
    "a file reached through a symlink leaving the tree is refused, never digested",
    async () => {
      const checkout = await makeCheckout();
      const outside = await mkdtemp(join(tmpdir(), "musai-outside-"));
      try {
        await writeFile(join(outside, "secret"), "a key\n");
        await symlink(join(outside, "secret"), join(checkout.dir, "lock"));
        await symlink(outside, join(checkout.dir, "root"));
        for (const spec of ["lockfile:lock", "lockfile:root/secret"]) {
          const declared = [TREE, probeSubstrate(spec, "tree", FIXTURE_CORE.module)];
          await expect(resolveSubstrates(declared, { tree: { directory: checkout.dir } }), spec).rejects.toThrow(
            /its real path leaves the tree/,
          );
        }
      } finally {
        await checkout.cleanup();
        await rm(outside, { recursive: true, force: true });
      }
    },
  );

  test("a performed run lists every input reading it consumed under its id, the tree by its digest", async () => {
    const checkout = await makeCheckout();
    try {
      await writeFile(join(checkout.dir, "uv.lock"), "locked\n");
      const declared = [TREE, probeSubstrate("lockfile:uv.lock", "tree", FIXTURE_CORE.module)];
      const { observation } = await performRecipe(
        {
          command: ["node", "-e", ""],
          workingDirectory: ".",
          environment: {},
          declared: [],
          substrates: declared,
          isolation: "hygiene",
        },
        { workingRoot: checkout.dir },
      );
      const readings = readingsOfResolved(declared, observation.resolved);
      expect(readings.map(({ reading }) => reading.subject)).toStrictEqual([
        inputSubject("lockfile:uv.lock", FIXTURE_CORE.module),
      ]);
      expect(observation.resolved[0]!.digest!.gitTree).toMatch(/^[0-9a-f]{40}$/);
      expect(observation.reads).toStrictEqual(readings.map(({ id }) => readEntryFor(id)));
    } finally {
      await checkout.cleanup();
    }
  });
});

describe("a template reaches only the hosts it is granted", () => {
  test("a registry's bearer challenge is answered from a granted realm and the manifest read", async () => {
    const seen: string[] = [];
    const registry = await serve((request, response) => {
      seen.push(`${request.url} ${request.headers.authorization ?? "-"}`);
      if (request.url?.startsWith("/token")) {
        response.end(JSON.stringify({ token: "t0" }));
        return;
      }
      if (request.headers.authorization !== "Bearer t0") {
        response.writeHead(401, {
          "www-authenticate": `Bearer realm="http://${registry.host}/token",service="r",scope="repository:app:pull"`,
        });
        response.end();
        return;
      }
      response.writeHead(200, { "docker-content-digest": "sha256:cafe" });
      response.end("{}");
    });
    const checkout = await makeCheckout();
    try {
      const spec = `image:${registry.host}/app:1`;
      const declared = [TREE, probeSubstrate(spec, "tree", FIXTURE_CORE.module)];
      const subject = inputSubject(spec, FIXTURE_CORE.module);
      expect(subject).toContain(`"registry":"${registry.host}"`);
      const resolved = await resolveSubstrates(declared, { tree: { directory: checkout.dir } });
      expect(readingsOfResolved(declared, resolved)[0]!.reading.value).toStrictEqual({ digest: "sha256:cafe" });
      expect(seen).toStrictEqual([
        "/v2/app/manifests/1 -",
        "/token?service=r&scope=repository%3Aapp%3Apull -",
        "/v2/app/manifests/1 Bearer t0",
      ]);
    } finally {
      await registry.close();
      await checkout.cleanup();
    }
  });

  test("a realm on a host the template is not granted is refused before it is asked", async () => {
    const asked: string[] = [];
    const registry = await serve((request, response) => {
      asked.push(request.url ?? "");
      response.writeHead(401, { "www-authenticate": 'Bearer realm="http://elsewhere.invalid/token"' });
      response.end();
    });
    const checkout = await makeCheckout();
    try {
      const declared = [TREE, probeSubstrate(`image:${registry.host}/app:1`, "tree", FIXTURE_CORE.module)];
      await expect(resolveSubstrates(declared, { tree: { directory: checkout.dir } })).rejects.toThrow(
        /reaches a host its template is not granted/,
      );
      expect(asked).toStrictEqual(["/v2/app/manifests/1"]);
    } finally {
      await registry.close();
      await checkout.cleanup();
    }
  });

  test("a redirect is never followed, so no host a server names is reached", async () => {
    const server = await serve((_request, response) => {
      response.writeHead(302, { location: "http://elsewhere.invalid/" });
      response.end();
    });
    const checkout = await makeCheckout();
    try {
      const declared = [TREE, probeSubstrate(`http:http://${server.host}/a`, "tree", FIXTURE_CORE.module)];
      await expect(resolveSubstrates(declared, { tree: { directory: checkout.dir } })).rejects.toThrow(
        /answered HTTP 302/,
      );
    } finally {
      await server.close();
      await checkout.cleanup();
    }
  });
});

describe("a URL read again asks the server whether what it held still stands", () => {
  const reader = { tree: async () => null, file: async () => null, ref: async () => null };
  const heldIn = (resolved: ResourceDescriptor) => JSON.parse(resolved.annotations!["value"]!);

  test("an entity tag is asked after, and a 304 answers the value it held", async () => {
    const asked: (string | undefined)[] = [];
    const server = await serve((request, response) => {
      asked.push(request.headers["if-none-match"]);
      response.writeHead(request.headers["if-none-match"] === '"v1"' ? 304 : 200, { etag: '"v2"' });
      response.end("body");
    });
    try {
      const input = probeSubstrate(`http:http://${server.host}/a`, "tree", FIXTURE_CORE.module);
      const same = await resolveProbe(input, reader, { value: 'etag:"v1"', readAt: "2026-10-05T11:00:00.000Z" });
      const moved = await resolveProbe(input, reader, { value: 'etag:"v0"', readAt: "2026-10-05T11:00:00.000Z" });

      expect(asked).toStrictEqual(['"v1"', '"v0"']);
      expect(heldIn(same)).toBe('etag:"v1"');
      expect(heldIn(moved)).toBe('etag:"v2"');
    } finally {
      await server.close();
    }
  });

  test("a body read by its digest is asked whether it changed since an hour before its run", async () => {
    const asked: (string | undefined)[] = [];
    const server = await serve((request, response) => {
      asked.push(request.headers["if-modified-since"]);
      response.writeHead(304);
      response.end();
    });
    try {
      const input = probeSubstrate(`http:http://${server.host}/a`, "tree", FIXTURE_CORE.module);
      const resolved = await resolveProbe(input, reader, { value: "sha256:aa", readAt: "2026-10-05T11:00:00.000Z" });

      expect(asked).toStrictEqual(["Mon, 05 Oct 2026 10:00:00 GMT"]);
      expect(heldIn(resolved)).toBe("sha256:aa");
    } finally {
      await server.close();
    }
  });

  test("a URL held as absent is asked plainly, since a 304 could not confirm it", async () => {
    const asked: string[] = [];
    const server = await serve((request, response) => {
      asked.push(
        Object.keys(request.headers)
          .filter((name) => name.startsWith("if-"))
          .join(","),
      );
      response.writeHead(404);
      response.end();
    });
    try {
      const input = probeSubstrate(`http:http://${server.host}/a`, "tree", FIXTURE_CORE.module);
      const resolved = await resolveProbe(input, reader, { value: null, readAt: "2026-10-05T11:00:00.000Z" });

      expect(asked).toStrictEqual([""]);
      expect(heldIn(resolved)).toBeNull();
    } finally {
      await server.close();
    }
  });

  test("a read whose time ran out is refused before anything is asked", async () => {
    let asked = 0;
    const server = await serve((_request, response) => {
      asked += 1;
      response.end("x");
    });
    try {
      const input = probeSubstrate(`http:http://${server.host}/a`, "tree", FIXTURE_CORE.module);
      await expect(resolveProbe(input, { ...reader, signal: AbortSignal.abort() })).rejects.toThrow(
        /the time for reading it ran out/,
      );
      expect(asked).toBe(0);
    } finally {
      await server.close();
    }
  });
});

describe("an image input resolves the way the run's engine would", () => {
  const SERVER = "image:musai-test-server:nightly";
  const ID = `sha256:${"a".repeat(64)}`;

  test("the engine holding the tag answers, and no registry is asked", async () => {
    const asked: string[] = [];
    const resolved = await resolveProbe(probeSubstrate(SERVER, "tree", FIXTURE_CORE.module), {
      image: async (reference) => {
        asked.push(`${reference.name}:${reference.tag}`);
        return { id: ID, repoDigests: [] };
      },
      tree: async () => null,
      file: async () => null,
      ref: async () => null,
    });

    expect(asked).toStrictEqual(["library/musai-test-server:nightly"]);
    expect(JSON.parse(resolved.annotations!["value"]!)).toStrictEqual({ id: ID });
  });

  test("a registry asking for credentials for a tag no engine holds is refused naming the pull to run", async () => {
    const registry = await serve((_request, response) => {
      response.writeHead(401);
      response.end();
    });
    try {
      const spec = `image:${registry.host}/private/app:1`;
      await expect(
        resolveProbe(probeSubstrate(spec, "tree", FIXTURE_CORE.module), {
          image: async () => null,
          tree: async () => null,
          file: async () => null,
          ref: async () => null,
        }),
      ).rejects.toThrow(`pull it first (docker pull ${registry.host}/private/app:1)`);
    } finally {
      await registry.close();
    }
  });

  test("a run is handed each image input pinned to what was read, and MUSAI_IMAGE where it reads one", () => {
    const one = [probeSubstrate(SERVER, "tree", FIXTURE_CORE.module)];
    const read = (value: unknown) => [{ annotations: { value: JSON.stringify(value) } }];

    expect(imageEnvironment(one, read({ id: ID }))).toStrictEqual({
      MUSAI_IMAGE: ID,
      MUSAI_IMAGE_MUSAI_TEST_SERVER: ID,
    });
    expect(imageEnvironment(one, read({ digest: "sha256:bb" }))).toStrictEqual({
      MUSAI_IMAGE: "musai-test-server@sha256:bb",
      MUSAI_IMAGE_MUSAI_TEST_SERVER: "musai-test-server@sha256:bb",
    });
    const two = [...one, probeSubstrate("image:localhost:5000/team/db:1", "tree", FIXTURE_CORE.module)];
    expect(imageEnvironment(two, [...read({ id: ID }), ...read({ digest: "sha256:cc" })])).toStrictEqual({
      MUSAI_IMAGE_MUSAI_TEST_SERVER: ID,
      MUSAI_IMAGE_DB: "localhost:5000/team/db@sha256:cc",
    });
  });

  test("an engine's inspect output reads as its id and pulled digests, and anything else as nothing", () => {
    expect(inspectedImage(JSON.stringify({ Id: ID, RepoDigests: ["a@sha256:b"] }))).toStrictEqual({
      id: ID,
      repoDigests: ["a@sha256:b"],
    });
    expect(inspectedImage(JSON.stringify({ Id: ID, RepoDigests: null }))).toStrictEqual({ id: ID, repoDigests: [] });
    expect(inspectedImage("not json")).toBeNull();
    expect(inspectedImage(JSON.stringify({ Id: "nope" }))).toBeNull();
  });

  test.skipIf(daemon?.exitCode !== 0)(
    "a Docker daemon answers for a tag it holds and nothing for one it lacks",
    async () => {
      const tag = `musai-probe-test:${Date.now()}`;
      await execa("sh", ["-c", `printf '' | tar -cf - --files-from /dev/null | docker import - ${tag}`]);
      try {
        const held = await localImage({
          registry: "registry-1.docker.io",
          name: `library/${tag.split(":")[0]}`,
          tag: tag.split(":")[1]!,
        });
        expect(held?.id).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(
          await localImage({ registry: "registry-1.docker.io", name: "library/musai-probe-absent", tag: "1" }),
        ).toBeNull();
      } finally {
        await execa("docker", ["rmi", tag], { reject: false });
      }
    },
  );
});
