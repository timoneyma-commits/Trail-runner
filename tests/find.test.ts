import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeTile, mergeTiles, tilesFor } from '../src/find/tiles';
import { collectWays, splitBox } from '../src/osm/osmapi';
import { trailsOnlyChoices, isIncluded } from '../src/choices';
import { buildFindQuery, groupSpots, parseFind } from '../src/find/trails';
import { hullBoundary, pointInBoundary } from '../src/geo';
import { isTrailLike } from '../src/osm/classify';
import type { Segment } from '../src/types';

const M = 1 / 111320; // one metre of latitude, in degrees
const way = (id: number, tags: Record<string, string>, pts: [number, number][]) => ({
  type: 'way', id, tags, geometry: pts.map(([lat, lon]) => ({ lat, lon })),
});

describe('finding trails in a town', () => {
  it('knows a trail from a paved path', () => {
    expect(isTrailLike('path', 'dirt')).toBe(true);
    expect(isTrailLike('path', 'unknown')).toBe(true);
    expect(isTrailLike('path', 'unknown', true)).toBe(false);
    expect(isTrailLike('path', 'asphalt')).toBe(false);
    expect(isTrailLike('footway', 'unknown')).toBe(false);
    expect(isTrailLike('footway', 'gravel')).toBe(true);
    expect(isTrailLike('footway (roadside)', 'gravel')).toBe(false);
  });

  it('refuses a view that is far too big, and asks only for trail-type paths', () => {
    expect(() => buildFindQuery({ south: -33, west: 115, north: -31, east: 117 })).toThrow(/Zoom in/);
    const q = buildFindQuery({ south: -32, west: 115.8, north: -31.9, east: 115.9 });
    expect(q).toContain('path|track|bridleway');
    expect(q).toContain('asphalt');
  });

  const json = {
    elements: [
      // spot A: two dirt paths that meet, inside "Bold Park"
      way(1, { highway: 'path', surface: 'dirt', name: 'Zamia Trail' }, [[0, 0], [600 * M, 0]]),
      way(2, { highway: 'track' }, [[600 * M, 0], [600 * M, 500 * M]]),
      // a gravel footway 50 m from spot A: close enough to belong to it
      way(3, { highway: 'footway', surface: 'gravel' }, [[650 * M, 500 * M], [900 * M, 500 * M]]),
      // spot B: 2 km away, one long straight track with only two points
      way(4, { highway: 'track', surface: 'gravel', name: 'Fire Break' }, [[0, 2000 * M], [900 * M, 2000 * M]]),
      // left out: paved path, private track, short scrap far from anything
      way(5, { highway: 'path', surface: 'asphalt' }, [[0, 1000 * M], [900 * M, 1000 * M]]),
      way(6, { highway: 'track', access: 'private' }, [[0, 1100 * M], [900 * M, 1100 * M]]),
      way(7, { highway: 'path' }, [[5000 * M, 0], [5100 * M, 0]]),
      { type: 'relation', id: 9, tags: { name: 'Bold Park', leisure: 'park' }, bounds: { minlat: -100 * M, minlon: -100 * M, maxlat: 1000 * M, maxlon: 600 * M } },
      { type: 'way', id: 10, tags: { name: 'Huge State Forest', landuse: 'forest' }, bounds: { minlat: -1, minlon: -1, maxlat: 1, maxlon: 1 } },
    ],
  };

  it('groups nearby trails into named spots, biggest first', () => {
    const { ways, greens } = parseFind(json);
    expect(ways.map((w) => w.id)).toEqual([1, 2, 3, 4, 7]);
    const spots = groupSpots(ways, greens);
    expect(spots.map((s) => s.name)).toEqual(['Bold Park', 'Huge State Forest']);
    expect(spots[0].ways.map((w) => w.id).sort()).toEqual([1, 2, 3]);
    expect(spots[0].length).toBeCloseTo(1350, -1);
    expect(spots[0].certainLength).toBeCloseTo(850, -1); // the track has no surface recorded
    expect(spots[1].ways.map((w) => w.id)).toEqual([4]);
    // without park outlines, the main trail name is used
    expect(groupSpots(ways, []).map((s) => s.name)).toEqual(['Zamia Trail and nearby trails', 'Fire Break']);
  });

  it('draws a planning boundary around a spot with room to spare', () => {
    const { ways } = parseFind(json);
    const b = hullBoundary(ways[3].coords, 60); // a dead-straight line still gets a real shape
    expect(pointInBoundary([450 * M, 2000 * M], b)).toBe(true);
    expect(pointInBoundary([450 * M, 2040 * M], b)).toBe(true);
    expect(pointInBoundary([450 * M, 2100 * M], b)).toBe(false);
    expect(pointInBoundary([-40 * M, 2000 * M], b)).toBe(true);
  });

  it('starts a found area with paved paths switched off', () => {
    const seg = (id: string, kind: string, surface: string): Segment =>
      ({ id, a: 'a', b: 'b', coords: [], length: 1, name: '', kind, surface, role: 'trail', inside: true, wayIds: [] });
    const segs = [seg('dirt', 'path', 'dirt'), seg('paved', 'path', 'asphalt'), seg('unk-path', 'path', 'unknown'),
      seg('unk-foot', 'footway', 'unknown'), seg('steps', 'steps', 'unknown')];
    const c = trailsOnlyChoices(segs);
    expect(segs.filter((s) => isIncluded(s, c)).map((s) => s.id)).toEqual(['dirt', 'unk-path', 'steps']);
  });
});

describe('finding trails from map tiles (saved tile over Kings Park)', () => {
  const tile = decodeTile(readFileSync('tests/fixtures/tile-14-13463-9728.pbf'), 14, 13463, 9728);

  it('reads natural-surface paths, in the right place, with names and parks', () => {
    const { ways, greens } = mergeTiles([tile]);
    expect(ways.length).toBeGreaterThan(10);
    expect(ways.every((w) => w.surface !== 'paved' && w.length > 0)).toBe(true);
    // everything sits inside this tile (about 2 km square, west side of Kings Park)
    for (const w of ways) for (const [lat, lon] of w.coords) {
      expect(lat).toBeGreaterThan(-31.972);
      expect(lat).toBeLessThan(-31.952);
      expect(lon).toBeGreaterThan(115.817);
      expect(lon).toBeLessThan(115.84);
    }
    expect(ways.some((w) => w.certain)).toBe(true);
    expect(ways.map((w) => w.name)).toContain('Nuytsia Track');
    expect(greens.map((g) => g.name)).toContain('Kings Park');
    const spots = groupSpots(ways, greens);
    expect(spots[0].name).toBe('Kings Park');
    expect(spots[0].length).toBeGreaterThan(3000);
  });

  it('uses detailed tiles for a suburb, coarser ones for a city, and refuses a region', () => {
    expect(tilesFor({ south: -31.98, west: 115.81, north: -31.94, east: 115.86 })[0].z).toBe(14);
    expect(tilesFor({ south: -32.1, west: 115.7, north: -31.85, east: 116.0 })[0].z).toBe(13);
    expect(() => tilesFor({ south: -33, west: 115, north: -31, east: 117 })).toThrow(/Zoom in/);
  });
});

describe('backup source for planning: OpenStreetMap main server', () => {
  it('joins ways to their points, keeps only paths and roads, and ignores repeats', () => {
    const reply = {
      elements: [
        { type: 'node', id: 1, lat: 0, lon: 0 }, { type: 'node', id: 2, lat: 0, lon: 1 }, { type: 'node', id: 3, lat: 1, lon: 1 },
        { type: 'way', id: 10, nodes: [1, 2, 3], tags: { highway: 'path', surface: 'dirt', smoothness: 'bad' } },
        { type: 'way', id: 11, nodes: [1, 2], tags: { building: 'yes' } },
      ],
    };
    const ways = new Map();
    collectWays(reply, ways);
    collectWays(reply, ways); // the same way arriving from a neighbouring box
    expect([...ways.values()]).toEqual([{ id: 10, nodes: [1, 2, 3], geometry: [[0, 0], [0, 1], [1, 1]], tags: { highway: 'path', surface: 'dirt' } }]);
  });
  it('asks for a large area in small boxes that cover all of it', () => {
    const boxes = splitBox({ south: 0, west: 0, north: 0.04, east: 0.02 });
    expect(boxes.length).toBe(6);
    expect(Math.min(...boxes.map((b) => b.south))).toBe(0);
    expect(Math.max(...boxes.map((b) => b.north))).toBeCloseTo(0.04);
  });
});
