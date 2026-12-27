// SPDX-License-Identifier: MPL-2.0
import * as THREE from 'three';

// Stable array shared by IFC materials, surface highlights and CPU picking.
export const activePlanes: THREE.Plane[] = [];
export const sectionTolerance = 1e-6; // metres in the RTC render frame

export function sectionContains(point: THREE.Vector3) {
  return activePlanes.every(plane => plane.distanceToPoint(point) >= -sectionTolerance);
}

// Trim only working copies for nearest-point snapping. Original features stay intact.
export function clipSegment(a: THREE.Vector3, b: THREE.Vector3, planes = activePlanes) {
  for (const plane of planes) {
    const da = plane.distanceToPoint(a), db = plane.distanceToPoint(b);
    if (da < 0 && db < 0) return false;
    if (da < 0) a.lerp(b, da / (da - db));
    else if (db < 0) b.lerp(a, db / (db - da));
  }
  return true;
}

const up = new THREE.Vector3(0, 1, 0);

// IFC Z is render Y. The IFC render frame already uses metres.
export function verticalDirection(a: THREE.Vector3, b: THREE.Vector3) {
  const direction = b.clone().sub(a).setY(0);
  if (direction.lengthSq() < 1e-8) return null; // 0.1 mm horizontal separation
  const length = direction.length();
  direction.divideScalar(length);
  return { direction, length, rise: b.y - a.y, normal: direction.clone().cross(up).normalize() };
}

export function createSection(id: number, number: number, point: THREE.Vector3, inverted: boolean,
  line: ReturnType<typeof verticalDirection>) {
  const origin = point.clone();
  const originalNormal = line?.normal ?? new THREE.Vector3(0, -1, 0);
  return {
    id, name: (line ? 'Vertikalt snitt ' : 'Horisontellt snitt ') + number, number,
    line, origin, originalNormal, offset: 0,
    anchor: point.clone(), plane: new THREE.Plane(),
    enabled: true, visible: true, inverted, step: 0.1,
    updatePlane() {
      if (line) this.anchor.copy(origin).addScaledVector(originalNormal, this.offset);
      this.plane.setFromNormalAndCoplanarPoint(originalNormal, this.anchor);
      if (this.inverted) this.plane.negate();
    },
  };
}

export type SectionPlane = ReturnType<typeof createSection>;

// Bind once per set of IFC materials. Updating a plane never replaces the shared array.
export function createSectionClipping(meshes: THREE.Mesh[], invalidate: () => void) {
  const materials = new Set<THREE.Material>();
  return (sections: readonly { plane: THREE.Plane; enabled: boolean }[]) => {
    if (!sections.length) {
      for (const material of materials) material.clippingPlanes = null;
      materials.clear();
    } else if (!materials.size) {
      for (const mesh of meshes) {
        if (Array.isArray(mesh.material)) mesh.material.forEach(m => materials.add(m));
        else materials.add(mesh.material);
      }
      for (const material of materials) {
        material.clippingPlanes = activePlanes;
        material.clipIntersection = false;
      }
    }
    activePlanes.length = 0;
    for (const section of sections) {
      if (section.enabled) activePlanes.push(section.plane);
    }
    invalidate();
  };
}
