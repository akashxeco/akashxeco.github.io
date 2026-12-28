import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type {
  FeatureZone,
  PistonMetadata,
  RayProbeResult,
  SectionAxis,
  ViewPreset,
} from './types';

export interface ViewerCallbacks {
  onProgress: (pct: number, text: string) => void;
  onLoaded: (info: { loadMs: number; triangleCount: number }) => void;
  onError: (message: string) => void;
  onProbe: (result: RayProbeResult) => void;
}

interface DimensionCallout {
  id: string;
  label: string;
  a: THREE.Vector3;
  b: THREE.Vector3;
  offset: THREE.Vector3;
}

/**
 * CAD coordinate system (FreeCAD): Z-up (0..65 mm), X = wrist-pin axis, Y = thrust axis.
 * Three.js world coordinate system: Y-up via pistonMesh.rotation.x = -Math.PI / 2:
 *   cad(x, y, z) -> world(x, z, -y)
 *   world(wx, wy, wz) -> cad(wx, -wz, wy)
 */
function cadToWorld(x: number, y: number, z: number): THREE.Vector3 {
  return new THREE.Vector3(x, z, -y);
}

function worldToCad(v: THREE.Vector3): [number, number, number] {
  return [v.x, -v.z, v.y];
}

export class PistonViewer3D {
  private container: HTMLElement;
  private dimSvg: SVGSVGElement;
  private dimLabelsEl: HTMLElement;
  private callbacks: ViewerCallbacks;
  private metadata: PistonMetadata;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private raycaster = new THREE.Raycaster();
  private pointerDown = new THREE.Vector2();

  private pistonMesh: THREE.Mesh | null = null;
  private edgeLines: THREE.LineSegments | null = null;
  private gridHelper: THREE.GridHelper;
  private axesHelper: THREE.Group;
  private highlightGroup = new THREE.Group();
  private probeMarker: THREE.Group;
  private sectionPlaneVisual: THREE.Mesh;
  private clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);

  private sectionAxis: SectionAxis = 'off';
  private sectionPos = 0;
  private sectionFlip = false;
  private showSectionPlaneVis = false;
  private showDims = true;
  private activeZoneId: string | null = null;
  private dimensions: DimensionCallout[] = [];
  private dimLabelEls = new Map<string, HTMLDivElement>();
  private dimLineEls = new Map<string, SVGElement>();

  // Smooth camera transition state
  private animActive = false;
  private animStart = 0;
  private animDuration = 520;
  private camFrom = new THREE.Vector3();
  private camTo = new THREE.Vector3();
  private tgtFrom = new THREE.Vector3();
  private tgtTo = new THREE.Vector3();
  private rafId = 0;
  private resizeObserver: ResizeObserver;
  private disposed = false;

  // Center of the piston in Three.js world space
  private readonly modelCenter = new THREE.Vector3(0, 32.5, 0);

  constructor(
    container: HTMLElement,
    dimSvg: SVGSVGElement,
    dimLabelsEl: HTMLElement,
    metadata: PistonMetadata,
    callbacks: ViewerCallbacks,
  ) {
    this.container = container;
    this.dimSvg = dimSvg;
    this.dimLabelsEl = dimLabelsEl;
    this.metadata = metadata;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);
    this.camera = new THREE.PerspectiveCamera(36, width / height, 0.5, 2000);
    this.camera.position.set(148, 114, 156);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.localClippingEnabled = true;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    // Industrial studio reflection environment (zero external HDR network fetches!)
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    const envRT = pmrem.fromScene(roomEnv, 0.04);
    this.scene.environment = envRT.texture;
    roomEnv.dispose();
    pmrem.dispose();

    // Balanced studio lighting for brushed / forged 2618 aluminum
    const hemi = new THREE.HemisphereLight(0xdce8fa, 0x222938, 0.65);
    this.scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.9);
    keyLight.position.set(120, 180, 110);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 40;
    keyLight.shadow.camera.far = 420;
    const s = 80;
    keyLight.shadow.camera.left = -s;
    keyLight.shadow.camera.right = s;
    keyLight.shadow.camera.top = s;
    keyLight.shadow.camera.bottom = -s;
    keyLight.shadow.bias = -0.0005;
    this.scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0x9fc2f8, 0.85);
    fillLight.position.set(-140, 80, -90);
    this.scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xeef4ff, 1.05);
    rimLight.position.set(-60, 120, -150);
    this.scene.add(rimLight);

    const underFill = new THREE.DirectionalLight(0x8899b5, 0.65);
    underFill.position.set(40, -120, 60);
    this.scene.add(underFill);

    // Subtle gallery floor grid tuned to Apple Near-Black Tile 1 (#272729)
    this.gridHelper = new THREE.GridHelper(220, 22, 0x454549, 0x323236);
    this.gridHelper.position.y = -0.15;
    if (Array.isArray(this.gridHelper.material)) {
      this.gridHelper.material.forEach((m) => {
        m.transparent = true;
        m.opacity = 0.6;
      });
    } else {
      this.gridHelper.material.transparent = true;
      this.gridHelper.material.opacity = 0.6;
    }
    this.scene.add(this.gridHelper);

    // Signature single soft drop-shadow beneath the product resting on surface
    const floorMat = new THREE.ShadowMaterial({ opacity: 0.34 });
    const floor = new THREE.Mesh(new THREE.CircleGeometry(105, 64), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.12;
    floor.receiveShadow = true;
    this.scene.add(floor);

    // CAD coordinate axes triad at origin
    this.axesHelper = this.buildCadAxesTriad();
    this.scene.add(this.axesHelper);

    // Highlight overlay container
    this.scene.add(this.highlightGroup);

    // Section plane visual indicator (Apple Sky Link Blue #2997ff)
    const planeGeom = new THREE.PlaneGeometry(118, 96);
    const planeMat = new THREE.MeshBasicMaterial({
      color: 0x2997ff,
      transparent: true,
      opacity: 0.1,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const planeBorder = new THREE.LineSegments(
      new THREE.EdgesGeometry(planeGeom),
      new THREE.LineBasicMaterial({ color: 0x2997ff, transparent: true, opacity: 0.72 }),
    );
    this.sectionPlaneVisual = new THREE.Mesh(planeGeom, planeMat);
    this.sectionPlaneVisual.add(planeBorder);
    this.sectionPlaneVisual.visible = false;
    this.scene.add(this.sectionPlaneVisual);

    // Surface Raycaster probe marker
    this.probeMarker = this.buildProbeMarker();
    this.probeMarker.visible = false;
    this.scene.add(this.probeMarker);

    // OrbitControls
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = true;
    this.controls.screenSpacePanning = true;
    this.controls.minDistance = 42;
    this.controls.maxDistance = 420;
    this.controls.target.copy(this.modelCenter);
    this.controls.addEventListener('start', () => {
      this.animActive = false;
    });
    this.controls.update();

    // Pointer events for Raycaster click inspection
    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', this.handlePointerDown);
    dom.addEventListener('pointerup', this.handlePointerUp);

    // Build dimension overlay definitions from verified metadata
    this.initDimensions();

    // Responsive resize observer
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    this.animate();
  }

  private buildCadAxesTriad(): THREE.Group {
    const group = new THREE.Group();
    const len = 50;
    const origin = new THREE.Vector3(-42, 0, 40);
    // CAD X (wrist pin) -> world +X (red)
    group.add(new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), origin, len * 0.42, 0xef4444, 4.5, 2.2));
    // CAD Y (thrust) -> world -Z (green)
    group.add(new THREE.ArrowHelper(new THREE.Vector3(0, 0, -1), origin, len * 0.42, 0x22c55e, 4.5, 2.2));
    // CAD Z (height) -> world +Y (blue)
    group.add(new THREE.ArrowHelper(new THREE.Vector3(0, 1, 0), origin, len * 0.42, 0x3b82f6, 4.5, 2.2));
    return group;
  }

  private buildProbeMarker(): THREE.Group {
    const g = new THREE.Group();
    const dot = new THREE.Mesh(
      new THREE.SphereGeometry(1.1, 16, 16),
      new THREE.MeshBasicMaterial({ color: 0x2997ff, depthTest: false }),
    );
    dot.renderOrder = 999;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(1.9, 2.55, 28),
      new THREE.MeshBasicMaterial({
        color: 0x2997ff,
        side: THREE.DoubleSide,
        depthTest: false,
        transparent: true,
        opacity: 0.9,
      }),
    );
    ring.renderOrder = 998;
    const stem = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 0), 9, 0x2997ff, 2.4, 1.3);
    g.add(dot, ring, stem);
    return g;
  }

  private initDimensions(): void {
    const mp = this.metadata.measured_properties;
    const r = mp.piston_diameter_mm / 2;
    const h = mp.overall_height_mm;
    const pinZ = mp.pin_center_z_mm;
    const pinR = mp.wrist_pin_diameter_mm / 2;

    this.dimensions = [
      {
        id: 'bore',
        label: `Ø ${mp.piston_diameter_mm.toFixed(2)} mm`,
        a: cadToWorld(-r, 0, h),
        b: cadToWorld(r, 0, h),
        offset: new THREE.Vector3(0, 11, 0),
      },
      {
        id: 'height',
        label: `H ${h.toFixed(2)} mm`,
        a: cadToWorld(r, 0, 0),
        b: cadToWorld(r, 0, h),
        offset: new THREE.Vector3(14, 0, 0),
      },
      {
        id: 'comp',
        label: `CH ${mp.compression_height_mm.toFixed(2)} mm`,
        a: cadToWorld(-r, 0, pinZ),
        b: cadToWorld(-r, 0, h),
        offset: new THREE.Vector3(-14, 0, 0),
      },
      {
        id: 'pin',
        label: `Ø ${mp.wrist_pin_diameter_mm.toFixed(2)} mm`,
        a: cadToWorld(r - 4.8, -pinR, pinZ),
        b: cadToWorld(r - 4.8, pinR, pinZ),
        offset: new THREE.Vector3(10, -16, 0),
      },
    ];

    const ns = 'http://www.w3.org/2000/svg';
    this.dimSvg.innerHTML = '';
    this.dimLabelsEl.innerHTML = '';

    for (const d of this.dimensions) {
      const grp = document.createElementNS(ns, 'g');
      const main = document.createElementNS(ns, 'line');
      main.setAttribute('stroke', '#2997ff');
      main.setAttribute('stroke-width', '1.2');
      main.setAttribute('stroke-opacity', '0.88');
      const extA = document.createElementNS(ns, 'line');
      extA.setAttribute('stroke', '#2997ff');
      extA.setAttribute('stroke-width', '0.85');
      extA.setAttribute('stroke-opacity', '0.45');
      extA.setAttribute('stroke-dasharray', '3 3');
      const extB = document.createElementNS(ns, 'line');
      extB.setAttribute('stroke', '#2997ff');
      extB.setAttribute('stroke-width', '0.85');
      extB.setAttribute('stroke-opacity', '0.45');
      extB.setAttribute('stroke-dasharray', '3 3');
      const dotA = document.createElementNS(ns, 'circle');
      dotA.setAttribute('r', '2.3');
      dotA.setAttribute('fill', '#2997ff');
      const dotB = document.createElementNS(ns, 'circle');
      dotB.setAttribute('r', '2.3');
      dotB.setAttribute('fill', '#2997ff');
      grp.append(extA, extB, main, dotA, dotB);
      this.dimSvg.appendChild(grp);
      this.dimLineEls.set(d.id, grp);

      const lbl = document.createElement('div');
      lbl.className = 'dim-label';
      lbl.textContent = d.label;
      this.dimLabelsEl.appendChild(lbl);
      this.dimLabelEls.set(d.id, lbl);
    }
  }

  public async loadModel(): Promise<void> {
    const start = performance.now();
    this.callbacks.onProgress(10, `Fetching ${this.metadata.asset.mesh_file}…`);

    const loader = new STLLoader();
    const meshUrl = `${import.meta.env.BASE_URL}${this.metadata.asset.mesh_file.replace(/^\/+/, '')}`;
    try {
      const geometry = await new Promise<THREE.BufferGeometry>((resolve, reject) => {
        loader.load(
          meshUrl,
          (geom) => resolve(geom),
          (ev) => {
            if (ev.total > 0) {
              const pct = 12 + (ev.loaded / ev.total) * 76;
              this.callbacks.onProgress(
                pct,
                `Downloading STL (${(ev.loaded / 1024).toFixed(0)} / ${(ev.total / 1024).toFixed(0)} KB)`,
              );
            }
          },
          (err) => reject(err),
        );
      });

      this.callbacks.onProgress(92, 'Computing normals & forged aluminum shader…');
      geometry.computeVertexNormals();
      geometry.computeBoundingBox();

      const material = new THREE.MeshStandardMaterial({
        color: new THREE.Color(0xd2d8e2),
        metalness: 0.88,
        roughness: 0.25,
        envMapIntensity: 1.15,
        // DoubleSide reveals realistic interior walls when clipping section planes
        side: THREE.DoubleSide,
        clippingPlanes: [],
        clipShadows: true,
      });

      if (this.pistonMesh) {
        this.scene.remove(this.pistonMesh);
        this.pistonMesh.geometry.dispose();
        (this.pistonMesh.material as THREE.Material).dispose();
      }
      if (this.edgeLines) {
        this.edgeLines.geometry.dispose();
        (this.edgeLines.material as THREE.Material).dispose();
        this.edgeLines = null;
      }

      const mesh = new THREE.Mesh(geometry, material);
      mesh.name = 'Project_01_Performance_Piston_STL';
      // Map CAD Z-up to Three.js Y-up preserving exact mm scale
      mesh.rotation.x = -Math.PI / 2;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
      this.pistonMesh = mesh;

      // Crisp CAD feature-edge lines (hidden by default; user toggles "Edges")
      const edgesGeom = new THREE.EdgesGeometry(geometry, 26);
      const edgesMat = new THREE.LineBasicMaterial({
        color: 0x0f172a,
        transparent: true,
        opacity: 0.65,
        clippingPlanes: [],
      });
      this.edgeLines = new THREE.LineSegments(edgesGeom, edgesMat);
      this.edgeLines.visible = false;
      mesh.add(this.edgeLines);

      this.applySectionPlane();
      const loadMs = Math.round(performance.now() - start);
      const triCount = geometry.attributes.position
        ? Math.floor(geometry.attributes.position.count / 3)
        : this.metadata.asset.triangle_count;

      this.callbacks.onProgress(100, 'Ready');
      this.callbacks.onLoaded({ loadMs, triangleCount: triCount });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to fetch or parse STL mesh.';
      this.callbacks.onError(msg);
    }
  }

  public setViewPreset(preset: ViewPreset, instant = false): void {
    const t = this.modelCenter.clone();
    const aspect = Math.max(this.container.clientWidth, 1) / Math.max(this.container.clientHeight, 1);
    const mobileScale = aspect < 0.85 ? Math.min(1.85, 0.92 / Math.max(aspect, 0.42)) : 1.0;
    const d = 205 * mobileScale;
    let p: THREE.Vector3;
    switch (preset) {
      case 'front':
        p = new THREE.Vector3(0, 34, d);
        break;
      case 'rear':
        p = new THREE.Vector3(0, 34, -d);
        break;
      case 'right':
        p = new THREE.Vector3(d, 32.5, 0);
        break;
      case 'left':
        p = new THREE.Vector3(-d, 32.5, 0);
        break;
      case 'top':
        p = new THREE.Vector3(0, 32.5 + d, 0.01);
        break;
      case 'bottom':
        p = new THREE.Vector3(0, 32.5 - d, 0.01);
        break;
      case 'iso':
      default:
        p = new THREE.Vector3(148 * mobileScale, 114 * mobileScale, 156 * mobileScale);
        break;
    }
    this.animateCameraTo(p, t, instant);
  }

  public resetCamera(): void {
    this.clearFeatureHighlight();
    this.setViewPreset('iso', false);
  }

  public animateCameraTo(pos: THREE.Vector3, target: THREE.Vector3, instant = false): void {
    if (instant) {
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.controls.update();
      this.animActive = false;
      return;
    }
    this.camFrom.copy(this.camera.position);
    this.camTo.copy(pos);
    this.tgtFrom.copy(this.controls.target);
    this.tgtTo.copy(target);
    this.animStart = performance.now();
    this.animActive = true;
  }

  public setSection(axis: SectionAxis, posMm: number, flip: boolean, showPlane: boolean): void {
    this.sectionAxis = axis;
    this.sectionPos = posMm;
    this.sectionFlip = flip;
    this.showSectionPlaneVis = showPlane;
    this.applySectionPlane();
  }

  private applySectionPlane(): void {
    if (!this.pistonMesh) return;
    const mat = this.pistonMesh.material as THREE.MeshStandardMaterial;
    const edgeMat = this.edgeLines?.material as THREE.LineBasicMaterial | undefined;

    if (this.sectionAxis === 'off') {
      mat.clippingPlanes = [];
      if (edgeMat) edgeMat.clippingPlanes = [];
      this.sectionPlaneVisual.visible = false;
      mat.needsUpdate = true;
      return;
    }

    const sign = this.sectionFlip ? 1 : -1;
    let normal: THREE.Vector3;
    let point: THREE.Vector3;

    if (this.sectionAxis === 'x') {
      // CAD X == world X
      normal = new THREE.Vector3(sign, 0, 0);
      point = new THREE.Vector3(this.sectionPos, 32.5, 0);
      this.sectionPlaneVisual.rotation.set(0, Math.PI / 2, 0);
    } else if (this.sectionAxis === 'y') {
      // CAD Y == world -Z
      normal = new THREE.Vector3(0, 0, -sign);
      point = new THREE.Vector3(0, 32.5, -this.sectionPos);
      this.sectionPlaneVisual.rotation.set(0, 0, 0);
    } else {
      // CAD Z == world Y
      normal = new THREE.Vector3(0, sign, 0);
      point = new THREE.Vector3(0, this.sectionPos, 0);
      this.sectionPlaneVisual.rotation.set(Math.PI / 2, 0, 0);
    }

    this.clipPlane.setFromNormalAndCoplanarPoint(normal, point);
    mat.clippingPlanes = [this.clipPlane];
    if (edgeMat) edgeMat.clippingPlanes = [this.clipPlane];
    this.sectionPlaneVisual.position.copy(point);
    this.sectionPlaneVisual.visible = this.showSectionPlaneVis;
    mat.needsUpdate = true;
  }

  public setShowEdges(show: boolean): void {
    if (this.edgeLines) this.edgeLines.visible = show;
  }

  public setShowGrid(show: boolean): void {
    this.gridHelper.visible = show;
  }

  public setShowAxes(show: boolean): void {
    this.axesHelper.visible = show;
  }

  public setShowDims(show: boolean): void {
    this.showDims = show;
    this.dimSvg.style.display = show ? 'block' : 'none';
    this.dimLabelsEl.style.display = show ? 'block' : 'none';
  }

  public highlightFeatureZone(zone: FeatureZone): void {
    this.clearFeatureHighlight();
    this.activeZoneId = zone.id;

    const { x, y, z } = zone.cad_box;
    const wx = Math.abs(x[1] - x[0]);
    const wy = Math.abs(z[1] - z[0]); // CAD Z -> world Y
    const wz = Math.abs(y[1] - y[0]); // CAD Y -> world Z
    const cx = 0.5 * (x[0] + x[1]);
    const cy = 0.5 * (z[0] + z[1]);
    const cz = -0.5 * (y[0] + y[1]);

    // Use subtle cylindrical band for full-revolution zones, box for localized boss/ribs
    if (zone.id === 'crown' || zone.id === 'rings' || zone.id === 'skirt') {
      const cylGeom = new THREE.CylinderGeometry(43.9, 43.9, wy, 64, 1, true);
      const cylMat = new THREE.MeshBasicMaterial({
        color: 0x2997ff,
        transparent: true,
        opacity: 0.14,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const cyl = new THREE.Mesh(cylGeom, cylMat);
      cyl.position.set(0, cy, 0);
      const topRing = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(
          Array.from({ length: 65 }, (_, i) => {
            const a = (i / 64) * Math.PI * 2;
            return new THREE.Vector3(Math.cos(a) * 44.1, wy / 2, Math.sin(a) * 44.1);
          }),
        ),
        new THREE.LineBasicMaterial({ color: 0x2997ff, transparent: true, opacity: 0.9 }),
      );
      const botRing = topRing.clone();
      botRing.position.y = -wy / 2;
      topRing.position.y = wy / 2;
      cyl.add(topRing, botRing);
      this.highlightGroup.add(cyl);
    } else {
      const boxGeom = new THREE.BoxGeometry(wx, wy, wz);
      const wire = new THREE.LineSegments(
        new THREE.EdgesGeometry(boxGeom),
        new THREE.LineBasicMaterial({ color: 0x2997ff, transparent: true, opacity: 0.9 }),
      );
      wire.position.set(cx, cy, cz);
      const fill = new THREE.Mesh(
        boxGeom,
        new THREE.MeshBasicMaterial({
          color: 0x2997ff,
          transparent: true,
          opacity: 0.09,
          depthWrite: false,
        }),
      );
      fill.position.set(cx, cy, cz);
      this.highlightGroup.add(wire, fill);
    }

    this.animateCameraTo(
      new THREE.Vector3(...zone.camera.pos),
      new THREE.Vector3(...zone.camera.target),
      false,
    );
  }

  public clearFeatureHighlight(): void {
    this.activeZoneId = null;
    while (this.highlightGroup.children.length > 0) {
      const child = this.highlightGroup.children.pop()!;
      child.traverse((obj) => {
        if ((obj as THREE.Mesh).geometry) (obj as THREE.Mesh).geometry.dispose();
        const m = (obj as THREE.Mesh).material;
        if (m) {
          if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
          else m.dispose();
        }
      });
    }
  }

  public getActiveZoneId(): string | null {
    return this.activeZoneId;
  }

  public captureScreenshot(): string {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }

  private handlePointerDown = (ev: PointerEvent): void => {
    this.pointerDown.set(ev.clientX, ev.clientY);
  };

  private handlePointerUp = (ev: PointerEvent): void => {
    if (!this.pistonMesh || ev.button !== 0) return;
    const moveDist = Math.hypot(ev.clientX - this.pointerDown.x, ev.clientY - this.pointerDown.y);
    if (moveDist > 5) return; // Ignore orbit drags

    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((ev.clientX - rect.left) / rect.width) * 2 - 1,
      -((ev.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObject(this.pistonMesh, false);

    // Filter out points clipped away by the active section plane
    const visibleHit = hits.find((h) => {
      if (this.sectionAxis === 'off') return true;
      return this.clipPlane.distanceToPoint(h.point) >= -0.05;
    });
    if (!visibleHit) return;

    const ptWorld = visibleHit.point.clone();
    const nWorld = (visibleHit.face?.normal ?? new THREE.Vector3(0, 1, 0))
      .clone()
      .transformDirection(this.pistonMesh.matrixWorld)
      .normalize();

    const cadPt = worldToCad(ptWorld);
    const cadN = worldToCad(nWorld);
    const radialMm = Math.hypot(cadPt[0], cadPt[1]);

    const zone = this.classifyCadPoint(cadPt, radialMm);

    // Position precision marker reticle on surface
    this.probeMarker.visible = true;
    this.probeMarker.position.copy(ptWorld);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), nWorld);
    this.probeMarker.quaternion.copy(q);

    this.callbacks.onProbe({
      cadPoint: [cadPt[0], cadPt[1], cadPt[2]],
      cadNormal: [cadN[0], cadN[1], cadN[2]],
      radialMm,
      zoneId: zone.id,
      zoneLabel: zone.label,
    });
  };

  private classifyCadPoint(cad: [number, number, number], r: number): { id: string; label: string } {
    const [x, y, z] = cad;
    if (z >= 62.6 && r <= 31.5) return { id: 'crown', label: 'Combustion Bowl (Crown)' };
    if (z >= 63.8) return { id: 'crown', label: 'Crown Squish Deck' };
    if (z >= 55.0 && r >= 39.0) return { id: 'rings', label: 'Ring Pack / Top Land' };
    if (z >= 46.3 && z < 55.5 && r >= 38.8) return { id: 'rings', label: 'Ring Groove / Land' };
    if (z >= 49.3 && z <= 55.3 && r < 34.8) return { id: 'ribs', label: 'Underside Crown / Rib Web' };
    if (Math.hypot(y, z - 29.0) <= 13.0 && Math.abs(x) >= 12.0) return { id: 'pin_bore', label: 'Wrist-Pin Bore (Ø 22 mm)' };
    if (Math.abs(x) >= 12.2 && Math.abs(y) <= 17.5 && z >= 12.0 && z <= 55.5) return { id: 'pin_bore', label: 'Pin Support Boss' };
    if (z < 46.3) return { id: 'skirt', label: 'Cylindrical Skirt' };
    return { id: 'crown', label: 'Piston Body Surface' };
  }

  private updateDimensionsOverlay(): void {
    if (!this.showDims) return;
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (width <= 0 || height <= 0) return;

    this.dimSvg.setAttribute('viewBox', `0 0 ${width} ${height}`);

    const project = (v: THREE.Vector3): { x: number; y: number; ok: boolean } => {
      const p = v.clone().project(this.camera);
      return {
        x: (p.x * 0.5 + 0.5) * width,
        y: (-p.y * 0.5 + 0.5) * height,
        ok: p.z >= -1 && p.z <= 1,
      };
    };

    const viewDir = new THREE.Vector3().subVectors(this.camera.position, this.controls.target).normalize();
    const isPlanView = Math.abs(viewDir.y) > 0.9;

    for (const d of this.dimensions) {
      const grp = this.dimLineEls.get(d.id);
      const lbl = this.dimLabelEls.get(d.id);
      if (!grp || !lbl) continue;

      if (isPlanView && d.id !== 'bore') {
        grp.style.display = 'none';
        lbl.style.display = 'none';
        continue;
      }

      const a2 = d.a.clone().add(d.offset);
      const b2 = d.b.clone().add(d.offset);
      const pA = project(d.a);
      const pB = project(d.b);
      const pA2 = project(a2);
      const pB2 = project(b2);
      const show = pA2.ok && pB2.ok;

      grp.style.display = show ? 'inline' : 'none';
      lbl.style.display = show ? 'block' : 'none';
      if (!show) continue;

      const [extA, extB, main, dotA, dotB] = grp.children;
      extA.setAttribute('x1', pA.x.toFixed(1));
      extA.setAttribute('y1', pA.y.toFixed(1));
      extA.setAttribute('x2', pA2.x.toFixed(1));
      extA.setAttribute('y2', pA2.y.toFixed(1));

      extB.setAttribute('x1', pB.x.toFixed(1));
      extB.setAttribute('y1', pB.y.toFixed(1));
      extB.setAttribute('x2', pB2.x.toFixed(1));
      extB.setAttribute('y2', pB2.y.toFixed(1));

      main.setAttribute('x1', pA2.x.toFixed(1));
      main.setAttribute('y1', pA2.y.toFixed(1));
      main.setAttribute('x2', pB2.x.toFixed(1));
      main.setAttribute('y2', pB2.y.toFixed(1));

      dotA.setAttribute('cx', pA2.x.toFixed(1));
      dotA.setAttribute('cy', pA2.y.toFixed(1));
      dotB.setAttribute('cx', pB2.x.toFixed(1));
      dotB.setAttribute('cy', pB2.y.toFixed(1));

      lbl.style.left = `${((pA2.x + pB2.x) * 0.5).toFixed(1)}px`;
      lbl.style.top = `${((pA2.y + pB2.y) * 0.5).toFixed(1)}px`;
    }
  }

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(this.container.clientWidth, 1);
    const height = Math.max(this.container.clientHeight, 1);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  private animate = (): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.animate);

    if (this.animActive) {
      const t = Math.min((performance.now() - this.animStart) / this.animDuration, 1);
      const ease = 1 - Math.pow(1 - t, 3);
      this.camera.position.lerpVectors(this.camFrom, this.camTo, ease);
      this.controls.target.lerpVectors(this.tgtFrom, this.tgtTo, ease);
      if (t >= 1) this.animActive = false;
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.updateDimensionsOverlay();
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.removeEventListener('pointerup', this.handlePointerUp);
    this.controls.dispose();
    this.renderer.dispose();
  }
}
