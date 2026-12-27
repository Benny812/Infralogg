// SPDX-License-Identifier: MPL-2.0
import * as THREE from 'three';
import { isEffectivelyVisible, hasVisibleMaterial } from './point-picking.js';

interface Entry {
  box: THREE.Box3;
  order: number;
  mesh: THREE.Mesh;
  start: number;
  count: number;
}

// Static IFC placements. For large meshes, split the index into contiguous
// triangle ranges so Three's original faceIndex and tie order are preserved.
export function sectionIndex(meshes: THREE.Mesh[]) {
  const entries: Entry[] = [];
  const chunk = 3 * 1024;
  const point = new THREE.Vector3();
  for (const mesh of meshes) {
    const geometry = mesh.geometry;
    const position = geometry.getAttribute('position');
    const index = geometry.index;
    const length = index?.count ?? position.count;
    const split = length > chunk && !Array.isArray(mesh.material) && geometry.drawRange.count === Infinity;
    if (!split) {
      entries.push({ mesh, box: new THREE.Box3().setFromObject(mesh), order: entries.length, start: 0, count: 0 });
      continue;
    }
    for (let start = 0; start < length; start += chunk) {
      const end = Math.min(start + chunk, length);
      const box = new THREE.Box3();
      for (let i = start; i < end; i++) {
        box.expandByPoint(point.fromBufferAttribute(position, index ? index.getX(i) : i));
      }
      entries.push({ mesh, box: box.applyMatrix4(mesh.matrixWorld), order: entries.length, start, count: end - start });
    }
  }

  const candidates: Entry[] = [];
  // Keep the original boxes for picking. Expand only plane queries by a
  // conservative bound on local float rounding after the world transform.
  let padding = 0;
  for (const mesh of meshes) {
    const g = mesh.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    const { min, max } = g.boundingBox!;
    // Sum of max component magnitudes bounds the projected local error
    // for every unit normal, including nonuniform scales and shear.
    const local = Math.max(Math.abs(min.x), Math.abs(max.x)) + Math.max(Math.abs(min.y), Math.abs(max.y))
      + Math.max(Math.abs(min.z), Math.abs(max.z));
    padding = Math.max(padding, local * mesh.matrixWorld.getMaxScaleOnAxis() * 2 ** -24,
      point.setFromMatrixPosition(mesh.matrixWorld).length() * Number.EPSILON * 64);
  }
  const expanded = new THREE.Box3();
  type Query = THREE.Ray | THREE.Plane;
  function intersects(query: Query, box: THREE.Box3) {
    return query instanceof THREE.Ray ? query.intersectsBox(box)
      : expanded.copy(box).expandByScalar(1e-6 + padding).intersectsPlane(query);
  }
  function build(items: Entry[]): (ray: Query) => void {
    const box = new THREE.Box3();
    for (const item of items) box.union(item.box);
    if (items.length <= 12) return ray => {
      if (!intersects(ray, box)) return;
      for (const item of items) if (intersects(ray, item.box)) candidates.push(item);
    };
    const size = box.getSize(point);
    const axis = size.x > size.z ? (size.x > size.y ? 'x' : 'y') : (size.z > size.y ? 'z' : 'y');
    items.sort((a, b) => a.box.min[axis] + a.box.max[axis] - b.box.min[axis] - b.box.max[axis]);
    const mid = items.length >> 1;
    const left = build(items.slice(0, mid)), right = build(items.slice(mid));
    return ray => {
      if (!intersects(ray, box)) return;
      left(ray);
      right(ray);
    };
  }
  const query = build(entries);
  // Only this non-rendered view changes its drawRange. No IFC buffers are copied or edited.
  const range = new THREE.BufferGeometry();
  const proxy = new THREE.Mesh(range, meshes[0]?.material);
  function planeRanges(plane: THREE.Plane) {
    candidates.length = 0;
    query(plane);
    return candidates.slice();
  }
  function raycast(caster: THREE.Raycaster) {
    candidates.length = 0;
    query(caster.ray);
    candidates.sort((a, b) => a.order - b.order);
    const hits: THREE.Intersection[] = [];
    for (const { mesh, start, count } of candidates) {
      if (!isEffectivelyVisible(mesh) || !hasVisibleMaterial(mesh)) continue;
      if (!count) {
        mesh.raycast(caster, hits);
        continue;
      }
      const geometry = mesh.geometry;
      range.setAttribute('position', geometry.getAttribute('position'));
      range.setIndex(geometry.index);
      range.setDrawRange(start, count);
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      range.boundingSphere = geometry.boundingSphere;
      proxy.matrixWorld.copy(mesh.matrixWorld);
      proxy.material = mesh.material;
      const before = hits.length;
      proxy.raycast(caster, hits);
      for (let i = before; i < hits.length; i++) hits[i].object = mesh;
    }
    return hits.sort((a, b) => a.distance - b.distance);
  }
  return { raycast, planeRanges };
}
