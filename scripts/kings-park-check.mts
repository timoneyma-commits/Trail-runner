import { readFileSync } from 'node:fs';
import { buildGraph } from '../src/graph/build';
import { parseOverpass } from '../src/osm/overpass';
const ways = parseOverpass(JSON.parse(readFileSync('tests/fixtures/overpass-kings-park.json', 'utf8')));
const b = JSON.parse(readFileSync('tests/fixtures/nominatim-kings-park.json', 'utf8'))[0].geojson;
const t = Date.now();
const g = buildGraph(ways, b);
console.log('ms', Date.now() - t, 'ways', ways.length, 'segments', g.segments.length, 'nodes', g.nodes.size);
const by: Record<string, [number, number]> = {};
for (const s of g.segments) { const k = `${s.role}/${s.inside ? 'in' : 'out'}/${s.kind}`; by[k] ??= [0, 0]; by[k][0]++; by[k][1] += s.length; }
for (const k of Object.keys(by).sort()) console.log(k, by[k][0], (by[k][1] / 1000).toFixed(2) + ' km');
