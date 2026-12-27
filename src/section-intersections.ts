// SPDX-License-Identifier: MPL-2.0
import { Mesh, Plane, Vector3 } from 'three';
import type { sectionIndex } from './section-index.js';
import { clipSegment, type SectionPlane } from './section-planes.js';

export interface CutSegment {
  modelId: number;
  sectionId: number;
  mesh: Mesh;
  expressId: number;
  geometryItemId?: number;
  triangle: number;
  nodeA: number;
  nodeB: number;
  coplanar: boolean;
  ambiguous?: boolean;
  otherTriangles?: number[];
  a: Vector3;
  b: Vector3;
}

// Metres in the RTC frame. Only merge numerical duplicates, never bridge gaps.
export const weld = 1e-9;
const minLength = 1e-8;

export function intersectSection(index: ReturnType<typeof sectionIndex>, section: Pick<SectionPlane, 'id' | 'plane'>,
  modelId: number, excluded: (mesh: Mesh) => boolean) {
  const started = performance.now();
  const segments: CutSegment[] = [];
  const ranges = new Map<Mesh, ReturnType<typeof index.planeRanges>>();
  for (const entry of index.planeRanges(section.plane)) {
    if (!ranges.has(entry.mesh)) ranges.set(entry.mesh, []);
    ranges.get(entry.mesh)!.push(entry);
  }
  let triangles = 0, skipped = 0, coplanar = 0;
  const { plane } = section;
  const v = [new Vector3(), new Vector3(), new Vector3()];
  const d = [0, 0, 0];
  const ab = new Vector3(), ac = new Vector3(), cross = new Vector3();
  const hits = [new Vector3(), new Vector3()];

  for (const [mesh, entries] of ranges) {
    if (excluded(mesh)) { skipped++; continue; }
    const { geometry, matrixWorld, userData } = mesh;
    const pos = geometry.getAttribute('position'), ids = geometry.index;
    const { expressId, geometryItemId } = userData;
    // Dot each world matrix column with the unit normal. Translation (including
    // mesh origin) is double precision, not part of local Float32 uncertainty.
    const e = matrixWorld.elements, n = plane.normal;
    const weight = (i: number) => Math.abs(n.x * e[i] + n.y * e[i+1] + n.z * e[i+2]);
    const wx = weight(0), wy = weight(4), wz = weight(8);
    const rounding = pos.array instanceof Float32Array ? 2 ** -24 : Number.EPSILON;
    const edges = new Map<string, { segment: CutSegment; faces: number; cuts: number }>();
    const faces = new Set<string>();
    const suspect = new Set<number>();
    const vertices = [0, 0, 0];
    // Hash only for lookup. Resolve cell boundaries by distance, keeping the
    // original double precision endpoints in every segment.
    const nodes = new Map<string, { point: Vector3; id: number }[]>();
    let serial = 0;
    function node(p: Vector3) {
      // Vertical plane: use its dominant horizontal coordinate and height.
      const u = Math.floor((Math.abs(n.x) > Math.abs(n.z) ? p.z : p.x) / weld);
      const h = Math.floor(p.y / weld);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        const bucket = nodes.get((u + i) + ':' + (h + j));
        if (bucket) for (const item of bucket) if (item.point.distanceToSquared(p) <= weld ** 2) return item.id;
      }
      const key = u + ':' + h;
      if (!nodes.has(key)) nodes.set(key, []);
      nodes.get(key)!.push({ point: p.clone(), id: ++serial });
      return serial;
    }
    function edge(a: Vector3, b: Vector3, triangle: number, face: boolean, alongEdge = false) {
      const p = plane.projectPoint(a, new Vector3()), q = plane.projectPoint(b, new Vector3());
      if (p.distanceToSquared(q) <= minLength ** 2) return;
      const i = node(p), j = node(q);
      const key = i < j ? i + ':' + j : j + ':' + i;
      const existing = edges.get(key);
      if (existing) {
        (existing.segment.otherTriangles ??= []).push(triangle);
        if (face) {
          existing.segment.coplanar = true;
          existing.faces++;
        } else existing.cuts++;
        // Two triangles can legitimately meet along the plane itself.
        if (existing.faces + existing.cuts > 2 || (!face && !alongEdge)) {
          suspect.add(i);
          suspect.add(j);
        }
        return;
      }
      const segment = { modelId, sectionId: section.id, mesh, expressId, geometryItemId, triangle,
        nodeA: i, nodeB: j, coplanar: face, a: p, b: q };
      edges.set(key, { segment, faces: Number(face), cuts: Number(!face) });
    }
    for (const { start, count } of entries) {
      const end = count ? start + count : ids?.count ?? pos.count;
      for (let i = start; i + 2 < end; i += 3) {
        triangles++;
        for (let j = 0; j < 3; j++) {
          vertices[j] = ids ? ids.getX(i+j) : i+j;
          const p = v[j].fromBufferAttribute(pos, vertices[j]);
          const noise = rounding * (wx * Math.abs(p.x) + wy * Math.abs(p.y) + wz * Math.abs(p.z));
          p.applyMatrix4(matrixWorld);
          const signed = plane.distanceToPoint(p);
          d[j] = Math.abs(signed) <= Math.max(1e-8, noise) ? 0 : signed;
        }
        if (Math.min(d[0], d[1], d[2]) > 0 || Math.max(d[0], d[1], d[2]) < 0) continue;
        ab.subVectors(v[1], v[0]);
        ac.subVectors(v[2], v[0]);
        // Relative area threshold, independent of absolute triangle size.
        if (cross.crossVectors(ab, ac).length() <= 32 * Number.EPSILON * ab.length() * ac.length()) continue;
        if (!d[0] && !d[1] && !d[2]) {
          coplanar++;
          const corners = v.map(p => node(plane.projectPoint(p, new Vector3()))).sort((a,b) => a-b);
          const key = corners.join(':');
          if (faces.has(key)) {
            corners.forEach(id => suspect.add(id));
            continue;
          }
          faces.add(key);
          for (let j = 0; j < 3; j++) edge(v[j], v[(j+1)%3], i/3, true);
          continue;
        }
        let size = 0;
        for (let j = 0; j < 3; j++) {
          const k = (j+1)%3;
          if (d[j] === 0) hits[size++].copy(v[j]);
          else if (d[j] * d[k] < 0) {
            // Evaluate a shared indexed edge in the same direction on both faces.
            const u = vertices[j] < vertices[k] ? j : k, w = u === j ? k : j;
            hits[size++].lerpVectors(v[u], v[w], d[u] / (d[u] - d[w]));
          }
        }
        if (size === 2) edge(hits[0], hits[1], i/3, false, d.filter(x => x === 0).length === 2);
      }
    }
    // Internal triangulation diagonals have two incident coplanar faces.
    for (const { segment, faces, cuts } of edges.values()) {
      if (suspect.has(segment.nodeA) || suspect.has(segment.nodeB)) segment.ambiguous = true;
      if (faces === 1 || (!faces && cuts)) segments.push(segment);
    }
  }
  return { segments, skipped, coplanar, meshes: ranges.size, triangles, ms: performance.now() - started };
}

export type VisibleSegment = CutSegment & { source: CutSegment };

export function visibleSegments(full: CutSegment[], others: Plane[]) {
  const visible: VisibleSegment[] = [];
  for (const segment of full) {
    if (!segment.mesh.visible) continue;
    const a = segment.a.clone(), b = segment.b.clone();
    if (clipSegment(a, b, others) && a.distanceToSquared(b) > minLength ** 2) visible.push({ ...segment, source: segment, a, b });
  }
  return visible;
}
