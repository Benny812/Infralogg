// SPDX-License-Identifier: MPL-2.0
import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { SectionPlane } from './section-planes.js';
import { formatMetres } from './distance.js';

type Camera = THREE.PerspectiveCamera | THREE.OrthographicCamera;

export function setOrthoFrame(camera: THREE.OrthographicCamera, aspect: number, height = camera.top - camera.bottom) {
  camera.top = height / 2;
  camera.bottom = -camera.top;
  camera.right = camera.top * aspect;
  camera.left = -camera.right;
  camera.updateProjectionMatrix();
}

export function createSectionView(canvas: HTMLCanvasElement, controls: OrbitControls, bounds: THREE.Box3,
  current: () => Camera, activate: (camera: Camera) => void, invalidate: () => void) {
  const camera = new THREE.OrthographicCamera();
  const info = document.querySelector<HTMLDetailsElement>('#section-view-info')!;
  function resizeInfo() {
    info.open = canvas.clientHeight >= 250;
  }
  const title = document.getElementById('section-view-title')!;
  const offset = document.getElementById('section-view-offset')!;
  let selected: SectionPlane | undefined;
  let previous: Camera | undefined;
  const previousTarget = new THREE.Vector3();
  let depth = 1;

  function orient(item: SectionPlane) {
    // All points are already in the metre-based RTC frame. The retained half-space
    // has positive signed distance, so look along +normal from the negative side.
    const { plane } = item;
    plane.projectPoint(controls.target, controls.target);
    camera.position.copy(controls.target).addScaledVector(plane.normal, -depth);
    camera.up.set(0, 1, 0);
    camera.near = Math.max(depth * 1e-7, 1e-7);
    camera.far = depth * 2 + Math.abs(item.offset);
    camera.lookAt(controls.target);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    controls.update();
    title.textContent = 'Tvärsnittsvy – ' + item.name;
    offset.textContent = 'Parallellförflyttning: ' + formatMetres(item.offset, true);
    invalidate();
  }

  function frame(item: SectionPlane, preserveScale: boolean) {
    const { line, anchor } = item;
    if (!line) return;
    controls.target.copy(anchor).addScaledVector(line.direction, line.length / 2);
    controls.target.y += line.rise / 2;
    const size = bounds.getSize(new THREE.Vector3());
    // Depth covers the whole model. Screen scale is local to the two picked points.
    depth = Math.max(size.length() * 1.1, 0.001);
    if (!preserveScale) {
      const aspect = Math.max(canvas.clientWidth, 1) / Math.max(canvas.clientHeight, 1);
      const vertical = Math.min(size.y, line.length);
      const height = Math.max(line.length / aspect, line.length * 0.5, vertical, Math.abs(line.rise));
      camera.zoom = 1;
      setOrthoFrame(camera, aspect, height * 1.25);
    }
    selected = item;
    orient(item);
  }

  function enter(item: SectionPlane) {
    if (previous || !item.line || !item.enabled) return;
    // Leave both normal cameras untouched, including their zoom and orientation.
    previous = current();
    previousTarget.copy(controls.target);
    activate(camera);
    frame(item, false);
    info.hidden = false;
    resizeInfo();
  }

  function exit() {
    if (!previous) return;
    controls.target.copy(previousTarget);
    activate(previous);
    previous = undefined;
    selected = undefined;
    info.hidden = true;
    controls.update();
    invalidate();
  }

  function follow(item: SectionPlane | undefined) {
    if (!selected) return;
    if (!item?.line || !item.enabled) return exit();
    if (item !== selected) return frame(item, true);
    // Projection onto the current plane preserves the in-plane pan even after
    // inversion. Rebuild the eye from that focus instead of accumulating deltas.
    orient(item);
  }

  return {
    enter, exit, follow, resizeInfo,
    get active() { return !!selected; },
    reset() { if (selected) frame(selected, false); },
  };
}
