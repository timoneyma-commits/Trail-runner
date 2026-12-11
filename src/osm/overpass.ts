import { bboxAreaKm2, boundaryBBox, padBBox } from '../geo';
import type { Boundary, RawWay } from '../types';
import { KEPT_TAGS } from './classify';
import { OsmError } from './errors';
import { fetchWaysDirect } from './osmapi';

/** Public Overpass servers, tried in order if one is busy or down */
export const OVERPASS_SERVERS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];

/** How far outside the boundary we still fetch paths (as optional connectors) */
export const BOUNDARY_BUFFER_M = 150;
export const MAX_AREA_KM2 = 400;
/** pauses before automatic retries when the servers are overloaded, seconds */
export const RETRY_WAITS_S = [8, 20];

export function buildQuery(boundary: Boundary): string {
  const bb = padBBox(boundaryBBox(boundary), BOUNDARY_BUFFER_M);
  if (bboxAreaKm2(bb) > MAX_AREA_KM2)
    throw new OsmError(
      'toolarge',
      `That area is too big to load in one go (over ${MAX_AREA_KM2} km²). Choose a smaller area or draw a tighter boundary.`,
    );
  const box = [bb.south, bb.west, bb.north, bb.east].map((n) => n.toFixed(6)).join(',');
  // Every way with a highway tag in the box, with node ids (to find junctions)
  // and full geometry. Filtering by type/access happens in the app so that
  // changing the rules never needs another download.
  return `[out:json][timeout:60];way["highway"](${box});out body geom qt;`;
}

/** Convert an Overpass JSON reply into trimmed ways */
export function parseOverpass(json: any): RawWay[] {
  const ways: RawWay[] = [];
  for (const e of json?.elements ?? []) {
    if (e.type !== 'way' || !e.nodes || !e.geometry || !e.tags) continue;
    const tags: Record<string, string> = {};
    for (const k of KEPT_TAGS) if (e.tags[k] != null) tags[k] = e.tags[k];
    ways.push({
      id: e.id,
      nodes: e.nodes,
      geometry: e.geometry.map((g: any) => [g.lat, g.lon]),
      tags,
    });
  }
  return ways;
}

/**
 * Download every path/road in and just around the boundary.
 * Results are cached by the caller, so this runs once per area.
 */
export async function fetchWays(boundary: Boundary, onStatus?: (msg: string) => void): Promise<RawWay[]> {
  const query = buildQuery(boundary);
  try {
    return parseOverpass(await overpassJson(query, onStatus, false));
  } catch (first) {
    if (first instanceof OsmError && first.kind === 'toolarge') throw first;
    // The trail servers are free and sometimes all down at once: fall back on OpenStreetMap itself.
    try {
      return await fetchWaysDirect(boundary, onStatus);
    } catch {
      // too big for the backup, or that failed too: give the trail servers their patient retries
      const kind = first instanceof OsmError ? first.kind : '';
      if (kind !== 'busy' && kind !== 'rate') throw first;
      return parseOverpass(await overpassJson(query, onStatus));
    }
  }
}

/** Run an Overpass query, falling back to the backup servers, and return the JSON reply */
export async function overpassJson(query: string, onStatus?: (msg: string) => void, patient = true): Promise<any> {
  // Remember the most useful failure: "slow down" or "took too long" from one server tells
  // you more than "down for maintenance" from a backup that was tried afterwards.
  const weight: Record<string, number> = { rate: 5, timeout: 4, busy: 3, bad: 2, down: 1, network: 0 };
  let last: OsmError | null = null;
  const note = (e: unknown) => {
    const err = e instanceof OsmError ? e : new OsmError('bad', String(e));
    if (!last || (weight[err.kind] ?? 0) > (weight[last.kind] ?? 0)) last = err;
    return err;
  };
  for (let i = 0; i < OVERPASS_SERVERS.length; i++) {
    const server = OVERPASS_SERVERS[i];
    onStatus?.(i === 0 ? 'Asking OpenStreetMap for the trails…' : `That server was busy, trying a backup (${i + 1} of ${OVERPASS_SERVERS.length})…`);
    try {
      return await fetchFrom(server, query);
    } catch (e) {
      note(e);
    }
  }
  // Overload usually passes within seconds, so quietly have a couple more goes at the
  // servers that were merely busy before bothering the user.
  for (const wait of patient ? RETRY_WAITS_S : []) {
    if (last!.kind !== 'busy' && last!.kind !== 'rate') break;
    for (let left = wait; left > 0; left--) {
      onStatus?.(`The trail data servers are busy. Trying again in ${left} s…`);
      await new Promise((r) => setTimeout(r, 1000));
    }
    onStatus?.('Asking OpenStreetMap for the trails again…');
    for (const server of OVERPASS_SERVERS) {
      try {
        return await fetchFrom(server, query);
      } catch (e) {
        if (note(e).kind === 'down') continue; // offline backup: move on to the next
      }
    }
  }
  throw last!;
}

async function fetchFrom(server: string, query: string): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 90000);
  let res: Response;
  try {
    res = await fetch(server, {
      method: 'POST',
      body: 'data=' + encodeURIComponent(query),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: ctl.signal,
    });
  } catch {
    throw ctl.signal.aborted
      ? new OsmError('timeout', 'The trail data servers took too long to answer. They are free and sometimes busy. Please try again in a minute.')
      : new OsmError('network', 'Could not reach the trail data servers. Check your internet connection and try again.');
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 429)
    throw new OsmError('rate', 'The free trail data servers are asking us to slow down (rate limit). Wait a minute or two, then press Retry.');
  if (res.status === 504 || res.status === 503 || res.status === 502)
    throw new OsmError('busy', 'The free trail data servers are overloaded right now. Wait a minute, then press Retry.');
  if (!res.ok) throw new OsmError('bad', `The trail data server returned an error (${res.status}). Try again shortly.`);

  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    // Overpass reports some failures as an HTML page with status 200
    if (/rate_limited|too many requests/i.test(text))
      throw new OsmError('rate', 'The free trail data servers are asking us to slow down (rate limit). Wait a minute or two, then press Retry.');
    // e.g. "runtime error: open64: ... No such file or directory": that server's database is offline
    if (/runtime error: open64|Dispatcher_Client|Unix_Socket/i.test(text))
      throw new OsmError('down', 'The free trail data servers are out of action at the moment. This usually clears within the hour – please try again later.');
    if (/out of memory/i.test(text))
      throw new OsmError('timeout', 'The trail data server ran out of memory on this area. Zoom in or choose a smaller area, then try again.');
    if (/timed? ?out|timeout/i.test(text))
      throw new OsmError('timeout', 'The trail data server ran out of time on this area. Try again, or choose a smaller area.');
    throw new OsmError('busy', 'The trail data server gave an unreadable answer (it may be down for maintenance). Please press Retry.');
  }
  // A JSON reply can still carry a "remark" saying the query was cut short
  if (typeof json.remark === 'string' && /error|timed out/i.test(json.remark))
    throw new OsmError('timeout', 'The trail data server ran out of time or memory on this area. Try again, or choose a smaller area.');
  return json;
}
