// End-to-end check on Kings Park using the saved OpenStreetMap download.
// Run with:  npx vite-node scripts/kings-park-check.mts
import { readFileSync } from 'node:fs';
import { emptyChoices, isIncluded } from '../src/choices';
import { formatDistance } from '../src/geo';
import { buildGraph } from '../src/graph/build';
import { parseOverpass } from '../src/osm/overpass';
import { buildPlan, prepare } from '../src/route/plan';
import { solve, verify } from '../src/solver/solve';
import type { LatLon } from '../src/types';

const ways = parseOverpass(JSON.parse(readFileSync('tests/fixtures/overpass-kings-park.json', 'utf8')));
const boundary = JSON.parse(readFileSync('tests/fixtures/nominatim-kings-park.json', 'utf8'))[0].geojson;
const graph = buildGraph(ways, boundary);
const choices = emptyChoices();
const start: LatLon = [-31.9617, 115.8423]; // near the Fraser Avenue car parks
for (const finish of [null, [-31.9716, 115.8218] as LatLon]) {
  const t0 = Date.now();
  const prep = prepare(graph, { isIncluded: (s) => isIncluded(s, choices), start, finish, allowRoads: true });
  const sol = solve(prep.problem);
  const ms = Date.now() - t0;
  const problems = verify(prep.problem, sol);
  const plan = buildPlan(prep, sol);
  console.log(finish ? '\n--- different finish ---' : '--- loop ---');
  console.log('included segments:', prep.pieces.filter((p) => p.required).length, '| junctions:', prep.problem.n, '| all pieces:', prep.pieces.length);
  console.log('trail length to cover:', formatDistance(plan.requiredLength));
  console.log('route length:', formatDistance(plan.total));
  console.log('repeated:', formatDistance(plan.repeated), `(${((plan.repeated / plan.total) * 100).toFixed(1)}%)`, '| links:', formatDistance(plan.linkLength));
  console.log('lower bound:', formatDistance(sol.lowerBound), '| gap:', formatDistance(sol.length - sol.lowerBound));
  console.log('groups:', sol.groups, '| odd junctions:', sol.oddJunctions, '| exact:', sol.exact, '| start detached:', sol.startDetached);
  console.log('turn steps:', plan.steps.length, '| u-turns:', plan.steps.filter((s) => s.uturn).length, '| solve ms:', ms);
  console.log('verification:', problems.length ? problems : 'OK – every included segment covered, route continuous');
  console.log('sum check:', Math.abs(plan.total - plan.requiredLength - plan.repeated - plan.linkLength) < 0.01, '| plan vs solver length:', Math.abs(plan.total - sol.length) < 0.5);
}
