import type { Role } from '../types';

export interface WayClass {
  role: Role;
  kind: string;
  surface: string;
  name: string;
}

/** Paths that count as "trails" and may need to be covered */
const TRAIL: Record<string, string> = {
  path: 'path',
  footway: 'footway',
  track: 'track',
  steps: 'steps',
  bridleway: 'bridleway',
  cycleway: 'shared path',
  pedestrian: 'pedestrian street',
};

/** Roads you can walk along. Only ever used as connectors, never required. */
const ROAD = new Set([
  'residential', 'service', 'unclassified', 'living_street', 'road',
  'tertiary', 'tertiary_link', 'secondary', 'secondary_link', 'primary', 'primary_link',
]);

const NO = new Set(['no', 'private']);
const YES = new Set(['yes', 'designated', 'permissive', 'official']);

/** Tags we keep when saving OSM data */
export const KEPT_TAGS = ['highway', 'name', 'surface', 'footway', 'access', 'foot', 'area', 'service', 'bridge', 'tunnel', 'ref'];

/** Surfaces treated as "sealed" for bulk include/exclude */
export const SEALED = new Set([
  'asphalt', 'paved', 'concrete', 'concrete:plates', 'concrete:lanes', 'paving_stones', 'sett',
  'bricks', 'brick', 'cobblestone', 'unhewn_cobblestone', 'metal', 'metal_grid', 'chipseal',
]);

/**
 * Decide what an OSM way is for us. Returns null when it should be left out
 * entirely (motorways, private/no-access ways, indoor corridors...).
 */
export function classifyWay(tags: Record<string, string>): WayClass | null {
  const hw = tags.highway;
  if (!hw) return null;

  // Access: a specific foot=* tag wins over the general access=* tag.
  if (tags.foot) {
    if (NO.has(tags.foot)) return null;
    if (!YES.has(tags.foot) && tags.access && NO.has(tags.access)) return null;
  } else if (tags.access && NO.has(tags.access)) return null;

  const surface = tags.surface || 'unknown';
  const name = tags.name || tags.ref || '';

  if (hw in TRAIL) {
    // Squares / plazas mapped as areas: keep the outline as a connector only.
    if (tags.area === 'yes') return { role: 'connector', kind: 'pedestrian area', surface, name };
    let kind = TRAIL[hw];
    if (hw === 'footway') {
      if (tags.footway === 'sidewalk') kind = 'footway (roadside)';
      else if (tags.footway === 'crossing' || tags.footway === 'traffic_island') kind = 'footway (road crossing)';
    }
    return { role: 'trail', kind, surface, name };
  }
  if (ROAD.has(hw)) return { role: 'connector', kind: 'road', surface, name };
  return null;
}

/** Kinds that are ticked (included) by default in the review step */
export function kindIncludedByDefault(kind: string): boolean {
  return kind !== 'footway (roadside)' && kind !== 'footway (road crossing)';
}

/** Kinds that are usually natural-surface even when nobody has recorded the surface */
const USUALLY_UNSEALED = new Set(['path', 'track', 'bridleway']);

/**
 * Is this a "real" trail (dirt, gravel, grass...) rather than a paved city path?
 * A recorded surface decides it. With no surface recorded, paths, tracks and
 * bridleways are assumed to be trails (unless `strict`); footways and shared paths are not.
 */
export function isTrailLike(kind: string, surface: string, strict = false): boolean {
  if (kind === 'steps' || kind.startsWith('footway (') || kind === 'pedestrian street') return false;
  if (surface === 'unknown') return !strict && USUALLY_UNSEALED.has(kind);
  return !SEALED.has(surface);
}
