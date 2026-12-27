// SPDX-License-Identifier: MPL-2.0
import { ShapeUtils, Vector2, type Vector3 } from 'three';
import { distancesInMetres, formatMetres, ifcDisplacement } from './distance.js';

const areaFormat = new Intl.NumberFormat('sv-SE', {
  minimumFractionDigits: 3, maximumFractionDigits: 3, useGrouping: false,
});

function orientation(a: Vector2, b: Vector2, c: Vector2) {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function intersects(a: Vector2, b: Vector2, c: Vector2, d: Vector2) {
  if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x)
    || Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) return false;
  return orientation(a, b, c) * orientation(a, b, d) <= 0
    && orientation(c, d, a) * orientation(c, d, b) <= 0;
}

export function polygonMetrics(points: Vector3[]) {
  const n = points.length;
  if (n < 3) return null;
  // Use a nearby origin to avoid subtracting large projected coordinates.
  const contour = points.map(point => {
    const delta = ifcDisplacement(points[0], point);
    return new Vector2(delta.x, delta.y);
  });
  const area = Math.abs(ShapeUtils.area(contour));
  if (area <= Number.EPSILON * Math.max(...contour.map(p => p.lengthSq())) * n) return null;
  let horizontal = 0, spatial = 0;
  for (let i = 0; i < n; i++) {
    const next = (i + 1) % n;
    const edge = distancesInMetres(ifcDisplacement(points[i], points[next]));
    if (!edge.horizontal) return null;
    horizontal += edge.horizontal;
    spatial += edge.spatial;
    // Non-adjacent edges must not cross or touch, including the closing edge.
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (intersects(contour[i], contour[next], contour[j], contour[(j + 1) % n])) return null;
    }
  }
  return { area, horizontal, spatial };
}

interface Segment {
  readonly label: HTMLElement;
  start: Vector3;
  update(end: Vector3, text?: string, provisional?: boolean): void;
  discard(): void;
}

export function createPolygonTool(
  createSegment: (point: Vector3) => Segment,
  addResult: (rows: [string, string][], graphic: import('./measurement-results.js').ResultGraphic, primary: string) => void,
  hint: HTMLElement,
) {
  const controls = document.querySelector<HTMLElement>('#polygon-controls')!;
  const finishButton = document.querySelector<HTMLButtonElement>('#polygon-finish')!;
  const undo = document.querySelector<HTMLButtonElement>('#polygon-undo')!;
  const abort = document.querySelector<HTMLButtonElement>('#polygon-cancel')!;
  // Each vertex owns its outgoing segment. The last one follows the pointer.
  const segments: Segment[] = [];
  let metrics: ReturnType<typeof polygonMetrics> = null;

  function refresh() {
    metrics = polygonMetrics(segments.map(s => s.start));
    finishButton.disabled = !metrics;
    undo.disabled = abort.disabled = !segments.length;
    if (controls.hidden) return;
    if (!segments.length) hint.textContent = 'Välj startpunkt.';
    else if (metrics) hint.textContent = `Preliminär area ${areaFormat.format(metrics.area)} m². Välj nästa punkt eller slutför polygonen.`;
    else if (segments.length < 3) hint.textContent = 'Välj nästa brytpunkt.';
    else hint.textContent = 'Konturen kan inte slutas. Kontrollera korsningar och punkter på samma linje.';
  }

  function canAdd(point: Vector3) {
    return !!(metrics && point.equals(segments[0].start)) ||
      !segments.some(s => s.start.x === point.x && s.start.z === point.z);
  }

  function add(point: Vector3) {
    if (metrics && point.equals(segments[0].start)) return finish();
    if (!canAdd(point)) {
      hint.textContent = 'Punkten finns redan i horisontalplanet. Välj en annan punkt.';
      return;
    }
    segments.at(-1)?.update(point);
    segments.push(createSegment(point));
    refresh();
  }

  function finish() {
    if (!metrics) return;
    const area = areaFormat.format(metrics.area) + ' m²';
    segments.at(-1)!.update(segments[0].start, area);
    const edges = segments.slice();
    addResult([
      ['Horisontell area', area],
      ['Horisontell omkrets', formatMetres(metrics.horizontal)],
      ['3D-omkrets', formatMetres(metrics.spatial)],
      ['Brytpunkter', String(segments.length)],
    ], { label: edges.at(-1)!.label, discard: () => edges.forEach(edge => edge.discard()) }, area);
    segments.length = 0;
    refresh();
  }

  function preview(point: Vector3 | null) {
    const last = segments.at(-1);
    if (last) last.update(point ?? last.start, undefined, !!point);
  }

  function cancel() {
    segments.forEach(segment => segment.discard());
    segments.length = 0;
    refresh();
  }

  finishButton.addEventListener('click', finish);
  undo.addEventListener('click', () => {
    segments.pop()?.discard();
    preview(null);
    refresh();
  });
  abort.addEventListener('click', cancel);
  return {
    add, finish, preview, cancel, canAdd,
    get reference() { return segments.at(-1)?.start; },
    get drawing() { return segments.length > 0; },
    get closingPoint() { return metrics ? segments[0].start : null; },
    setActive(active: boolean) {
      controls.hidden = !active;
      refresh();
    },
  };
}
