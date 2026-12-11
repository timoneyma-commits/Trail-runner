import type { Boundary, LatLon } from './types';

const R = 6371008.8; // mean Earth radius, metres
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in metres */
export function haversine(p: LatLon, q: LatLon): number {
  const dLat = rad(q[0] - p[0]);
  const dLon = rad(q[1] - p[1]);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(p[0])) * Math.cos(rad(q[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Length of a polyline in metres, measured along every point */
export function pathLength(coords: LatLon[]): number {
  let d = 0;
  for (let i = 1; i < coords.length; i++) d += haversine(coords[i - 1], coords[i]);
  return d;
}

function inRing(lat: number, lon: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function inPolygon(lat: number, lon: number, rings: number[][][]): boolean {
  if (!rings.length || !inRing(lat, lon, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) if (inRing(lat, lon, rings[i])) return false; // holes
  return true;
}

export function pointInBoundary(p: LatLon, b: Boundary): boolean {
  if (b.type === 'Polygon') return inPolygon(p[0], p[1], b.coordinates);
  return b.coordinates.some((poly) => inPolygon(p[0], p[1], poly));
}

export interface BBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

export function boundaryBBox(b: Boundary): BBox {
  const polys = b.type === 'Polygon' ? [b.coordinates] : b.coordinates;
  let south = 90, north = -90, west = 180, east = -180;
  for (const poly of polys)
    for (const ring of poly)
      for (const [lon, lat] of ring) {
        south = Math.min(south, lat);
        north = Math.max(north, lat);
        west = Math.min(west, lon);
        east = Math.max(east, lon);
      }
  return { south, west, north, east };
}

/** Grow a bounding box by a number of metres on every side */
export function padBBox(bb: BBox, metres: number): BBox {
  const dLat = (metres / R) * (180 / Math.PI);
  const dLon = dLat / Math.cos(rad((bb.south + bb.north) / 2));
  return { south: bb.south - dLat, north: bb.north + dLat, west: bb.west - dLon, east: bb.east + dLon };
}

export function bboxAreaKm2(bb: BBox): number {
  const h = haversine([bb.south, bb.west], [bb.north, bb.west]);
  const w = haversine([(bb.south + bb.north) / 2, bb.west], [(bb.south + bb.north) / 2, bb.east]);
  return (h * w) / 1e6;
}

/**
 * Point where the straight line p->q crosses the boundary, found by bisection.
 * p and q must be on opposite sides.
 */
export function boundaryCrossing(p: LatLon, q: LatLon, b: Boundary): LatLon {
  const pin = pointInBoundary(p, b);
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    const m: LatLon = [p[0] + (q[0] - p[0]) * mid, p[1] + (q[1] - p[1]) * mid];
    if (pointInBoundary(m, b) === pin) lo = mid;
    else hi = mid;
  }
  const t = (lo + hi) / 2;
  return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
}

export function formatDistance(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(m >= 100000 ? 0 : 2)} km` : `${Math.round(m)} m`;
}

/** Is point p within `metres` of the boundary's edge? (flat-earth maths, fine at park scale) */
export function nearBoundaryEdge(p: LatLon, b: Boundary, metres: number): boolean {
  const polys = b.type === 'Polygon' ? [b.coordinates] : b.coordinates;
  const ky = 111320;
  const kx = 111320 * Math.cos(rad(p[0]));
  for (const poly of polys)
    for (const ring of poly)
      for (let i = 1; i < ring.length; i++) {
        const ax = (ring[i - 1][0] - p[1]) * kx, ay = (ring[i - 1][1] - p[0]) * ky;
        const bx = (ring[i][0] - p[1]) * kx, by = (ring[i][1] - p[0]) * ky;
        const dx = bx - ax, dy = by - ay;
        const len2 = dx * dx + dy * dy;
        const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
        const cx = ax + t * dx, cy = ay + t * dy;
        if (cx * cx + cy * cy <= metres * metres) return true;
      }
  return false;
}

/** Convex hull of some points, grown by `metres` on every side, as a boundary polygon */
export function hullBoundary(points: LatLon[], metres: number): Boundary {
  const lat0 = points.reduce((t, p) => t + p[0], 0) / points.length;
  const ky = 111320;
  const kx = 111320 * Math.cos(rad(lat0));
  const hull = (pts: number[][]): number[][] => {
    const s = [...pts].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const cross = (o: number[], a: number[], b: number[]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const half = (src: number[][]) => {
      const h: number[][] = [];
      for (const p of src) {
        while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0) h.pop();
        h.push(p);
      }
      h.pop();
      return h;
    };
    return [...half(s), ...half(s.reverse())];
  };
  // work in metres; grow by putting a ring of 8 points around every corner of the tight hull
  const tight = hull(points.map(([lat, lon]) => [lon * kx, lat * ky]));
  const grown: number[][] = [];
  for (const [x, y] of tight.length ? tight : [[points[0][1] * kx, points[0][0] * ky]])
    for (let i = 0; i < 8; i++) grown.push([x + metres * Math.cos((i * Math.PI) / 4), y + metres * Math.sin((i * Math.PI) / 4)]);
  const ring = hull(grown).map(([x, y]) => [x / kx, y / ky]);
  ring.push(ring[0]);
  return { type: 'Polygon', coordinates: [ring] };
}
