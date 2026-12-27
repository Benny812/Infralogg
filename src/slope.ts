// SPDX-License-Identifier: MPL-2.0
import { MathUtils } from 'three';
import type { distancesInMetres } from './distance.js';

export function slopeFromDistances({ horizontal, height }: ReturnType<typeof distancesInMetres>) {
  const ratio = horizontal === 0 ? null : height / horizontal;
  return {
    percent: ratio === null ? null : ratio * 100,
    perMille: ratio === null ? null : ratio * 1000,
    degrees: horizontal === 0 && height === 0 ? null : MathUtils.radToDeg(Math.atan2(height, horizontal)),
  };
}

const signed = new Intl.NumberFormat('sv-SE', {
  minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero', useGrouping: false,
});

export function formatSlope(value: number | null, unit: '%' | '‰' | '°') {
  if (value === null) return 'Ej definierad';
  return signed.format(value) + (unit === '°' ? '' : ' ') + unit;
}
