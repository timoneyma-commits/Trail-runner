import { minWeightPerfectMatching } from './matching';

/** One stretch of path between two junctions, as the solver sees it */
export interface PEdge {
  a: number;
  b: number;
  len: number;
  required: boolean;
  /** optional compass bearings (degrees) when leaving a / leaving b along this edge – only used to make the route flow nicely */
  headA?: number;
  headB?: number;
}
export interface Problem {
  n: number; // number of junctions, numbered 0..n-1
  edges: PEdge[];
  start: number;
  end: number; // same as start for a loop
}
export interface Step {
  edge: number;
  from: number;
  to: number;
}
export interface Solution {
  walk: Step[];
  length: number;
  /** no route can be shorter than this (equals length when the answer is provably shortest) */
  lowerBound: number;
  /** true = provably the shortest possible; false = a heuristic was needed */
  exact: boolean;
  /** how many separate groups the required edges (plus start/finish) formed */
  groups: number;
  /** was the start (or finish) away from every required trail? */
  startDetached: boolean;
  oddJunctions: number;
}

/** Thrown when some required edges cannot be reached from the start at all */
export class UnreachableError extends Error {
  constructor(public edges: number[]) {
    super('Some included trails cannot be reached from the start.');
  }
}

// ---------- small priority queue ----------
export class Heap {
  private k: number[] = [];
  private v: number[] = [];
  get size() {
    return this.k.length;
  }
  push(key: number, val: number) {
    const { k, v } = this;
    let i = k.length;
    k.push(key);
    v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p];
      v[i] = v[p];
      i = p;
    }
    k[i] = key;
    v[i] = val;
  }
  pop(): [number, number] {
    const { k, v } = this;
    const top: [number, number] = [k[0], v[0]];
    const key = k.pop()!;
    const val = v.pop()!;
    const n = k.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= key) break;
        k[i] = k[c];
        v[i] = v[c];
        i = c;
      }
      k[i] = key;
      v[i] = val;
    }
    return top;
  }
}

interface Adj {
  to: Int32Array[];
  via: Int32Array[];
}

function buildAdj(p: Problem): Adj {
  const to: number[][] = Array.from({ length: p.n }, () => []);
  const via: number[][] = Array.from({ length: p.n }, () => []);
  p.edges.forEach((e, i) => {
    to[e.a].push(e.b);
    via[e.a].push(i);
    to[e.b].push(e.a);
    via[e.b].push(i);
  });
  return { to: to.map((x) => Int32Array.from(x)), via: via.map((x) => Int32Array.from(x)) };
}

/** Shortest distances from a set of sources over ALL edges (required or not) */
function dijkstra(p: Problem, adj: Adj, sources: number[], stopAt = -1) {
  const dist = new Float64Array(p.n).fill(Infinity);
  const prevEdge = new Int32Array(p.n).fill(-1);
  const heap = new Heap();
  for (const s of sources) {
    dist[s] = 0;
    heap.push(0, s);
  }
  while (heap.size) {
    const [d, u] = heap.pop();
    if (d > dist[u]) continue;
    if (u === stopAt) break;
    const to = adj.to[u], via = adj.via[u];
    for (let i = 0; i < to.length; i++) {
      const nd = d + p.edges[via[i]].len;
      if (nd < dist[to[i]]) {
        dist[to[i]] = nd;
        prevEdge[to[i]] = via[i];
        heap.push(nd, to[i]);
      }
    }
  }
  return { dist, prevEdge };
}

/** Edges on the shortest path that ends at `target` (walk back along prevEdge) */
function pathTo(p: Problem, prevEdge: Int32Array, target: number): number[] {
  const out: number[] = [];
  let u = target;
  while (prevEdge[u] >= 0) {
    const e = p.edges[prevEdge[u]];
    out.push(prevEdge[u]);
    u = e.a === u ? e.b : e.a;
  }
  return out;
}

/**
 * Rural Postman / Chinese Postman solver.
 *
 * 1. If the required edges (plus start and finish) are in several separate
 *    groups, join the groups with a minimum spanning tree of shortest
 *    connecting paths (heuristic).
 * 2. Pair up the odd junctions with a minimum-weight perfect matching, using
 *    shortest-path distances over every edge; repeat the edges on those paths
 *    (exact).
 * 3. Walk an Eulerian circuit (or path, if the finish differs from the start).
 */
export function solve(p: Problem): Solution {
  const required = p.edges.map((e, i) => (e.required ? i : -1)).filter((i) => i >= 0);
  if (!required.length) throw new Error('There is nothing to cover: no trails are included.');
  const adj = buildAdj(p);

  // ---- 1. groups of required edges (+ start / finish) ----
  const parent = Int32Array.from({ length: p.n }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  const touched = new Uint8Array(p.n);
  for (const i of required) {
    const e = p.edges[i];
    parent[find(e.a)] = find(e.b);
    touched[e.a] = touched[e.b] = 1;
  }
  const startDetached = !touched[p.start] || !touched[p.end];
  touched[p.start] = touched[p.end] = 1;
  const groupOf = new Map<number, number>();
  const members: number[][] = [];
  for (let v = 0; v < p.n; v++) {
    if (!touched[v]) continue;
    const r = find(v);
    let g = groupOf.get(r);
    if (g === undefined) {
      g = members.length;
      groupOf.set(r, g);
      members.push([]);
    }
    members[g].push(v);
  }
  const k = members.length;
  const extra: number[] = []; // edges walked in addition to one pass of each required edge

  if (k > 1) {
    // shortest hop from every group to every other group
    const runs = members.map((m) => dijkstra(p, adj, m));
    const best = (g: number, h: number) => {
      let node = -1, d = Infinity;
      for (const v of members[h]) if (runs[g].dist[v] < d) (d = runs[g].dist[v]), (node = v);
      return { node, d };
    };
    // Prim's minimum spanning tree over the groups, grown from the start's group
    const startGroup = groupOf.get(find(p.start))!;
    const inTree = new Uint8Array(k);
    const cost = new Float64Array(k).fill(Infinity);
    const from = new Int32Array(k).fill(-1);
    const entry = new Int32Array(k).fill(-1);
    cost[startGroup] = 0;
    for (let step = 0; step < k; step++) {
      let g = -1;
      for (let i = 0; i < k; i++) if (!inTree[i] && (g < 0 || cost[i] < cost[g])) g = i;
      if (cost[g] === Infinity) {
        // whatever is left cannot be reached, even using roads and left-out paths
        const lost = new Set<number>();
        for (let i = 0; i < k; i++) if (!inTree[i]) lost.add(i);
        throw new UnreachableError(required.filter((i) => lost.has(groupOf.get(find(p.edges[i].a))!)));
      }
      inTree[g] = 1;
      if (from[g] >= 0) extra.push(...pathTo(p, runs[from[g]].prevEdge, entry[g]));
      for (let h = 0; h < k; h++) {
        if (inTree[h]) continue;
        const b = best(g, h);
        if (b.d < cost[h]) {
          cost[h] = b.d;
          from[h] = g;
          entry[h] = b.node;
        }
      }
    }
  }

  // ---- 2. pair up odd junctions ----
  /** cheapest set of extra edges that makes every junction even, given the edges walked so far */
  const pairUp = (base: number[], wantPaths: boolean) => {
    const deg = new Int32Array(p.n);
    for (const i of base) {
      deg[p.edges[i].a]++;
      deg[p.edges[i].b]++;
    }
    if (p.start !== p.end) {
      // an open route: the two ends are allowed (in fact needed) to be odd
      deg[p.start]++;
      deg[p.end]++;
    }
    const odd: number[] = [];
    for (let v = 0; v < p.n; v++) if (deg[v] % 2) odd.push(v);
    const paths: number[] = [];
    let cost = 0;
    if (odd.length) {
      const m = odd.length;
      const D = new Float64Array(m * m);
      odd.forEach((v, i) => {
        const { dist } = dijkstra(p, adj, [v]);
        for (let j = 0; j < m; j++) D[i * m + j] = dist[odd[j]];
      });
      const mate = minWeightPerfectMatching(m, (i, j) => D[i * m + j]);
      for (let i = 0; i < m; i++) {
        if (mate[i] < i) continue;
        cost += D[i * m + mate[i]];
        if (!wantPaths) continue;
        const { prevEdge } = dijkstra(p, adj, [odd[i]], odd[mate[i]]);
        paths.push(...pathTo(p, prevEdge, odd[mate[i]]));
      }
    }
    return { odd: odd.length, paths, cost };
  };
  const paired = pairUp([...required, ...extra], true);
  extra.push(...paired.paths);

  // ---- 3. Eulerian circuit / path (Hierholzer) ----
  const walk = eulerWalk(p, [...required, ...extra]);
  let length = 0;
  for (const s of walk) length += p.edges[s.edge].len;

  // With one group the answer is provably the shortest. With several groups,
  // work out a floor no route can beat: the required trails plus the cheapest
  // pairing of their odd junctions, ignoring the need to join the groups up.
  let lowerBound = length;
  if (k > 1) {
    let req = 0;
    for (const i of required) req += p.edges[i].len;
    lowerBound = Math.min(length, req + pairUp(required, false).cost);
  }
  return {
    walk, length, lowerBound,
    exact: k === 1 || length - lowerBound < 0.05,
    groups: k, startDetached, oddJunctions: paired.odd,
  };
}

const turn = (inBearing: number, outBearing: number) => {
  const d = Math.abs(((outBearing - inBearing + 540) % 360) - 180);
  return d; // 0 = straight on, 180 = U-turn
};

function eulerWalk(p: Problem, multi: number[]): Step[] {
  // every traversal is its own "ticket"; tickets[v] lists the ones touching junction v
  const used = new Uint8Array(multi.length);
  const tickets: number[][] = Array.from({ length: p.n }, () => []);
  multi.forEach((e, t) => {
    tickets[p.edges[e].a].push(t);
    if (p.edges[e].b !== p.edges[e].a) tickets[p.edges[e].b].push(t);
  });

  /** choose the next unused ticket at v: prefer going straight on, avoid doubling straight back */
  const pick = (v: number, arrivedBy: Step | null): number => {
    let bestT = -1, bestScore = Infinity;
    const list = tickets[v];
    for (let i = list.length - 1; i >= 0; i--) {
      const t = list[i];
      if (used[t]) {
        list[i] = list[list.length - 1];
        list.pop();
        continue;
      }
      const e = p.edges[multi[t]];
      let score = 0;
      if (arrivedBy) {
        const ae = p.edges[arrivedBy.edge];
        const back = arrivedBy.to === ae.b && arrivedBy.from === ae.a ? ae.headB : ae.headA; // bearing pointing back the way we came
        const out = e.a === v ? e.headA : e.headB;
        if (back !== undefined && out !== undefined) score = turn(back + 180, out);
        if (multi[t] === arrivedBy.edge) score += 400; // immediate U-turn on the same path: last resort
      }
      if (score < bestScore) (bestScore = score), (bestT = t);
    }
    return bestT;
  };

  const stackV: number[] = [p.start];
  const stackS: (Step | null)[] = [null];
  const out: Step[] = [];
  while (stackV.length) {
    const v = stackV[stackV.length - 1];
    const t = pick(v, stackS[stackS.length - 1]);
    if (t < 0) {
      stackV.pop();
      const s = stackS.pop();
      if (s) out.push(s);
    } else {
      used[t] = 1;
      const e = p.edges[multi[t]];
      const to = e.a === v ? e.b : e.a;
      stackV.push(to);
      stackS.push({ edge: multi[t], from: v, to });
    }
  }
  out.reverse();
  return out;
}

/** Independent check of an answer. Returns a list of problems (empty = all good). */
export function verify(p: Problem, s: Solution): string[] {
  const problems: string[] = [];
  const seen = new Uint8Array(p.edges.length);
  let at = p.start;
  s.walk.forEach((st, i) => {
    const e = p.edges[st.edge];
    if (st.from !== at) problems.push(`route jumps at step ${i}`);
    if (!((e.a === st.from && e.b === st.to) || (e.b === st.from && e.a === st.to))) problems.push(`step ${i} does not follow its path`);
    seen[st.edge] = 1;
    at = st.to;
  });
  if (at !== p.end) problems.push('route does not end at the finish');
  const missed = p.edges.filter((e, i) => e.required && !seen[i]).length;
  if (missed) problems.push(`${missed} included segment(s) are not in the route`);
  return problems;
}

/** Shortest distance from `source` to every junction, over all edges */
export function distancesFrom(p: Problem, source: number): Float64Array {
  return dijkstra(p, buildAdj(p), [source]).dist;
}
