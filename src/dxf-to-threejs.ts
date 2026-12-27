// SPDX-License-Identifier: MPL-2.0
import DxfParser, { type IDxf, type IEntity, type IPoint } from 'dxf-parser';
import * as THREE from 'three';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';
import { transformToLocal, type GeoreferenceInfo } from '@ifc-lite/parser';

type DxfVertex = IPoint & { bulge?: number };
type DxfEntity = IEntity & {
  vertices?: DxfVertex[];
  shape?: boolean;
  elevation?: number;
  is3dPolyline?: boolean;
};

export type DxfImportResult = {
  group: THREE.Group;
  unsupported: Record<string, number>;
  skippedBulgeCount: number;
  unitWarning?: string;
  coordinateWarning?: string;
  renderedCount: number;
};

export type DxfCoordinateMode = 'local' | 'projected';

function pointToRender(point: Partial<IPoint>, offset: ReturnType<typeof totalYupOffset>, scale: number) {
  const x = (point.x ?? 0) * scale;
  const y = (point.y ?? 0) * scale;
  const z = (point.z ?? 0) * scale;
  // IFC file axes are X/Y horizontal and Z vertical. IFClite renders them
  // as X/Z horizontal and Y vertical, then subtracts the RTC/origin offset.
  return new THREE.Vector3(x - offset.x, z - offset.y, -y - offset.z);
}

function unitScale(dxf: IDxf) {
  const raw = dxf.header.$INSUNITS;
  const unit = typeof raw === 'number' ? raw : 0;
  const scaleByUnit: Record<number, number> = {
    1: 0.0254, 2: 0.3048, 3: 1609.344, 4: 0.001, 5: 0.01, 6: 1,
    7: 1000, 8: 2.54e-8, 9: 2.54e-5, 10: 0.9144, 11: 1e-10,
    12: 1e-9, 13: 1e-6, 14: 0.1, 15: 10, 16: 100, 17: 1e9,
    18: 149597870700, 19: 9.460730472e15, 20: 3.085677581e16,
    21: 1200 / 3937, 22: 0.0254, 23: 0.9144, 24: 1609.347218694,
  };
  return unit === 0
    ? { scale: 1, warning: 'DXF-enheten är okänd eller unitless ($INSUNITS=0). Tolkar koordinaterna som meter.' }
    : unit === 6
      ? { scale: 1 }
      : scaleByUnit[unit] === undefined
        ? { scale: 1, warning: `Okänd DXF-enhet ($INSUNITS=${unit}). Tolkar koordinaterna som meter.` }
        : { scale: scaleByUnit[unit], warning: `DXF-enheten avviker från meter ($INSUNITS=${unit}). Koordinaterna har konverterats till meter.` };
}

function legacyPolylineElevations(source: string) {
  const lines = source.split(/\r?\n/);
  const elevations: number[] = [];
  let inEntities = false;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    const value = lines[i + 1].trim();
    if (code === 2 && value === 'ENTITIES') inEntities = true;
    else if (code === 0 && value === 'ENDSEC' && inEntities) break;
    else if (inEntities && code === 0 && value === 'POLYLINE') {
      let elevation = 0;
      for (let j = i + 2; j + 1 < lines.length; j += 2) {
        const childCode = Number(lines[j].trim());
        const childValue = lines[j + 1].trim();
        if (childCode === 0) break;
        if (childCode === 30) elevation = Number(childValue) || 0;
      }
      elevations.push(elevation);
    }
  }
  return elevations;
}

function effectiveColor(entity: DxfEntity, dxf: IDxf) {
  // Explicit ACI entity colors win. 0/256 mean ByBlock/ByLayer; this first
  // stage has no INSERT expansion, so ByBlock correctly falls back to ByLayer.
  const index = entity.colorIndex;
  if (index && index !== 256 && Number.isFinite(entity.color)) {
    return { value: entity.color, useDefault: index === 7 || entity.color === 0xffffff };
  }
  const layer = dxf.tables?.layer?.layers?.[entity.layer || '0'];
  const value = layer?.color;
  return { value: value ?? 0xffffff, useDefault: value === undefined || value === 0xffffff };
}

export async function dxfFileToThree(
  file: File,
  coordinateInfo: CoordinateInfo | null | undefined,
  coordinateMode: DxfCoordinateMode,
  georeference: GeoreferenceInfo | null,
  ifcLengthUnitScale = 1,
  defaultDxfColor = '#555555',
): Promise<DxfImportResult> {
  const text = await file.text();
  const dxf = new DxfParser().parse(text);
  if (!dxf) throw new Error('DXF-filen kunde inte tolkas. Kontrollera att det är en giltig ASCII DXF-fil.');

  const parsedUnit = unitScale(dxf);
  // The local mode treats coordinates as IFC local metres. The supplied local
  // fixture declares inches despite its documented metre-valued 0..10 square.
  const scale = coordinateMode === 'local' ? 1 : parsedUnit.scale;
  const unitWarning = coordinateMode === 'local' && parsedUnit.scale !== 1
    ? 'DXF-headern anger annan enhet än meter. Lokala koordinater tolkas ändå som IFC-modellens meter enligt valt läge.'
    : parsedUnit.warning;
  if (coordinateMode === 'projected' && (!georeference?.hasGeoreference || !georeference.mapConversion || !georeference.projectedCRS || !georeference.transformMatrix)) {
    throw new Error('Projicerat koordinatläge kräver IfcProjectedCRS och en giltig IfcMapConversion i IFC-modellen. Välj lokala koordinater eller läs in en IFC-modell med georeferering.');
  }
  const legacyElevations = legacyPolylineElevations(text);
  let legacyPolylineIndex = 0;
  const offset = totalYupOffset(coordinateInfo);
  const layerSegments = new Map<string, { positions: number[]; colors: number[]; defaultColorVertexIndices: number[] }>();
  const unsupported: Record<string, number> = {};
  let skippedBulgeCount = 0;
  let renderedCount = 0;
  let coordinateWarning: string | undefined;

  const pointToViewer = (point: Partial<IPoint>, elevation: number) => {
    if (coordinateMode === 'local') return pointToRender({ ...point, z: point.z ?? elevation }, offset, scale);
    const mapUnitScale = georeference!.projectedCRS!.mapUnitScale ?? ifcLengthUnitScale;
    if (!Number.isFinite(mapUnitScale) || mapUnitScale <= 0) {
      throw new Error('IFC-modellens projicerade CRS saknar en användbar MapUnit-skala.');
    }
    const projected: [number, number, number] = [
      (point.x ?? 0) * scale / mapUnitScale,
      (point.y ?? 0) * scale / mapUnitScale,
      georeference!.mapConversion!.orthogonalHeight + (point.z ?? elevation) * scale / mapUnitScale,
    ];
    const local = transformToLocal(projected, georeference!);
    if (!local) throw new Error('IfcMapConversion kunde inte inverteras för DXF-koordinaten.');
    return pointToRender({
      x: local[0] * ifcLengthUnitScale,
      y: local[1] * ifcLengthUnitScale,
      z: local[2] * ifcLengthUnitScale,
    }, offset, 1);
  };

  const appendPolyline = (entity: DxfEntity, layer: string, vertices: DxfVertex[], closed: boolean, elevation = 0) => {
    if (vertices.some((vertex) => Math.abs(vertex.bulge ?? 0) > 1e-12)) {
      skippedBulgeCount++;
      return;
    }
    if (vertices.length < 2) return;
    const bucket = layerSegments.get(layer) ?? { positions: [], colors: [], defaultColorVertexIndices: [] };
    layerSegments.set(layer, bucket);
    const points = vertices.map((vertex) => pointToViewer(vertex, elevation));
    const colorInfo = effectiveColor(entity, dxf);
    const color = new THREE.Color(colorInfo.useDefault ? defaultDxfColor : colorInfo.value);
    const edgeCount = points.length - 1 + (closed ? 1 : 0);
    for (let i = 0; i < edgeCount; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      bucket.positions.push(a.x, a.y, a.z, b.x, b.y, b.z);
      bucket.colors.push(color.r, color.g, color.b, color.r, color.g, color.b);
      if (colorInfo.useDefault) {
        const firstColorVertex = bucket.colors.length / 3 - 2;
        bucket.defaultColorVertexIndices.push(firstColorVertex, firstColorVertex + 1);
      }
    }
    renderedCount++;
  };

  for (const rawEntity of dxf.entities) {
    const entity = rawEntity as DxfEntity;
    if (entity.visible === false || entity.inPaperSpace) continue;
    const layerName = entity.layer || '0';
    const layer = dxf.tables?.layer?.layers?.[layerName];
    if (layer && (!layer.visible || layer.frozen)) continue;

    if (entity.type === 'LINE' && entity.vertices && entity.vertices.length >= 2) {
      appendPolyline(entity, layerName, [entity.vertices[0], entity.vertices[1]], false);
    } else if (entity.type === 'LWPOLYLINE' && entity.vertices) {
      appendPolyline(entity, layerName, entity.vertices, Boolean(entity.shape), entity.elevation ?? 0);
    } else if (entity.type === 'POLYLINE' && entity.vertices) {
      const elevation = entity.is3dPolyline ? 0 : (legacyElevations[legacyPolylineIndex] ?? 0);
      legacyPolylineIndex++;
      const vertices = entity.is3dPolyline
        ? entity.vertices
        : entity.vertices.map((vertex) => ({ ...vertex, z: elevation }));
      appendPolyline(entity, layerName, vertices, Boolean(entity.shape));
    } else {
      unsupported[entity.type] = (unsupported[entity.type] ?? 0) + 1;
    }
  }

  const group = new THREE.Group();
  group.name = `DXF background: ${file.name}`;
  group.userData.isDxfBackground = true;
  for (const [layerName, data] of layerSegments) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(data.colors, 3));
    const material = new THREE.LineBasicMaterial({
      vertexColors: true,
      toneMapped: false,
      // Join the transparent pass so renderOrder=2 places DXF after the
      // transparent infinite grid (renderOrder=1). Alpha stays fully opaque;
      // depthTest keeps opaque IFC surfaces in front of the DXF.
      transparent: true,
      depthTest: true,
      depthWrite: false,
    });
    const lines = new THREE.LineSegments(geometry, material);
    lines.name = `DXF layer: ${layerName}`;
    lines.userData.dxfLayer = layerName;
    lines.userData.defaultColorVertexIndices = data.defaultColorVertexIndices;
    lines.renderOrder = 2;
    group.add(lines);
  }
  if (renderedCount === 0) {
    group.clear();
    throw new Error('DXF-filen innehåller ingen renderbar LINE, LWPOLYLINE eller POLYLINE-geometri.');
  }
  if (coordinateMode === 'projected') {
    coordinateWarning = `DXF tolkas i IFC:s projicerade CRS (${georeference!.projectedCRS!.name}); ingen CRS-transformering utförs.`;
  }
  return { group, unsupported, skippedBulgeCount, unitWarning, coordinateWarning, renderedCount };
}

export function updateDxfDefaultColor(group: THREE.Group | null, colorValue: string) {
  if (!group) return;
  const color = new THREE.Color(colorValue);
  group.traverse((object) => {
    if (!(object instanceof THREE.LineSegments)) return;
    const attribute = object.geometry.getAttribute('color');
    const indices = object.userData.defaultColorVertexIndices as number[] | undefined;
    if (!attribute || !indices) return;
    for (const index of indices) attribute.setXYZ(index, color.r, color.g, color.b);
    attribute.needsUpdate = true;
  });
}

export function disposeDxfGroup(group: THREE.Group) {
  group.traverse((object) => {
    if (object instanceof THREE.LineSegments) {
      object.geometry.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material) => material.dispose());
    }
  });
  group.clear();
}
