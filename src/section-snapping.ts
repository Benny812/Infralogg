// SPDX-License-Identifier: MPL-2.0
import { perpendicularParameter } from './perpendicular-snap.js';
import { Line3, Vector2, Vector3, type OrthographicCamera } from 'three';
import { reconstruct, type buildContours, type clipContours, type VisibleProfile } from './section-contours.js';
import type { VisibleSegment } from './section-intersections.js';
import { compareSnaps, snapScreen, snapTolerance, type Candidate } from './snapping.js';

export const sectionLabels = {
  perpendicular: 'Vinkelrät mot snittkontur',
  point: 'Punkt på snittkontur', start: 'Startpunkt på snittprofil', end: 'Slutpunkt på snittprofil',
  mid: 'Mittpunkt på snittkontur', nearest: 'Närmaste punkt på snittkontur',
};
type Kind = keyof typeof sectionLabels;
type Feature = { kind: Kind; point: Vector3; profile: VisibleProfile; segment: VisibleSegment };
export type SectionSnap = Candidate & Feature & { local: Vector2; version: object };

// Each clipped result is a new revision, even when reusing the full topology.
export function sectionSnaps(frame: ReturnType<typeof buildContours>['frame'],
  clipped: ReturnType<typeof clipContours>) {
  let valid = true;
  const features: Feature[] = [];
  const lines: { profile: VisibleProfile; segment: VisibleSegment }[] = [];
  const line = new Line3(), tmp = new Vector3();
  for (const profile of clipped.profiles) {
    const { parent, points, segments, closed } = profile;
    for (const segment of segments) if (!segment.ambiguous) lines.push({ profile, segment });
    // Uncertain chains have no reliable endpoints or simplified spans.
    if (parent.issues.size || segments.some(s => s.ambiguous)) continue;
    const breaks = new Set(parent.breaks);
    const indices: number[] = [];
    const n = points.length;
    points.forEach((p,i) => {
      const endpoint = !closed && (i === 0 || i === n-1);
      if (!endpoint && !breaks.has(p)) return;
      indices.push(i);
      const segment = segments[Math.min(i,segments.length-1)];
      const point = reconstruct(frame,p.local);
      if (endpoint) features.push({ profile, segment, point, kind: i === 0 ? 'start' : 'end' });
      features.push({ profile, segment, point, kind: 'point' });
    });
    for (let j=0; j<indices.length-Number(!closed); j++) {
      const a = indices[j], b = indices[j+1] ?? indices[0]+n;
      const middle = points[a].position.clone().lerp(points[b%n].position,0.5);
      // Retain the actual contributing triangle even on a simplified run.
      let best = Infinity, segment = segments[a];
      const point = new Vector3();
      for (let i=a; i<b; i++) {
        const s = segments[i%n];
        line.set(s.a,s.b).closestPointToPoint(middle,true,tmp);
        const d = tmp.distanceToSquared(middle);
        if (d < best) { best = d; segment = s; point.copy(tmp); }
      }
      features.push({ profile, segment, point, kind: 'mid' });
    }
  }

  function find(camera: OrthographicCamera, width: number, height: number,
    x: number, y: number, modes: ReadonlySet<string>, reference?: Vector3): SectionSnap | null {
    if (!valid || !width || !height || !modes.size) return null;
    const { project } = snapScreen(camera,width,height);
    const cursor = new Vector3(x,y,0);
    function localPoint(point: Vector3) {
      const delta = point.clone().sub(frame.origin);
      return new Vector2(delta.dot(frame.direction),delta.y);
    }
    const p = reference && modes.has('perpendicular') ? localPoint(reference) : null;
    let best: SectionSnap | null = null;
    function offer(feature: Feature) {
      const { point, kind, segment } = feature;
      if (!segment.mesh.visible) return;
      const screen = project(point);
      if (Math.abs(screen.z)>1 || screen.x<0 || screen.y<0 || screen.x>width || screen.y>height) return;
      const distance = Math.hypot(screen.x-x,screen.y-y);
      if (!(distance <= snapTolerance)) return;
      const priority = kind === 'nearest' ? 2 : kind === 'mid' || kind === 'perpendicular' ? 1 : 0;
      const candidate = { ...feature, screen, distance, priority };
      if (best && compareSnaps(candidate,best) >= 0) return;
      const local = localPoint(point);
      best = { ...candidate, local, point: reconstruct(frame,local), version: clipped };
    }
    for (const f of features) if (modes.has(f.kind)) offer(f);
    if (p || modes.has('nearest')) for (const { profile,segment } of lines) {
      const { a,b } = segment;
      line.set(project(a).setZ(0),project(b).setZ(0));
      if (!line.distanceSq()) continue;
      const t = line.closestPointToPointParameter(cursor,true);
      if (p && line.at(t,tmp).distanceToSquared(cursor) <= snapTolerance ** 2) {
        const u = perpendicularParameter(p, localPoint(a), localPoint(b));
        if (u !== null) offer({ profile, segment, kind: 'perpendicular', point: a.clone().lerp(b,u) });
      }
      if (!modes.has('nearest')) continue;
      offer({ profile, segment, kind: 'nearest', point: a.clone().lerp(b,t) });
    }
    return best;
  }
  return {
    find, version: clipped, features,
    isCurrent(hit: SectionSnap) { return valid && hit.version === clipped; },
    invalidate() { valid = false; },
  };
}
