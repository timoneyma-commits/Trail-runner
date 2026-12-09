import { describe, expect, it } from 'vitest';
import { minWeightPerfectMatching } from '../src/solver/matching';
import { solve, UnreachableError, verify, type PEdge, type Problem } from '../src/solver/solve';

const E = (a: number, b: number, len: number, required = true): PEdge => ({ a, b, len, required });
const problem = (n: number, edges: PEdge[], start = 0, end = start): Problem => ({ n, edges, start, end });
const check = (p: Problem) => {
  const s = solve(p);
  expect(verify(p, s)).toEqual([]);
  return s;
};

describe('Chinese Postman on small graphs with known answers', () => {
  it('square with a diagonal: 4 sides of 1 plus diagonal of 1.5 -> 7', () => {
    // 0-1-2-3-0 square, diagonal 0-2. Odd junctions are 0 and 2 (degree 3).
    // Cheapest way to pair them is to repeat the diagonal (1.5) – going round two sides costs 2.
    const p = problem(4, [E(0, 1, 1), E(1, 2, 1), E(2, 3, 1), E(3, 0, 1), E(0, 2, 1.5)]);
    const s = check(p);
    expect(s.length).toBeCloseTo(4 + 1.5 + 1.5, 9);
    expect(s.exact).toBe(true);
    expect(s.oddJunctions).toBe(2);
  });

  it('square with a LONG diagonal repeats two sides instead: 4 + 3 + 2 = 9', () => {
    const p = problem(4, [E(0, 1, 1), E(1, 2, 1), E(2, 3, 1), E(3, 0, 1), E(0, 2, 3)]);
    expect(check(p).length).toBeCloseTo(9, 9);
  });

  it('a plain loop needs no repeats', () => {
    const p = problem(3, [E(0, 1, 2), E(1, 2, 3), E(2, 0, 4)]);
    const s = check(p);
    expect(s.length).toBeCloseTo(9, 9);
    expect(s.oddJunctions).toBe(0);
  });

  it('dead ends are walked out and back', () => {
    // triangle 0-1-2 (sides 1) with a dead-end spur 1-3 (length 2) and another 2-4 (length 0.5)
    // odd junctions: 1,3,2,4 -> repeat both spurs: 3 + 2.5 + 2.5 = 8
    const p = problem(5, [E(0, 1, 1), E(1, 2, 1), E(2, 0, 1), E(1, 3, 2), E(2, 4, 0.5)]);
    const s = check(p);
    expect(s.length).toBeCloseTo(8, 9);
    expect(s.walk.filter((w) => w.edge === 3)).toHaveLength(2);
    expect(s.walk.filter((w) => w.edge === 4)).toHaveLength(2);
  });

  it('a single dead-end path is twice its length as a loop, once as a one-way trip', () => {
    expect(check(problem(2, [E(0, 1, 5)])).length).toBeCloseTo(10, 9);
    expect(check(problem(2, [E(0, 1, 5)], 0, 1)).length).toBeCloseTo(5, 9);
  });

  it('different start and finish: square with diagonal from 0 to 2 needs no repeats (7 -> 5.5)', () => {
    const p = problem(4, [E(0, 1, 1), E(1, 2, 1), E(2, 3, 1), E(3, 0, 1), E(0, 2, 1.5)], 0, 2);
    const s = check(p);
    expect(s.length).toBeCloseTo(5.5, 9);
    expect(s.walk[0].from).toBe(0);
    expect(s.walk[s.walk.length - 1].to).toBe(2);
  });
});

describe('Rural Postman: optional connectors and disconnected groups', () => {
  it('two disconnected loops joined by an optional link: both loops + link out and back', () => {
    // triangle A (0,1,2) sides 1; triangle B (3,4,5) sides 2; optional link 2-3 length 0.7
    const p = problem(6, [E(0, 1, 1), E(1, 2, 1), E(2, 0, 1), E(3, 4, 2), E(4, 5, 2), E(5, 3, 2), E(2, 3, 0.7, false)]);
    const s = check(p);
    expect(s.length).toBeCloseTo(3 + 6 + 0.7 * 2, 9);
    expect(s.groups).toBe(2);
    expect(s.exact).toBe(false); // flagged as heuristic
    expect(s.walk.filter((w) => w.edge === 6)).toHaveLength(2);
  });

  it('two disconnected loops with two links can cross once each way (no repeat of a link)', () => {
    // loops as above, links 2-3 (0.7) and 0-5 (0.9): best is out on one link, back on the other = 1.6
    // vs out-and-back on the short one = 1.4 -> 1.4 wins
    const p = problem(6, [
      E(0, 1, 1), E(1, 2, 1), E(2, 0, 1), E(3, 4, 2), E(4, 5, 2), E(5, 3, 2),
      E(2, 3, 0.7, false), E(0, 5, 0.9, false),
    ]);
    expect(check(p).length).toBeCloseTo(9 + 1.4, 9);
  });

  it('uses an excluded path as a shortcut instead of repeating a long required one', () => {
    // required path 0-1-2-3 in a line (each 1) plus required spur... odd junctions 0 and 3 (ends).
    // optional shortcut 0-3 of length 1: loop = 3 + 1 = 4 instead of 6.
    const p = problem(4, [E(0, 1, 1), E(1, 2, 1), E(2, 3, 1), E(0, 3, 1, false)]);
    const s = check(p);
    expect(s.length).toBeCloseTo(4, 9);
    expect(s.exact).toBe(true);
  });

  it('never walks an optional edge that does not help', () => {
    const p = problem(4, [E(0, 1, 1), E(1, 2, 1), E(2, 0, 1), E(2, 3, 5, false)]);
    const s = check(p);
    expect(s.length).toBeCloseTo(3, 9);
    expect(s.walk.some((w) => w.edge === 3)).toBe(false);
  });

  it('start away from the trails: walks in and back out', () => {
    // required triangle 1-2-3, car park at 0 joined by optional road 0-1 (length 4)
    const p = problem(4, [E(1, 2, 1), E(2, 3, 1), E(3, 1, 1), E(0, 1, 4, false)], 0);
    const s = check(p);
    expect(s.length).toBeCloseTo(3 + 8, 9);
    expect(s.startDetached).toBe(true);
  });

  it('reports required trails that cannot be reached at all', () => {
    const p = problem(5, [E(0, 1, 1), E(1, 2, 1), E(3, 4, 1)]);
    try {
      solve(p);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(UnreachableError);
      expect((e as UnreachableError).edges).toEqual([2]);
    }
  });

  it('parallel paths and self-loops are handled', () => {
    // two different paths between 0 and 1 (lengths 1 and 2) and a lollipop loop at 1 (length 3)
    const p = problem(2, [E(0, 1, 1), E(0, 1, 2), E(1, 1, 3)]);
    expect(check(p).length).toBeCloseTo(6, 9);
  });
});

describe('matching is truly minimum (checked against brute force)', () => {
  const brute = (n: number, d: (i: number, j: number) => number): number => {
    const go = (free: number[]): number => {
      if (!free.length) return 0;
      const [a, ...rest] = free;
      let best = Infinity;
      for (let i = 0; i < rest.length; i++)
        best = Math.min(best, d(a, rest[i]) + go(rest.filter((_, j) => j !== i)));
      return best;
    };
    return go([...Array(n).keys()]);
  };
  // deterministic pseudo-random numbers
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed / 0x7fffffff);

  it('50 random point sets of 6–10 points', () => {
    for (let t = 0; t < 50; t++) {
      const n = 6 + 2 * Math.floor(rnd() * 3);
      const pts = Array.from({ length: n }, () => [rnd() * 1000, rnd() * 1000]);
      const d = (i: number, j: number) => Math.round(Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1]) * 100) / 100;
      const mate = minWeightPerfectMatching(n, d);
      let total = 0;
      for (let i = 0; i < n; i++) if (mate[i] > i) total += d(i, mate[i]);
      expect(total).toBeCloseTo(brute(n, d), 6);
    }
  });

  it('whole solver matches brute force on random small graphs', () => {
    // brute force CPP: try every way of pairing the odd junctions using true shortest paths
    for (let t = 0; t < 40; t++) {
      const n = 6 + Math.floor(rnd() * 3);
      const edges: PEdge[] = [];
      for (let i = 1; i < n; i++) edges.push(E(Math.floor(rnd() * i), i, 1 + Math.floor(rnd() * 20))); // spanning tree => connected
      for (let x = 0; x < 5; x++) {
        const a = Math.floor(rnd() * n), b = Math.floor(rnd() * n);
        if (a !== b) edges.push(E(a, b, 1 + Math.floor(rnd() * 20)));
      }
      const p = problem(n, edges);
      const s = check(p);
      // Floyd–Warshall for reference distances
      const D = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 0 : Infinity)));
      for (const e of edges) D[e.a][e.b] = D[e.b][e.a] = Math.min(D[e.a][e.b], e.len);
      for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) D[i][j] = Math.min(D[i][j], D[i][k] + D[k][j]);
      const deg = Array(n).fill(0);
      for (const e of edges) deg[e.a]++, deg[e.b]++;
      const odd = deg.map((d, i) => (d % 2 ? i : -1)).filter((i) => i >= 0);
      const expected = edges.reduce((x, e) => x + e.len, 0) + brute(odd.length, (i, j) => D[odd[i]][odd[j]]);
      expect(s.length).toBeCloseTo(expected, 6);
    }
  });
});
