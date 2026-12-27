// SPDX-License-Identifier: MPL-2.0
import { ShapeUtils, Triangle, Vector2, Vector3 } from 'three';
import { distancesInMetres, formatMetres, ifcDisplacement } from './distance.js';
import type { SurfaceComponent } from './surface-topology.js';

export function side(a: Vector2, b: Vector2, p: Vector2) {
  return (b.x-a.x)*(p.y-a.y) - (b.y-a.y)*(p.x-a.x);
}

// Sweep boundary segments along X. Crossing, touching or collapsed rings
// cannot certify a one-to-one projection.
function simpleRings(rings: Vector2[][]) {
  const edges = rings.flatMap(ring => ring.map((a, i) => {
    const b = ring[(i+1) % ring.length];
    return { a, b, lo: Math.min(a.x,b.x), hi: Math.max(a.x,b.x) };
  })).sort((a,b) => a.lo - b.lo);
  for (let i = 0; i < edges.length; i++) {
    const { a, b, hi } = edges[i];
    if (a.equals(b)) return false;
    for (let j = i+1; j < edges.length && edges[j].lo <= hi; j++) {
      const { a: c, b: d } = edges[j];
      if (b === c || a === d) {
        const [u,v,w] = b === c ? [a,b,d] : [c,a,b];
        if (side(u,v,w) === 0 && u.clone().sub(v).dot(w.clone().sub(v)) > 0) return false;
        continue;
      }
      if (Math.max(a.y,b.y) < Math.min(c.y,d.y) || Math.max(c.y,d.y) < Math.min(a.y,b.y)) continue;
      if (side(a,b,c)*side(a,b,d) <= 0 && side(c,d,a)*side(c,d,b) <= 0) return false;
    }
  }
  return true;
}

export function contains(ring: Vector2[], p: Vector2) {
  let inside = false;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i+1)%ring.length];
    if ((a.y > p.y) !== (b.y > p.y) && (side(a,b,p) > 0) === (b.y > a.y)) inside = !inside;
  }
  return inside;
}

function perimeter(loops: number[][], points: Vector3[]) {
  let horizontal = 0, spatial = 0;
  for (const loop of loops) {
    loop.forEach((v, i) => {
      const edge = distancesInMetres(ifcDisplacement(points[v], points[loop[(i+1)%loop.length]]));
      horizontal += edge.horizontal;
      spatial += edge.spatial;
    });
  }
  return { horizontal, spatial };
}

export function surfaceMetrics({ points, triangles, loops }: SurfaceComponent) {
  let area = 0, projectedSum = 0, sign = 0, consistent = true;
  const triangle = new Triangle();
  const normal = new Vector3();
  for (const [a,b,c] of triangles) {
    triangle.set(points[a], points[b], points[c]);
    const size = triangle.getArea();
    area += size;
    const y = triangle.getNormal(normal).y;
    if (Math.abs(y) < 1e-10 || (sign && Math.sign(y) !== sign)) consistent = false;
    sign = Math.sign(y);
    projectedSum += size * Math.abs(y);
  }
  const origin = points[loops[0][0]];
  const rings = loops.map(loop => loop.map(v => {
    const delta = ifcDisplacement(origin, points[v]);
    return new Vector2(delta.x, delta.y);
  }));
  const areas = rings.map(ShapeUtils.area);
  const outer = areas.reduce((best,a,i) => Math.abs(a) > Math.abs(areas[best]) ? i : best, 0);
  const holes = rings.filter((_,i) => i !== outer);
  const nested = simpleRings(rings) && holes.every(hole =>
    contains(rings[outer], hole[0]) && holes.every(other => other === hole || !contains(other, hole[0])));
  const classified = nested || loops.length === 1;
  // With consistent triangle winding and a simple, correctly nested boundary,
  // the signed coverage is one inside the outer ring and zero in each hole.
  const footprint = Math.abs(areas[outer]) - holes.reduce((sum,h) => sum + Math.abs(ShapeUtils.area(h)), 0);
  const safe = consistent && nested && footprint > 0
    && areas.every((a,i) => Math.sign(a) === (i === outer ? sign : -sign))
    && Math.abs(footprint - projectedSum) <= projectedSum * 1e-9;
  return {
    area, projected: safe ? footprint : null,
    outerIndex: classified ? outer : null,
    outer: classified ? perimeter([loops[outer]], points) : null,
    inner: classified ? perimeter(loops.filter((_,i) => i !== outer), points) : null,
    holes: loops.length - 1, count: triangles.length,
  };
}

const decimals = new Intl.NumberFormat('sv-SE', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
export const formatArea = (area: number) => decimals.format(area) + ' m²';

export function surfaceSections(m: ReturnType<typeof surfaceMetrics>) {
  const unknown = 'Ej beräkningsbart';
  function lengths(axis: 'horizontal' | 'spatial') {
    const valid = axis === 'spatial' || m.projected !== null;
    const outer = valid ? m.outer?.[axis] : undefined;
    const inner = !m.holes ? 0 : valid ? m.inner?.[axis] : undefined;
    return [
      ['Ytterkontur', outer === undefined ? unknown : formatMetres(outer),
        axis === 'horizontal' ? 'Längden runt ytans ytterkant' : 'Verklig längd längs ytans ytterkant', 'outer'],
      ['Inre konturer', inner === undefined ? unknown : formatMetres(inner),
        axis === 'horizontal' ? 'Sammanlagd längd runt alla hål i ytan' : 'Sammanlagd verklig längd runt alla hål i ytan', 'inner'],
      ['Total omkrets', outer === undefined || inner === undefined ? unknown : formatMetres(outer + inner),
        'Ytterkontur + samtliga inre konturer'],
    ] as const;
  }
  return [
    ['Area', [
      ['Horisontell area', m.projected === null ? unknown : formatArea(m.projected), 'Ytans area sedd rakt ovanifrån'],
      ['Verklig 3D-area', formatArea(m.area), 'Med hänsyn till lutningar och höjdskillnader'],
    ]],
    ['Horisontell omkrets', lengths('horizontal'), 'Konturernas längd utan hänsyn till höjdskillnader.'],
    ['Verklig 3D-omkrets', lengths('spatial'), 'Konturernas längd med hänsyn till höjdskillnader.'],
    ['Geometrisk information', [
      ['Antal hål', String(m.holes), 'Antal omslutna områden som inte ingår i ytan'],
      ['Antal trianglar', String(m.count), 'Antal trianglar som bygger upp den uppmätta ytan'],
    ]],
  ] as const;
}
