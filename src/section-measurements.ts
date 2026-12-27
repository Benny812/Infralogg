// SPDX-License-Identifier: MPL-2.0
import type { Vector3 } from 'three';
import { formatMetres } from './distance.js';
import { sectionContains, sectionTolerance, type SectionPlane } from './section-planes.js';
import type { SectionSnap, sectionSnaps } from './section-snapping.js';

export interface SectionViewState {
  modelId: number;
  section?: SectionPlane;
  hidden: ReadonlySet<number>;
}

// No retained mesh, profile, mutable plane or snap cache in the measurement.
export interface SectionPoint {
  point: Vector3;
  modelId: number;
  sectionId: number;
  name: string;
  offset: number;
  expressId: number;
}

export function sameSection(a?: SectionPoint, b?: SectionPoint) {
  if (!a || !b) return a === b;
  return a.modelId === b.modelId && a.sectionId === b.sectionId &&
    Math.abs(a.offset-b.offset) <= sectionTolerance;
}

export function visiblePoint(p: SectionPoint, view: SectionViewState) {
  const s = view.section;
  return view.modelId === p.modelId && !view.hidden.has(p.expressId) && (!s ||
    (s.enabled && s.id === p.sectionId && Math.abs(s.offset-p.offset) <= sectionTolerance &&
      Math.abs(s.plane.distanceToPoint(p.point)) <= sectionTolerance && sectionContains(p.point)));
}

export function sectionPoint(hit: SectionSnap, snaps: ReturnType<typeof sectionSnaps>, view: SectionViewState) {
  const s = view.section;
  if (!s?.line || !snaps.isCurrent(hit) || !hit.segment.mesh.visible) return null;
  const { modelId, sectionId, expressId } = hit.segment;
  const result = { point: hit.point.clone(), modelId, sectionId, expressId, name: s.name, offset: s.offset };
  return visiblePoint(result,view) ? result : null;
}

export function sectionRows(p: SectionPoint): [string,string][] {
  return [['Mätunderlag','Snittkontur'], ['Sektionsplan',p.name], ['Parallellförflyttning',formatMetres(p.offset,true)]];
}
