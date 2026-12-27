// SPDX-License-Identifier: MPL-2.0
import { createTouchPrecision } from './touch-precision.js';
import { renderObjectInformation } from './object-information.js';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';
import { elevationAt, renderYAtHeight } from './elevation.js';
import { createSectionTool } from './section-tool.js';
import { createSectionView, setOrthoFrame } from './section-view.js';
import { sectionIndex } from './section-index.js';
import { createContourTool } from './section-contour-tool.js';
import { sectionContains } from './section-planes.js';
import { createSurfacePicker, hasVisibleMaterial, isEffectivelyVisible } from './point-picking.js';
import { createMeasurementTool } from './distance-tool.js';
import { createMeasurementPicker } from './snapping.js';
import { sectionLabels } from './section-snapping.js';
import { sectionPoint } from './section-measurements.js';
import './style.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GeometryProcessor, type CoordinateInfo, type MeshData } from '@ifc-lite/geometry';
import {
  IfcParser,
  extractPropertiesOnDemand,
  extractGeoreferencingOnDemand,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { meshDataToThree } from './ifc-to-threejs.js';
import { filterTinGeometry } from './tin-geometry-filter.js';
import { disposeDxfGroup, dxfFileToThree, updateDxfDefaultColor, type DxfCoordinateMode } from './dxf-to-threejs.js';
import { applySurfaceWheelZoomStep } from './surface-wheel-zoom.js';
import { createViewerLayout } from './viewer-layout.js';
import { populateAbout } from './about.js';
import { createModelInfoPanel } from './model-info-panel.js';
import { createSurfaceTouchZoom } from './surface-touch-zoom.js';
import { ProjectError, projectMode, startProjectViewer } from './project-viewer.js';

const canvas = document.getElementById('viewer') as HTMLCanvasElement;
const fileInput = document.getElementById('file-input') as HTMLInputElement;
const dxfFileInput = document.getElementById('dxf-file-input') as HTMLInputElement;
const dxfCoordinateMode = document.getElementById('dxf-coordinate-mode') as HTMLSelectElement;
const dxfLoadButton = document.getElementById('dxf-load-button') as HTMLButtonElement;
const dxfToggleButton = document.getElementById('dxf-toggle-button') as HTMLButtonElement;
const dxfRemoveButton = document.getElementById('dxf-remove-button') as HTMLButtonElement;
const dxfFileName = document.getElementById('dxf-file-name');
const startPage = document.getElementById('start-page')!;
const workspace = document.getElementById('workspace')!;
const viewerMenu = document.querySelector<HTMLDetailsElement>('#viewer-menu')!;
const openModel = document.querySelector<HTMLButtonElement>('#open-model')!;
const cancelLoad = document.querySelector<HTMLButtonElement>('#cancel-load')!;
const status = document.getElementById('status')!;
const geometryStatus = document.getElementById('geometry-status')!;
const dataStatus = document.getElementById('data-status')!;
const propertyPanelElement = document.getElementById('property-content')!;

// Three.js setup
// logarithmicDepthBuffer spreads depth precision across the scene so the
// near-coplanar surfaces common in IFC (a roof slab on a gable wall, stacked
// wall layers) far from the origin don't z-fight into stair-stepped seams.
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true });
renderer.localClippingEnabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;

const scene = new THREE.Scene();
const cssVariable = (name: string, fallback: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
const updateSceneBackground = () => {
  scene.background = new THREE.Color(cssVariable('--viewer-background-color', '#1a1a2e'));
};
updateSceneBackground();
if (import.meta.hot) {
  import.meta.hot.on('vite:afterUpdate', () => {
    updateSceneBackground();
    updateGridColors();
    updateDxfDefaultColor(dxfBackgroundGroup, cssVariable('--dxf-default-color', '#555555'));
  });
}

const perspectiveCamera = new THREE.PerspectiveCamera(50, 1, 0.1, 10000);
perspectiveCamera.position.set(20, 15, 20);
const planCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.001, 10000);
let camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = perspectiveCamera;
let savedPerspectiveDirection = new THREE.Vector3(20, 15, 20).normalize();
const planViewButton = document.getElementById('plan-view-toggle') as HTMLButtonElement;

const controls = new OrbitControls(perspectiveCamera, canvas);
controls.enableDamping = false;
controls.zoomToCursor = true;

// Camera identity is the single source of truth for all three navigation modes.
function activateCamera(next: typeof camera) {
  if (camera !== next) {
    touchZoom.reset();
    measurements.cancel();
  }
  camera = next;
  controls.object = next;
  controls.enableRotate = next === perspectiveCamera;
  controls.touches.ONE = controls.enableRotate ? THREE.TOUCH.ROTATE : THREE.TOUCH.PAN;
  controls.mouseButtons.LEFT = next === perspectiveCamera || next === planCamera ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
  controls.zoomToCursor = true;
  surfaceWheelCache = null;
  const plan = next === planCamera;
  planViewButton.setAttribute('aria-pressed', String(plan));
  planViewButton.textContent = plan ? '3D vy' : '2D vy';
  planViewButton.title = plan ? 'Växla till perspektivisk 3D-vy' : 'Växla till ortografisk planvy';
}

function setPlanView(active: boolean) {
  if (active === (camera === planCamera)) return;
  const target = controls.target.clone();
  if (active) {
    const perspectiveOffset = perspectiveCamera.position.clone().sub(target);
    const perspectiveDistance = Math.max(perspectiveOffset.length(), 0.001);
    savedPerspectiveDirection.copy(perspectiveOffset).normalize();
    const visibleHeight = 2 * perspectiveDistance * Math.tan(THREE.MathUtils.degToRad(perspectiveCamera.fov * 0.5));
    const aspect = Math.max(canvas.clientWidth / Math.max(canvas.clientHeight, 1), 1e-6);
    const depth = Math.max(activeBoundsDiagnostics?.sphereRadius ?? 1, 1) * 2;
    planCamera.near = Math.max(depth * 1e-6, 1e-6);
    planCamera.far = Math.max(depth * 4, planCamera.near * 1000);
    planCamera.zoom = 1;
    // IFClite renders in Y-up coordinates; IFC +Y maps to render -Z.
    // Use that horizontal axis as north/up so the up-vector is not parallel
    // to the camera's downward (-Y) viewing direction.
    planCamera.up.set(0, 0, -1);
    planCamera.position.set(target.x, target.y + depth, target.z);
    planCamera.lookAt(target);
    setOrthoFrame(planCamera, aspect, visibleHeight);
    activateCamera(planCamera);
  } else {
    const visibleHeight = (planCamera.top - planCamera.bottom) / Math.max(planCamera.zoom, 1e-6);
    const distance = visibleHeight / (2 * Math.tan(THREE.MathUtils.degToRad(perspectiveCamera.fov * 0.5)));
    perspectiveCamera.position.copy(target).addScaledVector(savedPerspectiveDirection, Math.max(distance, 0.001));
    perspectiveCamera.aspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1);
    perspectiveCamera.updateProjectionMatrix();
    activateCamera(perspectiveCamera);
  }
  controls.target.copy(target);
  controls.update();
}

planViewButton.addEventListener('click', () => {
  const plan = camera !== planCamera;
  if (sectionView.active) sections.exitView();
  setPlanView(plan);
});

const resetViewButton = document.querySelector<HTMLButtonElement>('#reset-view')!;
let initialPlanHeight: number | null = null;
resetViewButton.addEventListener('click', () => {
  touchZoom.reset();
  if (sectionView.active) return sectionView.reset();
  setPlanView(initialPlanHeight !== null);
  if (initialPlanHeight !== null) {
    const aspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1);
    setOrthoFrame(planCamera, aspect, initialPlanHeight);
  }
  controls.reset();
  surfaceWheelCache = null;
});
let activeBoundsDiagnostics: { dimensions: THREE.Vector3; sphereRadius: number } | null = null;
let reportedMinDistance = false;
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const surfaceRaycaster = new THREE.Raycaster();
const surfacePointer = new THREE.Vector2();
const modelMeshes: THREE.Mesh[] = [];
const temporarilyHiddenExpressIds = new Set<number>();
const hideSelectedButton = document.getElementById('hide-selected-toggle') as HTMLButtonElement;
const showAllButton = document.getElementById('show-all-toggle') as HTMLButtonElement;
let gridGroup: THREE.Group | null = null;
let dxfBackgroundGroup: THREE.Group | null = null;
let activeCoordinateInfo: CoordinateInfo | null = null;
let modelVersion = 0;
let gridPlane: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> | null = null;
let gridPlaneY = 0;
let gridVisible = true;
const gridButton = document.getElementById('grid-toggle') as HTMLButtonElement;
let geometryStreamComplete = false;
let modelLoadComplete = false;
let orbitInteractionActive = false;
let modelTriangleCount = 0;
let visibleModelMeshCount = 0;
let surfaceZoomLimitReported = false;
type SurfaceWheelCache = {
  point: THREE.Vector3;
  clientX: number;
  clientY: number;
  timestamp: number;
  cameraPosition: THREE.Vector3;
  controlsTarget: THREE.Vector3;
  raycastMs: number;
};
let surfaceWheelCache: SurfaceWheelCache | null = null;

function updateDxfButtons() {
  const loaded = dxfBackgroundGroup !== null;
  dxfToggleButton.disabled = !loaded;
  dxfRemoveButton.disabled = !loaded;
  dxfToggleButton.setAttribute('aria-pressed', String(loaded && dxfBackgroundGroup!.visible));
  dxfToggleButton.textContent = loaded && dxfBackgroundGroup!.visible ? 'Dölj DXF' : 'Visa DXF';
}

function removeDxfBackground() {
  if (dxfBackgroundGroup) {
    scene.remove(dxfBackgroundGroup);
    disposeDxfGroup(dxfBackgroundGroup);
    dxfBackgroundGroup = null;
  }
  if (dxfFileName) {
    dxfFileName.textContent = 'Ingen DXF inläst';
    dxfFileName.title = '';
  }
  updateDxfButtons();
}

let georef: ReturnType<typeof extractGeoreferencingOnDemand> | null = null;

function updateDxfCoordinateModes() {
  georef = dataStore ? extractGeoreferencingOnDemand(dataStore) : null;
  const projectedOption = dxfCoordinateMode.querySelector<HTMLOptionElement>('option[value="projected"]');
  const available = Boolean(georef?.hasGeoreference && georef.mapConversion && georef.projectedCRS && georef.transformMatrix);
  if (projectedOption) {
    projectedOption.disabled = !available;
    projectedOption.textContent = available
      ? `Projicerat CRS (${georef!.projectedCRS!.name})`
      : 'Projicerat CRS (IFC-georeferering saknas)';
    projectedOption.title = available
      ? 'DXF-koordinaterna måste använda samma projicerade CRS som IFC-modellen.'
      : 'Global transformation kräver IfcProjectedCRS och IfcMapConversion.';
  }
  dxfCoordinateMode.value = available ? 'projected' : 'local';
}

dxfLoadButton.addEventListener('click', () => dxfFileInput.click());
dxfToggleButton.addEventListener('click', () => {
  if (!dxfBackgroundGroup) return;
  dxfBackgroundGroup.visible = !dxfBackgroundGroup.visible;
  updateDxfButtons();
});
dxfRemoveButton.addEventListener('click', removeDxfBackground);
dxfFileInput.addEventListener('change', async () => {
  const file = dxfFileInput.files?.[0];
  if (!file || !modelLoadComplete) return;
  const version = modelVersion;
  dxfLoadButton.disabled = true;
  dxfLoadButton.textContent = 'Läser DXF…';
  try {
    const mode = dxfCoordinateMode.value as DxfCoordinateMode;
    const result = await dxfFileToThree(
      file,
      activeCoordinateInfo,
      mode,
      georef,
      dataStore?.lengthUnitScale ?? 1,
      cssVariable('--dxf-default-color', '#555555'),
    );
    if (version !== modelVersion) {
      disposeDxfGroup(result.group);
      return;
    }
    removeDxfBackground();
    dxfBackgroundGroup = result.group;
    scene.add(result.group);
    if (dxfFileName) {
      const notices = [
        result.unitWarning,
        result.coordinateWarning,
        result.skippedBulgeCount ? `${result.skippedBulgeCount} polylinje(r) med bulge hoppades över` : undefined,
        Object.keys(result.unsupported).length ? `Ej stödda entiteter: ${Object.entries(result.unsupported).map(([type, count]) => `${type} (${count})`).join(', ')}` : undefined,
      ].filter(Boolean);
      dxfFileName.textContent = file.name;
      dxfFileName.title = notices.join('\n') || `${result.renderedCount} entiteter renderade`;
      if (notices.length) console.warn('[DXF] Importnoteringar:', notices, result.unsupported);
      console.info(`[DXF] ${result.renderedCount} entiteter renderade från ${file.name}; lager: ${result.group.children.length}.`);
    }
    updateDxfButtons();
  } catch (error) {
    if (version !== modelVersion) return;
    const message = error instanceof Error ? error.message : String(error);
    console.error('[DXF] Importfel:', message);
    if (dxfFileName) {
      dxfFileName.title = dxfBackgroundGroup ? message : '';
      if (!dxfBackgroundGroup) dxfFileName.textContent = `DXF-fel: ${message}`;
    }
  } finally {
    if (version === modelVersion) resetDxfInput();
  }
});

function resetDxfInput() {
  dxfLoadButton.disabled = false;
  dxfLoadButton.textContent = 'Läs in DXF';
  dxfFileInput.value = '';
}

function removeGrid() {
  if (!gridGroup) return;
  scene.remove(gridGroup);
  gridPlane?.geometry.dispose();
  gridPlane?.material.dispose();
  gridGroup = null;
  gridPlane = null;
}

function buildCoordinateGrid(coordinateInfo: CoordinateInfo) {
  removeGrid();
  const offset = totalYupOffset(coordinateInfo);
  const group = new THREE.Group();
  group.name = 'Infinite coordinate grid (visual helper)';
  gridPlaneY = -offset.y;
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uGridOrigin: { value: new THREE.Vector3(-offset.x, gridPlaneY, -offset.z) },
      uGridColor: { value: new THREE.Color(cssVariable('--grid-color', '#e5e5e5')) },
      uGridColor10m: { value: new THREE.Color(cssVariable('--grid-color-10m', '#c5c5c5')) },
      uGridColor100m: { value: new THREE.Color(cssVariable('--grid-color-100m', '#aaaaaa')) },
      uAxisXColor: { value: new THREE.Color(cssVariable('--grid-axis-x-color', '#D33434')) },
      uAxisYColor: { value: new THREE.Color(cssVariable('--grid-axis-y-color', '#269449')) },
    },
    vertexShader: `
      #include <common>
      #include <logdepthbuf_pars_vertex>
      varying vec3 vWorldPosition;
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPosition = worldPosition.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
        #include <logdepthbuf_vertex>
      }
    `,
    fragmentShader: `
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform vec3 uGridOrigin;
      uniform vec3 uGridColor;
      uniform vec3 uGridColor10m;
      uniform vec3 uGridColor100m;
      uniform vec3 uAxisXColor;
      uniform vec3 uAxisYColor;
      varying vec3 vWorldPosition;

      float lineMask(vec2 coord, float spacing, float metresPerPixel) {
        vec2 cell = abs(fract(coord / spacing + 0.5) - 0.5) * spacing;
        vec2 aa = max(fwidth(coord), vec2(0.00001));
        float xLine = 1.0 - smoothstep(aa.x * 0.45, aa.x * 1.15, cell.x);
        float yLine = 1.0 - smoothstep(aa.y * 0.45, aa.y * 1.15, cell.y);
        float antiAliased = max(xLine, yLine);
        float fade = 1.0 - smoothstep(spacing * 0.20, spacing * 0.50, metresPerPixel);
        return antiAliased * fade;
      }

      float axisMask(float coordinate, float pixelWidth) {
        float width = max(pixelWidth, 0.00001);
        return 1.0 - smoothstep(width * 0.45, width * 1.15, abs(coordinate));
      }

      void main() {
        vec2 coord = vec2(
          vWorldPosition.x - uGridOrigin.x,
          -(vWorldPosition.z - uGridOrigin.z)
        );
        float metresPerPixel = max(fwidth(coord.x), fwidth(coord.y));
        float oneMetre = lineMask(coord, 1.0, metresPerPixel);
        float tenMetres = lineMask(coord, 10.0, metresPerPixel);
        float hundredMetres = lineMask(coord, 100.0, metresPerPixel);

        vec3 color = uGridColor;
        float alpha = oneMetre;
        color = mix(color, uGridColor10m, tenMetres);
        alpha = max(alpha, tenMetres);
        color = mix(color, uGridColor100m, hundredMetres);
        alpha = max(alpha, hundredMetres);

        float axisX = axisMask(coord.y, fwidth(coord.y));
        float axisY = axisMask(coord.x, fwidth(coord.x));
        color = mix(color, uAxisXColor, axisX);
        color = mix(color, uAxisYColor, axisY);
        alpha = max(alpha, max(axisX, axisY));

        if (alpha < 0.01) discard;
        gl_FragColor = vec4(color, alpha);
        #include <logdepthbuf_fragment>
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), material);
  plane.rotation.x = -Math.PI / 2;
  plane.frustumCulled = false;
  plane.renderOrder = 1;
  plane.userData.visualHelper = true;
  gridPlane = plane;
  group.add(plane);
  group.visible = gridVisible;
  gridGroup = group;
  scene.add(group);
  updateInfiniteGridTransform();
}

gridButton.addEventListener('click', () => {
  gridVisible = !gridVisible;
  if (gridGroup) gridGroup.visible = gridVisible;
  gridButton.setAttribute('aria-pressed', String(gridVisible));
  gridButton.title = gridVisible ? 'Dölj rutnät' : 'Visa rutnät';
});

function updateInfiniteGridTransform() {
  if (!gridPlane) return;
  const viewportAspect = canvas.clientWidth / Math.max(canvas.clientHeight, 1);
  let centerX = controls.target.x;
  let centerZ = controls.target.z;
  let size: number;
  if (camera instanceof THREE.OrthographicCamera) {
    const height = (camera.top - camera.bottom) / Math.max(camera.zoom, 1e-6);
    size = Math.max(height * Math.max(viewportAspect, 1) * 3, 100);
  } else {
    const direction = perspectiveCamera.getWorldDirection(new THREE.Vector3());
    const denominator = direction.y;
    const planeDistance = Math.abs(gridPlaneY - perspectiveCamera.position.y);
    const rayDistance = Math.abs(denominator) > 1e-5
      ? (gridPlaneY - perspectiveCamera.position.y) / denominator
      : -1;
    if (rayDistance > 0) {
      centerX = perspectiveCamera.position.x + direction.x * rayDistance;
      centerZ = perspectiveCamera.position.z + direction.z * rayDistance;
    }
    const footprint = rayDistance > 0 ? rayDistance : planeDistance;
    size = Math.max(footprint * 8, planeDistance * 8, 100);
  }
  gridPlane.position.set(centerX, gridPlaneY, centerZ);
  gridPlane.scale.set(size, size, 1);
  gridPlane.visible = gridVisible;
}

function updateGridColors() {
  if (!gridPlane) return;
  const { uniforms } = gridPlane.material;
  uniforms.uGridColor.value.set(cssVariable('--grid-color', '#e5e5e5'));
  uniforms.uGridColor10m.value.set(cssVariable('--grid-color-10m', '#c5c5c5'));
  uniforms.uGridColor100m.value.set(cssVariable('--grid-color-100m', '#aaaaaa'));
  uniforms.uAxisXColor.value.set(cssVariable('--grid-axis-x-color', '#D33434'));
  uniforms.uAxisYColor.value.set(cssVariable('--grid-axis-y-color', '#269449'));
}

const SURFACE_ZOOM_GESTURE_TIMEOUT_MS = 400;
const SURFACE_ZOOM_CURSOR_SLOP_PX = 4;
const SURFACE_ZOOM_MAX_MESHES = 20_000;
const SURFACE_ZOOM_MAX_TRIANGLES = 10_000_000;

controls.addEventListener('start', () => {
  orbitInteractionActive = true;
  surfaceWheelCache = null;
});
controls.addEventListener('end', () => {
  orbitInteractionActive = false;
});

function cameraDiagnostics() {
  const distanceToTarget = camera.position.distanceTo(controls.target);
  return {
    boundingBoxDimensions: activeBoundsDiagnostics?.dimensions.toArray() ?? null,
    boundingSphereRadius: activeBoundsDiagnostics?.sphereRadius ?? null,
    cameraPosition: camera.position.toArray(),
    controlsTarget: controls.target.toArray(),
    cameraTargetDistance: distanceToTarget,
    minDistance: controls.minDistance,
    maxDistance: controls.maxDistance,
    near: camera.near,
    far: camera.far,
    cameraAspect: canvas.clientWidth / Math.max(canvas.clientHeight, 1),
    rendererPixelRatio: renderer.getPixelRatio(),
    distanceToNearRatio: distanceToTarget / camera.near,
  };
}

function cameraDistanceTolerance() {
  const worldCoordinateScale = Math.max(
    1,
    ...camera.position.toArray().map(Math.abs),
    ...controls.target.toArray().map(Math.abs),
  );
  return Math.max(
    (activeBoundsDiagnostics?.sphereRadius ?? 1) * 1e-12,
    worldCoordinateScale * Number.EPSILON * 16,
  );
}

controls.addEventListener('change', () => {
  const distance = camera.position.distanceTo(controls.target);
  const floatingPointTolerance = cameraDistanceTolerance();
  const atMinDistance = distance <= controls.minDistance + floatingPointTolerance;
  if (atMinDistance && !reportedMinDistance) {
    console.info('[Camera] Reached controls.minDistance (within floating-point tolerance).', {
      ...cameraDiagnostics(),
      tolerance: floatingPointTolerance,
    });
  }
  reportedMinDistance = atMinDistance;
});

function orbitWheelDeltaY(event: WheelEvent) {
  let deltaY = event.deltaY;
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) deltaY *= 16;
  else if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) deltaY *= 100;
  return deltaY;
}

function surfaceClearance() {
  const modelScale = activeBoundsDiagnostics?.sphereRadius ?? 1;
  return Math.max(camera.near * 2, Math.min(0.02, modelScale * 1e-4));
}

const raycastVisibleModel = createSurfacePicker(canvas, () => camera, modelMeshes, temporarilyHiddenExpressIds);
const sectionBounds = new THREE.Box3();
const invalidateSurfaceZoom = () => { surfaceWheelCache = null; };
const sectionView = createSectionView(canvas, controls, sectionBounds, () => camera, activateCamera, invalidateSurfaceZoom);
let sectionHits: ReturnType<typeof sectionIndex> | undefined;
const getSectionIndex = () => sectionHits ??= sectionIndex(modelMeshes);
const touchZoom = createSurfaceTouchZoom(canvas, perspectiveCamera, controls, (x, y) => {
  if (!modelLoadComplete || !geometryStreamComplete || !visibleModelMeshCount) return null;
  // Use the existing spatial index instead of the wheel's full mesh scan.
  return raycastVisibleModel(x, y, true, getSectionIndex().raycast)?.point ?? null;
}, surfaceClearance);
const contours = createContourTool(scene, getSectionIndex, () => dataStore, syncContourSnapping);
function pickSectionPoint(x: number, y: number, preview = false) {
  if (contours.only || !modelLoadComplete || !modelMeshes.length) return null;
  return measurementPicker.placement(x, y, preview,
    () => raycastVisibleModel(x, y, true, getSectionIndex().raycast));
}
// A suspended page may never receive the final pointerup for a pinch.
window.addEventListener('blur', touchZoom.reset);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) touchZoom.reset();
});
const precision = createTouchPrecision(canvas, {
  controls,
  currentTool() {
    if (!modelLoadComplete) return null;
    if (sections.placing && !contours.only) return sections.placement;
    const mode = measurements.activeMode();
    return mode && mode !== 'surface-mode' ? mode : null;
  },
  preview: (x, y) => sections.placing ? sections.previewPoint(x, y) : measurements.previewPoint(x, y, true),
  clearPreview() {
    sections.hidePreview();
    measurements.resetPreview();
  },
  target() {
    if (sections.placement === 'horizontal') return 'snitthöjden';
    if (sections.placement === 'vertical') return sections.reference ? 'andra snittpunkten' : 'första snittpunkten';
    if (measurements.activeMode() === 'polygon-mode') return measurements.reference ? 'nästa brytpunkt' : 'första brytpunkten';
    const kind = contourSelected() ? 'konturpunkten' : 'mätpunkten';
    if (measurements.activeMode() === 'elevation-mode') return kind;
    return (measurements.reference ? 'andra ' : 'första ') + kind;
  },
});
controls.addEventListener('change', precision.cameraChanged);
const sections = createSectionTool({
  cancelHold: precision.cancelHold,
  canvas, scene, meshes: modelMeshes, pick: pickSectionPoint,
  resetSnap: () => measurementPicker.reset(),
  elevation: point => elevationAt(point, activeCoordinateInfo, georef, dataStore?.lengthUnitScale ?? 1),
  renderY: (height, anchor) => renderYAtHeight(height, anchor, activeCoordinateInfo, georef, dataStore?.lengthUnitScale ?? 1),
  invalidate: invalidateSurfaceZoom, view: sectionView,
  contours: contours.sync,
});
controls.addEventListener('change', sections.hidePreview);
controls.addEventListener('start', sections.hidePreview);
// DXF är endast en visuell referens. Sätt till true för att återaktivera DXF-snappning.
const ENABLE_DXF_SNAPPING = false;
const measurementPicker = createMeasurementPicker(canvas, () => camera, modelMeshes,
  () => ENABLE_DXF_SNAPPING ? dxfBackgroundGroup : null,
  (x, y) => modelLoadComplete ? raycastVisibleModel(x, y, true)?.point ?? null : null,
  placement => {
    const point = placement ? sections.reference : measurements.reference;
    return point ? { point, horizontal: placement || camera === planCamera } : undefined;
  });
const measurements = createMeasurementTool(canvas, scene, measurementPicker, () => camera,
  point => elevationAt(point, activeCoordinateInfo, georef, dataStore?.lengthUnitScale ?? 1), {
    meshes: modelMeshes,
    raycast: (x, y) => modelLoadComplete ? raycastVisibleModel(x, y, true) : null,
    store: () => dataStore,
    frame: () => activeCoordinateInfo,
  }, pickContour, precision.cancelHold);
controls.addEventListener('change', measurements.resetPreview);

const contourToggle = document.querySelector<HTMLInputElement>('#snap-contours')!;
const surfaceOption = document.querySelector<HTMLInputElement>('#snap-options [value=surface]')!;
const measureActions = document.getElementById('measure-actions')!;
populateAbout();
const modelInfo = createModelInfoPanel();
const layout = createViewerLayout(workspace, viewerMenu, measurements.cancel, () => {
  if (sections.placing) sections.cancel();
});
function sectionState() {
  return { section: contours.section, modelId: contours.modelId, hidden: temporarilyHiddenExpressIds };
}
function contourSelected() {
  return contours.displaying && contourToggle.checked;
}
function syncContourSnapping() {
  precision.cancelHold();
  measurementPicker.reset();
  contourToggle.parentElement!.hidden = !contours.displaying;
  contourToggle.disabled = !contours.snaps;
  const selected = contourSelected();
  const restricted = contours.only || selected;
  const ready = selected && measurementPicker.enabled() && !!contours.snaps && !!contours.result?.clipped.segments.length;
  surfaceOption.disabled = restricted;
  document.getElementById('snap-preview-note')!.hidden = !restricted;
  document.getElementById('measurement-source')!.textContent = !restricted ? 'Mätunderlag: 3D-modell'
    : !selected || !measurementPicker.enabled() ? 'Aktivera snappning mot snittkonturer för att mäta.'
    : ready ? 'Mätunderlag: Snittkonturer i sektionsplanet' : 'Inga tillgängliga snittkonturer.';
  for (const button of measureActions.querySelectorAll<HTMLButtonElement>('button')) {
    button.disabled = restricted && (!ready || button.id === 'surface-mode' || button.id === 'polygon-mode');
  }
  measurements.syncSection(selected, sectionState(), contours.only ? contours.renderScene : undefined);
}
document.getElementById('snap-options')!.addEventListener('change', sections.hidePreview);
contourToggle.addEventListener('change', syncContourSnapping);
const snapToggle = document.querySelector<HTMLInputElement>('#snap-toggle')!;
snapToggle.addEventListener('change', () => {
  sections.hidePreview();
  syncContourSnapping();
});

function pickContour(x: number, y: number, preview: boolean) {
  measurementPicker.reset();
  const snaps = contours.snaps;
  if (!contourSelected() || !measurementPicker.enabled() || !sectionView.active ||
      sections.placing || !(camera instanceof THREE.OrthographicCamera) || !snaps) return null;
  const rect = canvas.getBoundingClientRect();
  const modes = new Set(Array.from(document.querySelectorAll<HTMLInputElement>('#snap-options input:checked'),
    input => input.value));
  const hit = snaps.find(camera, rect.width, rect.height, x-rect.left, y-rect.top, modes, measurements.reference);
  if (!hit) return null;
  const anchor = sectionPoint(hit, snaps, sectionState());
  if (preview && anchor) measurementPicker.show(hit.kind, sectionLabels[hit.kind], hit.screen.x, hit.screen.y);
  return anchor;
}
function previewSection(event: PointerEvent) {
  if (contourSelected() && !measurements.active) pickContour(event.clientX,event.clientY,true);
}
canvas.addEventListener('pointermove', event => {
  if (!event.buttons && event.pointerType !== 'touch') previewSection(event);
});
canvas.addEventListener('pointerdown', event => {
  if (event.isPrimary && event.pointerType === 'touch') previewSection(event);
});

function cachePoseMatches(cache: SurfaceWheelCache, clientX: number, clientY: number) {
  const tolerance = cameraDistanceTolerance();
  const cursorDistance = Math.hypot(
    cache.clientX - clientX,
    cache.clientY - clientY,
  );
  return cursorDistance <= SURFACE_ZOOM_CURSOR_SLOP_PX
    && camera.position.distanceTo(cache.cameraPosition) <= tolerance
    && controls.target.distanceTo(cache.controlsTarget) <= tolerance;
}

canvas.addEventListener('wheel', (event) => {
  const cameraBefore = cameraDiagnostics();
  const rectBefore = canvas.getBoundingClientRect();
  const pointerOnCanvasBefore = {
    x: event.clientX - rectBefore.left,
    y: event.clientY - rectBefore.top,
  };
  const normalizedPointerBefore = rectBefore.width > 0 && rectBefore.height > 0
    ? {
        x: (pointerOnCanvasBefore.x / rectBefore.width) * 2 - 1,
        y: -(pointerOnCanvasBefore.y / rectBefore.height) * 2 + 1,
      }
    : null;
  const cursorDirectionBefore = normalizedPointerBefore
    ? new THREE.Vector3(normalizedPointerBefore.x, normalizedPointerBefore.y, 1)
        .unproject(camera)
        .sub(camera.position)
        .normalize()
        .toArray()
    : null;
  const wheelTimestamp = performance.now();
  let surfaceZoomDiagnostic: Record<string, unknown> = {
    outcome: 'orbit-controls-fallback',
    raycastMs: null,
    cacheUsed: false,
  };

  const normalizedDeltaY = orbitWheelDeltaY(event);
  const surfaceZoomEligible = event.cancelable
    && normalizedDeltaY < 0
    && !event.ctrlKey
    && camera === perspectiveCamera
    && controls.enabled
    && controls.enableZoom
    && !orbitInteractionActive
    && geometryStreamComplete
    && modelLoadComplete
    && visibleModelMeshCount > 0;

  if (!surfaceZoomEligible) {
    surfaceWheelCache = null;
  } else if (
    visibleModelMeshCount > SURFACE_ZOOM_MAX_MESHES
    || modelTriangleCount > SURFACE_ZOOM_MAX_TRIANGLES
  ) {
    surfaceWheelCache = null;
    surfaceZoomDiagnostic = {
      outcome: 'model-too-large-orbit-controls-fallback',
      raycastMs: null,
      cacheUsed: false,
      meshCount: visibleModelMeshCount,
      triangleCount: modelTriangleCount,
      meshLimit: SURFACE_ZOOM_MAX_MESHES,
      triangleLimit: SURFACE_ZOOM_MAX_TRIANGLES,
    };
    if (!surfaceZoomLimitReported) {
      surfaceZoomLimitReported = true;
      console.warn('[Camera] Surface wheel zoom disabled for this model size; using OrbitControls wheel zoom.', surfaceZoomDiagnostic);
    }
  } else {
    const cacheWithinGesture = surfaceWheelCache !== null
      && wheelTimestamp - surfaceWheelCache.timestamp <= SURFACE_ZOOM_GESTURE_TIMEOUT_MS
      && cachePoseMatches(surfaceWheelCache, event.clientX, event.clientY);
    let hitPoint: THREE.Vector3 | null = null;
    let raycastMs: number | null = null;

    if (cacheWithinGesture && surfaceWheelCache) {
      hitPoint = surfaceWheelCache.point.clone();
      raycastMs = 0;
      surfaceZoomDiagnostic = {
        outcome: 'cached-hit',
        raycastMs,
        previousRaycastMs: surfaceWheelCache.raycastMs,
        cacheUsed: true,
      };
    } else {
      const raycastStart = performance.now();
      scene.updateMatrixWorld(true);
      const hit = raycastVisibleModel(event.clientX, event.clientY);
      raycastMs = performance.now() - raycastStart;
      if (hit) {
        hitPoint = hit.point.clone();
        surfaceZoomDiagnostic = {
          outcome: 'raycast-hit',
          raycastMs,
          cacheUsed: false,
          expressId: hit.object.userData.expressId ?? null,
          faceIndex: hit.faceIndex,
        };
      } else {
        surfaceWheelCache = null;
        surfaceZoomDiagnostic = { outcome: 'raycast-miss-or-hidden-hit', raycastMs, cacheUsed: false };
      }
    }

    if (hitPoint) {
      // Reconstruct the current cursor ray even when the hit point is cached.
      const rect = canvas.getBoundingClientRect();
      surfacePointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      perspectiveCamera.updateMatrixWorld(true);
      surfaceRaycaster.setFromCamera(surfacePointer, perspectiveCamera);

      const zoomScale = Math.pow(0.95, controls.zoomSpeed * Math.abs(normalizedDeltaY * 0.01));
      const result = applySurfaceWheelZoomStep(
        perspectiveCamera,
        controls,
        hitPoint,
        surfaceRaycaster.ray.direction,
        zoomScale,
        surfaceClearance(),
      );
      surfaceZoomDiagnostic = {
        ...surfaceZoomDiagnostic,
        step: result,
        clearance: result.clearance,
      };

      if (result.consumed) {
        event.preventDefault();
        event.stopImmediatePropagation();
        surfaceWheelCache = {
          point: hitPoint,
          clientX: event.clientX,
          clientY: event.clientY,
          timestamp: wheelTimestamp,
          cameraPosition: camera.position.clone(),
          controlsTarget: controls.target.clone(),
          raycastMs: raycastMs ?? 0,
        };
        surfaceZoomDiagnostic = {
          ...surfaceZoomDiagnostic,
          outcome: result.moved ? 'surface-zoom' : 'surface-clearance-reached',
          eventConsumed: true,
        };
      } else {
        surfaceWheelCache = null;
        surfaceZoomDiagnostic = { ...surfaceZoomDiagnostic, outcome: 'invalid-hit-or-step-orbit-fallback' };
      }
    }
  }

  const rect = rectBefore;
  const canvasRect = {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.width,
    height: rect.height,
  };
  const pointerOnCanvas = pointerOnCanvasBefore;
  const normalizedPointer = normalizedPointerBefore;
  const cursorDirection = cursorDirectionBefore;
  const rendererSize = renderer.getSize(new THREE.Vector2());
  const wheelDetails = {
    deltaY: event.deltaY,
    deltaMode: event.deltaMode,
    eventTargetIsCanvas: event.target === canvas,
    pointerInsideCanvas: event.clientX >= canvasRect.left && event.clientX <= canvasRect.right
      && event.clientY >= canvasRect.top && event.clientY <= canvasRect.bottom,
    eventCancelable: event.cancelable,
    normalizedDeltaY,
    pointerClient: { x: event.clientX, y: event.clientY },
    pointerOnCanvas,
    normalizedPointer,
    cursorDirection,
    canvasRect: {
      left: canvasRect.left,
      top: canvasRect.top,
      width: canvasRect.width,
      height: canvasRect.height,
    },
    canvasClientSize: { width: canvas.clientWidth, height: canvas.clientHeight },
    canvasBackingSize: { width: canvas.width, height: canvas.height },
    rendererSize: rendererSize.toArray(),
    controlsEnabled: controls.enabled,
    zoomEnabled: controls.enableZoom,
    zoomToCursor: controls.zoomToCursor,
      surfaceZoom: surfaceZoomDiagnostic,
  };

  queueMicrotask(() => {
    // The microtask runs after this wheel event's synchronous listener dispatch,
    // including OrbitControls' wheel handler on the canvas.
    const cameraAfter = cameraDiagnostics();
    const wheelPreventedAfterDispatch = event.defaultPrevented;
    const positionDelta = cameraAfter.cameraPosition.map((value, index) => value - cameraBefore.cameraPosition[index]);
    const targetDelta = cameraAfter.controlsTarget.map((value, index) => value - cameraBefore.controlsTarget[index]);
    const positionChange = Math.hypot(...positionDelta);
    const targetDistanceChange = cameraAfter.cameraTargetDistance - cameraBefore.cameraTargetDistance;
    const tolerance = cameraDistanceTolerance();
    const cameraMoved = positionChange > tolerance;
    const atMinDistance = cameraAfter.cameraTargetDistance <= cameraAfter.minDistance + tolerance;

    console.info('[Camera] Wheel zoom diagnostic', {
      ...wheelDetails,
      cameraBefore,
      cameraAfter,
      wheelPreventedAfterDispatch,
      positionDelta,
      positionChange,
      targetDelta,
      targetDistanceChange,
      cameraMoved,
      atMinDistance,
      tolerance,
    });
  });
}, { capture: true, passive: false });

let selectedMesh: THREE.Mesh | null = null;
let selectedEmissive: THREE.Color | null = null;
let selectedEmissiveIntensity = 1;
let selectedExpressId: number | null = null;

function updateVisibilityButtons() {
  hideSelectedButton.disabled = selectedExpressId === null;
  showAllButton.disabled = temporarilyHiddenExpressIds.size === 0;
}

function renderSelectedEntity(expressId: number | null) {
  propertyPanelElement.parentElement!.scrollTop = 0;
  selectedExpressId = expressId;
  layout.selection(expressId !== null);
  updateVisibilityButtons();
  if (expressId === null) {
    propertyPanelElement.innerHTML = '<p class="panel-empty">Markera ett objekt i 3D-vyn för att visa dess information.</p>';
    return;
  }
  const store = dataStore;
  if (!store) {
    propertyPanelElement.innerHTML = `<p class="panel-empty">Objekt #${expressId} är markerat. IFC-data läses fortfarande in.</p>`;
    return;
  }

  propertyPanelElement.innerHTML = renderObjectInformation(store, expressId);
}

function clearSelection() {
  if (selectedMesh && selectedEmissive) {
    const material = selectedMesh.material;
    if (material instanceof THREE.MeshStandardMaterial) {
      material.emissive.copy(selectedEmissive);
      material.emissiveIntensity = selectedEmissiveIntensity;
    }
  }
  selectedMesh = null;
  selectedEmissive = null;
  renderSelectedEntity(null);
}

function hideSelectedObject() {
  if (selectedExpressId === null) return;
  const expressId = selectedExpressId;
  let hiddenMeshCount = 0;
  for (const mesh of modelMeshes) {
    if (mesh.userData.expressId !== expressId || !mesh.visible) continue;
    mesh.visible = false;
    visibleModelMeshCount--;
    modelTriangleCount -= Math.floor((mesh.geometry.index?.count ?? 0) / 3);
    hiddenMeshCount++;
  }
  if (hiddenMeshCount === 0) return;
  temporarilyHiddenExpressIds.add(expressId);
  if (sections.placing) sections.cancel();
  if (!contourSelected()) measurements.cancel();
  contours.refresh();
  surfaceWheelCache = null;
  clearSelection();
}

function showAllTemporarilyHiddenObjects() {
  if (temporarilyHiddenExpressIds.size === 0) return;
  for (const mesh of modelMeshes) {
    if (!temporarilyHiddenExpressIds.has(mesh.userData.expressId) || mesh.visible) continue;
    mesh.visible = true;
    visibleModelMeshCount++;
    modelTriangleCount += Math.floor((mesh.geometry.index?.count ?? 0) / 3);
  }
  temporarilyHiddenExpressIds.clear();
  sections.hidePreview();
  surfaceWheelCache = null;
  contours.refresh();
  updateVisibilityButtons();
}

hideSelectedButton.addEventListener('click', hideSelectedObject);
showAllButton.addEventListener('click', showAllTemporarilyHiddenObjects);

function pickAt(clientX: number, clientY: number) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;

  pointer.set(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1,
  );
  camera.updateMatrixWorld();
  raycaster.setFromCamera(pointer, camera);
  const hit = raycaster.intersectObjects(modelMeshes, false).find((candidate) =>
    candidate.object instanceof THREE.Mesh
    && sectionContains(candidate.point)
    && !temporarilyHiddenExpressIds.has(candidate.object.userData.expressId)
    && isEffectivelyVisible(candidate.object)
    && hasVisibleMaterial(candidate.object));
  if (!hit) {
    clearSelection();
    return;
  }

  const expressId = hit.object.userData.expressId;
  if (typeof expressId !== 'number') {
    console.warn('Picked IFC mesh has no numeric userData.expressId:', hit.object);
    clearSelection();
    return;
  }

  clearSelection();
  const mesh = hit.object as THREE.Mesh;
  if (mesh.material instanceof THREE.MeshStandardMaterial) {
    selectedMesh = mesh;
    selectedEmissive = mesh.material.emissive.clone();
    selectedEmissiveIntensity = mesh.material.emissiveIntensity;
    mesh.material.emissive.set(cssVariable('--selection-highlight-color', '#4f46e5'));
    mesh.material.emissiveIntensity = 0.7;
  }
  console.info('Selected IFC entity:', expressId);
  renderSelectedEntity(expressId);
}

canvas.addEventListener('pointerup', (event) => {
  const point = precision.release(event);
  if (!point) return;
  if (sections.placing) {
    const hit = pickSectionPoint(point.x, point.y);
    if (hit) sections.setPoint(hit.point);
  } else if (measurements.active) measurements.select(point.x, point.y);
  else if (!contours.only && !(contourSelected() &&
    measureActions.querySelector('button[aria-pressed="true"]'))) pickAt(event.clientX, event.clientY);
});

// Lighting
scene.add(new THREE.AmbientLight(0xffffff, 0.6));
const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
dirLight.position.set(50, 80, 50);
scene.add(dirLight);

// IFC-Lite geometry processor
const geometry = new GeometryProcessor();
const parser = new IfcParser();
let dataStore: IfcDataStore | null = null;

const inspectedClasses = [
  'IFCPROJECT',
  'IFCSITE',
  'IFCROAD',
  'IFCROADPART',
  'IFCALIGNMENT',
  'IFCCOURSE',
] as const;

function inspectIfcStore(store: IfcDataStore): string[] {
  const missingClasses: string[] = [];
  const classRows = [...store.entityIndex.byType.entries()]
    .map(([ifcClass, expressIds]) => ({ ifcClass, count: expressIds.length }))
    .sort((a, b) => a.ifcClass.localeCompare(b.ifcClass));

  console.group('[IFC data] Model summary');
  console.info('schemaVersion:', store.schemaVersion);
  console.info('entityCount:', store.entityCount);

  for (const ifcClass of inspectedClasses) {
    const expressIds = store.entityIndex.byType.get(ifcClass) ?? [];
    if (expressIds.length === 0) {
      missingClasses.push(ifcClass);
      continue;
    }

    const expressId = expressIds[0];
    const entity = {
      expressId,
      globalId: store.entities.getGlobalId(expressId),
      name: store.entities.getName(expressId),
      description: store.entities.getDescription(expressId),
    };
    const propertySets = extractPropertiesOnDemand(store, expressId);

    console.group(`${ifcClass} sample #${expressId}`);
    console.table([entity]);
    console.info(`Property Sets (${propertySets.length}):`, propertySets);
    console.groupEnd();
  }

  console.info(`Entity counts by IFC class (${classRows.length} classes):`);
  console.table(classRows);
  if (missingClasses.length > 0) {
    console.warn('Requested IFC classes not present:', missingClasses);
  }
  console.groupEnd();
  return missingClasses;
}

// CSS controls the canvas size. Only WebGL needs physical pixels.
const canvasContainer = canvas.parentElement!;
let viewportWidth = 0;
let viewportHeight = 0;
function resize() {
  if (workspace.hidden) return;
  const width = canvasContainer.clientWidth;
  const height = canvasContainer.clientHeight;
  if (!width || !height) return;
  const ratio = window.devicePixelRatio;
  const resized = width !== viewportWidth || height !== viewportHeight;
  if (!resized && ratio === renderer.getPixelRatio()) return;
  renderer.setDrawingBufferSize(width, height, ratio);
  if (!resized) return;
  viewportWidth = width;
  viewportHeight = height;
  precision.cancelHold();
  sections.hidePreview();
  measurementPicker.reset();
  measurements.resize(width, height);
  const aspect = width / height;
  perspectiveCamera.aspect = aspect;
  perspectiveCamera.updateProjectionMatrix();
  setOrthoFrame(planCamera, aspect);
  if (sectionView.active && camera instanceof THREE.OrthographicCamera) {
    setOrthoFrame(camera, aspect);
    sectionView.resizeInfo();
  }
  surfaceWheelCache = null;
}
window.addEventListener('resize', resize);
new ResizeObserver(resize).observe(canvasContainer);

let frame = 0;
function animate() {
  frame = requestAnimationFrame(animate);
  // Density can change without a resize or a resolution media query event.
  if (window.devicePixelRatio !== renderer.getPixelRatio()) resize();
  touchZoom.update();
  precision.update();
  controls.update();
  updateInfiniteGridTransform();
  renderer.render(contours.renderScene, camera);
  measurements.render(camera);
}

function fitCamera(box: THREE.Box3) {
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDimension = Math.max(size.x, size.y, size.z);
  const d = maxDimension * 1.5;
  perspectiveCamera.position.set(center.x + d * 0.5, center.y + d * 0.5, center.z + d * 0.5);
  savedPerspectiveDirection.copy(perspectiveCamera.position).sub(center).normalize();
  controls.target.copy(center);

  const sphere = box.getBoundingSphere(new THREE.Sphere());
  const radius = Math.max(sphere.radius, 0.001);
  activeBoundsDiagnostics = { dimensions: size.clone(), sphereRadius: radius };
  // OrbitControls' standard is 0: a model-relative positive minimum
  // grew to metres on long corridor models and stopped close inspection.
  controls.minDistance = 0;
  // Keep the near plane small enough for close inspection. The renderer
  // uses logarithmic depth, so the model-relative far/near ratio is safe.
  perspectiveCamera.near = Math.max(radius * 1e-9, 1e-7);
  controls.maxDistance = Math.max(radius * 100, controls.minDistance * 100);
  perspectiveCamera.far = Math.max(radius * 102, perspectiveCamera.near * 1000);
  perspectiveCamera.updateProjectionMatrix();
  if (camera === planCamera) {
    planCamera.zoom = 1;
    const aspect = perspectiveCamera.aspect;
    const halfHeight = Math.max(size.z, size.x / Math.max(aspect, 1e-6)) * 0.55;
    planCamera.near = Math.max(radius * 1e-6, 1e-6);
    planCamera.far = Math.max(radius * 8, planCamera.near * 1000);
    planCamera.position.set(center.x, center.y + radius * 2, center.z);
    planCamera.up.set(0, 0, -1);
    planCamera.lookAt(center);
    setOrthoFrame(planCamera, aspect, 2 * halfHeight);
  }
  if (camera === perspectiveCamera) {
    // Keep the original framing unless a box corner would fall outside
    // the usable field of view, especially on tall phone displays.
    perspectiveCamera.lookAt(center);
    perspectiveCamera.updateMatrixWorld();
    const slope = Math.tan(THREE.MathUtils.degToRad(perspectiveCamera.fov / 2));
    const corner = new THREE.Vector3();
    let extra = 0;
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) {
          corner.set(x, y, z).applyMatrix4(perspectiveCamera.matrixWorldInverse);
          const extent = Math.max(Math.abs(corner.x) / perspectiveCamera.aspect, Math.abs(corner.y));
          extra = Math.max(extra, corner.z + 1.1 * extent / slope);
        }
      }
    }
    camera.position.addScaledVector(savedPerspectiveDirection, extra);
  }
  controls.update();
  controls.saveState();
  initialPlanHeight = camera === planCamera ? planCamera.top - planCamera.bottom : null;
  resetViewButton.disabled = false;
  reportedMinDistance = false;
  console.info('[Camera] Model bounds and fitted camera.', cameraDiagnostics());
}

function showViewer(visible: boolean, showStart = !visible) {
  workspace.hidden = !visible;
  startPage.hidden = !showStart;
  controls.enabled = visible;
  viewerMenu.open = false;
  cancelAnimationFrame(frame);
  if (visible) {
    resize();
    fitCamera(sectionBounds);
    animate();
    viewerMenu.querySelector('summary')!.focus();
  }
}

function disposeMesh(mesh: THREE.Mesh) {
  mesh.geometry.dispose();
  for (const material of [mesh.material].flat()) material.dispose();
}

function clearModel() {
  modelInfo.clear();
  touchZoom.reset();
  precision.reset();
  orbitInteractionActive = false;
  resetDxfInput();
  removeDxfBackground();
  snapToggle.checked = snapToggle.defaultChecked;
  contours.reset();
  measurements.clear();
  sections.setModel(null);
  layout.reset();
  sectionHits = undefined;
  sectionBounds.makeEmpty();
  activeBoundsDiagnostics = null;
  activeCoordinateInfo = null;
  geometryStreamComplete = false;
  modelLoadComplete = false;
  resetViewButton.disabled = true;
  modelTriangleCount = 0;
  visibleModelMeshCount = 0;
  temporarilyHiddenExpressIds.clear();
  surfaceWheelCache = null;
  surfaceZoomLimitReported = false;
  dataStore = null;
  updateDxfCoordinateModes();
  clearSelection();
  removeGrid();
  for (const mesh of modelMeshes) {
    scene.remove(mesh);
    disposeMesh(mesh);
  }
  modelMeshes.length = 0;
  renderer.renderLists.dispose();
  document.getElementById('model-name')!.textContent = '';
}

function loading(active: boolean) {
  openModel.disabled = active;
  cancelLoad.hidden = projectMode || !active;
  geometryStatus.hidden = dataStatus.hidden = projectMode || !active;
}

export function closeModel() {
  if (projectMode) return;
  modelVersion++;
  showViewer(false);
  clearModel();
  activateCamera(perspectiveCamera);
  initialPlanHeight = null;
  status.textContent = '';
  loading(false);
  openModel.focus();
}

function startViewer() {
  showViewer(false);
  loading(false);
  const replace = document.getElementById('replace-model')!;
  const close = document.getElementById('close-model')!;
  if (projectMode) {
    openModel.hidden = replace.hidden = close.hidden = true;
    fileInput.disabled = true;
    startProjectViewer(file => loadIfcModel(file, { showStartWhileLoading: true }));
    return;
  }
  openModel.addEventListener('click', () => fileInput.click());
  replace.addEventListener('click', () => {
    viewerMenu.open = false;
    fileInput.click();
  });
  close.addEventListener('click', closeModel);
  cancelLoad.addEventListener('click', closeModel);
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) void loadIfcModel(file, { showStartWhileLoading: true });
  });
}

// Serialize access to the shared IFClite processors. A replacement can read
// its bytes immediately, but only the latest request may publish a result.
let processing: Promise<unknown> = Promise.resolve();
export async function loadIfcModel(file: Pick<File, 'name' | 'arrayBuffer'>,
  { showStartWhileLoading = false } = {}) {
  const version = ++modelVersion;
  const current = () => version === modelVersion;
  showViewer(false, showStartWhileLoading);
  clearModel();
  loading(true);
  status.textContent = projectMode ? 'Hämtar projektmodell…' : `Läser in ${file.name}…`;
  geometryStatus.textContent = 'Geometry: waiting';
  dataStatus.textContent = 'IFC data: waiting';
  try {
    const sourceBuffer = await file.arrayBuffer();
    if (!current()) return;
    if (projectMode) status.textContent = `Läser in ${file.name}…`;
    const task = processing.then(() => processModel(sourceBuffer, current));
    processing = task.catch(() => {});
    const result = await task;
    if (!current() || !result) return;
    const { tinStatus, incomplete } = result;
    if (sectionBounds.isEmpty() || !modelTriangleCount) {
      showViewer(false);
      status.textContent = `IFC-filen ${file.name} är inläst men saknar visningsbar geometri.${tinStatus}`;
      clearModel();
      return;
    }
    modelLoadComplete = true;
    sections.setModel(sectionBounds);
    document.getElementById('model-name')!.textContent = file.name + tinStatus;
    if (dataStore) modelInfo.bind(dataStore, file.name);
    showViewer(true);
    if (incomplete) viewerMenu.open = true;
  } catch (error) {
    if (!current()) return;
    showViewer(false);
    clearModel();
    status.textContent = error instanceof ProjectError ? error.message :
      `Kunde inte öppna ${file.name}. Kontrollera att filen är en giltig IFC-fil och försök igen.`;
    console.error('[IFC]', error);
  } finally {
    if (current()) loading(false);
  }
}

async function processModel(sourceBuffer: ArrayBuffer, current: () => boolean) {
  if (!current()) return;
  let pending: THREE.Mesh[] = [];
  let tinStatus = '';
  let incomplete = false;
  try {
    await geometry.init();
    if (!current()) return;
    const buffer = new Uint8Array(sourceBuffer);
    geometryStatus.textContent = 'Geometry: loading';
    dataStatus.textContent = 'IFC data: loading';
    const store = await parser.parseColumnar(sourceBuffer, {
      onProgress: ({ phase, percent }) => {
        if (current()) dataStatus.textContent = `IFC data: ${phase} ${percent.toFixed(0)}%`;
      },
      onDiagnostic: (message) => console.warn('[IFC data] Parser diagnostic:', message),
      onScanReport: (report) => console.info('[IFC data] Scan report:', report),
    });
    if (!current()) return;
    if (!store.entityCount) throw new Error('Filen saknar läsbara IFC-entiteter.');
    dataStore = store;
    updateDxfCoordinateModes();
    const missingClasses = inspectIfcStore(store);
    const classNote = missingClasses.length ? `; missing classes: ${missingClasses.join(', ')}` : '';
    dataStatus.textContent = `IFC data: complete (${store.schemaVersion}, ${store.entityCount} entities${classNote})`;

    const hiddenEntityIds = new Map<string, Set<number>>([
      ['IFCOPENINGELEMENT', new Set(store.entityIndex.byType.get('IFCOPENINGELEMENT') ?? [])],
      ['IFCVIRTUALELEMENT', new Set(store.entityIndex.byType.get('IFCVIRTUALELEMENT') ?? [])],
    ]);
    const filteredMeshCounts = new Map<string, number>([
      ['IFCOPENINGELEMENT', 0],
      ['IFCVIRTUALELEMENT', 0],
    ]);
    let count = 0;
    let totalMeshes: number | null = null;
    let hasPlacedGeometry = false;
    const deferredTypeMeshes: MeshData[] = [];

    const stage = (mesh: MeshData) => pending.push(meshDataToThree(mesh));

    for await (const event of geometry.processStreaming(buffer)) {
      if (!current()) return;
      if (event.type === 'batch') {
        for (const mesh of event.meshes) {
          let hiddenClass: string | undefined;
          for (const [ifcClass, expressIds] of hiddenEntityIds) {
            if (expressIds.has(mesh.expressId)) {
              hiddenClass = ifcClass;
              break;
            }
          }
          if (hiddenClass) {
            filteredMeshCounts.set(hiddenClass, (filteredMeshCounts.get(hiddenClass) ?? 0) + 1);
            continue;
          }
          const geometryClass = mesh.geometryClass ?? 0;
          if (geometryClass === 2) continue;

          if (geometryClass === 1) {
            // Whether orphan type geometry belongs in the model view depends
            // on whether any placed geometry occurs anywhere in the stream.
            deferredTypeMeshes.push(mesh);
            continue;
          }

          if (geometryClass === 0 || geometryClass === 3) {
            hasPlacedGeometry = true;
          }
          stage(mesh);
        }
        count += event.meshes.length;
        geometryStatus.textContent = `Geometry: loaded ${count} meshes…`;
      }
      if (event.type === 'complete') {
        activeCoordinateInfo = event.coordinateInfo;
        totalMeshes = event.totalMeshes;

        // IFClite's Model view shows orphan type geometry only when the
        // model contains no placed occurrence or layer-slice geometry.
        if (!hasPlacedGeometry) {
          for (const mesh of deferredTypeMeshes) stage(mesh);
        }

        const { meshes, stats } = filterTinGeometry(store, pending, event.coordinateInfo);
        // Without TIN the filter returns the input array itself.
        pending = [];
        if (stats.excluded) tinStatus += ` TIN: ${stats.excluded} ${stats.excluded === 1
          ? 'triangel utesluten' : 'trianglar uteslutna'} enligt IFC-information.`;
        if (stats.already) tinStatus += ` TIN: antal redan filtrerade förekomster ${stats.already}.`;
        if (stats.unsafe) {
          incomplete = true;
          tinStatus += ' Modellen visas ofullständigt. TIN-geometri som inte kunde verifieras har uteslutits.';
        }
        for (const mesh of meshes) {
          modelMeshes.push(mesh);
          visibleModelMeshCount++;
          modelTriangleCount += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3;
          scene.add(mesh);
        }

        // Keep the existing camera framing and coordinate handling.
        const box = new THREE.Box3();
        for (const mesh of modelMeshes) {
          mesh.updateWorldMatrix(true, false);
          box.expandByObject(mesh);
        }
        sectionBounds.copy(box);
        if (!box.isEmpty()) buildCoordinateGrid(event.coordinateInfo);
        geometryStreamComplete = true;
      }
    }
    if (!current()) return;
    if (totalMeshes === null) {
      throw new Error('Geometry stream ended without a complete event');
    }
    geometryStatus.textContent = `Geometry: complete (${modelMeshes.length} meshes)`;
    console.info('[Geometry] Hidden helper IFC classes:', Object.fromEntries(
      [...hiddenEntityIds].map(([ifcClass, expressIds]) => [ifcClass, {
        entities: expressIds.size,
        filteredMeshes: filteredMeshCounts.get(ifcClass) ?? 0,
      }]),
    ));
    return { tinStatus, incomplete };
  } finally {
    pending.forEach(disposeMesh);
  }
}

startViewer();
