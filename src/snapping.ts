// SPDX-License-Identifier: MPL-2.0
import { perpendicularParameter, type Reference } from './perpendicular-snap.js';
import * as THREE from 'three';
import { clipSegment, sectionContains } from './section-planes.js';
import { hasVisibleMaterial, isEffectivelyVisible, type MeasurementPicker } from './point-picking.js';

const labels = {
  point: 'Punkt', start: 'Startpunkt', end: 'Slutpunkt', endpoint: 'Ändpunkt',
  mid: 'Mittpunkt', nearest: 'Närmaste punkt', surface: 'Punkt på yta',
  perpendicular: 'Vinkelrät mot linje',
};
type Kind = keyof typeof labels;
type ViewCamera = THREE.PerspectiveCamera | THREE.OrthographicCamera;
export type Candidate = {
  point: THREE.Vector3; screen: THREE.Vector3; kind: Kind; priority: number; distance: number;
};

// Keep only segment indices in the tree. DXF positions already have the correct
// direction, unit conversion and RTC offset. IFC edges are in mesh-local space.
function segmentIndex(object: THREE.Mesh | THREE.LineSegments) {
  const geometry = object instanceof THREE.Mesh ? new THREE.EdgesGeometry(object.geometry) : object.geometry;
  const positions = geometry.getAttribute('position');
  const read = (i: number) => new THREE.Vector3().fromBufferAttribute(positions, i).applyMatrix4(object.matrixWorld);
  const indices = Array.from({ length: positions.count / 2 }, (_, i) => 2 * i);
  const v = new THREE.Vector3();
  function build(begin: number, end: number): (area: THREE.Frustum, visit: (i: number) => void) => void {
    const box = new THREE.Box3();
    for (let j = begin; j < end; j++) {
      for (const i of [indices[j], indices[j] + 1]) {
        box.expandByPoint(v.fromBufferAttribute(positions, i));
      }
    }
    const size = box.getSize(v);
    const axis = size.x > size.y ? (size.x > size.z ? 0 : 2) : (size.y > size.z ? 1 : 2);
    box.applyMatrix4(object.matrixWorld);
    if (end - begin <= 48) {
      return (area, visit) => {
        if (area.intersectsBox(box)) for (let j = begin; j < end; j++) visit(indices[j]);
      };
    }
    const center = (i: number) => positions.getComponent(i, axis) + positions.getComponent(i + 1, axis);
    const sorted = indices.slice(begin, end).sort((a, b) => center(a) - center(b));
    sorted.forEach((value, i) => { indices[begin + i] = value; });
    const middle = (begin + end) >>> 1;
    const left = build(begin, middle);
    const right = build(middle, end);
    return (area, visit) => {
      if (!area.intersectsBox(box)) return;
      left(area, visit);
      right(area, visit);
    };
  }
  return { read, query: build(0, indices.length) };
}

// The imported geometry and its world placement stay fixed for the model lifetime.
const edgeCache = new WeakMap<THREE.Object3D, ReturnType<typeof segmentIndex>>();
const bounds = new WeakMap<THREE.Mesh, THREE.Box3>();

function worldBox(mesh: THREE.Mesh) {
  let box = bounds.get(mesh);
  if (!box) {
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    box = mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld);
    bounds.set(mesh, box);
  }
  return box;
}

export const snapTolerance = 12;

export function compareSnaps(a: Candidate, b: Candidate) {
  return a.priority - b.priority || a.distance - b.distance || a.screen.z - b.screen.z;
}

export function snapScreen(camera: ViewCamera, width: number, height: number) {
  camera.updateMatrixWorld();
  const view = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  function project(point: THREE.Vector3) {
    const p = point.clone().applyMatrix4(view);
    return p.set((p.x + 1) * width / 2, (1 - p.y) * height / 2, p.z);
  }
  return { view, project };
}

export function findSnap(
  camera: ViewCamera, meshes: THREE.Mesh[], dxf: THREE.Group | null,
  width: number, height: number, x: number, y: number, modes: ReadonlySet<string>, tolerance = snapTolerance,
  reference?: Reference,
) {
  if (!width || !height || !modes.size || tolerance <= 0) return null;
  const { view, project } = snapScreen(camera, width, height);
  // Crop the picking frustum to a square in CSS pixels, independent of zoom.
  const crop = new THREE.Matrix4().makeScale(width / (2 * tolerance), height / (2 * tolerance), 1);
  crop.setPosition((width / 2 - x) / tolerance, (y - height / 2) / tolerance, 0);
  const area = new THREE.Frustum().setFromProjectionMatrix(crop.multiply(view));
  const local = meshes.filter(m => area.intersectsObject(m) && isEffectivelyVisible(m)
    && hasVisibleMaterial(m) && area.intersectsBox(worldBox(m)));
  const candidates: Candidate[] = [];
  const cursor = new THREE.Vector3(x, y, 0);

  function offer(point: THREE.Vector3, kind: Kind, priority: number) {
    if (!sectionContains(point)) return;
    const screen = project(point);
    if (Math.abs(screen.z) > 1 || screen.x < 0 || screen.y < 0 || screen.x > width || screen.y > height) return;
    const distance = Math.hypot(screen.x - x, screen.y - y);
    if (distance <= tolerance) candidates.push({ point, screen, kind, priority, distance });
  }
  function collect(object: THREE.Mesh | THREE.LineSegments) {
    let index = edgeCache.get(object);
    if (!index) {
      index = segmentIndex(object);
      edgeCache.set(object, index);
    }
    const directed = object instanceof THREE.LineSegments;
    const endpoint = modes.has('start') || modes.has('end');
    const { read, query } = index;
    query(area, i => {
      const a = read(i), b = read(i + 1);
      if (directed && modes.has('start')) offer(a, 'start', 0);
      else if (!directed && endpoint) offer(a, 'endpoint', 0);
      else if (modes.has('point')) offer(a, 'point', 0);
      if (directed && modes.has('end')) offer(b, 'end', 0);
      else if (!directed && endpoint) offer(b, 'endpoint', 0);
      else if (modes.has('point')) offer(b, 'point', 0);
      if (modes.has('mid')) offer(a.clone().lerp(b, 0.5), 'mid', 1);
      if (!directed && reference && modes.has('perpendicular')) {
        const t = perpendicularParameter(reference.point, a, b, reference.horizontal);
        if (t !== null) offer(a.clone().lerp(b,t), 'perpendicular', 1);
      }
      if (!modes.has('nearest')) return;
      // Clip to the near plane before projecting a segment crossing the eye.
      const start = a.clone(), end = b.clone();
      if (!clipSegment(start, end)) return;
      let za = -start.clone().applyMatrix4(camera.matrixWorldInverse).z;
      let zb = -end.clone().applyMatrix4(camera.matrixWorldInverse).z;
      if (Math.max(za, zb) < camera.near) return;
      if (za < camera.near) {
        start.lerp(end, (camera.near - za) / (zb - za));
        za = camera.near;
      } else if (zb < camera.near) {
        end.lerp(start, (camera.near - zb) / (za - zb));
        zb = camera.near;
      }
      const line = new THREE.Line3(project(start).setZ(0), project(end).setZ(0));
      if (!line.distanceSq()) return;
      const t = line.closestPointToPointParameter(cursor, true);
      // Undo perspective division to get the corresponding exact 3D position.
      const fraction = camera instanceof THREE.PerspectiveCamera ? t * za / ((1 - t) * zb + t * za) : t;
      offer(start.lerp(end, fraction), 'nearest', 2);
    });
  }
  local.forEach(collect);
  dxf?.traverseVisible(object => {
    if (object instanceof THREE.LineSegments && object.material.visible && object.material.opacity > 0) collect(object);
  });
  candidates.sort(compareSnaps);
  const ray = new THREE.Raycaster();
  const forward = camera.getWorldDirection(new THREE.Vector3());
  const normalMatrix = new THREE.Matrix3();
  const normal = new THREE.Vector3();
  const hits: THREE.Intersection[] = [];
  const entry = new THREE.Vector3();
  const tested = new Set<string>();
  for (const candidate of candidates) {
    const { point, screen } = candidate;
    const key = point.toArray().join(',');
    if (tested.has(key)) continue;
    tested.add(key);
    ray.setFromCamera(new THREE.Vector2(2 * screen.x / width - 1, 1 - 2 * screen.y / height), camera);
    ray.far = ray.ray.origin.distanceTo(point) - 1e-5;
    ray.near = camera.near / ray.ray.direction.dot(forward);
    // Stop at the first blocker instead of sorting every hit behind it.
    const blocked = local.some(mesh => {
      const box = worldBox(mesh);
      if (!box.containsPoint(ray.ray.origin) && (!ray.ray.intersectBox(box, entry)
        || entry.distanceTo(ray.ray.origin) > ray.far)) return false;
      hits.length = 0;
      mesh.raycast(ray, hits);
      return hits.some(hit => {
        if (!sectionContains(hit.point)) return false;
        // In an orthographic section a ray can run exactly along a face.
        // Floating-point noise in the camera direction must not turn it into an occluder.
        if (camera instanceof THREE.OrthographicCamera && hit.face) {
          normal.copy(hit.face.normal).applyNormalMatrix(normalMatrix.getNormalMatrix(mesh.matrixWorld));
          if (Math.abs(normal.dot(ray.ray.direction)) < 1e-12) return false;
        }
        return true;
      });
    });
    if (!blocked) return candidate;
  }
  return null;
}

export interface PlacementPick {
  point: THREE.Vector3;
  surface: THREE.Intersection | null;
  snapped: boolean;
}

export function createMeasurementPicker(
  canvas: HTMLCanvasElement, camera: () => ViewCamera, meshes: THREE.Mesh[],
  dxf: () => THREE.Group | null, freePick: (x: number, y: number) => THREE.Vector3 | null,
  referenceFor?: (placement: boolean) => Reference | undefined,
): MeasurementPicker & {
  show(kind: Kind, label: string, x: number, y: number): void;
  placement(x: number, y: number, preview: boolean, surfacePick: () => THREE.Intersection | null): PlacementPick | null;
} {
  const toggle = document.querySelector<HTMLInputElement>('#snap-toggle')!;
  const options = document.querySelector<HTMLFieldSetElement>('#snap-options')!;
  const marker = document.createElement('span');
  marker.className = 'snap-marker';
  marker.hidden = true;
  canvas.after(marker);
  const reset = () => { marker.hidden = true; };
  const sync = () => {
    options.disabled = !toggle.checked;
    reset();
  };
  toggle.addEventListener('change', sync);
  options.addEventListener('change', reset);
  sync();

  function show(kind: Kind, label: string, x: number, y: number) {
    marker.textContent = kind === 'perpendicular' ? '⊾' : kind === 'surface' ? '⊙' : kind === 'mid' ? '△' : kind === 'nearest' ? '×' : '□';
    marker.dataset.label = label;
    marker.style.left = x + 'px';
    marker.style.top = y + 'px';
    marker.classList.toggle('flip', x > canvas.clientWidth - 145);
    marker.hidden = false;
  }

  function resolve(x: number, y: number, free: boolean, preview: boolean,
    surfacePick?: () => THREE.Intersection | null): PlacementPick | null {
    reset();
    function onSurface(snap: boolean) {
      const surface = surfacePick?.() ?? null;
      const point = surfacePick ? surface?.point : freePick(x, y);
      if (!point) return null;
      if (preview && snap) {
        const rect = canvas.getBoundingClientRect();
        show('surface', labels.surface, x-rect.left, y-rect.top);
      }
      return { point, surface, snapped: snap };
    }
    if (!toggle.checked) return free ? onSurface(false) : null;
    const rect = canvas.getBoundingClientRect();
    const modes = new Set(Array.from(options.querySelectorAll<HTMLInputElement>('input:checked'), el => el.value));
    // Surface picking needs no feature-edge index. It shares the exact visible
    // IFC intersection with free picking, after every higher-priority mode.
    const surface = modes.delete('surface');
    const left = x - rect.left, top = y - rect.top;
    const reference = modes.has('perpendicular') ? referenceFor?.(!!surfacePick) : undefined;
    if (!reference) modes.delete('perpendicular');
    const hit = findSnap(camera(), meshes, surfacePick ? null : dxf(), rect.width, rect.height, left, top, modes, snapTolerance, reference);
    if (!hit) return surface || free ? onSurface(surface) : null;
    if (preview) show(hit.kind, labels[hit.kind], hit.screen.x, hit.screen.y);
    return { point: hit.point, surface: null, snapped: true };
  }
  return {
    reset, show, enabled: () => toggle.checked,
    pick: (x, y) => resolve(x, y, true, false)?.point ?? null,
    preview: (x, y, free) => resolve(x, y, free, true)?.point ?? null,
    placement: (x, y, preview, surfacePick) => resolve(x, y, true, preview, surfacePick),
  };
}
