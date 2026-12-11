import { distancesFrom, Heap, solve, type Problem, type Solution, type Step } from './solve';

export interface DistanceOptions {
  /** how long the route should be, metres */
  target: number;
  /**
   * How much worse a metre off the trails is than a metre on them.
   * 1 = use roads / left-out paths freely, 3 = only for short hops, Infinity = never.
   */
  linkPenalty: number;
}

export interface DistanceResult {
  solution: Solution;
  /** the problem that was actually solved (trails chosen for this distance marked required) – for checking */
  solved: Problem;
  /** real length of the route, metres */
  length: number;
  /** every trail that can be reached is in the route, and it is still shorter than asked */
  ranOut: boolean;
  /** metres of the route that repeat ground already covered, or are off the trails */
  waste: number;
}

/**
 * Build a route of roughly `target` metres that stays on trails as much as it can.
 *
 * In `p`, `required` marks the edges that count as trails; every other edge
 * (road, paved or left-out path) is a link.
 *
 * Two kinds of route are tried, and the one nearest the target with the least
 * "wasted" distance (repeated ground, or off the trails) wins:
 *  1. Loops: out to one or two turning points and back by a different way.
 *  2. Coverage: the trails nearest the start, all covered, using the same
 *     solver as "every trail". Used when a simple loop cannot be made long
 *     enough without lots of repeats (e.g. a long run in a small park).
 */
export function solveDistance(p: Problem, o: DistanceOptions): DistanceResult {
  const trail = p.edges.map((e) => e.required);
  // Links cost extra, so the route only leaves the trails when the detour saved is worth it.
  // With "never", links are removed altogether.
  const keep = p.edges.map((_, i) => trail[i] || Number.isFinite(o.linkPenalty));
  const orig: number[] = [];
  keep.forEach((k, i) => k && orig.push(i));
  const edges = orig.map((i) => ({ ...p.edges[i], len: p.edges[i].len * (trail[i] ? 1 : o.linkPenalty), required: false }));
  const base: Problem = { n: p.n, edges, start: p.start, end: p.end };

  // rank the trails: nearest to the start and finish first
  const dS = distancesFrom(base, p.start);
  const dE = p.end === p.start ? dS : distancesFrom(base, p.end);
  const ranked = edges
    .map((e, i) => ({ i, key: Math.min(dS[e.a], dS[e.b]) + Math.min(dE[e.a], dE[e.b]) + e.len }))
    .filter((x) => trail[orig[x.i]] && Number.isFinite(x.key))
    .sort((x, y) => x.key - y.key)
    .map((x) => x.i);
  if (!ranked.length)
    throw new Error(
      Number.isFinite(o.linkPenalty)
        ? 'No trails can be reached from your start.'
        : 'No trails can be reached from your start without leaving the trails. Move the start onto a trail, or allow short hops off the trails.',
    );

  // real (unpenalised) length, and how much of it is "wasted": repeated ground or off the trails
  const measure = (walk: Step[]) => {
    let len = 0, waste = 0;
    const seen = new Set<number>();
    for (const st of walk) {
      const e = p.edges[orig[st.edge]];
      len += e.len;
      if (seen.has(st.edge) || !trail[orig[st.edge]]) waste += e.len;
      seen.add(st.edge);
    }
    return { len, waste };
  };
  interface Try { walk: Step[]; len: number; waste: number; chosen: number[]; sol?: Solution }
  const cache = new Map<string, Try>();
  const attempt = (chosen: number[]): Try => {
    const id = chosen.join(',');
    let r = cache.get(id);
    if (!r) {
      const set = new Set(chosen);
      const sol = solve({ ...base, edges: edges.map((e, i) => ({ ...e, required: set.has(i) })) });
      r = { walk: sol.walk, sol, ...measure(sol.walk), chosen };
      cache.set(id, r);
    }
    return r;
  };

  // Anything within 3% of the target is "on target"; among those, least wasted distance wins.
  const off = (r: Try) => Math.max(0, Math.abs(r.len - o.target) / o.target - 0.03);
  let best: Try | null = null;
  const consider = (r: Try) => {
    if (!best || off(r) < off(best) || (off(r) === off(best) && r.waste < best.waste)) best = r;
  };

  /** grow the set of nearest trails until the route is about the right length */
  const search = (order: number[]) => {
    if (!order.length) return;
    const prefix = (k: number) => attempt(order.slice(0, k));
    let lo = 1, hi = order.length;
    const first = prefix(1), all = prefix(hi);
    consider(first);
    consider(all);
    if (all.len <= o.target || first.len >= o.target) return;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      const r = prefix(mid);
      consider(r);
      if (r.len <= o.target) lo = mid;
      else hi = mid;
    }
    // fine-tune: add (or swap in) one of the next few trails, whichever works out best
    for (let j = lo; j < Math.min(order.length, lo + 12); j++) consider(attempt([...order.slice(0, lo), order[j]]));
    for (let j = lo; j < Math.min(order.length, lo + 6); j++) consider(attempt([...order.slice(0, lo - 1), order[j]]));
  };

  // ---- 1. loops through one or two turning points ----
  const to: number[][] = Array.from({ length: p.n }, () => []);
  const via: number[][] = Array.from({ length: p.n }, () => []);
  edges.forEach((e, i) => {
    to[e.a].push(e.b);
    via[e.a].push(i);
    to[e.b].push(e.a);
    via[e.b].push(i);
  });
  const dijkstra = (source: number, cost: Float64Array, stopAt = -1) => {
    const dist = new Float64Array(p.n).fill(Infinity);
    const prev = new Int32Array(p.n).fill(-1);
    const heap = new Heap();
    dist[source] = 0;
    heap.push(0, source);
    while (heap.size) {
      const [d, u] = heap.pop();
      if (d > dist[u]) continue;
      if (u === stopAt) break;
      for (let i = 0; i < to[u].length; i++) {
        const nd = d + cost[via[u][i]];
        if (nd < dist[to[u][i]]) {
          dist[to[u][i]] = nd;
          prev[to[u][i]] = via[u][i];
          heap.push(nd, to[u][i]);
        }
      }
    }
    return { dist, prev };
  };
  /** the steps from wherever `prev` was grown from, to `target` */
  const leg = (prev: Int32Array, target: number): Step[] => {
    const out: Step[] = [];
    let u = target;
    while (prev[u] >= 0) {
      const e = edges[prev[u]];
      const from = e.a === u ? e.b : e.a;
      out.push({ edge: prev[u], from, to: u });
      u = from;
    }
    return out.reverse();
  };
  const REUSE = 4; // going back over ground already used costs this many times more
  const dearer = (cost: Float64Array, steps: Step[]) => {
    const c = cost.slice();
    for (const st of steps) c[st.edge] = edges[st.edge].len * REUSE;
    return c;
  };
  const w = Float64Array.from(edges, (e) => e.len);
  const fromStart = dijkstra(p.start, w);
  const direct = p.start === p.end ? 0 : fromStart.dist[p.end];
  if (Number.isFinite(direct)) {
    const span = o.target - direct;
    const turning = [...fromStart.dist.keys()]
      .filter((v) => fromStart.dist[v] > span * 0.12 && fromStart.dist[v] < span * 0.55 + direct)
      .sort((x, y) => fromStart.dist[x] - fromStart.dist[y]);
    const stride = Math.max(1, Math.ceil(turning.length / 60));
    for (let ti = 0; ti < turning.length; ti += stride) {
      const A = turning[ti];
      const leg1 = leg(fromStart.prev, A);
      const len1 = leg1.reduce((t, st) => t + edges[st.edge].len, 0);
      const cost1 = dearer(w, leg1);
      const fromA = dijkstra(A, cost1);
      const toEnd = dijkstra(p.end, cost1).dist;
      // second turning points that should bring the total closest to the target (A itself = straight home)
      const seconds = [...fromA.dist.keys()]
        .filter((v) => Number.isFinite(fromA.dist[v] + toEnd[v]))
        .map((v) => ({ v, miss: Math.abs(len1 + fromA.dist[v] + toEnd[v] - o.target) }))
        .sort((x, y) => x.miss - y.miss)
        .slice(0, 5);
      for (const { v: B } of seconds) {
        const leg2 = leg(fromA.prev, B);
        const home = dijkstra(B, dearer(cost1, leg2), p.end);
        if (!Number.isFinite(home.dist[p.end])) continue;
        const walk = [...leg1, ...leg2, ...leg(home.prev, p.end)];
        if (walk.length) consider({ walk, ...measure(walk), chosen: [] });
      }
    }
  }

  // ---- 2. cover the nearest trails (only when no tidy loop hits the distance) ----
  const tidy = (r: Try | null) => !!r && off(r) === 0 && r.waste < r.len * 0.15;
  if (!tidy(best)) search(ranked);

  const b = best! as Try;
  const set = new Set(b.chosen.map((i) => orig[i]));
  const walk = b.walk.map((st) => ({ ...st, edge: orig[st.edge] }));
  const everything = cache.get(ranked.join(','));
  return {
    solution: {
      walk, length: b.len, lowerBound: b.len, exact: false,
      groups: b.sol?.groups ?? 1, startDetached: b.sol?.startDetached ?? false, oddJunctions: b.sol?.oddJunctions ?? 0,
    },
    solved: { ...p, edges: p.edges.map((e, i) => ({ ...e, required: set.has(i) })) },
    length: b.len,
    waste: b.waste,
    ranOut: b === everything && b.len < o.target * 0.97,
  };
}
