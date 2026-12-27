// SPDX-License-Identifier: MPL-2.0
import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import type { RenderFrameInfo } from '@ifc-lite/geometry/world-frame';
import { BufferAttribute, BufferGeometry, Mesh, Vector3 } from 'three';
import { createTinReader } from './tin-representation.js';
import { createTinMatcher } from './tin-triangle-matching.js';

const type = 'IFCTRIANGULATEDIRREGULARNETWORK';
interface Entry {
  geometry: BufferGeometry;
  rows?: Uint32Array;
  corners?: Uint32Array;
}
const models = new WeakMap<IfcDataStore, WeakMap<Mesh, Entry>>();

export function verifiedTin(mesh: Mesh, store: IfcDataStore) {
  const entry = models.get(store)?.get(mesh);
  return entry?.geometry === mesh.geometry ? entry : undefined;
}

// Lazy topology in final face order. Matched faces retain IFC point identity
// across split normals. For unchanged TIN weld only identical render positions.
export function tinSurface(mesh: Mesh, store: IfcDataStore) {
  const data = verifiedTin(mesh, store);
  if (!data) return;
  const { index, attributes: { position } } = mesh.geometry;
  const points: Vector3[] = [], triangles: number[][] = [];
  const ids = new Map<number | string, number>();
  for (let i = 0; i < (index?.count ?? position.count); i++) {
    const p = new Vector3().fromBufferAttribute(position, index?.getX(i) ?? i);
    const key = data.corners?.[i] ?? p.toArray().join(',');
    if (!ids.has(key)) ids.set(key, points.push(p.applyMatrix4(mesh.matrixWorld)) - 1);
    if (!(i % 3)) triangles.push([]);
    triangles[triangles.length - 1].push(ids.get(key)!);
  }
  return { points, triangles };
}

function compact(g: BufferGeometry, keep: Uint8Array) {
  const { index, attributes, drawRange } = g;
  const n = attributes.position.count, size = keep.length * 3;
  if (drawRange.start !== 0 || !(drawRange.count >= size) || Object.keys(g.morphAttributes).length)
    throw Error('Unsupported draw range or morph attributes');
  const offsets = new Uint32Array(keep.length + 1);
  const remap = new Int32Array(n).fill(-1), vertices: number[] = [], indices: number[] = [];
  for (let f = 0; f < keep.length; f++) {
    if (keep[f]) for (let k = 3*f; k < 3*f+3; k++) {
      const v = index?.getX(k) ?? k;
      if (remap[v] < 0) remap[v] = vertices.push(v) - 1;
      indices.push(remap[v]);
    }
    offsets[f+1] = indices.length;
  }
  const result = new BufferGeometry();
  let end = 0;
  for (const { start, count, materialIndex } of g.groups) {
    if (!Number.isInteger(count) || start !== end || count < 0 || start + count > size || count % 3)
      throw Error('Unsupported material group');
    end = start + count;
    const a = offsets[start/3], b = offsets[end/3];
    if (b > a) result.addGroup(a, b-a, materialIndex);
  }
  if (g.groups.length && end !== size) throw Error('Incomplete material groups');
  if (vertices.length === n && indices.length === size) return g;
  for (const [name, attr] of Object.entries(attributes)) {
    if (!(attr instanceof BufferAttribute) || attr.count !== n || 'isInstancedBufferAttribute' in attr ||
        'isFloat16BufferAttribute' in attr)
      throw Error('Unsupported vertex attribute');
    const width = attr.itemSize;
    const array = attr.array.slice(0, vertices.length * width);
    vertices.forEach((v,i) => {
      for (let j = 0; j < width; j++) array[i*width+j] = attr.array[v*width+j];
    });
    const copy = new BufferAttribute(array, width, attr.normalized).setUsage(attr.usage);
    copy.name = attr.name;
    copy.gpuType = attr.gpuType;
    result.setAttribute(name, copy);
  }
  result.setIndex(indices);
  if (drawRange.count !== Infinity) result.setDrawRange(0, indices.length);
  result.computeBoundingBox();
  result.computeBoundingSphere();
  return result;
}

/** Takes ownership of the complete, unpublished model batch. */
export function filterTinGeometry(store: IfcDataStore, input: Mesh[], frame: RenderFrameInfo | null) {
  const stats = { excluded: 0, already: 0, unsafe: 0, matches: 0, matchMs: 0, filterMs: 0, compactMs: 0 };
  function hasTin() {
    if (store.entityIndex.byType.has(type)) return true;
    for (const ref of store.deferredEntityIndex?.values() ?? []) if (ref.type === type) return true;
    return false;
  }
  if (!hasTin()) return { meshes: input, stats };
  const lookup = (id: number) => store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id);
  const extractor = new EntityExtractor(store.source);
  function attr(id: unknown, i: number) {
    const ref = typeof id === 'number' && lookup(id);
    return ref && extractor.extractAttribute(ref, i);
  }
  // Inspect product links even when the tessellator supplied no item ID.
  const products = new Map<number, Set<number>>();
  function items(product: number) {
    const known = products.get(product);
    if (known) return known;
    const found = new Set<number>();
    products.set(product, found);
    function visit(reps: unknown) {
      if (!Array.isArray(reps)) return;
      for (const rep of reps) {
        const list = attr(rep, 3);
        if (!Array.isArray(list)) continue;
        for (const id of list) {
          if (typeof id !== 'number' || found.has(id)) continue;
          found.add(id);
          if (lookup(id)?.type === 'IFCMAPPEDITEM') visit([attr(attr(id,0),1)]);
        }
      }
    }
    try { visit(attr(attr(product,6),2)); } catch { /* retain known evidence */ }
    return found;
  }
  const entries = new WeakMap<Mesh, Entry>();
  models.set(store, entries);
  const reader = createTinReader(store), matcher = createTinMatcher(store, reader);
  const meshes: Mesh[] = [];
  const geometries = new Set(input.map(m => m.geometry));
  const materials = new Set(input.flatMap(m => m.material));
  const counts = new Map<string, number>();
  const uncertain = new Set<number>();
  const key = (m: Mesh) => m.userData.expressId + '/' + m.userData.geometryItemId;
  for (const mesh of input) {
    const { expressId, geometryItemId } = mesh.userData;
    if (lookup(geometryItemId)?.type === type) counts.set(key(mesh), (counts.get(key(mesh)) ?? 0)+1);
    else {
      const ids = items(expressId);
      if (!ids.has(geometryItemId) || lookup(geometryItemId)?.type === 'IFCMAPPEDITEM') {
        if ([...ids].some(id => lookup(id)?.type === type)) uncertain.add(expressId);
      }
    }
  }
  function accept(mesh: Mesh) {
    const { expressId, geometryItemId } = mesh.userData;
    const ids = items(expressId);
    if (lookup(geometryItemId)?.type !== type)
      return !uncertain.has(expressId) || (ids.has(geometryItemId) && lookup(geometryItemId)?.type !== 'IFCMAPPEDITEM');
    if (!ids.has(geometryItemId) || uncertain.has(expressId)) return false;
    const result = reader.read({ expressId, geometryItemId, occurrenceId: mesh.uuid });
    if (result.identification !== 'tin' || result.source.status !== 'valid') return false;
    const { counts: c, rows } = result.source;
    const negative = c.hole + c.void;
    mesh.updateMatrixWorld();
    if (!negative) {
      // There is no verified cross-fragment topology for surface measurement.
      if (counts.get(key(mesh)) !== 1) return true;
      entries.set(mesh, { geometry: mesh.geometry });
      return true;
    }
    if (counts.get(key(mesh)) !== 1) return false;
    const start = performance.now();
    const match = matcher.match(mesh, frame);
    stats.matches++;
    stats.matchMs += performance.now() - start;
    const already = match.status === 'partial' && match.faces.length > 0 && !match.missingRows.length &&
      match.missingNegativeRows.length === negative && match.faces.length === c.terrain &&
      match.faces.every(f => f.status === 'matched' && f.flag >= 0);
    if (!already && match.status !== 'complete') return false;
    const filterStart = performance.now();
    const keep = new Uint8Array(match.faces.length);
    const sourceRows = new Uint32Array(c.terrain), corners = new Uint32Array(c.terrain*3);
    let next = 0;
    for (const f of match.faces) {
      if (f.status !== 'matched' || f.flag < 0) continue;
      keep[f.face] = 1;
      sourceRows[next] = f.row;
      const resolved = rows[f.row].resolved!;
      for (let i=0; i<3; i++) corners[next*3+i] = resolved[f.order[i]];
      next++;
    }
    stats.filterMs += performance.now() - filterStart;
    if (next !== c.terrain) return false;
    if (next) {
      const t = performance.now();
      const materials = mesh.material;
      if (Array.isArray(materials) && (!mesh.geometry.groups.length ||
          mesh.geometry.groups.some(group => !materials[group.materialIndex ?? 0]))) return false;
      const geometry = compact(mesh.geometry, keep);
      stats.compactMs += performance.now() - t;
      mesh.geometry = geometry;
      entries.set(mesh, { geometry, rows: sourceRows, corners });
    }
    if (already) stats.already++;
    else stats.excluded += negative;
    return next ? true : null;
  }
  for (const mesh of input) {
    try {
      const ok = accept(mesh);
      if (ok) meshes.push(mesh);
      else if (ok === false) stats.unsafe++;
    } catch { stats.unsafe++; }
  }
  matcher.clear();
  for (const mesh of meshes) {
    geometries.delete(mesh.geometry);
    for (const mat of [mesh.material].flat()) materials.delete(mat);
  }
  for (const g of geometries) g.dispose();
  for (const mat of materials) mat.dispose();
  return { meshes, stats };
}
