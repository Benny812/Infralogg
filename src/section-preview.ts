// SPDX-License-Identifier: MPL-2.0
import * as THREE from 'three';
import type { PlacementPick } from './snapping.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { activePlanes } from './section-planes.js';
import { referenceFaces, type ReferencePatch } from './section-reference.js';

export function createSectionPreview(canvas: HTMLCanvasElement, scene: THREE.Scene,
  pick: (x: number, y: number, preview: boolean) => PlacementPick | null,
  resetSnap: () => void,
  labelAt: (point: THREE.Vector3) => string,
  onPoint: (point: THREE.Vector3 | null) => void) {
  const css = getComputedStyle(document.documentElement);
  const style = (name: string) => css.getPropertyValue('--section-hover-' + name).trim();
  const marker = document.createElement('span');
  marker.className = 'section-hover-point';
  marker.hidden = true;
  const label = document.createElement('span');
  label.className = 'measurement-label';
  marker.append(label);
  canvas.after(marker);

  function createOverlay() {
    const fill = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
      color: style('color'), opacity: parseFloat(style('opacity')), transparent: true,
      clippingPlanes: activePlanes, side: THREE.DoubleSide, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, toneMapped: false,
    }));
    const outline = new LineSegments2(new LineSegmentsGeometry(), new LineMaterial({
      color: style('outline-color'), linewidth: parseFloat(style('outline-width')),
      clippingPlanes: activePlanes, depthWrite: false, transparent: true, toneMapped: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    }));
    fill.renderOrder = 996;
    outline.renderOrder = 997;
    fill.frustumCulled = outline.frustumCulled = false;
    fill.matrixAutoUpdate = false;
    fill.add(outline);
    scene.add(fill);
    let capacity = 0;
    let positions: THREE.BufferAttribute;
    let edges: THREE.InterleavedBuffer;
    let previous: ReferencePatch | undefined;
    const point = new THREE.Vector3();
    function draw(mesh: THREE.Mesh, source: ReturnType<typeof referenceFaces>, patch: ReferencePatch) {
      fill.visible = true;
      if (previous === patch) return;
      previous = patch;
      fill.matrix.copy(mesh.matrixWorld);
      fill.matrixWorldNeedsUpdate = true;
      if (capacity < patch.faces.length) {
        capacity = THREE.MathUtils.ceilPowerOfTwo(patch.faces.length);
        fill.geometry.dispose();
        outline.geometry.dispose();
        positions = new THREE.BufferAttribute(new Float32Array(capacity * 9), 3);
        fill.geometry = new THREE.BufferGeometry().setAttribute('position', positions);
        outline.geometry = new LineSegmentsGeometry().setPositions(new Float32Array(capacity * 18));
        edges = (outline.geometry.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute).data;
      }
      let offset = 0;
      for (const id of patch.faces) {
        for (let i = 3 * id; i < 3 * id + 3; i++) {
          source.point(i, point).toArray(positions.array, offset);
          offset += 3;
        }
      }
      positions.needsUpdate = true;
      fill.geometry.setDrawRange(0, patch.faces.length * 3);
      patch.boundary.forEach((i, j) => source.point(i, point).toArray(edges.array, j * 3));
      edges.needsUpdate = true;
      outline.geometry.instanceCount = patch.boundary.length / 2;
      outline.visible = patch.boundary.length > 0;
    }
    return {
      draw, hide() { fill.visible = false; },
      dispose() {
        fill.removeFromParent();
        fill.geometry.dispose();
        fill.material.dispose();
        outline.geometry.dispose();
        outline.material.dispose();
      },
    };
  }

  let overlay: ReturnType<typeof createOverlay> | undefined;
  // Keep a small working set when crossing back and forth along a seam.
  const sources = new Map<THREE.Mesh, ReturnType<typeof referenceFaces>>();
  let frame = 0;
  let active = false;
  function hide() {
    cancelAnimationFrame(frame);
    frame = 0;
    marker.hidden = true;
    if (active) resetSnap();
    overlay?.hide();
    onPoint(null);
  }
  function stop() {
    hide();
    active = false;
    overlay?.dispose();
    overlay = undefined;
    sources.clear();
  }
  function refresh(x: number, y: number) {
    const result = pick(x, y, true);
    if (!result) return hide();
    draw(result, x, y);
    return result.point;
  }
  function draw(result: PlacementPick, x: number, y: number) {
    const hit = result.surface;
    onPoint(result.point);
    marker.hidden = result.snapped;
    if (!(hit?.object instanceof THREE.Mesh) || hit.faceIndex == null) {
      overlay?.hide();
      return;
    }
    const mesh = hit.object;
    let source = sources.get(mesh);
    if (!source) {
      if (sources.size >= 4) sources.delete(sources.keys().next().value!);
      source = referenceFaces(mesh.geometry);
      sources.set(mesh, source);
    }
    overlay ??= createOverlay();
    overlay.draw(mesh, source, source.patch(hit.faceIndex));
    if (result.snapped) return;
    const rect = canvas.getBoundingClientRect();
    marker.style.left = x - rect.left + 'px';
    marker.style.top = y - rect.top + 'px';
    marker.classList.toggle('flip', x > rect.right - 165);
    marker.classList.toggle('below', y < rect.top + 36);
    label.textContent = labelAt(result.point);
  }
  canvas.addEventListener('pointermove', event => {
    if (!active || event.pointerType === 'touch' || event.buttons) return;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => refresh(event.clientX, event.clientY));
  });
  for (const type of ['pointerleave', 'pointercancel', 'pointerdown', 'wheel']) {
    canvas.addEventListener(type, hide, { passive: true });
  }
  return { start() { active = true; }, hide, stop, refresh };
}
