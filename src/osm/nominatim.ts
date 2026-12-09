import type { Boundary } from '../types';
import { OsmError } from './errors';

export interface PlaceMatch {
  id: string;
  name: string;
  type: string;
  lat: number;
  lon: number;
  boundary: Boundary | null; // null when OSM only has a point for this place
}

const URL_BASE = 'https://nominatim.openstreetmap.org/search';
const CACHE_KEY = 'everytrail.search.v1';
let lastCall = 0;

function readCache(): Record<string, PlaceMatch[]> {
  try {
    return JSON.parse(sessionStorage.getItem(CACHE_KEY) || '{}');
  } catch {
    return {};
  }
}

/**
 * Look a place name up with Nominatim (OpenStreetMap's search service).
 * Polite use: only called when the user presses Search, never more than once
 * a second, and repeat searches are answered from a cache.
 * (Browsers do not let a page set its own User-Agent; the page address sent
 * as the Referer identifies this app, as Nominatim's policy allows.)
 */
export async function searchPlaces(query: string): Promise<PlaceMatch[]> {
  const q = query.trim();
  if (!q) return [];
  const cache = readCache();
  const key = q.toLowerCase();
  if (cache[key]) return cache[key];

  const wait = lastCall + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCall = Date.now();

  const url = `${URL_BASE}?format=jsonv2&polygon_geojson=1&polygon_threshold=0.00001&limit=8&q=${encodeURIComponent(q)}`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  let res: Response;
  try {
    res = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json' } });
  } catch {
    throw new OsmError(
      ctl.signal.aborted ? 'timeout' : 'network',
      ctl.signal.aborted
        ? 'The place search took too long to answer. Please try again in a moment.'
        : 'Could not reach the place search. Check your internet connection and try again.',
    );
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 429 || res.status === 403)
    throw new OsmError('rate', 'The free place search is asking us to slow down. Wait a minute, then try again.');
  if (!res.ok) throw new OsmError('busy', `The place search is having trouble (error ${res.status}). Try again shortly.`);

  const data = (await res.json()) as any[];
  const out: PlaceMatch[] = data.map((d) => ({
    id: `${d.osm_type}/${d.osm_id}`,
    name: d.display_name,
    type: String(d.type || d.category || '').replace(/_/g, ' '),
    lat: +d.lat,
    lon: +d.lon,
    boundary:
      d.geojson && (d.geojson.type === 'Polygon' || d.geojson.type === 'MultiPolygon') ? (d.geojson as Boundary) : null,
  }));
  cache[key] = out;
  try {
    sessionStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    /* cache full: not a problem */
  }
  return out;
}
