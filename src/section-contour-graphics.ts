// SPDX-License-Identifier: MPL-2.0
import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { CutSegment } from './section-intersections.js';

export function contourGraphics() {
  const group = new THREE.Group();
  // In the normal-aligned view the entire retained model is behind the cut.
  // Draw the CPU-clipped lines as an overlay without shifting their positions.
  const material = new LineMaterial({ worldUnits: false, transparent: true,
    depthTest: false, depthWrite: false, toneMapped: false });
  let line: LineSegments2 | undefined;
  function clear() {
    line?.geometry.dispose();
    group.clear();
    line = undefined;
  }
  function update(segments: CutSegment[]) {
    clear();
    if (!segments.length) return;
    const css = getComputedStyle(document.documentElement);
    material.color.set(css.getPropertyValue('--section-contour-color').trim());
    material.linewidth = parseFloat(css.getPropertyValue('--section-contour-width'));
    // Keep GPU vertices near zero even for cuts far from the RTC origin.
    group.position.copy(segments[0].a);
    const positions = new Float32Array(segments.length * 6);
    const point = new THREE.Vector3();
    segments.forEach(({ a, b }, i) => {
      point.subVectors(a, group.position).toArray(positions, i * 6);
      point.subVectors(b, group.position).toArray(positions, i * 6 + 3);
    });
    const geometry = new LineSegmentsGeometry().setPositions(positions);
    line = new LineSegments2(geometry, material);
    line.renderOrder = 1001;
    group.add(line);
  }
  return { group, update, dispose() { clear(); group.removeFromParent(); material.dispose(); } };
}
