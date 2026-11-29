interface Solved {
  /** A schedule meeting every step, undefined where no schedule does. */
  readonly potential: Float64Array | undefined;
  readonly root: Int32Array;
  /** Each point's fixed distance from its part's root. */
  readonly offset: Float64Array;
  /** Each point's steps that a step back holds at one fixed length. */
  readonly fixed: readonly (readonly number[])[];
}

interface Tree {
  readonly dist: Float64Array;
  readonly by: Int32Array;
}

/** A simple temporal network (Dechter, Meiri and Pearl 1991): each step says `x[to] - x[from] <=
 * length`, and the most `x[v] - x[u]` can be is the shortest path from u to v. */
export class TemporalNetwork<R> {
  private readonly from: number[] = [];
  private readonly to: number[] = [];
  private readonly length: number[] = [];
  private readonly reason: (R | undefined)[] = [];
  private readonly slot = new Map<number, number>();
  private readonly out: number[][];
  private solved: Solved | undefined;
  private readonly trees = new Map<number, Tree>();
  private readonly asked = new Map<number, number>();

  readonly size: number;

  constructor(size: number) {
    this.size = size;
    this.out = Array.from({ length: size }, () => []);
  }

  /** Says `x[v] - x[u] <= w`, keeping the tightest of two steps between one pair. */
  step(u: number, v: number, w: number, reason?: R): void {
    const k = u * this.size + v;
    const held = this.slot.get(k);
    if (held === undefined) {
      this.slot.set(k, this.from.length);
      (this.out[u] as number[]).push(this.from.length);
      this.from.push(u);
      this.to.push(v);
      this.length.push(w);
      this.reason.push(reason);
    } else if (w < (this.length[held] as number)) {
      this.length[held] = w;
      this.reason[held] = reason;
    }
  }

  /** The most `x[v] - x[u]` can be; with steps that cannot all hold, nothing bounds it. */
  most(u: number, v: number): number {
    const solved = this.solution();
    if (solved.potential === undefined) {
      return Number.POSITIVE_INFINITY;
    }
    if (u === v) {
      return 0;
    }
    if (solved.root[u] === solved.root[v]) {
      return (solved.offset[v] as number) - (solved.offset[u] as number);
    }
    const reduced = this.tree(u, v).dist[v] as number;
    const p = solved.potential;
    return reduced === Number.POSITIVE_INFINITY ? reduced : reduced - (p[u] as number) + (p[v] as number);
  }

  /** The reasons of the steps on a shortest path from u to v, by the fewest steps where the two
   * are held at one fixed distance. */
  reasons(u: number, v: number): R[] {
    const solved = this.solution();
    if (solved.potential === undefined || u === v) {
      return [];
    }
    const by = new Int32Array(this.size).fill(-1);
    if (solved.root[u] === solved.root[v]) {
      const queue = [u];
      by[u] = -2;
      for (let head = 0; head < queue.length && by[v] === -1; head++) {
        const at = queue[head] as number;
        for (const e of solved.fixed[at] as number[]) {
          const next = this.to[e] as number;
          if (by[next] === -1) {
            by[next] = e;
            queue.push(next);
          }
        }
      }
    } else {
      const tree = this.tree(u, v);
      if (tree.dist[v] === Number.POSITIVE_INFINITY) {
        return [];
      }
      by.set(tree.by);
    }
    const reasons: R[] = [];
    for (let at = v; at !== u; at = this.from[by[at] as number] as number) {
      const r = this.reason[by[at] as number];
      if (r !== undefined) {
        reasons.push(r);
      }
    }
    return reasons.reverse();
  }

  private solution(): Solved {
    if (this.solved === undefined) {
      this.solved = this.solve();
    }
    return this.solved;
  }

  /** A shortest-path tree from u reaching v, kept whole once u is asked about twice. */
  private tree(u: number, v: number): Tree {
    const kept = this.trees.get(u);
    if (kept !== undefined) {
      return kept;
    }
    const asked = (this.asked.get(u) ?? 0) + 1;
    this.asked.set(u, asked);
    const tree = this.shortest(u, asked > 1 ? -1 : v);
    if (asked > 1) {
      this.trees.set(u, tree);
    }
    return tree;
  }

  /** A feasible schedule, by Bellman-Ford from a source joined to every point, and the parts that
   * steps both ways hold at one fixed distance. */
  private solve(): Solved {
    const n = this.size;
    const potential = this.schedule();
    if (potential === undefined) {
      return { potential: undefined, root: new Int32Array(0), offset: new Float64Array(0), fixed: [] };
    }
    const fixed: number[][] = Array.from({ length: n }, () => []);
    for (let e = 0; e < this.from.length; e++) {
      const [u, v] = [this.from[e] as number, this.to[e] as number];
      const back = this.slot.get(v * n + u);
      if (back !== undefined && this.length[back] === -(this.length[e] as number)) {
        (fixed[u] as number[]).push(e);
      }
    }
    const root = new Int32Array(n).fill(-1);
    const offset = new Float64Array(n);
    for (let start = 0; start < n; start++) {
      if (root[start] !== -1) {
        continue;
      }
      root[start] = start;
      const part = [start];
      for (let head = 0; head < part.length; head++) {
        const u = part[head] as number;
        for (const e of fixed[u] as number[]) {
          const v = this.to[e] as number;
          if (root[v] === -1) {
            root[v] = start;
            offset[v] = (offset[u] as number) + (this.length[e] as number);
            part.push(v);
          }
        }
      }
    }
    return { potential, root, offset, fixed };
  }

  /** Bellman-Ford in Yen's order, steps up the points ascending then steps down descending, so a
   * network laid out in time order settles in a few rounds; undefined where no schedule holds. */
  private schedule(): Float64Array | undefined {
    const n = this.size;
    const potential = new Float64Array(n);
    for (let round = 0; round <= n; round++) {
      let changed = false;
      for (let pass = 0; pass < 2; pass++) {
        for (let k = 0; k < n; k++) {
          const u = pass === 0 ? k : n - 1 - k;
          for (const e of this.out[u] as number[]) {
            const v = this.to[e] as number;
            if (pass === 0 ? v < u : v > u) {
              continue;
            }
            const via = (potential[u] as number) + (this.length[e] as number);
            if (via < (potential[v] as number)) {
              potential[v] = via;
              changed = true;
            }
          }
        }
      }
      if (!changed) {
        return potential;
      }
    }
    return undefined;
  }

  /** Dijkstra over lengths the schedule makes non-negative, stopping at `target` if given. */
  private shortest(source: number, target: number): Tree {
    const n = this.size;
    const p = (this.solved as Solved).potential as Float64Array;
    const dist = new Float64Array(n).fill(Number.POSITIVE_INFINITY);
    const by = new Int32Array(n).fill(-1);
    const done = new Uint8Array(n);
    dist[source] = 0;
    const heap = new Heap();
    heap.push(source, 0);
    while (heap.size > 0) {
      const [u, d] = heap.pop();
      if (done[u] === 1 || d !== dist[u]) {
        continue;
      }
      done[u] = 1;
      if (u === target) {
        break;
      }
      for (const e of this.out[u] as number[]) {
        const v = this.to[e] as number;
        const via = d + (this.length[e] as number) + (p[u] as number) - (p[v] as number);
        if (via < (dist[v] as number)) {
          dist[v] = via;
          by[v] = e;
          heap.push(v, via);
        }
      }
    }
    return { dist, by };
  }
}

class Heap {
  private readonly points: number[] = [];
  private readonly keys: number[] = [];

  get size(): number {
    return this.points.length;
  }

  push(point: number, key: number): void {
    const { points, keys } = this;
    let at = points.length;
    points.push(point);
    keys.push(key);
    while (at > 0) {
      const up = (at - 1) >> 1;
      if ((keys[up] as number) <= key) {
        break;
      }
      points[at] = points[up] as number;
      keys[at] = keys[up] as number;
      at = up;
    }
    points[at] = point;
    keys[at] = key;
  }

  pop(): [number, number] {
    const { points, keys } = this;
    const top: [number, number] = [points[0] as number, keys[0] as number];
    const lastPoint = points.pop() as number;
    const lastKey = keys.pop() as number;
    const n = points.length;
    if (n > 0) {
      let at = 0;
      for (;;) {
        let child = 2 * at + 1;
        if (child >= n) {
          break;
        }
        if (child + 1 < n && (keys[child + 1] as number) < (keys[child] as number)) {
          child++;
        }
        if ((keys[child] as number) >= lastKey) {
          break;
        }
        points[at] = points[child] as number;
        keys[at] = keys[child] as number;
        at = child;
      }
      points[at] = lastPoint;
      keys[at] = lastKey;
    }
    return top;
  }
}
