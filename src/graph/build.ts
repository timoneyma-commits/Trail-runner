import { boundaryCrossing, nearBoundaryEdge, pathLength, pointInBoundary } from '../geo';
import { BOUNDARY_BUFFER_M } from '../osm/overpass';
import { classifyWay, type WayClass } from '../osm/classify';
import type { Boundary, LatLon, RawWay, Segment, TrailGraph } from '../types';

interface Piece {
  a: string;
  b: string;
  keys: string[]; // node key for every point
  coords: LatLon[];
  inside: boolean;
  cls: WayClass;
  wayIds: number[];
  alive: boolean;
}

const attrKey = (p: Piece) => `${p.cls.role}|${p.cls.kind}|${p.cls.surface}|${p.cls.name}|${p.inside}`;

/**
 * Turn OSM ways into a graph of segments between junctions.
 *
 * - A junction is an OSM node shared by two or more walkable ways (or used
 *   twice by one way), or the end of a way. Ways that merely cross on the map
 *   without sharing a node (bridges, tunnels) are NOT joined.
 * - Ways crossing the boundary are cut at the boundary. The inside part is a
 *   normal trail; the outside part is kept as a connector only.
 * - Runs of mid-path points are merged into one segment, keeping every point
 *   for drawing and for measuring length along the path.
 */
export function buildGraph(ways: RawWay[], boundary: Boundary | null): TrailGraph {
  // 1. classify, cut at the boundary
  interface Line { way: RawWay; cls: WayClass; keys: string[]; coords: LatLon[]; edgeInside: boolean[] }
  const lines: Line[] = [];
  const forced = new Set<string>();
  for (const way of ways) {
    const cls = classifyWay(way.tags);
    if (!cls || way.nodes.length < 2 || way.nodes.length !== way.geometry.length) continue;
    const keys: string[] = [];
    const coords: LatLon[] = [];
    const edgeInside: boolean[] = [];
    const flags = way.geometry.map((p) => (boundary ? pointInBoundary(p, boundary) : true));
    for (let i = 0; i < way.nodes.length; i++) {
      if (i > 0) {
        if (boundary && flags[i] !== flags[i - 1]) {
          const x = boundaryCrossing(way.geometry[i - 1], way.geometry[i], boundary);
          const k = `x${way.id}_${i}`;
          forced.add(k);
          edgeInside.push(flags[i - 1]);
          keys.push(k);
          coords.push(x);
          edgeInside.push(flags[i]);
        } else edgeInside.push(flags[i]);
      }
      keys.push(`n${way.nodes[i]}`);
      coords.push(way.geometry[i]);
    }
    lines.push({ way, cls, keys, coords, edgeInside });
  }

  // 2. find junctions
  const uses = new Map<string, number>();
  for (const l of lines) {
    l.keys.forEach((k, i) => {
      const end = i === 0 || i === l.keys.length - 1;
      uses.set(k, (uses.get(k) ?? 0) + (end ? 2 : 1));
    });
  }
  const isJunction = (k: string) => forced.has(k) || (uses.get(k) ?? 0) >= 2;

  // 3. split ways at junctions
  const pieces: Piece[] = [];
  for (const l of lines) {
    let start = 0;
    for (let i = 1; i < l.keys.length; i++) {
      if (i === l.keys.length - 1 || isJunction(l.keys[i])) {
        pieces.push({
          a: l.keys[start],
          b: l.keys[i],
          keys: l.keys.slice(start, i + 1),
          coords: l.coords.slice(start, i + 1),
          inside: l.edgeInside[start],
          cls: l.cls,
          wayIds: [l.way.id],
          alive: true,
        });
        start = i;
      }
    }
  }

  // 4. merge pieces that meet end-to-end at a point with nothing else attached
  //    (e.g. one trail mapped as several OSM ways) when they look the same.
  const at = new Map<string, Piece[]>();
  const link = (k: string, p: Piece) => {
    const arr = at.get(k);
    if (arr) arr.push(p);
    else at.set(k, [p]);
  };
  for (const p of pieces) {
    link(p.a, p);
    link(p.b, p);
  }
  for (const [k, arr] of at) {
    if (arr.length !== 2) continue;
    const [p, q] = arr;
    if (p === q || attrKey(p) !== attrKey(q)) continue;
    if (p.b !== k) reverse(p);
    if (q.a !== k) reverse(q);
    if (p.b !== k || q.a !== k) continue; // loop touching k twice
    p.keys = p.keys.concat(q.keys.slice(1));
    p.coords = p.coords.concat(q.coords.slice(1));
    p.wayIds = [...new Set([...p.wayIds, ...q.wayIds])];
    p.b = q.b;
    q.alive = false;
    const other = at.get(q.b)!;
    other[other.indexOf(q)] = p;
    at.delete(k);
  }

  // 5. final segments
  const nodes = new Map<string, LatLon>();
  const segments: Segment[] = [];
  const seen = new Set<string>();
  // Outside the boundary we only keep what is close by (possible short-cuts);
  // OSM ways can run on for kilometres beyond the area.
  const near = (c: LatLon) => nearBoundaryEdge(c, boundary!, BOUNDARY_BUFFER_M);
  for (const p of pieces) {
    if (!p.alive) continue;
    if (boundary && !p.inside && !p.coords.some(near)) continue;
    if (p.a > p.b) reverse(p); // stable orientation -> stable ids
    nodes.set(p.a, p.coords[0]);
    nodes.set(p.b, p.coords[p.coords.length - 1]);
    let id = `${Math.min(...p.wayIds)}:${p.a}:${p.b}`;
    for (let n = 2; seen.has(id); n++) id = `${Math.min(...p.wayIds)}:${p.a}:${p.b}:${n}`;
    seen.add(id);
    segments.push({
      id,
      a: p.a,
      b: p.b,
      coords: p.coords,
      length: pathLength(p.coords),
      name: p.cls.name,
      kind: p.cls.kind,
      surface: p.cls.surface,
      role: p.inside ? p.cls.role : 'connector',
      inside: p.inside,
      wayIds: p.wayIds,
    });
  }
  return { segments, nodes };
}

function reverse(p: Piece) {
  p.keys.reverse();
  p.coords.reverse();
  [p.a, p.b] = [p.b, p.a];
}
