// SPDX-License-Identifier: MPL-2.0
import * as THREE from 'three';
import type { PlacementPick } from './snapping.js';
import { elevationResult, type elevationAt } from './elevation.js';
import { createSectionPreview } from './section-preview.js';
import { createSection, createSectionClipping, verticalDirection, type SectionPlane } from './section-planes.js';
import { createSectionGraphics, createSectionGuide } from './section-graphics.js';
import type { createSectionView } from './section-view.js';

const limits = { horizontal: 2, vertical: 2 };
type Mode = keyof typeof limits;
const format = (metres: number) => metres.toFixed(3).replace('.', ',');

interface SectionContext {
  cancelHold?(): void;
  contours(section: SectionPlane | undefined): void;
  view: ReturnType<typeof createSectionView>;
  canvas: HTMLCanvasElement;
  pick(x: number, y: number, preview: boolean): PlacementPick | null;
  resetSnap(): void;
  scene: THREE.Scene;
  meshes: THREE.Mesh[];
  elevation(point: THREE.Vector3): ReturnType<typeof elevationAt>;
  renderY(height: number, anchor: THREE.Vector3): number | null;
  invalidate(): void;
}

export function createSectionTool(context: SectionContext) {
  let guide: ReturnType<typeof createSectionGuide> | undefined;
  const preview = createSectionPreview(context.canvas, context.scene, context.pick, context.resetSnap,
    point => elevationResult(context.elevation(point)).text, point => guide?.preview(point));
  const element = (id: string) => document.getElementById('section-' + id)!;
  const button = (id: string) => element(id) as HTMLButtonElement;
  const input = (id: string) => element(id) as HTMLInputElement;
  const place = button('place'), height = input('height');
  const vertical = button('vertical');
  const viewButton = button('view');
  const { view } = context;
  const enabled = input('enabled'), visible = input('visible'), invert = input('invert');
  const step = element('step') as HTMLSelectElement;
  const hint = element('hint'), summary = element('summary'), error = element('error');
  const horizontalHint = hint.textContent;
  const datum = element('datum');
  let heightLabel = element('label').textContent;
  const bounds = new THREE.Box3();
  const centre = new THREE.Vector3();
  type Section = SectionPlane & {
    graphics: ReturnType<typeof createSectionGraphics>;
    row: HTMLButtonElement;
  };
  const sections: Section[] = [];
  const updateClipping = createSectionClipping(context.meshes, context.invalidate);
  const elevation = (item: Section) => context.elevation(item.anchor).height;
  const position = (item: Section) => item.line ? item.offset : elevation(item);
  const group = (mode: Mode) => sections.filter(item => (item.line ? 'vertical' : 'horizontal') === mode);
  let nextId = 1;
  let section: Section | undefined;
  let displayed = '';
  let creating: Mode | null = null;

  function placing(mode: Mode | null) {
    guide?.dispose();
    guide = undefined;
    creating = mode;
    const active = mode !== null;
    if (active) preview.start();
    else preview.stop();
    place.setAttribute('aria-pressed', String(mode === 'horizontal'));
    vertical.setAttribute('aria-pressed', String(mode === 'vertical'));
    place.textContent = mode === 'horizontal' ? 'Avbryt horisontell placering' : 'Horisontellt snitt';
    vertical.textContent = mode === 'vertical' ? 'Avbryt vertikal placering' : 'Vertikalt snitt';
    hint.textContent = mode === 'vertical' ? 'Vertikalt snitt · Välj första punkten.' : horizontalHint;
    hint.hidden = !active;
    element('current').textContent = mode === 'vertical' ? 'Nytt vertikalt snitt'
      : active || !section ? 'Nytt horisontellt snitt' : 'Valt plan · ' + section.name;
    const offset = !active && !!section?.line;
    element('form').hidden = mode === 'vertical';
    element('label').textContent = offset ? 'Parallellförflyttning (m)' : heightLabel;
    element('offset-note').hidden = button('reset').hidden = !offset;
    datum.hidden = offset || !datum.textContent;
    button('apply').textContent = offset ? 'Flytta' : 'Ange höjd';
    step.setAttribute('aria-label', offset ? 'Förflyttningssteg' : 'Höjdsteg');
    button('up').setAttribute('aria-label', offset ? 'Öka förflyttning' : 'Höj planet');
    button('down').setAttribute('aria-label', offset ? 'Minska förflyttning' : 'Sänk planet');
    for (const control of [enabled, visible, invert, step, button('up'), button('down'), button('remove')]) {
      control.disabled = active || !section;
    }
    if (active) height.value = '';
  }
  function cancel() {
    context.cancelHold?.();
    placing(null);
    height.value = displayed;
    error.hidden = true;
  }
  function showInterval() {
    const interval = element('interval'), warning = element('warning');
    interval.hidden = warning.hidden = true;
    let low = -Infinity, high = Infinity;
    for (const item of sections) {
      if (!item.enabled || item.line) continue;
      if (item.inverted) low = Math.max(low, elevation(item));
      else high = Math.min(high, elevation(item));
    }
    if (!Number.isFinite(low) || !Number.isFinite(high)) return;
    // Ignore floating-point noise after repeated steps to the same elevation.
    if (high - low <= Number.EPSILON * Math.max(1, Math.abs(low), Math.abs(high)) * 8) {
      warning.hidden = false;
      return;
    }
    element('low').textContent = format(low) + ' m';
    element('high').textContent = format(high) + ' m';
    element('difference').textContent = format(high - low) + ' m';
    interval.hidden = false;
  }
  function sync() {
    view.follow(section);
    context.contours(view.active ? section : undefined);
    viewButton.disabled = !section?.line || !section.enabled;
    viewButton.setAttribute('aria-pressed', String(view.active));
    viewButton.textContent = view.active ? 'Avsluta tvärsnittsvy' : 'Visa tvärsnitt';
    element('view-note').textContent = viewButton.disabled ? 'Välj ett aktivt vertikalt snitt.'
      : view.active ? section!.name + ' · Avsluta för att återgå till föregående vy.' : section!.name;
    place.disabled = bounds.isEmpty() || group('horizontal').length >= limits.horizontal;
    vertical.disabled = bounds.isEmpty() || group('vertical').length >= limits.vertical;
    button('remove-all').disabled = !sections.length;
    summary.hidden = !!sections.length;
    enabled.checked = section?.enabled ?? false;
    visible.checked = section?.visible ?? false;
    invert.checked = section?.inverted ?? false;
    step.value = String(section?.step ?? 0.1);
    displayed = section ? format(position(section)) : '';
    for (const item of sections) {
      const selected = item === section;
      item.graphics.update(selected, selected && view.active);
      item.row.setAttribute('aria-pressed', String(selected));
      const side = item.line ? (item.inverted ? 'vänster om linjen' : 'höger om linjen')
        : (item.inverted ? 'ovanför' : 'under');
      item.row.textContent = (selected ? 'Valt · ' : '') + item.name + ' · ' + format(position(item)) + ' m\n' +
        (item.enabled ? 'Aktiv · Visar geometri ' : 'Inaktiv · Vald sida ') + side;
    }
    showInterval();
    cancel();
  }
  function remove(all: boolean) {
    if (!all && !section) return;
    view.exit();
    const removed = all ? sections.splice(0) : sections.splice(sections.indexOf(section!), 1);
    for (const item of removed) {
      item.graphics.dispose();
      item.row.remove();
    }
    section = sections[0];
    updateClipping(sections);
    sync();
  }
  function setModel(box: THREE.Box3 | null) {
    if (box) bounds.copy(box);
    else bounds.makeEmpty();
    remove(true);
    height.disabled = button('apply').disabled = bounds.isEmpty();
    bounds.getCenter(centre);
    summary.textContent = box?.isEmpty() ? 'Modellen saknar skärbar IFC-geometri.' : 'Inga sektionsplan.';
    const ref = context.elevation(centre);
    const projected = !bounds.isEmpty() && ref.projected;
    heightLabel = projected ? 'Plushöjd (m)' : 'Lokal höjd (m)';
    element('label').textContent = heightLabel;
    datum.hidden = !projected || !ref.datum;
    datum.textContent = projected && ref.datum ? 'Höjdsystem: ' + ref.datum : '';
  }
  function setPoint(point: THREE.Vector3) {
    if (bounds.isEmpty()) return;
    if (!section || creating) {
      const mode = creating ?? 'horizontal';
      const existing = group(mode);
      if (existing.length >= limits[mode]) return;
      let line: SectionPlane['line'] = null;
      if (mode === 'vertical') {
        if (!guide) {
          preview.hide();
          guide = createSectionGuide(context.scene, point.clone());
          hint.textContent = 'Vertikalt snitt · Välj andra punkten.';
          return;
        }
        line = verticalDirection(guide.first, point);
        if (!line) {
          hint.textContent = 'Välj en andra punkt med en annan horisontell position.';
          return;
        }
      }
      let number = 1;
      while (existing.some(item => item.number === number)) number++;
      const row = document.createElement('button');
      row.type = 'button';
      const inverted = !line && existing.length > 0 && !existing[0].inverted;
      const plane = createSection(nextId++, number, guide?.first ?? point, inverted, line);
      const item = Object.assign(plane, { graphics: createSectionGraphics(context.scene, bounds, plane), row });
      row.id = 'section-item-' + item.id;
      row.addEventListener('click', () => {
        section = item;
        sync();
      });
      element('list').append(row);
      sections.push(item);
      section = item;
    } else {
      section.anchor.copy(point);
    }
    updatePosition(section);
  }
  function updatePosition(item: Section) {
    item.updatePlane();
    updateClipping(sections);
    sync();
  }
  function apply(delta = 0) {
    if (creating === 'vertical') return;
    const editing = creating ? undefined : section;
    const anchor = editing?.anchor ?? centre;
    const value = height.value.trim();
    // Never round an existing point to the three decimals shown in the field.
    let metres = NaN;
    if (editing && value === displayed) metres = position(editing);
    else if (/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(value)) metres = Number(value.replace(',', '.'));
    if (editing?.line) {
      if (!Number.isFinite(Math.fround(metres + delta))) {
        error.textContent = 'Ange en giltig förflyttning i meter.';
        error.hidden = false;
        return;
      }
      editing.offset = metres + delta;
      updatePosition(editing);
      return;
    }
    const y = Number.isFinite(metres) ? context.renderY(metres + delta, anchor) : null;
    if (y === null) {
      error.textContent = 'Höjden kunde inte användas. Ange ett giltigt värde i meter.';
      error.hidden = false;
      return;
    }
    setPoint(anchor.clone().setY(y));
  }

  for (const [control, mode] of [[place, 'horizontal'], [vertical, 'vertical']] as const) {
    control.addEventListener('click', () => {
      const start = creating !== mode;
      cancel();
      if (start) placing(mode);
    });
  }
  button('reset').addEventListener('click', () => {
    if (!section?.line || creating) return;
    section.offset = 0;
    updatePosition(section);
  });
  window.addEventListener('keydown', event => {
    if (!event.defaultPrevented && event.key === 'Escape' && creating) cancel();
  });
  element('form').addEventListener('submit', event => {
    event.preventDefault();
    apply();
  });
  button('up').addEventListener('click', () => apply(Number(step.value)));
  button('down').addEventListener('click', () => apply(-Number(step.value)));
  step.addEventListener('change', () => {
    if (section) section.step = Number(step.value);
  });
  enabled.addEventListener('change', () => {
    if (!section) return;
    section.enabled = enabled.checked;
    updateClipping(sections);
    sync();
  });
  invert.addEventListener('change', () => {
    if (!section) return;
    section.inverted = invert.checked;
    updatePosition(section);
  });
  visible.addEventListener('change', () => {
    if (!section) return;
    section.visible = visible.checked;
    section.graphics.update(true, view.active);
  });
  function exitView() {
    view.exit();
    sync();
  }
  viewButton.addEventListener('click', () => {
    if (view.active) return exitView();
    if (section) view.enter(section);
    sync();
  });
  button('remove').addEventListener('click', () => remove(false));
  button('remove-all').addEventListener('click', () => remove(true));
  return {
    setModel, cancel, exitView, setPoint, hidePreview: preview.hide,
    previewPoint(x: number, y: number) {
      const point = preview.refresh(x, y);
      return !!point && (!guide || !!verticalDirection(guide.first, point));
    },
    get reference(): THREE.Vector3 | undefined { return guide?.first; },
    get placing() { return creating !== null; },
    get placement() { return creating; },
  };
}
