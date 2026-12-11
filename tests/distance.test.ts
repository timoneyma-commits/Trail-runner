import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { emptyChoices, isIncluded, trailsOnlyChoices } from '../src/choices';
import { buildGraph } from '../src/graph/build';
import { parseOverpass } from '../src/osm/overpass';
import { buildPlan, prepare } from '../src/route/plan';
import { solveDistance } from '../src/solver/distance';
import { verify } from '../src/solver/solve';

// The long routes take a few seconds each (many trial routes), more on a slow machine.
describe('a route of a chosen distance (Kings Park)', { timeout: 60000 }, () => {
  const ways = parseOverpass(JSON.parse(readFileSync('tests/fixtures/overpass-kings-park.json', 'utf8')));
  const boundary = JSON.parse(readFileSync('tests/fixtures/nominatim-kings-park.json', 'utf8'))[0].geojson;
  const graph = buildGraph(ways, boundary);
  const start: [number, number] = [-31.9617, 115.8423];

  for (const [label, choices] of [['all paths', emptyChoices()], ['dirt trails only', trailsOnlyChoices(graph.segments)]] as const) {
    const prep = prepare(graph, { isIncluded: (s) => isIncluded(s, choices), start, finish: null, allowRoads: true });
    for (const km of [3, 8, 15]) {
      it(`${km} km loop, ${label}`, () => {
        const t0 = performance.now();
        const r = solveDistance(prep.problem, { target: km * 1000, linkPenalty: 3 });
        const ms = performance.now() - t0;
        expect(verify(r.solved, r.solution)).toEqual([]);
        const plan = buildPlan(prep, r.solution);
        expect(plan.total).toBeCloseTo(r.length, 0);
        expect(plan.coords[0]).toEqual(plan.coords[plan.coords.length - 1]);
        console.log(`${label} ${km} km -> ${(plan.total / 1000).toFixed(2)} km, links ${(plan.linkLength / 1000).toFixed(2)}, repeats ${(plan.repeated / 1000).toFixed(2)}, ${ms.toFixed(0)} ms${r.ranOut ? ' (ran out)' : ''}`);
        if (!r.ranOut) expect(Math.abs(plan.total - km * 1000)).toBeLessThan(km * 1000 * 0.08);
        // mostly on the trails (Kings Park's dirt trails are joined by paved paths, so that case needs more linking)
        expect(plan.linkLength).toBeLessThan(plan.total * (label === 'all paths' ? 0.1 : 0.35));
      });
    }
  }

  it('says so when there are not enough trails, and when links are banned from a road start', () => {
    const choices = trailsOnlyChoices(graph.segments);
    const prep = prepare(graph, { isIncluded: (s) => isIncluded(s, choices), start, finish: null, allowRoads: true });
    const r = solveDistance(prep.problem, { target: 200000, linkPenalty: 3 });
    expect(r.ranOut).toBe(true);
    expect(() => solveDistance(prep.problem, { target: 5000, linkPenalty: Infinity })).toThrow(/Move the start/); // start is on a road
    const onTrail = prepare(graph, { isIncluded: (s) => isIncluded(s, choices), start, finish: null, allowRoads: false, snapToTrails: true });
    const far = solveDistance(onTrail.problem, { target: 5000, linkPenalty: Infinity });
    expect(verify(far.solved, far.solution)).toEqual([]);
    expect(buildPlan(onTrail, far.solution).linkLength).toBe(0);
  });
});
