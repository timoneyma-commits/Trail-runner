import { haversine, pathLength } from '../geo';
import type { PEdge, Problem, Solution } from '../solver/solve';
import type { LatLon, Segment, TrailGraph } from '../types';

/** A segment as given to the solver (may be half of an original segment, if the start/finish falls mid-way) */
export interface Piece {
  seg: Segment;
  a: string;
  b: string;
  coords: LatLon[];
  length: number;
  required: boolean;
}

export interface Prepared {
  problem: Problem;
  pieces: Piece[];
  nodeKeys: string[];
  startPoint: LatLon;
  endPoint: LatLon;
  /** how far the tapped start / finish was from the nearest path, metres */
  startSnap: number;
  endSnap: number;
}

const rad = (d: number) => (d * Math.PI) / 180;

/** Compass bearing in degrees from p to q */
export function bearing(p: LatLon, q: LatLon): number {
  const y = Math.sin(rad(q[1] - p[1])) * Math.cos(rad(q[0]));
  const x = Math.cos(rad(p[0])) * Math.sin(rad(q[0])) - Math.sin(rad(p[0])) * Math.cos(rad(q[0])) * Math.cos(rad(q[1] - p[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Bearing when setting off along a line, judged over the first ~12 m so tiny kinks don't matter */
function headingOut(coords: LatLon[]): number {
  let d = 0;
  for (let i = 1; i < coords.length; i++) {
    d += haversine(coords[i - 1], coords[i]);
    if (d >= 12 || i === coords.length - 1) return bearing(coords[0], coords[i]);
  }
  return 0;
}

/** Closest point on any piece to p. Returns which piece, where along it, and how far away. */
function nearest(pieces: Piece[], p: LatLon, trailsOnly = false) {
  const ky = 111320, kx = 111320 * Math.cos(rad(p[0]));
  let best = { piece: -1, i: 0, t: 0, d: Infinity, point: p };
  pieces.forEach((pc, pi) => {
    if (trailsOnly && !pc.required) return;
    const c = pc.coords;
    for (let i = 1; i < c.length; i++) {
      const ax = (c[i - 1][1] - p[1]) * kx, ay = (c[i - 1][0] - p[0]) * ky;
      const bx = (c[i][1] - p[1]) * kx, by = (c[i][0] - p[0]) * ky;
      const dx = bx - ax, dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (d < best.d)
        best = { piece: pi, i, t, d, point: [c[i - 1][0] + (c[i][0] - c[i - 1][0]) * t, c[i - 1][1] + (c[i][1] - c[i - 1][1]) * t] };
    }
  });
  return best;
}

/** Snap p onto the network; if it lands mid-segment, split that segment there. Returns the junction key. */
function snap(pieces: Piece[], p: LatLon, key: string, trailsOnly = false): { node: string; point: LatLon; d: number } {
  const n = nearest(pieces, p, trailsOnly);
  if (n.piece < 0) throw new Error('There are no paths to start from.');
  const pc = pieces[n.piece];
  const head = pc.coords.slice(0, n.i).concat([n.point]);
  const tail = [n.point].concat(pc.coords.slice(n.i));
  const dHead = pathLength(head), dTail = pathLength(tail);
  // close enough to an existing junction: just use it
  if (dHead < 3 && pc.a !== pc.b) return { node: pc.a, point: pc.coords[0], d: n.d };
  if (dTail < 3 && pc.a !== pc.b) return { node: pc.b, point: pc.coords[pc.coords.length - 1], d: n.d };
  pieces.splice(
    n.piece, 1,
    { ...pc, b: key, coords: head, length: dHead },
    { ...pc, a: key, coords: tail, length: dTail },
  );
  return { node: key, point: n.point, d: n.d };
}

export interface PrepareOptions {
  isIncluded: (s: Segment) => boolean;
  start: LatLon;
  finish: LatLon | null; // null = loop back to the start
  allowRoads: boolean;
  /** put the start / finish on the nearest included trail, never on a road or left-out path */
  snapToTrails?: boolean;
}

/** Turn the trail graph + the user's choices into a problem for the solver */
export function prepare(graph: TrailGraph, o: PrepareOptions): Prepared {
  const pieces: Piece[] = [];
  for (const s of graph.segments) {
    const required = o.isIncluded(s);
    if (!required && !o.allowRoads && s.kind === 'road') continue;
    pieces.push({ seg: s, a: s.a, b: s.b, coords: s.coords, length: s.length, required });
  }
  const st = snap(pieces, o.start, 'start', o.snapToTrails);
  const en = o.finish ? snap(pieces, o.finish, 'finish', o.snapToTrails) : st;

  const index = new Map<string, number>();
  const nodeKeys: string[] = [];
  const id = (k: string) => {
    let i = index.get(k);
    if (i === undefined) {
      i = nodeKeys.length;
      index.set(k, i);
      nodeKeys.push(k);
    }
    return i;
  };
  const edges: PEdge[] = pieces.map((pc) => ({
    a: id(pc.a),
    b: id(pc.b),
    len: pc.length,
    required: pc.required,
    headA: headingOut(pc.coords),
    headB: headingOut([...pc.coords].reverse()),
  }));
  return {
    problem: { n: nodeKeys.length, edges, start: id(st.node), end: id(en.node) },
    pieces,
    nodeKeys,
    startPoint: st.point,
    endPoint: en.point,
    startSnap: st.d,
    endSnap: en.d,
  };
}

// ------------------------------------------------------------------
// From the solver's answer to something a person can follow
// ------------------------------------------------------------------

export interface Traversal {
  piece: number;
  forward: boolean;
  /** 1 = first time along this piece, 2 = second time, ... */
  pass: number;
  startDist: number; // metres from the start of the route
  coordStart: number; // index into plan.coords
}

export interface TurnStep {
  n: number; // 1-based step number
  text: string;
  label: string;
  dist: number;
  startDist: number;
  at: LatLon;
  repeat: boolean; // the whole step is on ground already covered
  link: boolean; // on a road / left-out path used only to join things up
  uturn: boolean;
}

export interface RoutePlan {
  coords: LatLon[];
  cum: number[]; // distance from start at each coord
  traversals: Traversal[];
  /** how many times each piece is walked */
  passes: number[];
  steps: TurnStep[];
  total: number;
  requiredLength: number; // the trails that had to be covered (each counted once)
  repeated: number; // distance on ground already covered earlier in the route
  linkLength: number; // first pass over roads / left-out paths used as links
  pieces: Piece[];
  start: LatLon;
  end: LatLon;
  loop: boolean;
}

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const labelOf = (s: Segment) => s.name || (s.kind === 'road' ? 'unnamed road' : `unnamed ${s.kind}`);

export function buildPlan(prep: Prepared, sol: Solution): RoutePlan {
  const { pieces, problem } = prep;
  const coords: LatLon[] = [];
  const cum: number[] = [];
  const traversals: Traversal[] = [];
  const passes = new Array<number>(pieces.length).fill(0);
  let dist = 0;
  let repeated = 0, linkLength = 0;

  const lines: LatLon[][] = [];
  for (const st of sol.walk) {
    const pc = pieces[st.edge];
    const e = problem.edges[st.edge];
    const forward = e.a === st.from;
    const line = forward ? pc.coords : [...pc.coords].reverse();
    lines.push(line);
    const pass = ++passes[st.edge];
    if (pass > 1) repeated += pc.length;
    else if (!pc.required) linkLength += pc.length;
    traversals.push({ piece: st.edge, forward, pass, startDist: dist, coordStart: Math.max(0, coords.length - 1) });
    for (let i = coords.length ? 1 : 0; i < line.length; i++) {
      if (coords.length) dist += haversine(coords[coords.length - 1], line[i]);
      coords.push(line[i]);
      cum.push(dist);
    }
  }

  // ---- turn-by-turn ----
  const steps: TurnStep[] = [];
  let cur: TurnStep | null = null;
  traversals.forEach((t, i) => {
    const pc = pieces[t.piece];
    const label = labelOf(pc.seg);
    const out = headingOut(lines[i]);
    let text: string;
    let fresh = false;
    let uturn = false;
    if (i === 0) {
      text = `Start: head ${COMPASS[Math.round(out / 45) % 8]} on ${label}`;
      fresh = true;
    } else {
      const prev = traversals[i - 1];
      const arrive = (headingOut([...lines[i - 1]].reverse()) + 180) % 360;
      const angle = ((out - arrive + 540) % 360) - 180; // + = right, - = left
      const abs = Math.abs(angle);
      const side = angle > 0 ? 'right' : 'left';
      uturn = prev.piece === t.piece || abs > 165;
      const sameName = cur !== null && cur.label === label;
      if (uturn) text = `Turn around and go back along ${label}`;
      else if (abs < 35) text = `Continue onto ${label}`;
      else if (abs < 60) text = `Bear ${side} ${sameName ? 'to stay on' : 'onto'} ${label}`;
      else if (abs < 135) text = `Turn ${side} ${sameName ? 'to stay on' : 'onto'} ${label}`;
      else text = `Sharp ${side} ${sameName ? 'to stay on' : 'onto'} ${label}`;
      fresh = uturn || abs >= 35 || !sameName;
    }
    const isRepeat = t.pass > 1;
    if (fresh || !cur) {
      cur = {
        n: steps.length + 1, text, label, dist: 0, startDist: t.startDist, at: lines[i][0],
        repeat: isRepeat, link: !pc.required, uturn,
      };
      steps.push(cur);
    } else {
      cur.repeat = cur.repeat && isRepeat;
      cur.link = cur.link && !pc.required;
    }
    cur.dist += pc.length;
  });

  let requiredLength = 0;
  pieces.forEach((pc) => {
    if (pc.required) requiredLength += pc.length;
  });
  return {
    coords, cum, traversals, passes, steps,
    total: dist, requiredLength, repeated, linkLength,
    pieces, start: prep.startPoint, end: prep.endPoint, loop: problem.start === problem.end,
  };
}

/** Position at a given distance along the route */
export function pointAt(plan: RoutePlan, d: number): { point: LatLon; index: number } {
  const { cum, coords } = plan;
  if (d <= 0) return { point: coords[0], index: 0 };
  if (d >= plan.total) return { point: coords[coords.length - 1], index: coords.length - 1 };
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= d) lo = mid;
    else hi = mid;
  }
  const span = cum[hi] - cum[lo];
  const t = span ? (d - cum[lo]) / span : 0;
  return {
    point: [coords[lo][0] + (coords[hi][0] - coords[lo][0]) * t, coords[lo][1] + (coords[hi][1] - coords[lo][1]) * t],
    index: lo,
  };
}
