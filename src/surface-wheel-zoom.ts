// SPDX-License-Identifier: MPL-2.0
import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export type SurfaceZoomStepResult = {
  consumed: boolean;
  moved: boolean;
  distanceBefore: number;
  distanceAfter: number;
  clearance: number;
  reason: 'moved' | 'at-clearance' | 'invalid-ray' | 'invalid-step';
};

/**
 * Move the camera toward a raycast surface point without crossing it.
 * The scale uses OrbitControls' wheel dolly factor, while the orbit target is
 * reseated on the view axis at the surface's remaining depth.
 */
export function applySurfaceWheelZoomStep(
  camera: THREE.PerspectiveCamera,
  controls: OrbitControls,
  surfacePoint: THREE.Vector3,
  rayDirection: THREE.Vector3,
  zoomScale: number,
  clearance: number,
): SurfaceZoomStepResult {
  const surfaceVector = surfacePoint.clone().sub(camera.position);
  const direction = rayDirection.clone().normalize();
  const viewDirection = camera.getWorldDirection(new THREE.Vector3()).normalize();
  const distanceBefore = surfaceVector.dot(direction);
  const surfaceDepth = surfaceVector.dot(viewDirection);
  const forwardProjection = direction.dot(viewDirection);
  // OrbitControls rebuilds camera.position from its spherical state in update();
  // reserve a tiny scale-relative buffer for that floating-point round trip.
  const safeClearance = clearance + Math.max(clearance * 1e-4, camera.near * 2);
  const clearanceTolerance = Math.max(safeClearance * 1e-4, camera.near * 2);

  const invalid = (reason: SurfaceZoomStepResult['reason']): SurfaceZoomStepResult => ({
    consumed: false,
    moved: false,
    distanceBefore,
    distanceAfter: distanceBefore,
    clearance,
    reason,
  });

  if (
    !Number.isFinite(distanceBefore)
    || !Number.isFinite(surfaceDepth)
    || !Number.isFinite(forwardProjection)
    || !Number.isFinite(zoomScale)
    || !Number.isFinite(clearance)
    || distanceBefore <= 0
    || surfaceDepth <= 0
    || forwardProjection <= 1e-6
    || zoomScale <= 0
    || zoomScale >= 1
    || clearance <= 0
  ) {
    return invalid('invalid-step');
  }

  // Clearance is measured along the camera view axis. Convert it to cursor-ray
  // distance so even an off-centre ray retains at least that much view depth.
  const minimumRayDistance = safeClearance / forwardProjection;
  if (
    distanceBefore <= minimumRayDistance + clearanceTolerance / forwardProjection
    || surfaceDepth <= safeClearance + clearanceTolerance
  ) {
    return {
      consumed: true,
      moved: false,
      distanceBefore,
      distanceAfter: distanceBefore,
      clearance,
      reason: 'at-clearance',
    };
  }

  const distanceAfter = Math.max(minimumRayDistance, distanceBefore * zoomScale);
  const movement = distanceBefore - distanceAfter;
  if (!Number.isFinite(movement) || movement <= 0) return invalid('invalid-ray');

  camera.position.addScaledVector(direction, movement);
  const remainingSurfaceDepth = Math.max(safeClearance, surfaceDepth - movement * forwardProjection);
  controls.target.copy(camera.position).addScaledVector(viewDirection, remainingSurfaceDepth);
  controls.update();

  return {
    consumed: true,
    moved: true,
    distanceBefore,
    distanceAfter,
    clearance,
    reason: 'moved',
  };
}
