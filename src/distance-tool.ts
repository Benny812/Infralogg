// SPDX-License-Identifier: MPL-2.0
import * as THREE from 'three';
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js';
import { distancesInMetres, formatMetres, ifcDisplacement } from './distance.js';
import type { MeasurementPicker } from './point-picking.js';
import { createResults, measurementCard, type ResultGraphic } from './measurement-results.js';
import { elevationResult, type elevationAt } from './elevation.js';
import { formatSlope, slopeFromDistances } from './slope.js';
import { createPolygonTool } from './polygon.js';
import { sameSection, sectionRows, visiblePoint, type SectionPoint, type SectionViewState } from './section-measurements.js';
import { createSurfaceTool, type SurfaceContext } from './surface-tool.js';

const pointSizePx = 9;
const previewBorderPx = 2;

function previewPoints(point: THREE.PointsMaterial) {
  const preview = point.clone();
  // Both ends share the line's non-indexed geometry. Mask only the moving end.
  const halfOpening = 0.5 - previewBorderPx / point.size;
  preview.onBeforeCompile = shader => {
    shader.vertexShader = 'flat out int endpoint;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>', '#include <begin_vertex>\nendpoint = gl_VertexID;',
    );
    shader.fragmentShader = 'flat in int endpoint;\n' + shader.fragmentShader.replace(
      '#include <clipping_planes_fragment>',
      `#include <clipping_planes_fragment>
       if (endpoint == 1 && all(lessThan(abs(gl_PointCoord - 0.5), vec2(${halfOpening})))) discard;`,
    );
  };
  return preview;
}

function measurementGraphics(canvas: HTMLCanvasElement, scene: THREE.Scene) {
  const group = new THREE.Group();
  group.name = 'Measurements';
  scene.add(group);
  // Limit CSS2D traversal to labels, even on models with many thousands of meshes.
  const labelScene = new THREE.Scene();
  const ordinaryLabels = new THREE.Group();
  labelScene.add(ordinaryLabels);
  const sectionGroup = new THREE.Group();
  group.add(sectionGroup);
  const finished: { anchors: SectionPoint[]; objects: THREE.Object3D[] }[] = [];
  const labels = new CSS2DRenderer();
  labels.domElement.className = 'measurement-labels';
  canvas.after(labels.domElement);
  const colors = getComputedStyle(canvas);
  const materials = new Map<string, { line: THREE.LineBasicMaterial; point: THREE.PointsMaterial; preview: THREE.PointsMaterial }>();
  function forMode(mode: string) {
    let pair = materials.get(mode);
    if (!pair) {
      const color = colors.getPropertyValue('--' + mode).trim();
      const style = { color, depthTest: false, depthWrite: false, transparent: true, toneMapped: false };
      const point = new THREE.PointsMaterial({ ...style, size: pointSizePx, sizeAttenuation: false });
      pair = { line: new THREE.LineBasicMaterial(style), point, preview: previewPoints(point) };
      materials.set(mode, pair);
    }
    return pair;
  }

  function forget(label?: CSS2DObject) {
    if (!label) return;
    const index = finished.findIndex(item => item.objects.includes(label));
    if (index >= 0) finished.splice(index, 1);
    label.removeFromParent();
  }

  function addLabel(point: THREE.Vector3, text: string, centerY = 1.25, section = false) {
    const label = new CSS2DObject(document.createElement('span'));
    label.element.className = 'measurement-label';
    label.element.textContent = text;
    label.position.copy(point);
    label.center.set(0.5, centerY);
    (section ? labelScene : ordinaryLabels).add(label);
    return label;
  }

  function mark(point: THREE.Vector3, text: string, anchor?: SectionPoint) {
    const marker = new THREE.Points(new THREE.BufferGeometry().setFromPoints([point]), forMode('elevation-mode').point);
    marker.renderOrder = anchor ? 1003 : 1001;
    (anchor ? sectionGroup : group).add(marker);
    const label = addLabel(point, text, 1.25, !!anchor);
    if (anchor) finished.push({ anchors: [anchor], objects: [marker, label] });
    return {
      label: label.element,
      discard() {
        forget(label);
        marker.removeFromParent();
        marker.geometry.dispose();
      },
    };
  }

  function segment(start: THREE.Vector3, mode: string, anchor?: SectionPoint) {
    const { line: lineMaterial, point: pointMaterial, preview } = forMode(mode);
    const geometry = new THREE.BufferGeometry().setFromPoints([start, start]);
    const line = new THREE.Line(geometry, lineMaterial);
    const points = new THREE.Points(geometry, pointMaterial);
    line.renderOrder = anchor ? 1002 : 1000;
    points.renderOrder = anchor ? 1003 : 1001;
    const parent = anchor ? sectionGroup : group;
    parent.add(line, points);
    let label: CSS2DObject | undefined;
    function update(end: THREE.Vector3, text?: string, provisional = false) {
      points.material = provisional ? preview : pointMaterial;
      const positions = geometry.getAttribute('position');
      positions.setXYZ(1, end.x, end.y, end.z);
      positions.needsUpdate = true;
      geometry.computeBoundingSphere();
      if (text) {
        label ??= addLabel(start, text, 1.25, !!anchor);
        label.position.lerpVectors(start, end, 0.5);
        label.element.textContent = text;
      } else if (label) {
        label.removeFromParent();
        label = undefined;
      }
    }
    return {
      start, update, anchor,
      get label() { return label!.element; },
      finish(end: THREE.Vector3, text: string, last?: SectionPoint) {
        update(end, text);
        if (anchor && last && label) finished.push({ anchors: [anchor,last], objects: [line,points,label] });
      },
      discard() {
        forget(label);
        parent.remove(line, points);
        geometry.dispose();
      },
    };
  }

  return {
    group, segment, mark, addLabel, layer: labels.domElement, resize: labels.setSize,
    sync(view: SectionViewState, isolated?: THREE.Scene) {
      // Only contour measurements move to the isolated scene. CSS labels share one renderer.
      const parent = isolated ?? group;
      if (sectionGroup.parent !== parent) parent.add(sectionGroup);
      ordinaryLabels.visible = !isolated;
      for (const { anchors, objects } of finished) {
        const visible = anchors.every(p => visiblePoint(p,view));
        for (const object of objects) object.visible = visible;
      }
    },
    render(camera: THREE.Camera) {
      if (labelScene.children.length) labels.render(labelScene, camera);
    },
    clear() {
      for (const child of [...group.children, ...sectionGroup.children]) {
        // Every segment shares its geometry with its endpoint markers.
        if (child instanceof THREE.Points) child.geometry.dispose();
      }
      finished.length = 0;
      ordinaryLabels.clear();
      labelScene.clear();
      labelScene.add(ordinaryLabels);
      sectionGroup.clear();
      for (const child of [...group.children]) if (child !== sectionGroup) group.remove(child);
    },
  };
}

export function createMeasurementTool(canvas: HTMLCanvasElement, scene: THREE.Scene, picker: MeasurementPicker,
  camera: () => THREE.Camera,
  readElevation: (point: THREE.Vector3) => ReturnType<typeof elevationAt>, context: SurfaceContext,
  pickContour: (x: number, y: number, preview: boolean) => SectionPoint | null, cancelHold: () => void) {
  const modes = document.querySelector<HTMLElement>('#measure-actions')!;
  const indicator = document.getElementById('active-measure')!;
  const hint = document.querySelector<HTMLElement>('#distance-hint')!;
  const graphics = measurementGraphics(canvas, scene);
  const results = createResults(graphics.layer);
  const polygon = createPolygonTool(point => graphics.segment(point, 'polygon-mode'), addResult, hint);
  const surface = createSurfaceTool(context, graphics, results.append);
  const snapToggle = document.querySelector<HTMLInputElement>('#snap-toggle')!;
  const snapPanelButton = document.getElementById('snap-panel-toggle')!;
  const snapPaused = document.getElementById('snap-paused')!;
  const snapOptions = document.querySelector<HTMLFieldSetElement>('#snap-options')!;
  let pending: ReturnType<typeof graphics.segment> | null = null;
  let useContours = false;
  let previewFrame = 0;

  function activeMode() {
    return modes.querySelector<HTMLButtonElement>('button[aria-pressed="true"]:enabled')?.id;
  }

  function prompt() {
    const mode = activeMode();
    indicator.textContent = mode ? document.getElementById(mode)!.textContent : '';
    snapToggle.disabled = mode === 'surface-mode';
    snapOptions.disabled = snapToggle.disabled || !snapToggle.checked;
    snapPaused.hidden = !snapToggle.disabled;
    const state = snapToggle.disabled ? 'ej tillgänglig vid ytmätning' : snapToggle.checked ? 'på' : 'av';
    snapPanelButton.title = 'Snappning ' + state;
    snapPanelButton.setAttribute('aria-label', snapPanelButton.title);
    polygon.setActive(mode === 'polygon-mode');
    if (mode === 'polygon-mode') return;
    if (!mode) hint.textContent = '';
    else if (mode === 'surface-mode') hint.textContent = 'Välj en öppen yta.';
    else if (mode === 'elevation-mode') hint.textContent = 'Välj en punkt.';
    else hint.textContent = pending ? 'Välj slutpunkt.' : 'Välj startpunkt.';
  }

  function cancel() {
    cancelHold();
    picker.reset();
    cancelAnimationFrame(previewFrame);
    pending?.discard();
    pending = null;
    polygon.cancel();
    surface.reset();
    prompt();
  }

  function clear() {
    cancel();
    surface.clear();
    graphics.clear();
    results.clear();
  }

  function addResult(rows: [string, string][], graphic: ResultGraphic, primary: string, anchor?: SectionPoint) {
    if (anchor) rows.unshift(...sectionRows(anchor));
    results.append(activeMode()!, primary, graphic, index => measurementCard(index, rows));
  }

  function closingPoint(x: number, y: number) {
    const start = polygon.closingPoint;
    if (!start) return null;
    const screen = start.clone().project(camera());
    if (Math.abs(screen.z) > 1) return null;
    const rect = canvas.getBoundingClientRect();
    const dx = x - rect.left - (screen.x + 1) * rect.width / 2;
    const dy = y - rect.top - (1 - screen.y) * rect.height / 2;
    return Math.hypot(dx, dy) <= 12 ? start : null;
  }

  function select(x: number, y: number) {
    const mode = activeMode();
    if (!mode) return;
    cancelAnimationFrame(previewFrame);
    if (mode === 'surface-mode') return surface.select(x, y);
    if (mode === 'polygon-mode') {
      picker.reset();
      if (closingPoint(x, y)) return polygon.finish();
      const vertex = picker.pick(x, y);
      if (vertex) polygon.add(vertex);
      return;
    }
    const anchor = useContours ? pickContour(x,y,false) : undefined;
    if (anchor === null) return;
    if (pending && !sameSection(pending.anchor, anchor)) return cancel();
    const point = anchor ? anchor.point : picker.pick(x, y);
    if (!point) return;
    if (mode === 'elevation-mode') {
      const { text, rows } = elevationResult(readElevation(point));
      addResult(rows, graphics.mark(point, text, anchor), text, anchor);
    } else if (!pending) {
      pending = graphics.segment(point, mode, anchor);
    } else {
      const result = distancesInMetres(ifcDisplacement(pending.start, point));
      const rows: [string, string][] = [
        ['Horisontellt', formatMetres(result.horizontal)],
        ['3D-avstånd', formatMetres(result.spatial)],
        ['Höjdskillnad (ΔZ)', formatMetres(result.height, true)],
      ];
      let text = formatMetres(result.spatial);
      if (mode === 'slope-mode') {
        const values = slopeFromDistances(result);
        text = formatSlope(values.percent, '%');
        rows.unshift(
          ['Lutning (%)', text],
          ['Lutning (‰)', formatSlope(values.perMille, '‰')],
          ['Vinkel', formatSlope(values.degrees, '°')],
        );
      }
      pending.finish(point, text, anchor);
      addResult(rows, pending, text, pending.anchor);
      pending = null;
    }
    prompt();
  }

  function resetPreview() {
    surface.reset();
    picker.reset();
    cancelAnimationFrame(previewFrame);
    if (pending) pending.update(pending.start);
    polygon.preview(null);
  }
  canvas.addEventListener('pointerleave', resetPreview);
  canvas.addEventListener('pointerdown', event => {
    if (activeMode() === 'surface-mode') {
      cancelAnimationFrame(previewFrame);
      return;
    }
    resetPreview();
  });
  canvas.addEventListener('pointercancel', resetPreview);
  document.getElementById('polygon-controls')!.addEventListener('click', () => {
    cancelHold();
    resetPreview();
  });
  snapOptions.addEventListener('change', resetPreview);
  snapToggle.addEventListener('change', resetPreview);
  canvas.addEventListener('wheel', resetPreview, { passive: true });
  canvas.addEventListener('pointermove', event => {
    if (event.buttons || event.pointerType === 'touch') return;
    const mode = activeMode();
    if (!mode || (mode !== 'surface-mode' && !pending && !polygon.drawing && !picker.enabled())) return;
    cancelAnimationFrame(previewFrame);
    previewFrame = requestAnimationFrame(() => {
      if (mode === 'surface-mode') {
        surface.preview(event.clientX, event.clientY);
        return;
      }
      previewPoint(event.clientX, event.clientY, false);
    });
  });
  function previewPoint(x: number, y: number, precision: boolean) {
    const start = closingPoint(x, y);
    if (start) {
      picker.reset();
      polygon.preview(start);
      return true;
    }
    const point = useContours ? pickContour(x, y, true)?.point ?? null
      : picker.preview(x, y, precision || !!pending || polygon.drawing);
    if (activeMode() === 'polygon-mode') {
      polygon.preview(point);
      return !!point && polygon.canAdd(point);
    }
    if (pending) {
      let text: string | undefined;
      if (point && activeMode() === 'slope-mode') {
        const distances = distancesInMetres(ifcDisplacement(pending.start, point));
        text = formatSlope(slopeFromDistances(distances).percent, '%');
      }
      if (point && useContours && !text) text = formatMetres(distancesInMetres(ifcDisplacement(pending.start, point)).spatial);
      pending.update(point ?? pending.start, text, !!point);
    }
    return !!point;
  }
  window.addEventListener('keydown', event => {
    if (!event.defaultPrevented && event.key === 'Escape' && (pending || polygon.drawing)) cancel();
  });
  results.clearButton.addEventListener('click', clear);
  clear();
  return {
    get reference(): THREE.Vector3 | undefined { return pending?.start ?? polygon.reference; },
    get active() { return !!activeMode(); },
    activeMode,
    group: graphics.group, render(camera: THREE.Camera) { graphics.render(camera); results.position(); }, resize: graphics.resize,
    select, clear, cancel, resetPreview, previewPoint,
    syncSection(selected: boolean, view: SectionViewState, isolated?: THREE.Scene) {
      const changed = selected !== useContours;
      useContours = selected;
      if (changed || (pending?.anchor && (!view.section || !visiblePoint(pending.anchor,view)))) cancel();
      else if (selected) resetPreview();
      graphics.sync(view,isolated);
      prompt();
    },
  };
}
