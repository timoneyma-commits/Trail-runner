import { bboxAreaKm2, boundaryBBox, padBBox, type BBox } from '../geo';
import type { Boundary, LatLon, RawWay } from '../types';
import { KEPT_TAGS } from './classify';
import { OsmError } from './errors';
import { BOUNDARY_BUFFER_M } from './overpass';

/**
 * Second source of trail data: OpenStreetMap's own main server.
 *
 * It hands over everything in a box (buildings and all), so it is much heavier
 * than the usual trail servers and is only used when those are out of action,
 * and only for modest areas. It is asked for one small box at a time.
 */
const API = 'https://api.openstreetmap.org/api/0.6/map.json';
/** Biggest area (bounding box) we will fetch this way: roughly 1 MB of download per km² in a city */
export const MAX_DIRECT_KM2 = 30;
/** Size of each box asked for, in degrees (about 1.5 km) */
const BOX_DEG = 0.015;

export function splitBox(bb: BBox, size = BOX_DEG): BBox[] {
  const nx = Math.max(1, Math.ceil((bb.east - bb.west) / size));
  const ny = Math.max(1, Math.ceil((bb.north - bb.south) / size));
  const out: BBox[] = [];
  for (let i = 0; i < nx; i++)
    for (let j = 0; j < ny; j++)
      out.push({
        west: bb.west + ((bb.east - bb.west) * i) / nx,
        east: bb.west + ((bb.east - bb.west) * (i + 1)) / nx,
        south: bb.south + ((bb.north - bb.south) * j) / ny,
        north: bb.south + ((bb.north - bb.south) * (j + 1)) / ny,
      });
  return out;
}

/** Add the walkable ways from one reply to `into` (keyed by way id, so overlapping boxes are harmless) */
export function collectWays(json: any, into: Map<number, RawWay>) {
  const nodes = new Map<number, LatLon>();
  for (const e of json?.elements ?? []) if (e.type === 'node') nodes.set(e.id, [e.lat, e.lon]);
  for (const e of json?.elements ?? []) {
    if (e.type !== 'way' || !e.tags?.highway || !Array.isArray(e.nodes) || into.has(e.id)) continue;
    const geometry = e.nodes.map((n: number) => nodes.get(n));
    if (geometry.some((g: LatLon | undefined) => !g)) continue; // should not happen: the server sends every node of every way
    const tags: Record<string, string> = {};
    for (const k of KEPT_TAGS) if (e.tags[k] != null) tags[k] = e.tags[k];
    into.set(e.id, { id: e.id, nodes: e.nodes, geometry, tags });
  }
}

class TooManyNodes extends Error {}

async function fetchBox(bb: BBox): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 60000);
  let res: Response;
  try {
    res = await fetch(`${API}?bbox=${[bb.west, bb.south, bb.east, bb.north].map((n) => n.toFixed(6)).join(',')}`, { signal: ctl.signal });
  } catch {
    throw ctl.signal.aborted
      ? new OsmError('timeout', 'OpenStreetMap took too long to answer. Please try again in a minute.')
      : new OsmError('network', 'Could not reach OpenStreetMap. Check your internet connection and try again.');
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 400) throw new TooManyNodes(); // more than 50,000 points in the box: ask for smaller boxes
  if (res.status === 429 || res.status === 509)
    throw new OsmError('rate', 'OpenStreetMap is asking us to slow down. Wait a few minutes, then press Retry.');
  if (!res.ok) throw new OsmError('busy', `OpenStreetMap returned an error (${res.status}). Try again shortly.`);
  try {
    return await res.json();
  } catch {
    throw new OsmError('busy', 'OpenStreetMap gave an unreadable answer. Please press Retry.');
  }
}

/** Download every path/road in and just around the boundary straight from OpenStreetMap */
export async function fetchWaysDirect(boundary: Boundary, onStatus?: (msg: string) => void): Promise<RawWay[]> {
  const bb = padBBox(boundaryBBox(boundary), BOUNDARY_BUFFER_M);
  if (bboxAreaKm2(bb) > MAX_DIRECT_KM2)
    throw new OsmError('toolarge', `The backup source only works for areas up to about ${MAX_DIRECT_KM2} km².`);
  const queue = splitBox(bb);
  const ways = new Map<number, RawWay>();
  let started = 0;
  let total = queue.length;
  const worker = async () => {
    for (let box = queue.shift(); box; box = queue.shift()) {
      onStatus?.(`The usual trail servers are down – downloading straight from OpenStreetMap (part ${++started} of ${total})…`);
      try {
        collectWays(await fetchBox(box), ways);
      } catch (e) {
        if (!(e instanceof TooManyNodes)) throw e;
        if (box.east - box.west < 0.0005) throw new OsmError('bad', 'OpenStreetMap could not supply this area in small enough pieces.');
        const smaller = splitBox(box, (box.east - box.west) / 2 + 1e-9);
        total += smaller.length;
        queue.push(...smaller);
      }
    }
  };
  await Promise.all([worker(), worker()]); // two at a time: quick enough, and gentle on a shared free service
  return [...ways.values()];
}
