// SPDX-License-Identifier: MPL-2.0
import type { Vector3 } from 'three';

export type Reference = { point: Vector3; horizontal: boolean };

// Render metres. Local section coordinates use x,y and an implicit zero z.
type Coordinates = { x: number; y: number; z?: number };
export function perpendicularParameter(p: Coordinates, a: Coordinates, b: Coordinates, horizontal = false) {
  const dx = b.x-a.x, dy = horizontal ? 0 : b.y-a.y, dz = (b.z ?? 0)-(a.z ?? 0);
  const x = p.x-a.x, y = horizontal ? 0 : p.y-a.y, z = (p.z ?? 0)-(a.z ?? 0);
  const lengthSq = dx*dx + dy*dy + dz*dz;
  if (!(lengthSq > 1e-18) || !Number.isFinite(lengthSq)) return null;
  const t = (x*dx + y*dy + z*dz) / lengthSq;
  if (!Number.isFinite(t) || t < -1e-12 || t > 1+1e-12) return null;
  // Only absorb roundoff at a genuine endpoint.
  const u = t < 0 ? 0 : t > 1 ? 1 : t;
  return Math.hypot(x-u*dx, y-u*dy, z-u*dz) > 1e-9 ? u : null;
}
