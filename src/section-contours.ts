// SPDX-License-Identifier: MPL-2.0
import { Line3, ShapeUtils, Vector2, Vector3, type Mesh, type Plane } from 'three';
import { contains, side } from './surface-metrics.js';
import { visibleSegments, weld, type CutSegment, type VisibleSegment } from './section-intersections.js';
import type { SectionPlane } from './section-planes.js';

type Evidence = 'unknown' | 'extrusion' | 'hollow-circle';
type Issue = 'branch' | 'multiplicity' | 'intersection' | 'degenerate' | 'open-solid' | 'uncertain-parent';
interface Point {
  position: Vector3;
  local: Vector2;
  node: number | null;
  clipped: boolean;
  branch: boolean;
}
interface Frame { origin: Vector3; direction: Vector3 }

function point(frame: Frame, position: Vector3, node: number | null, branch = false): Point {
  const relative = position.clone().sub(frame.origin);
  return { position, local: new Vector2(relative.dot(frame.direction), relative.y),
    node, clipped: node === null, branch };
}

export function reconstruct(frame: Frame, local: Vector2) {
  const p = frame.origin.clone().addScaledVector(frame.direction, local.x);
  p.y += local.y;
  return p;
}

// No repeated first point. For a closed path the last segment returns to point 0.
// Segment references retain mesh occurrence, source triangle(s) and IFC identity.
export interface Profile {
  id: string;
  segments: CutSegment[];
  points: Point[];
  closed: boolean;
  issues: Set<Issue>;
  depth?: number;
  parent?: string;
  kind: 'open' | 'outer' | 'inner' | 'ambiguous';
  verifiedVoid: boolean;
  breaks: Point[];
  deviation: number;
}

function chains(edges: CutSegment[], frame: Frame) {
  const nodes = new Map<number, { point: Point; edges: CutSegment[] }>();
  function attach(id: number, p: Vector3, edge: CutSegment) {
    if (!nodes.has(id)) nodes.set(id, { point: point(frame, p, id), edges: [] });
    const node = nodes.get(id)!;
    node.edges.push(edge);
    node.point.branch = node.edges.length > 2;
  }
  for (const edge of edges) {
    attach(edge.nodeA, edge.a, edge);
    attach(edge.nodeB, edge.b, edge);
  }
  const profiles: Profile[] = [];
  const used = new Set<CutSegment>();
  function walk(start: number, first: CutSegment) {
    if (used.has(first)) return;
    const points = [nodes.get(start)!.point], segments: CutSegment[] = [];
    const issues = new Set<Issue>();
    let id = start, edge = first;
    do {
      used.add(edge);
      segments.push(edge);
      if (edge.ambiguous) issues.add('multiplicity');
      id = edge.nodeA === id ? edge.nodeB : edge.nodeA;
      if (id === start) break;
      const next = nodes.get(id)!;
      points.push(next.point);
      if (next.edges.length !== 2) break;
      edge = next.edges[0] === edge ? next.edges[1] : next.edges[0];
    } while (!used.has(edge));
    if (points.some(p => p.branch)) issues.add('branch');
    profiles.push({
      id: [first.modelId, first.sectionId, first.expressId, first.mesh.id, profiles.length].join(':'),
      segments, points, closed: id === start, issues, kind: 'open', verifiedVoid: false,
      breaks: points, deviation: 0,
    });
  }
  for (const [id, node] of nodes) if (node.edges.length !== 2) for (const edge of node.edges) walk(id, edge);
  for (const edge of edges) walk(edge.nodeA, edge);
  return profiles;
}

// Sweep in section coordinates. Adjacent edges may share their node but
// may not double back. A contact in the interior never creates a new edge.
function contacts(paths: Profile[]) {
  const edges = paths.flatMap(path => path.segments.map((_, i) => {
    const a = path.points[i].local, b = path.points[(i+1) % path.points.length].local;
    return { path, i, a, b, lo: Math.min(a.x,b.x), hi: Math.max(a.x,b.x) };
  })).sort((a,b) => a.lo - b.lo);
  // A T contact can also occur halfway along an unsplit source segment.
  // Mark the existing vertex without inventing a connection through the T.
  function markT(edge: typeof edges[number], a: Vector2, b: Vector2) {
    const { points } = edge.path;
    for (const p of [points[edge.i], points[(edge.i+1)%points.length]]) {
      if (side(a,b,p.local) === 0 && p.local.clone().sub(a).dot(p.local.clone().sub(b)) < 0) {
        p.branch = true;
        edge.path.issues.add('branch');
      }
    }
  }
  for (let i = 0; i < edges.length; i++) {
    const { path, a, b, hi } = edges[i];
    for (let j = i+1; j < edges.length && edges[j].lo <= hi; j++) {
      const { path: other, a: c, b: d } = edges[j];
      if (Math.max(a.y,b.y) < Math.min(c.y,d.y) || Math.max(c.y,d.y) < Math.min(a.y,b.y)) continue;
      if (path === other && (b === c || a === d)) {
        const [u,v,w] = b === c ? [a,b,d] : [c,a,b];
        if (side(u,v,w) !== 0 || u.clone().sub(v).dot(w.clone().sub(v)) <= 0) continue;
      }
      if (side(a,b,c)*side(a,b,d) <= 0 && side(c,d,a)*side(c,d,b) <= 0) {
        markT(edges[i], c, d);
        markT(edges[j], a, b);
        path.issues.add('intersection');
        other.issues.add('intersection');
      }
    }
  }
}

function classify(paths: Profile[], evidence: Evidence) {
  contacts(paths);
  const rings = paths.filter(p => p.closed).map(path => {
    const ring = path.points.map(p => p.local);
    const area = Math.abs(ShapeUtils.area(ring));
    if (area <= weld ** 2) path.issues.add('degenerate');
    return { path, ring, area };
  }).sort((a,b) => b.area-a.area);
  for (const path of paths) {
    if (!path.closed && evidence !== 'unknown' && !path.segments.some(s => s.coplanar)) path.issues.add('open-solid');
    if (path.issues.size) path.kind = 'ambiguous';
  }
  for (const { path, ring, area } of rings) {
    if (path.issues.size) continue;
    let parent: Profile | undefined;
    for (const candidate of rings) {
      if (candidate.path === path) continue;
      if (candidate.area <= area && !candidate.path.issues.size) continue;
      if (!contains(candidate.ring, ring[0])) continue;
      if (candidate.path.issues.size) {
        path.issues.add('uncertain-parent');
        break;
      }
      parent = candidate.path;
    }
    if (path.issues.size) { path.kind = 'ambiguous'; continue; }
    path.parent = parent?.id;
    path.depth = parent ? parent.depth! + 1 : 0;
    path.kind = path.depth % 2 ? 'inner' : 'outer';
    // Containment alone says nothing about IFC solid semantics.
    path.verifiedVoid = evidence === 'hollow-circle' && paths.length === 2 && path.depth === 1;
  }
}

// Preserve transitions between an ordinary cut and a coplanar boundary.
// Check every original sample against the final chord to avoid cumulative drift.
function simplify(path: Profile) {
  if (path.issues.size) return;
  const { points, segments, closed } = path;
  const n = points.length, keep: number[] = [];
  const chord = new Line3(), tmp = new Vector3();
  function error(i: number) {
    const p = points[i % n].position;
    return chord.closestPointToPoint(p, true, tmp).distanceTo(p);
  }
  for (let i = 0; i < n; i++) {
    const prev = (i+n-1)%n, next = (i+1)%n;
    chord.set(points[prev].position, points[next].position);
    if ((!closed && (!i || !next)) || segments[prev].coplanar !== segments[i].coplanar ||
        error(i) > weld) keep.push(i);
  }
  if (keep.length < (closed ? 3 : 2)) return;
  let deviation = 0;
  for (let j = 0; j < keep.length - Number(!closed); j++) {
    const a = keep[j], b = keep[j+1] ?? keep[0]+n;
    if (b === a+1) continue;
    chord.set(points[a].position, points[b%n].position);
    for (let i = a+1; i < b; i++) {
      deviation = Math.max(deviation, error(i));
      if (deviation > weld) return;
    }
  }
  path.breaks = keep.map(i => points[i]);
  path.deviation = deviation;
}

export function buildContours(segments: CutSegment[], section: Pick<SectionPlane, 'anchor' | 'line'>,
  evidence: (mesh: Mesh) => Evidence = () => 'unknown') {
  const start = performance.now();
  const frame = { origin: section.anchor.clone(), direction: section.line!.direction.clone() };
  // Each call is for one model and plane. Node IDs are local to one mesh.
  const groups = new Map<Mesh, CutSegment[]>();
  for (const edge of segments) {
    if (!groups.has(edge.mesh)) groups.set(edge.mesh, []);
    groups.get(edge.mesh)!.push(edge);
  }
  const batches = Array.from(groups, ([mesh, edges]) => ({ mesh, paths: chains(edges, frame) }));
  const joined = performance.now();
  for (const { mesh, paths } of batches) classify(paths, evidence(mesh));
  const classified = performance.now();
  const profiles = batches.flatMap(batch => batch.paths);
  profiles.forEach(simplify);
  const ms = { join: joined-start, classify: classified-joined, simplify: performance.now()-classified };
  return { frame, profiles, ms };
}

export interface VisibleProfile {
  parent: Profile;
  points: Point[];
  segments: VisibleSegment[];
  closed: boolean;
}

export function clipContours(topology: ReturnType<typeof buildContours>, planes: Plane[]) {
  const start = performance.now();
  const profiles: VisibleProfile[] = [];
  const segments: VisibleSegment[] = [];
  for (const parent of topology.profiles) {
    const cuts = visibleSegments(parent.segments, planes);
    if (!cuts.length) continue;
    const bySource = new Map(cuts.map(c => [c.source, c]));
    const pieces: VisibleProfile[] = [];
    let piece: VisibleProfile | undefined;
    const { points } = parent;
    parent.segments.forEach((source, i) => {
      const cut = bySource.get(source);
      if (!cut) { piece = undefined; return; }
      segments.push(cut);
      const forward = points[i].node === source.nodeA;
      const a = cut.a.equals(source.a) ? points[forward ? i : (i+1)%points.length] : point(topology.frame, cut.a, null);
      const b = cut.b.equals(source.b) ? points[forward ? (i+1)%points.length : i] : point(topology.frame, cut.b, null);
      const from = forward ? a : b, to = forward ? b : a;
      if (!piece || piece.points.at(-1) !== from) {
        piece = { parent, segments: [], points: [from], closed: false };
        pieces.push(piece);
      }
      piece.segments.push(cut);
      piece.points.push(to);
    });
    const first = pieces[0], last = pieces.at(-1)!;
    if (parent.closed && last.points.at(-1) === first.points[0]) {
      last.points.pop();
      if (last === first) first.closed = true;
      else {
        first.points = last.points.concat(first.points);
        first.segments = last.segments.concat(first.segments);
        pieces.pop();
      }
    }
    for (const part of pieces) profiles.push(part);
  }
  return { profiles, segments, ms: performance.now()-start };
}

