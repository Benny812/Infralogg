// SPDX-License-Identifier: MPL-2.0
import * as THREE from 'three';
import type { MeshData } from '@ifc-lite/geometry';

/**
 * Convert a single MeshData into a Three.js Mesh.
 */
export function meshDataToThree(mesh: MeshData): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(mesh.normals, 3));
  geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));

  const [r, g, b, a] = mesh.color;
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(r, g, b),
    transparent: a < 1,
    opacity: a,
    // DoubleSide even for opaque: IFC triangle winding isn't reliably outward,
    // and culling one side of two coincident coplanar walls (a facing wall flush
    // on a thicker one) leaves the survivors z-fighting into a comb along the seam.
    side: THREE.DoubleSide,
    depthWrite: a >= 1,
  });

  const threeMesh = new THREE.Mesh(geometry, material);
  // Fold the per-element local frame: `positions` are relative to `origin`,
  // so the world position of vertex i is origin + positions[3i..3i+3]. Most
  // elements carry one (it is what keeps building-scale coordinates inside f32
  // precision); dropping it scatters every element to its local offset.
  if (mesh.origin) threeMesh.position.fromArray(mesh.origin);
  threeMesh.userData.expressId = mesh.expressId;
  threeMesh.userData.geometryItemId = mesh.geometryItemId;
  threeMesh.userData.localToWorld = mesh.localToWorld;
  return threeMesh;
}
