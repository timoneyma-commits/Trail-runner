import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
import { pathLength, type BBox } from '../geo';
import { isTrailLike } from '../osm/classify';
import { OsmError } from '../osm/errors';
import type { LatLon } from '../types';
import type { FoundWay, Green } from './trails';

/**
 * Trails for the Find step from ready-made map tiles (OpenFreeMap, built from
 * OpenStreetMap every week or so). Tiles come from a fast delivery network and
 * need no query, so this keeps working when the trail servers are overloaded.
 * The price: the surface is only "paved" / "unpaved" / not recorded.
 */
const TILEJSON = 'https://tiles.openfreemap.org/planet';
/** most tiles fetched for one search */
const MAX_TILES = 64;

const KIND: Record<string, string> = { path: 'path', footway: 'footway', cycleway: 'shared path', bridleway: 'bridleway' };

export interface TileData {
  ways: FoundWay[];
  /** named stretches of path, used to put names on the ways */
  named: { name: string; coords: LatLon[] }[];
  greens: Green[];
}

const tileX = (lon: number, z: number) => Math.floor(((lon + 180) / 360) * 2 ** z);
const tileY = (lat: number, z: number) =>
  Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z);

/** Which tiles cover the view. Detailed tiles for a suburb, coarser ones for a city; refuses anything bigger. */
export function tilesFor(bb: BBox): { z: number; x: number; y: number }[] {
  for (const z of [14, 13]) {
    const x0 = tileX(bb.west, z), x1 = tileX(bb.east, z), y0 = tileY(bb.north, z), y1 = tileY(bb.south, z);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > MAX_TILES) continue;
    const out = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push({ z, x, y });
    return out;
  }
  throw new OsmError('toolarge', 'That is too much map to search in one go. Zoom in to a town or a part of the city, then try again.');
}

/** Keep only the parts of a line inside the tile (tiles overlap a little; without this, edges would be counted twice) */
function clip(line: { x: number; y: number }[], max: number): { x: number; y: number }[][] {
  const out: { x: number; y: number }[][] = [];
  let cur: { x: number; y: number }[] = [];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    let t0 = 0, t1 = 1;
    const dx = b.x - a.x, dy = b.y - a.y;
    let visible = true;
    for (const [p, q] of [[-dx, a.x], [dx, max - a.x], [-dy, a.y], [dy, max - a.y]]) {
      if (p === 0) {
        if (q < 0) visible = false;
      } else {
        const r = q / p;
        if (p < 0) t0 = Math.max(t0, r);
        else t1 = Math.min(t1, r);
      }
    }
    if (!visible || t0 >= t1) {
      if (cur.length > 1) out.push(cur);
      cur = [];
      continue;
    }
    const start = { x: a.x + dx * t0, y: a.y + dy * t0 };
    const end = { x: a.x + dx * t1, y: a.y + dy * t1 };
    if (!cur.length) cur.push(start);
    cur.push(end);
    if (t1 < 1) {
      out.push(cur);
      cur = [];
    }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

/** Read one tile: natural-surface paths, path names, and named parks / reserves */
export function decodeTile(data: ArrayBuffer | Uint8Array, z: number, x: number, y: number): TileData {
  const tile = new VectorTile(new PbfReader(data instanceof Uint8Array ? data : new Uint8Array(data)));
  const n = 2 ** z;
  const out: TileData = { ways: [], named: [], greens: [] };

  const roads = tile.layers.transportation;
  for (let i = 0; roads && i < roads.length; i++) {
    const f = roads.feature(i);
    const p = f.properties;
    if (f.type !== 2 || (p.class !== 'path' && p.class !== 'track')) continue;
    if (p.access === 'no' || p.foot === 'no' || p.foot === 'private' || p.indoor) continue;
    const kind = p.class === 'track' ? 'track' : KIND[String(p.subclass)];
    if (!kind) continue; // steps, platforms, pedestrian streets, corridors...
    const surface = p.surface === 'unpaved' ? 'unpaved' : p.surface === 'paved' ? 'paved' : 'unknown';
    if (!isTrailLike(kind, surface)) continue;
    const toLatLon = (pt: { x: number; y: number }): LatLon => [
      (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + pt.y / f.extent)) / n))) * 180) / Math.PI,
      ((x + pt.x / f.extent) / n) * 360 - 180,
    ];
    for (const line of f.loadGeometry())
      for (const part of clip(line, f.extent)) {
        const coords = part.map(toLatLon);
        out.ways.push({ id: 0, coords, length: pathLength(coords), name: '', kind, surface, certain: surface !== 'unknown' });
      }
  }

  const names = tile.layers.transportation_name;
  for (let i = 0; names && i < names.length; i++) {
    const f = names.feature(i);
    const p = f.properties;
    if (f.type !== 2 || !p.name || (p.class !== 'path' && p.class !== 'track')) continue;
    for (const line of f.loadGeometry())
      out.named.push({
        name: String(p.name),
        coords: line.map((pt): LatLon => [
          (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + pt.y / f.extent)) / n))) * 180) / Math.PI,
          ((x + pt.x / f.extent) / n) * 360 - 180,
        ]),
      });
  }

  const parks = tile.layers.park;
  for (let i = 0; parks && i < parks.length; i++) {
    const f = parks.feature(i);
    const p = f.properties;
    if (f.type !== 3 || !p.name || p.class === 'marine') continue;
    const [west, south, east, north] = f.bbox();
    const lon = (px: number) => ((x + Math.max(0, Math.min(f.extent, px)) / f.extent) / n) * 360 - 180;
    const lat = (py: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + Math.max(0, Math.min(f.extent, py)) / f.extent)) / n))) * 180) / Math.PI;
    out.greens.push({ name: String(p.name), bb: { west: lon(west), east: lon(east), north: lat(south), south: lat(north) } });
  }
  return out;
}

/** Put tiles together: number the ways, name them from the nearby name lines, and join park pieces split by tile edges */
export function mergeTiles(tiles: TileData[]): { ways: FoundWay[]; greens: Green[] } {
  const ways = tiles.flatMap((t) => t.ways);
  if (!ways.length) return { ways, greens: [] };
  ways.forEach((w, i) => (w.id = i + 1));

  // names: mark 20 m squares along every named line, then let each way take the name it mostly runs through
  const CELL = 20;
  const ky = 111320 / CELL;
  const kx = (111320 * Math.cos((ways[0].coords[0][0] * Math.PI) / 180)) / CELL;
  const key = (cx: number, cy: number) => `${cx}:${cy}`;
  const cells = new Map<string, string>();
  /** points every ~15 m along a line */
  const along = (coords: LatLon[], each: (cx: number, cy: number) => void) => {
    coords.forEach(([lat, lon], i) => {
      const cx = lon * kx, cy = lat * ky;
      if (i > 0) {
        const px = coords[i - 1][1] * kx, py = coords[i - 1][0] * ky;
        const steps = Math.ceil(Math.hypot(cx - px, cy - py) / 0.75);
        for (let s = 1; s < steps; s++) each(Math.floor(px + ((cx - px) * s) / steps), Math.floor(py + ((cy - py) * s) / steps));
      }
      each(Math.floor(cx), Math.floor(cy));
    });
  };
  for (const t of tiles) for (const nm of t.named) along(nm.coords, (cx, cy) => cells.set(key(cx, cy), nm.name));
  for (const w of ways) {
    const votes = new Map<string, number>();
    let total = 0;
    along(w.coords, (cx, cy) => {
      total++;
      let name: string | undefined;
      for (let dx = -1; dx <= 1 && !name; dx++) for (let dy = -1; dy <= 1 && !name; dy++) name = cells.get(key(cx + dx, cy + dy));
      if (name) votes.set(name, (votes.get(name) ?? 0) + 1);
    });
    const top = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
    if (top && top[1] >= total * 0.6) w.name = top[0];
  }

  const greens = new Map<string, Green>();
  for (const t of tiles)
    for (const g of t.greens) {
      const have = greens.get(g.name);
      if (!have) greens.set(g.name, { name: g.name, bb: { ...g.bb } });
      else
        have.bb = {
          south: Math.min(have.bb.south, g.bb.south), north: Math.max(have.bb.north, g.bb.north),
          west: Math.min(have.bb.west, g.bb.west), east: Math.max(have.bb.east, g.bb.east),
        };
    }
  return { ways, greens: [...greens.values()] };
}

let template: Promise<string> | null = null;
/** The tile address changes with every weekly rebuild, so ask for the current one (once per visit) */
function tileTemplate(): Promise<string> {
  template ??= fetch(TILEJSON)
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((j) => {
      if (typeof j?.tiles?.[0] !== 'string') throw new Error();
      return j.tiles[0] as string;
    })
    .catch(() => {
      template = null;
      throw new OsmError('network', 'Could not reach the map tile service. Check your internet connection and try again.');
    });
  return template;
}

export async function fetchTrailTiles(bb: BBox, onStatus?: (msg: string) => void): Promise<{ ways: FoundWay[]; greens: Green[] }> {
  const wanted = tilesFor(bb);
  onStatus?.('Looking for trails…');
  const url = await tileTemplate();
  const results: TileData[] = [];
  let next = 0;
  const worker = async () => {
    while (next < wanted.length) {
      const t = wanted[next++];
      let res: Response;
      try {
        res = await fetch(url.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y)));
      } catch {
        throw new OsmError('network', 'Could not reach the map tile service. Check your internet connection and try again.');
      }
      if (res.status === 404 || res.status === 204) continue; // open sea: no tile
      if (!res.ok) throw new OsmError('busy', `The map tile service returned an error (${res.status}). Try again shortly.`);
      results.push(decodeTile(await res.arrayBuffer(), t.z, t.x, t.y));
      onStatus?.(`Looking for trails… ${results.length} of ${wanted.length} map squares`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, wanted.length) }, worker));
  return mergeTiles(results);
}
