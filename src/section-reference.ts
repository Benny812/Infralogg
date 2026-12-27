// SPDX-License-Identifier: MPL-2.0
import * as THREE from 'three';
import { edgeKey } from './surface-representation.js';

// One local mesh at a time. Bound the adjacency work for very dense terrain.
const maxIndexedFaces = 50000;
const maxPatchFaces = 4096;
const planeTolerance = 0.0001; // metres

export interface ReferencePatch {
  faces: number[];
  boundary: number[];
}

export function referenceFaces(geometry: THREE.BufferGeometry) {
  const position = geometry.getAttribute('position');
  const index = geometry.index;
  const count = (index?.count ?? position.count) / 3;
  const vertex = (i: number) => index ? index.getX(i) : i;
  const next = (i: number) => i % 3 === 2 ? i - 2 : i + 1;
  const point = (i: number, out: THREE.Vector3) => out.fromBufferAttribute(position, vertex(i));
  const triangle = new THREE.Triangle();
  const read = (face: number) => {
    point(face * 3, triangle.a);
    point(face * 3 + 1, triangle.b);
    point(face * 3 + 2, triangle.c);
    return triangle;
  };
  const cached = new Map<number, ReferencePatch>();
  const twins = new Int32Array(count <= maxIndexedFaces ? count * 3 : 0).fill(-1);
  if (twins.length) {
    // IFC exports often duplicate vertices along normals. Match exact positions,
    // never join nearby surfaces across gaps or ambiguous non-manifold edges.
    const ids = new Map<string, number>();
    const welded = new Uint32Array(position.count);
    for (let i = 0; i < position.count; i++) {
      const key = position.getX(i) + ',' + position.getY(i) + ',' + position.getZ(i);
      if (!ids.has(key)) ids.set(key, ids.size);
      welded[i] = ids.get(key)!;
    }
    const first = new Map<number, number>();
    for (let i = 0; i < twins.length; i++) {
      const key = edgeKey(welded[vertex(i)], welded[vertex(next(i))], position.count);
      const other = first.get(key);
      if (other === undefined) first.set(key, i);
      else if (other >= 0 && twins[other] === -1) {
        twins[i] = other;
        twins[other] = i;
      } else if (other >= 0) {
        const twin = twins[other];
        twins[twin] = -1;
        twins[other] = -1;
        first.set(key, -1);
      }
    }
  }

  let local: ReferencePatch | undefined;
  function patch(face: number): ReferencePatch {
    if (!twins.length) {
      if (local?.faces[0] !== face) local = { faces: [face], boundary: [] };
      return local;
    }
    const known = cached.get(face);
    if (known) return known;
    const plane = read(face).getPlane(new THREE.Plane());
    const normal = new THREE.Vector3();
    const onPlane = (v: THREE.Vector3) => Math.abs(plane.distanceToPoint(v)) <= planeTolerance;
    const faces = new Set([face]);
    for (const id of faces) {
      for (let i = 3 * id; i < 3 * id + 3; i++) {
        const adjacent = Math.floor(twins[i] / 3);
        if (adjacent < 0 || faces.has(adjacent)) continue;
        const prior = cached.get(adjacent);
        if (prior?.boundary.length) continue;
        read(adjacent);
        if (Math.abs(triangle.getNormal(normal).dot(plane.normal)) < 0.999999) continue;
        if (!onPlane(triangle.a) || !onPlane(triangle.b) || !onPlane(triangle.c)) continue;
        faces.add(adjacent);
        if (faces.size > maxPatchFaces || prior) {
          // Local fallback without artificial outlines through a larger surface.
          for (const f of faces) cached.set(f, { faces: [f], boundary: [] });
          return cached.get(face)!;
        }
      }
    }
    const result: ReferencePatch = { faces: [...faces], boundary: [] };
    for (const id of faces) {
      cached.set(id, result);
      for (let i = 3 * id; i < 3 * id + 3; i++) {
        if (!faces.has(Math.floor(twins[i] / 3))) result.boundary.push(i, next(i));
      }
    }
    return result;
  }
  return { point, patch };
}
