// SPDX-License-Identifier: MPL-2.0
import { Box3, Triangle, Vector3 } from 'three';
import { edgeKey } from './surface-representation.js';

export interface SurfaceComponent {
  points: Vector3[];
  triangles: number[][];
  loops: number[][];
}

// Each half-edge is addressed by 3 * triangle + local edge number.
export function surfaceComponents(points: Vector3[], triangles: number[][]) {
  const length = triangles.length * 3;
  const twin = new Int32Array(length).fill(-1);
  const first = new Map<number, number>();
  const invalid = new Uint8Array(triangles.length);
  const at = (e: number) => triangles[Math.floor(e / 3)][e % 3];
  const next = (e: number) => e % 3 === 2 ? e - 2 : e + 1;
  const incident = new Uint32Array(points.length);
  const triangle = new Triangle();
  for (let i = 0; i < triangles.length; i++) {
    const [a,b,c] = triangles[i];
    if (!triangle.set(points[a], points[b], points[c]).getArea()) invalid[i] = 1;
    for (let e = 3*i; e < 3*i+3; e++) {
      incident[at(e)]++;
      const key = edgeKey(at(e), at(next(e)), points.length);
      const other = first.get(key);
      if (other === undefined) first.set(key, e);
      else if (twin[other] !== -1) {
        invalid[i] = invalid[Math.floor(other / 3)] = 1;
      } else {
        twin[other] = e;
        twin[e] = other;
      }
    }
  }
  const byFace = new Map<number, SurfaceComponent>();
  const winding = new Int8Array(triangles.length);
  const fan = new Uint8Array(length);
  for (let seed = 0; seed < triangles.length; seed++) {
    if (winding[seed]) continue;
    const queue = [seed];
    winding[seed] = 1;
    const outgoing = new Map<number, number>();
    const vertices = new Set<number>();
    const oriented: number[][] = [];
    let valid = true;
    for (let j = 0; j < queue.length; j++) {
      const i = queue[j];
      if (invalid[i]) valid = false;
      const [a,b,c] = triangles[i];
      oriented.push(winding[i] > 0 ? triangles[i] : [a,c,b]);
      for (let e = 3*i; e < 3*i+3; e++) {
        const u = at(e), v = at(next(e));
        vertices.add(u);
        const other = twin[e];
        if (other < 0) {
          const from = winding[i] > 0 ? u : v;
          if (outgoing.has(from)) valid = false;
          outgoing.set(from, from === u ? v : u);
        } else {
          const k = Math.floor(other / 3);
          const direction = at(other) === u ? -winding[i] : winding[i];
          if (!winding[k]) {
            winding[k] = direction;
            queue.push(k);
          } else if (winding[k] !== direction) valid = false;
        }
      }
    }
    if (!valid || !outgoing.size) continue;

    // At a manifold vertex all incident triangles form a single fan.
    for (const i of queue) {
      for (let e = 3*i; e < 3*i+3; e++) {
        if (fan[e]) continue;
        const stack = [e];
        let count = 0;
        while (stack.length) {
          const h = stack.pop()!;
          if (fan[h]) continue;
          fan[h] = 1;
          count++;
          for (const t of [twin[h], twin[next(next(h))]]) {
            if (t >= 0) stack.push(at(t) === at(h) ? t : next(t));
          }
        }
        if (count !== incident[at(e)]) valid = false;
      }
    }
    const loops: number[][] = [];
    const boundaryCount = outgoing.size;
    while (valid && outgoing.size) {
      const start = outgoing.keys().next().value!;
      let u = start;
      const loop: number[] = [];
      do {
        const v = outgoing.get(u);
        if (v === undefined) { valid = false; break; }
        loop.push(u);
        outgoing.delete(u);
        u = v;
      } while (u !== start);
      if (loop.length < 3) valid = false;
      loops.push(loop);
    }
    // A connected sheet with b boundary loops must have Euler characteristic 2-b.
    if (!valid || vertices.size - (queue.length + boundaryCount) / 2 !== 2 - loops.length) continue;
    const component = { points, triangles: oriented, loops };
    for (const index of queue) byFace.set(index, component);
  }
  return byFace;
}

// For folded sheets, test the actual triangles, not just their XY footprints.
// Adjacent triangles may meet on their common edge or at a shared vertex.
export function selfIntersects({ triangles, points }: SurfaceComponent) {
  const faces = triangles.map(ids => {
    const p = ids.map(id => points[id]);
    return { ids, p, box: new Box3().setFromPoints(p) };
  }).sort((a,b) => a.box.min.x - b.box.min.x);

  function conflict(a: typeof faces[number], b: typeof faces[number]) {
    const shared = a.ids.filter(id => b.ids.includes(id));
    const origin = points[shared[0] ?? a.ids[0]];
    const edges = (p: Vector3[]) => p.map((v,i) => v.clone().sub(p[(i+1)%3]));
    const ea = edges(a.p), eb = edges(b.p);
    const na = ea[0].clone().cross(ea[1]).normalize();
    const nb = eb[0].clone().cross(eb[1]).normalize();
    if (shared.length >= 2) {
      // Consistently wound neighbours overlap only if they fold flat back onto each other.
      return na.dot(nb) < 0 && na.cross(nb).lengthSq() < 1e-24;
    }
    // Separating axes for two triangles, including the coplanar case.
    const axes = [na, nb, ...ea.map(e => e.clone().cross(na)), ...eb.map(e => e.clone().cross(nb))];
    for (const u of ea) for (const v of eb) axes.push(u.clone().cross(v));
    const relative = (p: Vector3[]) => p.filter(v => v !== origin).map(v => v.clone().sub(origin));
    const pa = relative(a.p), pb = relative(b.p);
    for (const axis of axes) {
      if (!axis.lengthSq()) continue;
      axis.normalize();
      const x = pa.map(p => p.dot(axis)), y = pb.map(p => p.dot(axis));
      if (!shared.length) {
        x.push(0);
        if (Math.max(...x) < Math.min(...y) || Math.max(...y) < Math.min(...x)) return false;
      } else {
        // A supporting plane that touches only the shared vertex on one side.
        const apart = (u: number, v: number) => u <= 1e-10 && v >= -1e-10 && (u < -1e-10 || v > 1e-10);
        if (apart(Math.max(...x), Math.min(...y)) || apart(Math.max(...y), Math.min(...x))) return false;
      }
    }
    return true;
  }
  for (let i = 0; i < faces.length; i++) {
    const a = faces[i];
    for (let j = i+1; j < faces.length && faces[j].box.min.x <= a.box.max.x; j++) {
      if (a.box.intersectsBox(faces[j].box) && conflict(a, faces[j])) return true;
    }
  }
  return false;
}
