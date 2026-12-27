// SPDX-License-Identifier: MPL-2.0
import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import { ifcToViewerAxes, totalYupOffset, type RenderFrameInfo } from '@ifc-lite/geometry/world-frame';
import { Matrix4, Mesh, Vector3 } from 'three';

export interface SurfaceSource {
  points: Vector3[];
  faces: number[][][];
}

// Only direct Body or Surface items. A nested operand of a solid or a mapped definition
// without an unambiguous occurrence transform must not become selectable.
export function readSurface(mesh: Mesh, store: IfcDataStore, frame: RenderFrameInfo | null): SurfaceSource | null {
  const { expressId, geometryItemId, localToWorld } = mesh.userData;
  if (!geometryItemId || localToWorld?.length !== 16) return null;
  const extractor = new EntityExtractor(store.source);
  function entity(id: number) {
    const ref = store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id);
    return ref && extractor.extractEntity(ref);
  }
  const item = entity(geometryItemId);
  if (!item || !['IFCPOLYGONALFACESET', 'IFCTRIANGULATEDFACESET'].includes(item.type)) return null;
  const product = entity(expressId);
  if (!product) return null;
  // IfcProduct.Representation is the seventh inherited STEP attribute.
  const shapeId = product.attributes[6];
  if (typeof shapeId !== 'number') return null;
  const shapes = entity(shapeId)?.attributes[2];
  if (!Array.isArray(shapes)) return null;
  let matches = 0;
  for (const id of shapes) {
    const shape = entity(Number(id));
    if (shape?.type !== 'IFCSHAPEREPRESENTATION') continue;
    if (shape.attributes[1] !== 'Body' && shape.attributes[1] !== 'Surface') continue;
    const items = shape.attributes[3];
    if (Array.isArray(items)) matches += items.filter(i => i === geometryItemId).length;
  }
  if (matches !== 1) return null;
  const polygon = item.type === 'IFCPOLYGONALFACESET';
  const [closed, faces, pn] = item.attributes.slice(polygon ? 1 : 2);
  if (closed != null && closed !== false && closed !== '.F.') return null;
  if (!Array.isArray(faces) || !faces.length || (pn != null && !Array.isArray(pn))) return null;
  const list = entity(Number(item.attributes[0]));
  const coords = list?.attributes[0];
  if (list?.type !== 'IFCCARTESIANPOINTLIST3D' || !Array.isArray(coords)) return null;
  const matrix = new Matrix4().fromArray(localToWorld).transpose();
  const scale = store.lengthUnitScale ?? 1;
  const offset = totalYupOffset(frame);
  if (!Number.isFinite(scale) || scale <= 0 || !matrix.determinant()) return null;
  const points: Vector3[] = [];
  for (const row of coords) {
    if (!Array.isArray(row) || row.length !== 3 || !row.every(Number.isFinite)) return null;
    const [x, y, z] = row as number[];
    const v = ifcToViewerAxes({ x, y, z });
    const point = new Vector3(v.x, v.y, v.z).multiplyScalar(scale).applyMatrix4(matrix).sub(offset);
    if (!Number.isFinite(point.lengthSq())) return null;
    points.push(point);
  }
  const loops: number[][][] = [];
  for (const face of faces) {
    const f = polygon ? entity(Number(face)) : null;
    if (polygon && f?.type !== 'IFCINDEXEDPOLYGONALFACE' && f?.type !== 'IFCINDEXEDPOLYGONALFACEWITHVOIDS') return null;
    const holes = f?.attributes[1] ?? [];
    if (!Array.isArray(holes)) return null;
    const rings: number[][] = [];
    for (const raw of [polygon ? f?.attributes[0] : face, ...holes]) {
      if (!Array.isArray(raw) || raw.length < 3 || (!polygon && raw.length !== 3)) return null;
      const ring: number[] = [];
      for (const value of raw) {
        const i = Number(value);
        const index = (Array.isArray(pn) ? Number(pn[i - 1]) : i) - 1;
        if (!Number.isInteger(i) || i < 1 || !points[index]) return null;
        ring.push(index);
      }
      if (new Set(ring).size !== ring.length) return null;
      rings.push(ring);
    }
    loops.push(rings);
  }
  return { points, faces: loops };
}

// Match in the render frame, allowing for float32 rounding but never choosing
// arbitrarily between two distinct source indices inside the tolerance.
export function matchTriangles(source: SurfaceSource, meshes: Mesh[]) {
  const { points, faces } = source;
  const owners = new Map<number, number[]>();
  const counts = new Int32Array(faces.length);
  for (const [face, rings] of faces.entries()) {
    counts[face] = 2 * rings.length - 4;
    for (const ring of rings) {
      counts[face] += ring.length;
      for (const v of ring) {
        if (!owners.has(v)) owners.set(v, []);
        owners.get(v)!.push(face);
      }
    }
  }
  // Triangular faces are matched directly. Only polygon triangulations need
  // temporary edge sets, released as soon as the last triangle is checked.
  const boundaries = new Map<number, Set<number>>();
  let tolerance = 1e-6;
  for (const i of owners.keys()) tolerance = Math.max(tolerance, points[i].length() * 2e-7);
  const cells = new Map<string, number[]>();
  const cell = (n: number) => Math.floor(n / (2 * tolerance));
  for (const i of owners.keys()) {
    const p = points[i];
    const key = [cell(p.x),cell(p.y),cell(p.z)].join(',');
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key)!.push(i);
  }
  function lookup(p: Vector3) {
    if (!Number.isFinite(p.lengthSq()) || p.length() > tolerance * 1e7) return -1;
    let found = -1;
    for (let x = cell(p.x-tolerance); x <= cell(p.x+tolerance); x++)
      for (let y = cell(p.y-tolerance); y <= cell(p.y+tolerance); y++)
        for (let z = cell(p.z-tolerance); z <= cell(p.z+tolerance); z++)
          for (const i of cells.get([x,y,z].join(',')) ?? []) {
            if (p.distanceTo(points[i]) > tolerance) continue;
            if (found !== -1) return -1;
            found = i;
          }
    return found;
  }
  const triangles: number[][] = [];
  const starts = new Map<Mesh, number>();
  for (const mesh of meshes) {
    starts.set(mesh, triangles.length);
    const { index, attributes } = mesh.geometry;
    if (!index || index.count % 3) return null;
    const ids = new Int32Array(attributes.position.count).fill(-1);
    for (let j = 0; j < index.count; j += 3) {
      const tri: number[] = [];
      for (let k = j; k < j + 3; k++) {
        const i = index.getX(k);
        if (ids[i] < 0) ids[i] = lookup(new Vector3().fromBufferAttribute(attributes.position, i).applyMatrix4(mesh.matrixWorld));
        if (ids[i] < 0) return null;
        tri.push(ids[i]);
      }
      const [a, b, c] = tri;
      if (a === b || b === c || a === c) return null;
      const common = owners.get(a)!.filter(f => owners.get(b)!.includes(f) && owners.get(c)!.includes(f));
      if (common.length !== 1 || --counts[common[0]] < 0) return null;
      const face = common[0];
      const rings = faces[face];
      if (rings.length > 1 || rings[0].length > 3) {
        let edges = boundaries.get(face);
        if (!edges) {
          edges = new Set<number>();
          for (const ring of rings) {
            for (let i = 0; i < ring.length; i++) {
              edges.add(edgeKey(ring[i], ring[(i+1) % ring.length], points.length));
            }
          }
          boundaries.set(face, edges);
        }
        for (let i = 0; i < 3; i++) {
          const key = edgeKey(tri[i], tri[(i+1)%3], points.length);
          if (!edges.delete(key)) edges.add(key);
        }
        if (!counts[face]) {
          if (edges.size) return null;
          boundaries.delete(face);
        }
      }
      triangles.push(tri);
    }
  }
  if (counts.some(n => n !== 0)) return null;
  return { triangles, starts };
}

export function edgeKey(a: number, b: number, size: number) {
  return Math.min(a,b) * size + Math.max(a,b);
}
