/** [latitude, longitude] in degrees */
export type LatLon = [number, number];

/** GeoJSON-style boundary: coordinates are [lon, lat] */
export type Boundary =
  | { type: 'Polygon'; coordinates: number[][][] }
  | { type: 'MultiPolygon'; coordinates: number[][][][] };

/** An OpenStreetMap way, trimmed to what we need */
export interface RawWay {
  id: number;
  nodes: number[];
  geometry: LatLon[];
  tags: Record<string, string>;
}

export type Role = 'trail' | 'connector';

/** One stretch of path between two junctions (or dead ends) */
export interface Segment {
  id: string;
  a: string; // junction key at the start
  b: string; // junction key at the end
  coords: LatLon[]; // full shape, a -> b
  length: number; // metres, measured along the shape
  name: string;
  kind: string; // e.g. "path", "footway", "steps", "road"
  surface: string; // OSM surface tag or "unknown"
  /** trail = can be required; connector = roads / outside-boundary bits, only ever used to link things up */
  role: Role;
  inside: boolean; // inside the chosen boundary
  wayIds: number[];
}

export interface TrailGraph {
  segments: Segment[];
  nodes: Map<string, LatLon>;
}

export interface SavedArea {
  id: string;
  name: string;
  boundary: Boundary;
  createdAt: number;
  ways?: RawWay[];
  fetchedAt?: number;
  /** opened from "Find trails": start Review with paved paths already removed */
  trailsOnly?: boolean;
  /** review choices (stage 2) */
  choices?: unknown;
  /** start / finish etc. (stage 3) */
  routeSettings?: unknown;
}
