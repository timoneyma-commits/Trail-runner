// @ts-expect-error – plain JavaScript without type definitions
import blossom from '../vendor/blossom.js';

/**
 * Minimum-weight perfect matching on a complete graph.
 * `dist(i, j)` gives the cost of pairing item i with item j (i < j), n must be even.
 * Returns partner[i] for every i.
 *
 * Uses Edmonds' blossom algorithm (exact). The library maximises weight, so
 * costs are flipped (big - cost) and "maximum cardinality" forces everyone to
 * be paired. Costs are rounded to whole centimetres so the maths stays in
 * exact integers.
 */
export function minWeightPerfectMatching(n: number, dist: (i: number, j: number) => number): number[] {
  if (n === 0) return [];
  if (n % 2) throw new Error('matching needs an even number of points');
  if (n === 2) return [1, 0];
  let max = 0;
  const w: number[][] = [];
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const d = Math.round(dist(i, j) * 100);
      if (!Number.isFinite(d)) continue; // unreachable pair: no edge
      if (d > max) max = d;
      w.push([i, j, d]);
    }
  for (const e of w) e[2] = max + 1 - e[2];
  const mate: number[] = blossom(w, true);
  for (let i = 0; i < n; i++)
    if (mate[i] == null || mate[i] < 0 || mate[mate[i]] !== i) throw new Error('no perfect matching found');
  return mate;
}
