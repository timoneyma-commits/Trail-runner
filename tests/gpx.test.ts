import { describe, expect, it } from 'vitest';
import { haversine } from '../src/geo';
import { buildGraph } from '../src/graph/build';
import { toGpx } from '../src/route/gpx';
import { buildPlan, prepare } from '../src/route/plan';
import { solve } from '../src/solver/solve';
import type { LatLon, RawWay } from '../src/types';

describe('GPX export', () => {
  // a small triangle with a dead-end spur, one trail named with characters that need escaping
  const pts: Record<number, LatLon> = { 1: [0, 0], 2: [0, 0.001], 3: [0.001, 0.0005], 4: [0.002, 0.0005] };
  const way = (id: number, nodes: number[], name?: string): RawWay => ({
    id, nodes, geometry: nodes.map((n) => pts[n]), tags: { highway: 'path', ...(name ? { name } : {}) },
  });
  const graph = buildGraph([way(1, [1, 2]), way(2, [2, 3]), way(3, [3, 1]), way(4, [3, 4], 'Tom & Jerry <Track>')], null);
  const prep = prepare(graph, { isIncluded: () => true, start: [0, 0], finish: null, allowRoads: true });
  const plan = buildPlan(prep, solve(prep.problem));
  const gpx = toGpx(plan, 'Test & <area>', true);

  it('is well-formed and escapes special characters', () => {
    expect(gpx.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1"')).toBe(true);
    expect(gpx).toContain('<name>Test &amp; &lt;area&gt;</name>');
    expect(gpx).toContain('Tom &amp; Jerry &lt;Track&gt;');
    expect(gpx.trim().endsWith('</gpx>')).toBe(true);
    expect((gpx.match(/<trkseg>/g) ?? []).length).toBe(1); // one continuous track
  });

  it('track follows the whole route: same length, starts and ends at the start', () => {
    const track = [...gpx.matchAll(/<trkpt lat="([-\d.]+)" lon="([-\d.]+)"\/>/g)].map((m) => [+m[1], +m[2]] as LatLon);
    let len = 0;
    for (let i = 1; i < track.length; i++) len += haversine(track[i - 1], track[i]);
    expect(len).toBeCloseTo(plan.total, 0);
    expect(track[0]).toEqual(track[track.length - 1]);
    expect((gpx.match(/<wpt /g) ?? []).length).toBe(plan.steps.length);
    expect(toGpx(plan, 'x', false)).not.toContain('<wpt');
  });
});
