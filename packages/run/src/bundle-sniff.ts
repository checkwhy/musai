import { createReadStream } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { createGunzip } from "node:zlib";

const BLOCK = 512;

/** The file at a bundle's root that every musai bundle carries. */
const MANIFEST = "bundle.json";

/** Read only as a regular file: a symlink could lead out of the tree it is listed in. */
async function startsGzip(path: string): Promise<boolean> {
  if (!(await lstat(path).catch(() => null))?.isFile()) {
    return false;
  }
  const handle = await open(path, "r").catch(() => null);
  if (handle === null) {
    return false;
  }
  try {
    const head = Buffer.alloc(2);
    const { bytesRead } = await handle.read(head, 0, 2, 0).catch(() => ({ bytesRead: 0 }));
    return bytesRead === 2 && head[0] === 0x1f && head[1] === 0x8b;
  } finally {
    await handle.close();
  }
}

/** Whether `path` is a gzipped ustar archive with `bundle.json` at its root, read only up to the
 * entry that settles it, since a bundle's entries are sorted by name. */
export async function isMusaiBundle(path: string): Promise<boolean> {
  if (!(await startsGzip(path))) {
    return false;
  }
  const stream = createReadStream(path).pipe(createGunzip());
  let pending = Buffer.alloc(0);
  let skip = 0;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      pending = Buffer.concat([pending, chunk]);
      for (;;) {
        if (skip > 0) {
          const dropped = Math.min(skip, pending.length);
          pending = pending.subarray(dropped);
          skip -= dropped;
          if (skip > 0) {
            break;
          }
        }
        if (pending.length < BLOCK) {
          break;
        }
        const header = pending.subarray(0, BLOCK);
        pending = pending.subarray(BLOCK);
        const name = header.subarray(0, 100).toString("utf8").replace(/\0.*$/s, "");
        if (name.length === 0 || name > MANIFEST || header.subarray(257, 262).toString("latin1") !== "ustar") {
          return false;
        }
        if (name === MANIFEST) {
          return true;
        }
        const size = Number.parseInt(header.subarray(124, 136).toString("latin1").replace(/\0.*$/s, ""), 8);
        if (!Number.isSafeInteger(size)) {
          return false;
        }
        skip = Math.ceil(size / BLOCK) * BLOCK;
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    stream.destroy();
  }
}
