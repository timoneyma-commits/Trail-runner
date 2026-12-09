import { describe, expect, it } from 'vitest';
import { emptyChoices, isIncluded, setKind, setSurface, toggleSegment } from '../src/choices';
import { haversine } from '../src/geo';
import { buildGraph } from '../src/graph/build';
import type { Boundary, LatLon, RawWay } from '../src/types';

// tiny helper: nodes on a grid ~111 m apart
const P: Record<number, LatLon> = {};
const pt = (id: number, x: number, y: number) => ((P[id] = [y * 0.001, x * 0.001]), id);
const way = (id: number, nodes: number[], tags: Record<string, string> = { highway: 'path' }): RawWay => ({
  id, nodes, geometry: nodes.map((n) => P[n]), tags,
});

describe('building the graph from OSM ways', () => {
  it('splits ways at shared nodes (real junctions)', () => {
    // a + shape: two ways sharing middle node 3
    const w1 = way(1, [pt(1, 0, 1), pt(3, 1, 1), pt(2, 2, 1)]);
    const w2 = way(2, [pt(4, 1, 0), 3, pt(5, 1, 2)]);
    const g = buildGraph([w1, w2], null);
    expect(g.segments).toHaveLength(4);
    expect(g.segments.every((s) => s.a === 'n3' || s.b === 'n3')).toBe(true);
  });

  it('does NOT join ways that cross without a shared node (bridge)', () => {
    const w1 = way(1, [pt(11, 0, 1), pt(12, 2, 1)], { highway: 'path', bridge: 'yes' });
    const w2 = way(2, [pt(13, 1, 0), pt(14, 1, 2)]);
    const g = buildGraph([w1, w2], null);
    expect(g.segments).toHaveLength(2);
    expect(g.nodes.size).toBe(4);
  });

  it('merges mid-path points but measures length along the real shape', () => {
    // an L-shaped path: straight-line distance end to end is shorter than the path
    const w = way(1, [pt(21, 0, 0), pt(22, 1, 0), pt(23, 1, 1)]);
    const g = buildGraph([w], null);
    expect(g.segments).toHaveLength(1);
    const s = g.segments[0];
    expect(s.coords).toHaveLength(3);
    const along = haversine(P[21], P[22]) + haversine(P[22], P[23]);
    expect(s.length).toBeCloseTo(along, 6);
    expect(s.length).toBeGreaterThan(haversine(P[21], P[23]) * 1.3);
  });

  it('merges one trail mapped as two OSM ways end-to-end, but keeps different types apart', () => {
    const a = way(1, [pt(31, 0, 0), pt(32, 1, 0)]);
    const b = way(2, [32, pt(33, 2, 0)]);
    const c = way(3, [33, pt(34, 3, 0)], { highway: 'steps' });
    const g = buildGraph([a, b, c], null);
    expect(g.segments.map((s) => s.kind).sort()).toEqual(['path', 'steps']);
    expect(g.segments.find((s) => s.kind === 'path')!.wayIds.sort()).toEqual([1, 2]);
  });

  it('leaves out private / no-access ways and motorways; roads are connectors only', () => {
    const g = buildGraph(
      [
        way(1, [pt(41, 0, 0), pt(42, 1, 0)], { highway: 'path', access: 'private' }),
        way(2, [pt(43, 0, 1), pt(44, 1, 1)], { highway: 'footway', foot: 'no' }),
        way(3, [pt(45, 0, 2), pt(46, 1, 2)], { highway: 'motorway' }),
        way(4, [pt(47, 0, 3), pt(48, 1, 3)], { highway: 'residential' }),
        way(5, [pt(49, 0, 4), pt(50, 1, 4)], { highway: 'path', access: 'no', foot: 'yes' }),
      ],
      null,
    );
    expect(g.segments.map((s) => `${s.kind}/${s.role}`).sort()).toEqual(['path/trail', 'road/connector']);
  });

  it('cuts a trail at the boundary: inside part is a trail, outside part a connector', () => {
    // boundary: square x 0..2, y 0..2 (in 0.001 deg units)
    const boundary: Boundary = {
      type: 'Polygon',
      coordinates: [[[0, 0], [0.002, 0], [0.002, 0.002], [0, 0.002], [0, 0]]],
    };
    const w = way(1, [pt(51, 1, 1), pt(52, 3, 1)]); // from the middle out through the east side
    const g = buildGraph([w], boundary);
    expect(g.segments).toHaveLength(2);
    const inside = g.segments.find((s) => s.inside)!;
    const outside = g.segments.find((s) => !s.inside)!;
    expect(inside.role).toBe('trail');
    expect(outside.role).toBe('connector');
    expect(inside.length).toBeCloseTo(haversine(P[51], [0.001, 0.002]), 0);
    expect(inside.length + outside.length).toBeCloseTo(haversine(P[51], P[52]), 3);
  });
});

describe('include / exclude choices', () => {
  const g = buildGraph(
    [
      way(1, [pt(61, 0, 0), pt(62, 1, 0)], { highway: 'path', surface: 'dirt' }),
      way(2, [pt(63, 0, 1), pt(64, 1, 1)], { highway: 'steps', surface: 'concrete' }),
      way(3, [pt(65, 0, 2), pt(66, 1, 2)], { highway: 'footway', footway: 'sidewalk' }),
      way(4, [pt(67, 0, 3), pt(68, 1, 3)], { highway: 'residential' }),
    ],
    null,
  );
  const seg = (kind: string) => g.segments.find((s) => s.kind === kind)!;

  it('defaults: trails in, roadside footways out, roads never required', () => {
    const c = emptyChoices();
    expect(isIncluded(seg('path'), c)).toBe(true);
    expect(isIncluded(seg('steps'), c)).toBe(true);
    expect(isIncluded(seg('footway (roadside)'), c)).toBe(false);
    expect(isIncluded(seg('road'), c)).toBe(false);
  });

  it('bulk by type and surface, with single-segment overrides', () => {
    const c = emptyChoices();
    setKind(c, g.segments, 'steps', false);
    expect(isIncluded(seg('steps'), c)).toBe(false);
    toggleSegment(c, seg('steps')); // tap it back in
    expect(isIncluded(seg('steps'), c)).toBe(true);
    setSurface(c, g.segments, 'dirt', false);
    expect(isIncluded(seg('path'), c)).toBe(false);
    setSurface(c, g.segments, 'concrete', false); // bulk action clears the tap
    expect(isIncluded(seg('steps'), c)).toBe(false);
  });
});
