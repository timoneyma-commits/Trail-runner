import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { emptyChoices, isIncluded } from '../src/choices';
import { buildGraph } from '../src/graph/build';
import { parseOverpass } from '../src/osm/overpass';
import { buildPlan, prepare } from '../src/route/plan';
import { solve, verify } from '../src/solver/solve';

// Real data: Kings Park, Perth, downloaded from OpenStreetMap on 9 Dec 2026.
describe('end to end on Kings Park (saved OpenStreetMap data)', () => {
  const ways = parseOverpass(JSON.parse(readFileSync('tests/fixtures/overpass-kings-park.json', 'utf8')));
  const boundary = JSON.parse(readFileSync('tests/fixtures/nominatim-kings-park.json', 'utf8'))[0].geojson;
  const graph = buildGraph(ways, boundary);
  const choices = emptyChoices();

  it('covers every included segment in one continuous loop', () => {
    const prep = prepare(graph, { isIncluded: (s) => isIncluded(s, choices), start: [-31.9617, 115.8423], finish: null, allowRoads: true });
    const sol = solve(prep.problem);
    expect(verify(prep.problem, sol)).toEqual([]);
    const plan = buildPlan(prep, sol);
    // distances add up: route = trails once + links + repeats
    expect(plan.total).toBeCloseTo(plan.requiredLength + plan.linkLength + plan.repeated, 3);
    expect(plan.total).toBeGreaterThanOrEqual(sol.lowerBound - 0.01);
    expect(plan.total).toBeLessThan(sol.lowerBound * 1.05); // heuristic stays within 5% of the theoretical floor
    // the drawn line really is continuous and returns to the start
    expect(plan.coords[0]).toEqual(plan.coords[plan.coords.length - 1]);
    // every required piece is walked at least once
    prep.pieces.forEach((pc, i) => pc.required && expect(plan.passes[i]).toBeGreaterThan(0));
  });
});
