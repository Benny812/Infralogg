// SPDX-License-Identifier: MPL-2.0
import type { IfcDataStore } from '@ifc-lite/parser';
import type { RenderFrameInfo } from '@ifc-lite/geometry/world-frame';
import { Mesh, Vector3, type Group, type Intersection } from 'three';
import { matchTriangles, readSurface } from './surface-representation.js';
import { selfIntersects, surfaceComponents, type SurfaceComponent } from './surface-topology.js';
import { formatArea, surfaceMetrics, surfaceSections } from './surface-metrics.js';
import { surfaceCard } from './measurement-results.js';
import { surfaceOverlay } from './surface-graphics.js';
import { activePlanes } from './section-planes.js';
import { tinSurface } from './tin-geometry-filter.js';

export interface SurfaceContext {
  meshes: Mesh[];
  raycast(x: number, y: number): Intersection | null;
  store(): IfcDataStore | null;
  frame(): RenderFrameInfo | null;
}

export function createSurfaceTool(context: SurfaceContext,
  graphics: { group: Group; addLabel(point: Vector3, text: string, centerY: number): { element: HTMLElement; removeFromParent(): void } },
  appendCard: ReturnType<typeof import('./measurement-results.js').createResults>['append']) {
  type Entry = { start: number; components: Map<number, SurfaceComponent> };
  let cache = new WeakMap<Mesh, Entry | null>();
  let metrics = new WeakMap<SurfaceComponent, ReturnType<typeof surfaceMetrics> | null>();
  const committed = new Map<SurfaceComponent, ReturnType<typeof surfaceOverlay>>();
  let current: SurfaceComponent | undefined;
  let overlay: ReturnType<typeof surfaceOverlay> | undefined;

  function lookup(mesh: Mesh, index: number) {
    const saved = cache.get(mesh);
    if (saved !== undefined) return saved?.components.get(saved.start + index);
    const store = context.store();
    if (!store) return;
    cache.set(mesh, null);
    try {
      const tin = tinSurface(mesh, store);
      if (tin) {
        const components = surfaceComponents(tin.points, tin.triangles);
        cache.set(mesh, { start: 0, components });
        return components.get(index);
      }
      const source = readSurface(mesh, store, context.frame());
      if (!source) return;
      const parts = context.meshes.filter(part => part.userData.expressId === mesh.userData.expressId
        && part.userData.geometryItemId === mesh.userData.geometryItemId);
      const match = matchTriangles(source, parts);
      if (!match) return;
      const components = surfaceComponents(source.points, match.triangles);
      for (const [part, start] of match.starts) cache.set(part, { start, components });
      return components.get(match.starts.get(mesh)! + index);
    } catch (error) {
      console.warn('Ytans IFC-geometri kunde inte verifieras.', mesh.userData.expressId, error);
    }
  }

  function reset() {
    overlay?.dispose();
    overlay = undefined;
    current = undefined;
  }

  function preview(x: number, y: number) {
    const hit = context.raycast(x, y);
    const component = hit?.object instanceof Mesh && hit.faceIndex != null
      ? lookup(hit.object, hit.faceIndex) : undefined;
    if (current !== component) {
      reset();
      current = component;
      if (component && !metrics.has(component)) {
        const result = surfaceMetrics(component);
        metrics.set(component, result.projected === null && selfIntersects(component) ? null : result);
      }
      const result = component && metrics.get(component);
      if (component && result && !committed.has(component)) {
        overlay = surfaceOverlay(component, result.outerIndex);
        graphics.group.add(overlay.group);
      }
    }
    return hit;
  }

  function select(x: number, y: number) {
    const hit = preview(x, y);
    const store = context.store();
    if (!hit?.face || !(hit.object instanceof Mesh) || !current || !overlay || !store) return;
    const result = metrics.get(current)!;
    const id = hit.object.userData.expressId;
    const type = store.entities.getExactTypeName?.(id) || store.entities.getTypeName(id);
    const name = store.entities.getName(id)?.trim() || 'Namnlös yta';
    // A component centroid can lie in a hole. Anchor inside the clicked triangle.
    const position = hit.object.geometry.getAttribute('position');
    const { a, b, c } = hit.face;
    const anchor = new Vector3().fromBufferAttribute(position, a)
      .add(new Vector3().fromBufferAttribute(position, b))
      .add(new Vector3().fromBufferAttribute(position, c))
      .multiplyScalar(1 / 3).applyMatrix4(hit.object.matrixWorld);
    overlay.confirm();
    committed.set(current, overlay);
    overlay = undefined;
    const component = current;
    const primary = formatArea(result.area);
    const label = graphics.addLabel(anchor, primary, 1.25);
    appendCard('surface-mode', primary, {
      label: label.element,
      discard() {
        label.removeFromParent();
        committed.get(component)?.dispose();
        committed.delete(component);
        if (current === component) reset();
      },
    }, index => {
      const card = surfaceCard(index, name, type, id, surfaceSections(result));
      if (activePlanes.length) {
        const note = document.createElement('p');
        note.className = 'panel-note';
        note.textContent = 'Resultatet avser hela den ursprungliga ytan, inklusive eventuella bortklippta delar.';
        card.append(note);
      }
      return card;
    });
  }

  function clear() {
    reset();
    committed.forEach(item => item.dispose());
    committed.clear();
    cache = new WeakMap();
    metrics = new WeakMap();
  }
  return { preview, select, reset, clear };
}
