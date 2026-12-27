// SPDX-License-Identifier: MPL-2.0
import { renderFrameWorldOffset, viewerToIfcAxes, type RenderFrameInfo } from '@ifc-lite/geometry/world-frame';
import { transformToLocal, transformToWorld, type GeoreferenceInfo } from '@ifc-lite/parser';
import type { Vector3 } from 'three';
import { formatMetres } from './distance.js';

export function elevationAt(point: Vector3, frame: RenderFrameInfo | null,
  georef: GeoreferenceInfo | null, projectUnit: number) {
  const axes = viewerToIfcAxes(point);
  const offset = renderFrameWorldOffset(frame);
  const local = { height: axes.z + offset.z, projected: false as const };
  const crs = georef?.projectedCRS;
  const conversion = georef?.mapConversion;
  const mapUnit = crs?.mapUnitScale ?? projectUnit;
  // A site latitude/longitude alone is not a projected coordinate operation.
  if (!georef?.hasGeoreference || !conversion || !crs || !georef.transformMatrix
    || georef.source === 'siteLocation' || crs.kind === 'geographic' || crs.mapUnitResolved === false
    || ![projectUnit, mapUnit, conversion.scale ?? 1].every(n => Number.isFinite(n) && n > 0)) return local;

  // The parser's matrix maps project units to map units, including Scale and
  // OrthogonalHeight. Restore project units before applying it exactly once.
  const world = transformToWorld([
    (axes.x + offset.x) / projectUnit,
    (axes.y + offset.y) / projectUnit,
    local.height / projectUnit,
  ], georef);
  if (!world) return local;
  const [easting, northing, height] = world.map(n => n * mapUnit);
  if (![easting, northing, height].every(Number.isFinite)) return local;
  return { projected: true as const, easting, northing, height, datum: crs.verticalDatum };
}

// Invert the same height reference as elevationAt, keeping the anchor's map XY.
export function renderYAtHeight(height: number, anchor: Vector3, frame: RenderFrameInfo | null,
  georef: GeoreferenceInfo | null, projectUnit: number) {
  const ref = elevationAt(anchor, frame, georef, projectUnit);
  let local = height;
  if (ref.projected) {
    if (!georef) return null;
    const unit = georef.projectedCRS?.mapUnitScale ?? projectUnit;
    const xyz = transformToLocal([ref.easting / unit, ref.northing / unit, height / unit], georef);
    if (!xyz) return null;
    local = xyz[2] * projectUnit;
  }
  const y = local - renderFrameWorldOffset(frame).z;
  // The clipping uniform and the helper are ultimately sent to WebGL as float32.
  if (!Number.isFinite(Math.fround(y))) return null;
  const check = elevationAt(anchor.clone().setY(y), frame, georef, projectUnit);
  return check.projected === ref.projected && Math.abs(check.height - height) < 1e-6 ? y : null;
}

export function elevationResult(result: ReturnType<typeof elevationAt>) {
  const value = formatMetres(result.height, true);
  const height = value === formatMetres(0) ? '+' + value : value;
  const rows: [string, string][] = [[result.projected ? 'Plushöjd' : 'Lokal höjd', height]];
  if (result.projected) {
    rows.push(['Easting', formatMetres(result.easting)], ['Northing', formatMetres(result.northing)]);
    if (result.datum) rows.push(['Höjdsystem', result.datum]);
  }
  return { text: result.projected ? height : 'Lokal höjd ' + height, rows };
}
