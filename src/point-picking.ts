// SPDX-License-Identifier: MPL-2.0
import * as THREE from 'three';
import { sectionContains } from './section-planes.js';

export interface MeasurementPicker {
  pick(x: number, y: number): THREE.Vector3 | null;
  preview(x: number, y: number, free: boolean): THREE.Vector3 | null;
  reset(): void;
  enabled(): boolean;
}

export function isEffectivelyVisible(object: THREE.Object3D) {
  for (let current: THREE.Object3D | null = object; current; current = current.parent) {
    if (!current.visible) return false;
  }
  return true;
}

export function hasVisibleMaterial(mesh: THREE.Mesh) {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return materials.some((material) => material.visible && material.opacity > 0);
}

// Only IFC surfaces participate in free picking and surface zoom.
export function createSurfacePicker(
  canvas: HTMLCanvasElement,
  getCamera: () => THREE.PerspectiveCamera | THREE.OrthographicCamera,
  meshes: THREE.Mesh[],
  excluded: Set<number>,
) {
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  return (clientX: number, clientY: number, clipToCamera = false,
    indexedHits?: (caster: THREE.Raycaster) => THREE.Intersection[]) => {
    const camera = getCamera();
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    pointer.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      1 - ((clientY - rect.top) / rect.height) * 2,
    );
    camera.updateMatrixWorld(true);
    raycaster.setFromCamera(pointer, camera);
    // Camera clipping distances are measured along the view axis, not the ray.
    raycaster.near = 0;
    raycaster.far = Infinity;
    if (clipToCamera) {
      const cosine = raycaster.ray.direction.dot(camera.getWorldDirection(new THREE.Vector3()));
      raycaster.near = camera.near / cosine;
      raycaster.far = camera.far / cosine;
    }
    const hits = indexedHits ? indexedHits(raycaster) : raycaster.intersectObjects(meshes, false);
    return hits.find(({ object, point }) => sectionContains(point) &&
      object instanceof THREE.Mesh && !excluded.has(object.userData.expressId)
      && isEffectivelyVisible(object) && hasVisibleMaterial(object)) ?? null;
  };
}
