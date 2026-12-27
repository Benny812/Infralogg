// SPDX-License-Identifier: MPL-2.0
import * as THREE from 'three';
import { activePlanes } from './section-planes.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { SurfaceComponent } from './surface-topology.js';

export function surfaceOverlay(surface: SurfaceComponent, outerIndex: number | null) {
  const css = getComputedStyle(document.documentElement);
  const value = (name: string) => css.getPropertyValue(name).trim();
  const opacity = parseFloat(value('--surface-fill-opacity'));
  const linewidth = parseFloat(value('--surface-boundary-width'));
  const { points, triangles, loops } = surface;
  const group = new THREE.Group();
  const vertices = new Map<number, number>();
  const positions: number[] = [];
  function vertex(id: number) {
    if (!vertices.has(id)) {
      vertices.set(id, vertices.size);
      positions.push(points[id].x, points[id].y, points[id].z);
    }
    return vertices.get(id)!;
  }
  const faces = new THREE.BufferGeometry();
  faces.setIndex(triangles.flatMap(triangle => triangle.map(vertex)));
  const attribute = new THREE.Float32BufferAttribute(positions, 3);
  faces.setAttribute('position', attribute);
  const fill = new THREE.MeshBasicMaterial({
    clippingPlanes: activePlanes,
    color: value('--surface-fill-color'), side: THREE.DoubleSide, transparent: true,
    opacity: Math.max(0.45, opacity), depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, toneMapped: false,
  });
  const mesh = new THREE.Mesh(faces, fill);
  mesh.renderOrder = 998;
  group.add(mesh);
  const contours = loops.map((loop, index) => {
    // Keep unclassified boundaries neutral rather than guessing which is outer.
    const color = outerIndex === null ? value('--measurement-color')
      : value(index === outerIndex ? '--surface-outer-boundary-color' : '--surface-inner-boundary-color');
    const geometry = new LineGeometry();
    geometry.setPositions([...loop, loop[0]].flatMap(id => points[id].toArray()));
    const material = new LineMaterial({
      clippingPlanes: activePlanes,
      color, linewidth, worldUnits: false, transparent: true, toneMapped: false,
      depthTest: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    });
    const line = new Line2(geometry, material);
    line.renderOrder = 999;
    group.add(line);
    return line;
  });
  return {
    group,
    confirm() { fill.opacity = opacity; },
    dispose() {
      group.removeFromParent();
      faces.dispose();
      fill.dispose();
      for (const line of contours) {
        line.geometry.dispose();
        line.material.dispose();
      }
    },
  };
}
