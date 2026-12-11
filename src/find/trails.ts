import { bboxAreaKm2, pathLength, type BBox } from '../geo';
import { classifyWay, isTrailLike, SEALED } from '../osm/classify';
import { OsmError } from '../osm/errors';
import type { LatLon } from '../types';

/** Biggest map view we will search in one go (trail-only data is light, so far bigger than a planning area) */
export const MAX_FIND_KM2 = 2500;
/** Trails closer together than roughly this are shown as one spot */
const JOIN_M = 80;
/** Spots with less trail than this are not listed */
export const MIN_SPOT_M = 400;

/** One natural-surface path found by the search */
export interface FoundWay {
  id: number;
  coords: LatLon[];
  length: number;
  name: string;
  kind: string;
  surface: string;
  /** true when OpenStreetMap records an unsealed surface; false when we are assuming from the path type */
  certain: boolean;
}

/** A named park, reserve or forest – only used to give spots a name */
export interface Green {
  name: string;
  bb: BBox;
}

/** A group of trails close enough together to run as one outing */
export interface TrailSpot {
  id: number;
  name: string;
  length: number;
  /** metres with a recorded unsealed surface */
  certainLength: number;
  ways: FoundWay[];
  bb: BBox;
  /** longest named trails, for the description */
  trailNames: string[];
}

export function buildFindQuery(bb: BBox): string {
  if (bboxAreaKm2(bb) > MAX_FIND_KM2)
    throw new OsmError('toolarge', 'That is too much map to search in one go. Zoom in to a town or a part of the city, then try again.');
  const box = [bb.south, bb.west, bb.north, bb.east].map((n) => n.toFixed(5)).join(',');
  const sealed = [...SEALED].join('|');
  // 1. paths, tracks and bridleways (usually dirt), plus footways / shared paths recorded as unsealed
  // 2. named parks, reserves and forests (name + bounding box only) to label what we find
  return `[out:json][timeout:60];
(
  way["highway"~"^(path|track|bridleway)$"](${box});
  way["highway"~"^(footway|cycleway)$"]["surface"]["surface"!~"^(${sealed})$"](${box});
);
out tags geom qt;
(
  wr["name"]["leisure"~"^(park|nature_reserve)$"](${box});
  wr["name"]["boundary"~"^(national_park|protected_area)$"](${box});
  wr["name"]["landuse"="forest"](${box});
  wr["name"]["natural"="wood"](${box});
);
out tags bb qt;`;
}

export function parseFind(json: any): { ways: FoundWay[]; greens: Green[] } {
  const ways: FoundWay[] = [];
  const greens: Green[] = [];
  for (const e of json?.elements ?? []) {
    const tags = e.tags ?? {};
    if (e.type === 'way' && tags.highway && Array.isArray(e.geometry)) {
      const cls = classifyWay(tags); // drops private / no-access paths
      if (!cls || cls.role !== 'trail' || !isTrailLike(cls.kind, cls.surface)) continue;
      const coords: LatLon[] = e.geometry.filter((g: any) => g).map((g: any) => [g.lat, g.lon]);
      if (coords.length < 2) continue;
      ways.push({ id: e.id, coords, length: pathLength(coords), name: cls.name, kind: cls.kind, surface: cls.surface, certain: cls.surface !== 'unknown' });
    } else if (tags.name && e.bounds) {
      greens.push({ name: tags.name, bb: { south: e.bounds.minlat, west: e.bounds.minlon, north: e.bounds.maxlat, east: e.bounds.maxlon } });
    }
  }
  return { ways, greens };
}

const inBB = (p: LatLon, b: BBox) => p[0] >= b.south && p[0] <= b.north && p[1] >= b.west && p[1] <= b.east;

/** Group trails that touch or sit close together into spots, biggest first */
export function groupSpots(ways: FoundWay[], greens: Green[], minLength = MIN_SPOT_M): TrailSpot[] {
  if (!ways.length) return [];
  const parent = ways.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const union = (a: number, b: number) => {
    parent[find(a)] = find(b);
  };

  // Drop every trail onto a grid of JOIN_M squares; trails sharing a square, or in touching squares, are joined.
  const ky = 111320;
  const kx = 111320 * Math.cos((ways[0].coords[0][0] * Math.PI) / 180);
  const SHIFT = 1 << 20;
  const key = (cx: number, cy: number) => (cx + SHIFT) * (2 * SHIFT) + (cy + SHIFT);
  const cells = new Map<number, number>();
  const mark = (x: number, y: number, w: number) => {
    const k = key(Math.floor(x / JOIN_M), Math.floor(y / JOIN_M));
    const owner = cells.get(k);
    if (owner === undefined) cells.set(k, w);
    else union(owner, w);
  };
  ways.forEach((way, w) => {
    let px = 0, py = 0;
    way.coords.forEach(([lat, lon], i) => {
      const x = lon * kx, y = lat * ky;
      if (i > 0) {
        // long straight stretches have few points: fill in so no square is skipped
        const steps = Math.ceil(Math.hypot(x - px, y - py) / (JOIN_M / 2));
        for (let s = 1; s < steps; s++) mark(px + ((x - px) * s) / steps, py + ((y - py) * s) / steps, w);
      }
      mark(x, y, w);
      px = x;
      py = y;
    });
  });
  for (const [k, w] of cells) {
    const cx = Math.floor(k / (2 * SHIFT)) - SHIFT;
    const cy = (k % (2 * SHIFT)) - SHIFT;
    for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
      const other = cells.get(key(cx + dx, cy + dy));
      if (other !== undefined) union(w, other);
    }
  }

  const groups = new Map<number, FoundWay[]>();
  ways.forEach((way, i) => {
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(way);
    else groups.set(r, [way]);
  });

  const spots: TrailSpot[] = [];
  for (const group of groups.values()) {
    const length = group.reduce((t, w) => t + w.length, 0);
    if (length < minLength) continue;
    const bb: BBox = { south: 90, west: 180, north: -90, east: -180 };
    for (const w of group)
      for (const [lat, lon] of w.coords) {
        bb.south = Math.min(bb.south, lat);
        bb.north = Math.max(bb.north, lat);
        bb.west = Math.min(bb.west, lon);
        bb.east = Math.max(bb.east, lon);
      }
    const byName = new Map<string, number>();
    for (const w of group) if (w.name) byName.set(w.name, (byName.get(w.name) ?? 0) + w.length);
    const trailNames = [...byName.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);
    spots.push({
      id: 0,
      name: spotName(group, bb, greens, trailNames, byName.get(trailNames[0]) ?? 0, length),
      length,
      certainLength: group.reduce((t, w) => t + (w.certain ? w.length : 0), 0),
      ways: group,
      bb,
      trailNames,
    });
  }
  spots.sort((a, b) => b.length - a.length);
  spots.forEach((s, i) => (s.id = i));
  return spots;
}

/** The smallest named park / reserve that holds most of the spot; failing that, its main named trail */
function spotName(group: FoundWay[], bb: BBox, greens: Green[], trailNames: string[], topNameLength: number, length: number): string {
  let best: Green | null = null;
  let bestArea = Infinity;
  for (const g of greens) {
    if (g.bb.north < bb.south || g.bb.south > bb.north || g.bb.east < bb.west || g.bb.west > bb.east) continue;
    let inside = 0, total = 0;
    for (const w of group)
      for (const p of w.coords) {
        total++;
        if (inBB(p, g.bb)) inside++;
      }
    if (inside / total < 0.6) continue;
    const area = bboxAreaKm2(g.bb);
    if (area < bestArea) {
      best = g;
      bestArea = area;
    }
  }
  if (best) return best.name;
  if (trailNames.length) return topNameLength > length * 0.8 ? trailNames[0] : `${trailNames[0]} and nearby trails`;
  return 'Unnamed trails';
}
