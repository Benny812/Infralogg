// SPDX-License-Identifier: MPL-2.0
import { Vector3 } from 'three';

// IFClite already converts project units to metres. Subtract in the render
// frame so the common RTC and origin shifts cancel before restoring IFC axes.
export function ifcDisplacement(start: Vector3, end: Vector3) {
  return new Vector3(end.x - start.x, start.z - end.z, end.y - start.y);
}

export function distancesInMetres(delta: Vector3) {
  return { horizontal: Math.hypot(delta.x, delta.y), spatial: delta.length(), height: delta.z };
}

const metres = new Intl.NumberFormat('sv-SE', {
  minimumFractionDigits: 3, maximumFractionDigits: 3, useGrouping: false,
});

export function formatMetres(value: number, signed = false) {
  const magnitude = metres.format(Math.abs(value));
  const sign = magnitude === metres.format(0) ? '' : value < 0 ? '−' : signed ? '+' : '';
  return sign + magnitude + ' m';
}
