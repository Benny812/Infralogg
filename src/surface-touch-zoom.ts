// SPDX-License-Identifier: MPL-2.0
import { PerspectiveCamera, Vector3 } from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { applySurfaceWheelZoomStep } from './surface-wheel-zoom.js';

type Contact = { clientX: number; clientY: number };

export function createSurfaceTouchZoom(
  canvas: HTMLCanvasElement,
  camera: PerspectiveCamera,
  controls: OrbitControls,
  pick: (x: number, y: number) => Vector3 | null,
  clearance: () => number,
) {
  const contacts = new Map<number, Contact>();
  const forward = new Vector3();
  const ray = new Vector3();
  let previous = 0;
  let ownsZoom = false;

  function distance(a: Contact, b: Contact) {
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  }

  // OrbitControls has already panned the camera for the latest pointer moves.
  // Consume the span even on a miss or at clearance so reversal is immediate.
  function update() {
    if (!ownsZoom || contacts.size !== 2 || controls.object !== camera || !controls.enabled) return;
    const [a, b] = contacts.values();
    const span = distance(a, b);
    const last = previous;
    previous = span;
    if (span === last || span < 1 || last < 1) return;
    const scale = (last / span) ** controls.zoomSpeed;
    if (!Number.isFinite(scale) || scale <= 0 || scale === 1) return;

    const x = (a.clientX + b.clientX) / 2;
    const y = (a.clientY + b.clientY) / 2;
    const gap = clearance();
    camera.getWorldDirection(forward);
    if (scale < 1) {
      const point = pick(x, y);
      if (point) {
        ray.subVectors(point, camera.position);
        // Avoid a second dolly from OrbitControls clamping a remote target.
        if (ray.dot(forward) * scale <= controls.maxDistance) {
          const result = applySurfaceWheelZoomStep(camera, controls, point, ray, scale, gap);
          // A first hit can already be at clearance while the old pivot is
          // far away. Keep a subsequent miss from using that large radius.
          if (result.reason === 'at-clearance' || controls.getDistance() < gap) {
            controls.target.copy(camera.position).addScaledVector(forward, Math.max(gap, ray.dot(forward)));
            controls.update();
          }
        }
        return;
      }
    }

    // No surface is inferred here. Use the orbit radius as navigation depth
    // along the same midpoint ray in both directions. Bound span spikes.
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    ray.set(2 * (x - rect.left) / rect.width - 1, 1 - 2 * (y - rect.top) / rect.height, 0)
      .unproject(camera).sub(camera.position).normalize();
    const radius = Math.max(gap, controls.getDistance());
    // Leave room for the surface step's numerical clearance margin. If we
    // are already closer, never back the camera away on an inward gesture.
    const next = scale < 1
      ? Math.min(radius, Math.max(2 * gap, radius * Math.max(scale, 0.5)))
      : Math.min(controls.maxDistance, radius * Math.min(scale, 2));
    camera.position.addScaledVector(ray, (radius - next) / ray.dot(forward));
    controls.target.copy(camera.position).addScaledVector(forward, next);
    controls.update();
  }

  function release() {
    if (ownsZoom) controls.enableZoom = true;
    ownsZoom = false;
    previous = 0;
  }

  canvas.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'touch' || !controls.enabled) return;
    contacts.set(event.pointerId, event);
    if (controls.object === camera && contacts.size === 2 && controls.enableZoom) {
      const [a, b] = contacts.values();
      previous = distance(a, b);
      ownsZoom = true;
      controls.enableZoom = false;
    }
  }, true);

  const doc = canvas.ownerDocument;
  doc.addEventListener('pointermove', event => {
    if (contacts.has(event.pointerId)) contacts.set(event.pointerId, event);
  }, true);

  function finish(event: PointerEvent) {
    if (!contacts.has(event.pointerId)) return;
    if (event.type === 'pointerup') update(); // flush a short gesture between frames
    contacts.delete(event.pointerId);
    if (contacts.size < 2) release();
    else if (contacts.size === 2) {
      const [a, b] = contacts.values();
      previous = distance(a, b);
    }
  }
  doc.addEventListener('pointerup', finish, true);
  canvas.addEventListener('pointercancel', finish, true);

  // OrbitControls also needs to drop its tracked pointers when a view is
  // replaced or capture is lost without a corresponding up/cancel.
  function reset() {
    for (const pointerId of [...contacts.keys()]) {
      canvas.dispatchEvent(new PointerEvent('pointercancel', { pointerType: 'touch', pointerId }));
    }
    release();
  }
  canvas.addEventListener('lostpointercapture', event => {
    if (contacts.has(event.pointerId)) reset();
  });
  return { update, reset };
}
