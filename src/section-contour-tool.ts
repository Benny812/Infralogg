// SPDX-License-Identifier: MPL-2.0
import { Mesh, Scene } from 'three';
import { sectionSnaps } from './section-snapping.js';
import { verifiedTin } from './tin-geometry-filter.js';
import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import { activePlanes, type SectionPlane } from './section-planes.js';
import type { sectionIndex } from './section-index.js';
import { intersectSection } from './section-intersections.js';
import { buildContours, clipContours } from './section-contours.js';
import { contourGraphics } from './section-contour-graphics.js';

function sourceInfo(store: IfcDataStore) {
  const extractor = new EntityExtractor(store.source);
  const excluded = new Map<number, boolean>();
  const solids = new Map<number, 'unknown' | 'extrusion' | 'hollow-circle'>();
  function evidence(mesh: Mesh) {
    const id = mesh.userData.geometryItemId;
    if (!solids.has(id)) {
      solids.set(id, 'unknown');
      const lookup = (key: number) => store.entityIndex.byId.get(key) ?? store.deferredEntityIndex?.get(key);
      const ref = id && lookup(id);
      if (ref?.type === 'IFCEXTRUDEDAREASOLID') {
        try {
          const profile = extractor.extractEntity(ref)?.attributes[0];
          const type = typeof profile === 'number' && lookup(profile)?.type;
          if (type === 'IFCCIRCLEHOLLOWPROFILEDEF') solids.set(id, 'hollow-circle');
          else if (type === 'IFCCIRCLEPROFILEDEF' || type === 'IFCRECTANGLEPROFILEDEF') solids.set(id, 'extrusion');
        } catch { /* No semantic evidence. */ }
      }
    }
    return solids.get(id)!;
  }
  function exclude(mesh: Mesh) {
    if (verifiedTin(mesh, store)) return false;
    const id = mesh.userData.geometryItemId;
    if (!id) return false;
    if (!excluded.has(id)) {
      const ref = store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id);
      let unsafe = false;
      if (ref?.type === 'IFCTRIANGULATEDIRREGULARNETWORK') {
        // IFC4X3 Flags are per source face. The tessellator may reorder faces,
        // so skip the entire representation for negative or unreadable flags.
        unsafe = true;
        try {
          const attrs = extractor.extractEntity(ref)?.attributes ?? [];
          const faces = attrs[3], flags = attrs[5];
          unsafe = !Array.isArray(faces) || !Array.isArray(flags) || flags.length !== faces.length ||
            flags.some(f => typeof f !== 'number' || !Number.isInteger(f) || f < 0);
        } catch { /* Leave unverified TIN excluded. */ }
      }
      excluded.set(id, unsafe);
    }
    return excluded.get(id)!;
  }
  return { exclude, evidence };
}

type Full = ReturnType<typeof intersectSection> & { topology: ReturnType<typeof buildContours> };

export function createContourTool(scene: Scene, index: () => ReturnType<typeof sectionIndex>,
  store: () => IfcDataStore | null, onChange: () => void) {
  const isolated = new Scene();
  const field = document.getElementById('section-display')!;
  const model = field.querySelector<HTMLInputElement>('[value=model]')!;
  const note = document.getElementById('section-contour-note')!;
  const warning = document.getElementById('section-contour-warning')!;
  const status = document.getElementById('section-contour-status')!;
  const description = document.getElementById('section-view-description')!;
  const original = description.textContent;
  const measureNote = document.getElementById('contour-measure-note')!;
  // Section references are unique per model. Keep cuts while editing other
  // planes, releasing them when the corresponding section is removed.
  let cache = new WeakMap<SectionPlane, { offset: number; full: Full }>();
  let filter: ReturnType<typeof sourceInfo> | undefined;
  let current: { full: Full; clipped: ReturnType<typeof clipContours>; graphicsMs: number } | undefined;
  let snaps: ReturnType<typeof sectionSnaps> | undefined;
  let displaying = false;
  let graphics: ReturnType<typeof contourGraphics> | undefined;
  let selected: SectionPlane | undefined;
  let version = 0, modelId = 0, frame = 0, only = false;

  function sync(item: SectionPlane | undefined) {
    selected = item;
    field.hidden = !item;
    if (!item) model.checked = true;
    const choice = field.querySelector<HTMLInputElement>(':checked')!;
    const mode = choice.value;
    document.getElementById('section-view-mode')!.textContent = choice.labels?.[0]?.textContent?.trim() ?? '';
    if (only !== (mode === 'only')) {
      only = mode === 'only';
      description.textContent = only ? measureNote.textContent : original;
      measureNote.hidden = !only;
    }
    const request = ++version;
    current = undefined;
    snaps?.invalidate();
    snaps = undefined;
    displaying = !!item?.enabled && !!item.line && mode !== 'model';
    onChange();
    cancelAnimationFrame(frame);
    note.hidden = mode === 'model';
    warning.hidden = true;
    status.textContent = '';
    if (graphics) graphics.group.visible = false;
    if (!item || mode === 'model') {
      if (!item) { graphics?.dispose(); graphics = undefined; }
      return;
    }
    graphics ??= contourGraphics();
    isolated.background = scene.background;
    (only ? isolated : scene).add(graphics.group);
    const cached = cache.get(item);
    const reuse = cached?.offset === item.offset ? cached.full : undefined;
    if (!reuse) status.textContent = 'Beräknar snittkonturer …';
    function draw(section: SectionPlane) {
      if (request !== version || !graphics) return;
      const data = store();
      if (data) filter ??= sourceInfo(data);
      const cut = reuse ?? intersectSection(index(), section, modelId, filter?.exclude ?? (() => false));
      const full = reuse ?? { ...cut, topology: buildContours(cut.segments, section, filter?.evidence) };
      cache.set(section, { offset: section.offset, full });
      const clipped = clipContours(full.topology, activePlanes.filter(p => p !== section.plane));
      const visible = clipped.segments;
      const start = performance.now();
      graphics.update(visible);
      current = { full, clipped, graphicsMs: performance.now() - start };
      graphics.group.visible = true;
      if (displaying && data) snaps = sectionSnaps(full.topology.frame, clipped);
      onChange();
      const message = full.skipped ? 'Ofullständigt snitt. TIN med negativa eller oläsbara Flags har uteslutits.'
        : !data ? 'TIN-flaggor kunde inte kontrolleras.' : '';
      warning.textContent = message;
      warning.hidden = !message;
      status.textContent = message || (visible.length ? '' : 'Inga synliga snittsegment.');
    }
    // Let the browser paint the status first, coalescing rapid position changes.
    if (reuse) draw(item);
    else frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => draw(item)); });
  }
  field.addEventListener('change', () => sync(selected));
  return {
    sync,
    refresh() { if (selected) sync(selected); },
    reset() { sync(undefined); cache = new WeakMap(); filter = undefined; modelId++; },
    get section() { return selected; },
    get modelId() { return modelId; },
    get only() { return only; },
    get displaying() { return displaying; },
    get snaps() { return snaps; },
    get result() { return current; },
    get renderScene() { return only ? isolated : scene; },
  };
}
