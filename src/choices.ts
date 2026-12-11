import { isTrailLike, kindIncludedByDefault, SEALED } from './osm/classify';
import type { Segment } from './types';

/**
 * The user's review decisions for one area.
 * A segment is included when its type and its surface are both ticked,
 * unless the user has tapped that particular segment (an "override").
 */
export interface Choices {
  kinds: Record<string, boolean>;
  surfaces: Record<string, boolean>;
  overrides: Record<string, boolean>;
}

export const emptyChoices = (): Choices => ({ kinds: {}, surfaces: {}, overrides: {} });

export function normaliseChoices(c: unknown): Choices {
  const x = (c ?? {}) as Partial<Choices>;
  return { kinds: { ...x.kinds }, surfaces: { ...x.surfaces }, overrides: { ...x.overrides } };
}

export const kindOn = (c: Choices, kind: string) => c.kinds[kind] ?? kindIncludedByDefault(kind);
export const surfaceOn = (c: Choices, surface: string) => c.surfaces[surface] ?? true;

/** Does this segment have to be covered by the route? */
export function isIncluded(s: Segment, c: Choices): boolean {
  if (s.role !== 'trail') return false;
  const o = c.overrides[s.id];
  if (o !== undefined) return o;
  return kindOn(c, s.kind) && surfaceOn(c, s.surface);
}

export type SurfaceGroup = 'sealed' | 'unsealed' | 'unknown';
export const surfaceGroup = (surface: string): SurfaceGroup =>
  surface === 'unknown' ? 'unknown' : SEALED.has(surface) ? 'sealed' : 'unsealed';

/** Tick/untick a whole type. Individual taps on segments of that type are forgotten. */
export function setKind(c: Choices, segments: Segment[], kind: string, on: boolean) {
  c.kinds[kind] = on;
  for (const s of segments) if (s.kind === kind) delete c.overrides[s.id];
}

export function setSurface(c: Choices, segments: Segment[], surface: string, on: boolean) {
  c.surfaces[surface] = on;
  for (const s of segments) if (s.surface === surface) delete c.overrides[s.id];
}

export function toggleSegment(c: Choices, s: Segment) {
  const now = !isIncluded(s, c);
  // if tapping puts it back to what the tick-boxes say, drop the override
  if (now === (kindOn(c, s.kind) && surfaceOn(c, s.surface))) delete c.overrides[s.id];
  else c.overrides[s.id] = now;
}

/**
 * Starting choices for an area opened from "Find trails": paved surfaces are
 * unticked, and footways / shared paths with no recorded surface are removed.
 * Everything can be put back in Review.
 */
export function trailsOnlyChoices(segments: Segment[]): Choices {
  const c = emptyChoices();
  const trails = segments.filter((s) => s.role === 'trail');
  for (const s of trails) if (SEALED.has(s.surface)) c.surfaces[s.surface] = false;
  for (const s of trails)
    if (s.kind !== 'steps' && isIncluded(s, c) && !isTrailLike(s.kind, s.surface)) c.overrides[s.id] = false;
  return c;
}
