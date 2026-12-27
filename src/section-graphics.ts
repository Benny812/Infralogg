// SPDX-License-Identifier: MPL-2.0
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { verticalDirection, type SectionPlane } from './section-planes.js';

// Local X follows A → B, local Z follows the original (non-inverted) normal.
function directionGraphic(scene: THREE.Scene) {
  const css = getComputedStyle(document.documentElement);
  const positions = new Float32Array(5 * 6);
  const geometry = new LineSegmentsGeometry().setPositions(positions);
  const material = new LineMaterial({
    linewidth: parseFloat(css.getPropertyValue('--section-line-width')),
    depthTest: false, depthWrite: false, transparent: true, toneMapped: false,
  });
  const lines = new LineSegments2(geometry, material);
  lines.renderOrder = 1002;
  lines.frustumCulled = false;
  lines.visible = false;
  scene.add(lines);
  return {
    lines,
    draw(start: THREE.Vector3, direction: THREE.Vector3, normal: THREE.Vector3,
      length: number, arrow: number, color: string, rise = 0, mid = length / 2) {
      lines.position.copy(start);
      lines.rotation.y = Math.atan2(-direction.z, direction.x);
      lines.visible = true;
      material.color.set(color);
      const tip = direction.x * normal.z - direction.z * normal.x > 0 ? arrow : -arrow;
      positions.set([
        0, 0, 0, length, 0, 0,
        mid, 0, 0, mid, 0, tip,
        mid, 0, tip, mid - arrow * 0.22, 0, tip * 0.65,
        mid, 0, tip, mid + arrow * 0.22, 0, tip * 0.65,
        length, 0, 0, length, rise, 0,
      ]);
      geometry.instanceCount = rise ? 5 : 4;
      (geometry.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute).data.needsUpdate = true;
    },
    dispose() {
      lines.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}

export function createSectionGuide(scene: THREE.Scene, first: THREE.Vector3) {
  const css = getComputedStyle(document.documentElement);
  const color = css.getPropertyValue('--section-hover-outline-color').trim();
  const marker = new THREE.Points(new THREE.BufferGeometry().setFromPoints([first]),
    new THREE.PointsMaterial({ color, size: parseFloat(css.getPropertyValue('--section-point-size')),
      sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true }));
  marker.renderOrder = 1003;
  scene.add(marker);
  const guide = directionGraphic(scene);
  return {
    first,
    preview(second: THREE.Vector3 | null) {
      const line = second && verticalDirection(first, second);
      if (!line || !second) {
        guide.lines.visible = false;
        return;
      }
      guide.draw(first, line.direction, line.normal, line.length, line.length * 0.22, color, second.y - first.y);
    },
    dispose() {
      guide.dispose();
      marker.removeFromParent();
      marker.material.dispose();
      marker.geometry.dispose();
    },
  };
}

// Intersect the horizontal line with the model footprint instead of using
// the model diagonal for every cross-cut through a long road.
function lineExtent(bounds: THREE.Box3, anchor: THREE.Vector3, line: NonNullable<SectionPlane['line']>) {
  let min = -Infinity, max = Infinity;
  for (const axis of ['x', 'z'] as const) {
    const d = line.direction[axis];
    if (Math.abs(d) < 1e-12) continue;
    const a = (bounds.min[axis] - anchor[axis]) / d;
    const b = (bounds.max[axis] - anchor[axis]) / d;
    min = Math.max(min, Math.min(a, b));
    max = Math.min(max, Math.max(a, b));
  }
  return max > min ? { min, max } : { min: 0, max: line.length };
}

export function createSectionGraphics(scene: THREE.Scene, bounds: THREE.Box3, section: SectionPlane) {
  const css = getComputedStyle(document.documentElement);
  const color = css.getPropertyValue('--measurement-color').trim();
  const highlight = css.getPropertyValue('--section-selected-color').trim();
  const size = bounds.getSize(new THREE.Vector3());
  const margin = Math.max(size.x, size.z, size.y) * 0.02;
  const { line, anchor } = section;
  const guide = line ? directionGraphic(scene) : null;
  const geometry = line ? new THREE.PlaneGeometry() :
    new THREE.PlaneGeometry(size.x + 2 * margin, size.z + 2 * margin).rotateX(-Math.PI / 2);
  const surface = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
    color, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide,
  }));
  const outline = new THREE.LineSegments(new THREE.EdgesGeometry(geometry),
    new THREE.LineBasicMaterial({ color, depthWrite: false }));
  surface.add(outline);
  // Project the IFC footprint centre onto the plane through the selected anchor.
  bounds.getCenter(surface.position);
  scene.add(surface);
  return {
    update(selected: boolean, viewed = false) {
      const tint = selected ? highlight : color;
      if (line && guide) {
        const { min, max } = lineExtent(bounds, anchor, line);
        const length = max - min;
        const padding = Math.max(0.01, Math.min(length, size.y || line.length) * 0.03);
        const start = anchor.clone().addScaledVector(line.direction, min - padding);
        const width = length + 2 * padding;
        surface.position.copy(start).addScaledVector(line.direction, width / 2);
        surface.position.y = (bounds.min.y + bounds.max.y) / 2;
        surface.rotation.y = Math.atan2(-line.direction.z, line.direction.x);
        surface.scale.set(width, size.y + 2 * padding, 1);
        const mid = THREE.MathUtils.clamp(line.length / 2 - min + padding, 0, width);
        const arrow = Math.min(width * 0.16, line.length * 0.22);
        guide.draw(start, line.direction, section.plane.normal, width, arrow, tint, 0, mid);
        guide.lines.visible = section.visible && !viewed;
      } else surface.position.y = anchor.y;
      surface.visible = section.visible && !viewed;
      outline.material.color.set(tint);
      surface.material.opacity = selected ? 0.12 : 0.05;
    },
    dispose() {
      guide?.dispose();
      surface.removeFromParent();
      geometry.dispose();
      surface.material.dispose();
      outline.geometry.dispose();
      outline.material.dispose();
    },
  };
}
