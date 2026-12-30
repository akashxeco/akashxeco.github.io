import './cad-workspace.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { CompMeta, FeaIndex, FeaMeshEntry, KinMeta, TelemetryData } from './furyTypes';
import { scientificColor, svgLineChart, svgPVChart } from './engineeringCharts';

type RenderMode = 'solid' | 'edges' | 'wireframe' | 'transparent' | 'xray';
type CamPreset = 'iso' | 'front' | 'rear' | 'left' | 'right' | 'top' | 'bottom';
type DataTab = 'kin' | 'thermo' | 'fea' | 'audit';
type FeaField = 'vm' | 'disp';

interface Measurement {
  p1: THREE.Vector3;
  p2: THREE.Vector3;
  line: THREE.Line;
  m1: THREE.Mesh;
  m2: THREE.Mesh;
  distMm: number;
  dxMm: number;
  dyMm: number;
  dzMm: number;
}

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const XRAY_NAMES = new Set([
  'EngineBlock', 'CylinderHead_Left', 'CylinderHead_Right',
  'ValveCover_Left', 'ValveCover_Right', 'FrontCover', 'IntakeManifold', 'DrySumpPan',
]);

function valveLiftM(thetaDeg: number, firingDeg: number, kind: 'intake' | 'exhaust'): number {
  const thRel = ((thetaDeg - firingDeg) % 720 + 720) % 720;
  const start = kind === 'intake' ? 345 : 120;
  const end = kind === 'intake' ? 595 : 380;
  const maxL = kind === 'intake' ? 0.0192 : 0.0180;
  if (thRel < start || thRel > end) return 0;
  const u = (thRel - start) / (end - start);
  return maxL * 0.5 * (1 - Math.cos(2 * Math.PI * u));
}

function strokeCode(thetaDeg: number, firingDeg: number): { code: string; cls: string } {
  const t = ((thetaDeg - firingDeg) % 720 + 720) % 720;
  if (t < 180) return { code: 'PWR', cls: 'pwr' };
  if (t < 360) return { code: 'EXH', cls: '' };
  if (t < 540) return { code: 'INT', cls: '' };
  return { code: 'CMP', cls: 'cmp' };
}

function makeHatchTexture(dark: boolean): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = dark ? '#34383d' : '#b7bec6';
  ctx.fillRect(0, 0, 64, 64);
  ctx.strokeStyle = dark ? 'rgba(195,217,243,0.42)' : 'rgba(29,78,137,0.38)';
  ctx.lineWidth = 2;
  for (let i = -64; i <= 128; i += 10) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 64, 64);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(16, 16);
  return tex;
}

class CADWorkspace {
  private mount: HTMLElement;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private controls: OrbitControls;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private pointerDownPos = new THREE.Vector2();

  private grid: THREE.GridHelper;
  private axesGroup = new THREE.Group();
  private bboxHelper: THREE.Box3Helper | null = null;

  private furyRoot = new THREE.Group();
  private pistonRoot = new THREE.Group();
  private feaRoot = new THREE.Group();
  private measGroup = new THREE.Group();
  private capGroup = new THREE.Group();
  private guideMesh: THREE.Mesh;

  private meshes = new Map<string, THREE.Mesh>();
  private edgeLines = new Map<string, THREE.LineSegments>();
  private stencilBackMeshes: THREE.Mesh[] = [];
  private stencilFrontMeshes: THREE.Mesh[] = [];
  private capMesh: THREE.Mesh;
  private capMat: THREE.MeshStandardMaterial;
  private pistonMesh: THREE.Mesh | null = null;

  private meta: Record<string, CompMeta> = {};
  private eng = { r_m: 0.04765, L_m: 0.1556, deck_m: 0.2347, cam_z_m: 0.134 };
  private cylFiring: Record<number, number> = { 1: 0, 8: 90, 7: 180, 2: 270, 6: 360, 5: 450, 4: 540, 3: 630 };

  private telemetry: TelemetryData | null = null;
  private feaIndex: FeaIndex | null = null;
  private feaBuffer: ArrayBuffer | null = null;
  private activeFeaKey: string | null = null;
  private feaField: FeaField = 'vm';
  private feaMeshObj: THREE.Mesh | null = null;

  private activeProject: 'fury' | 'piston' = 'fury';
  private pistonLoaded = false;

  // Motion state
  private playing = true;
  private dir = 1;
  private rpm = 2400;
  private speedScale = 0.020;
  private thetaDeg = 0;

  // Explode & subsystem multipliers
  private explodeTarget = 0;
  private explodeFactor = 0;
  private subsysOn: Record<string, boolean> = {
    structure: true, rotating: true, valvetrain: true, turbo: true, systems: true,
  };

  // Visual modes
  private renderMode: RenderMode = 'solid';
  private selectedName: string | null = null;
  private isolated = false;
  private dark = true;
  private showAxes = true;
  private showGrid = true;
  private showBBox = false;
  private showDims = false;

  // Section planes (Three.js world meters: X = lateral, Y = vertical, Z = -FC_Y)
  private secOn = { x: false, y: false, z: false, rot: false };
  private secFlip = { x: 1, y: 1, z: 1, rot: 1 };
  private secValMm = { x: 0, y: 180, z: -270, rotOff: 0, rotAz: 35, rotTilt: 0 };
  private secCapsOn = true;
  private secGuideOn = true;
  private activePlanes: THREE.Plane[] = [];
  private planeX = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
  private planeY = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0.18);
  private planeZ = new THREE.Plane(new THREE.Vector3(0, 0, -1), -0.27);
  private planeRot = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);

  // Measure tool
  private measureActive = false;
  private pendingPoint: THREE.Vector3 | null = null;
  private pendingMarker: THREE.Mesh | null = null;
  private measurements: Measurement[] = [];

  // Smooth camera transition
  private camGoalPos: THREE.Vector3 | null = null;
  private camGoalTarget: THREE.Vector3 | null = null;

  // Data tab
  private activeTab: DataTab = 'kin';
  private lastT = performance.now();
  private lastHudT = 0;

  constructor(mount: HTMLElement) {
    this.mount = mount;
    const w = Math.max(mount.clientWidth, 320);
    const h = Math.max(mount.clientHeight, 320);

    this.scene.background = new THREE.Color(0x0a0a0b);
    this.camera = new THREE.PerspectiveCamera(34, w / h, 0.01, 25);
    this.camera.position.set(1.22, 0.72, 1.34);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.localClippingEnabled = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    mount.appendChild(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(2.5, 3.8, 2.6);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight(0xc3d9f3, 1.0);
    rim.position.set(-2.6, 1.6, -2.2);
    this.scene.add(rim);
    const fill = new THREE.AmbientLight(0xffffff, 0.18);
    this.scene.add(fill);

    this.grid = new THREE.GridHelper(3.4, 34, 0x2a2a2e, 0x1a1a1d);
    this.grid.position.y = -0.22;
    this.scene.add(this.grid);

    this.buildAxes();
    this.scene.add(this.axesGroup);
    this.scene.add(this.furyRoot);
    this.scene.add(this.pistonRoot);
    this.scene.add(this.feaRoot);
    this.scene.add(this.measGroup);
    this.pistonRoot.visible = false;
    this.feaRoot.visible = false;

    // Stencil cap plane (renders solid hatched cut surfaces on primary active plane)
    this.capMat = new THREE.MeshStandardMaterial({
      map: makeHatchTexture(true),
      metalness: 0.35,
      roughness: 0.55,
      side: THREE.DoubleSide,
      stencilWrite: true,
      stencilRef: 0,
      stencilFunc: THREE.NotEqualStencilFunc,
      stencilFail: THREE.ZeroStencilOp,
      stencilZFail: THREE.ZeroStencilOp,
      stencilZPass: THREE.ZeroStencilOp,
    });
    this.capMesh = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 3.2), this.capMat);
    this.capMesh.renderOrder = 3;
    this.capMesh.visible = false;
    this.capGroup.add(this.capMesh);
    this.scene.add(this.capGroup);

    // Translucent plane guide frame
    const gMat = new THREE.MeshBasicMaterial({
      color: 0xc3d9f3, transparent: true, opacity: 0.06, side: THREE.DoubleSide, depthWrite: false,
    });
    this.guideMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.5), gMat);
    const gEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(this.guideMesh.geometry),
      new THREE.LineBasicMaterial({ color: 0xc3d9f3, transparent: true, opacity: 0.48 }),
    );
    this.guideMesh.add(gEdges);
    this.guideMesh.visible = false;
    this.scene.add(this.guideMesh);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.minDistance = 0.08;
    this.controls.maxDistance = 5.0;
    this.controls.target.set(0, 0.09, -0.27);
    this.controls.update();
    this.controls.addEventListener('start', () => {
      this.camGoalPos = null;
      this.camGoalTarget = null;
    });

    this.buildCylStrip();
    this.bindUI();
    window.addEventListener('resize', () => this.onResize());
    window.addEventListener('keydown', (e) => this.onKey(e));
    this.renderer.domElement.addEventListener('pointerdown', (e) => {
      this.pointerDownPos.set(e.clientX, e.clientY);
    });
    this.renderer.domElement.addEventListener('pointerup', (e) => {
      if (Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y) < 5) {
        this.pick(e);
      }
    });

    this.loadFury();
    this.loadTelemetry();
    requestAnimationFrame((t) => this.loop(t));
  }

  private buildAxes() {
    const origin = new THREE.Vector3(-0.55, -0.22, 0.15);
    const len = 0.24;
    const mk = (dir: THREE.Vector3, col: number) =>
      new THREE.ArrowHelper(dir, origin, len, col, 0.032, 0.016);
    this.axesGroup.add(mk(new THREE.Vector3(1, 0, 0), 0xc75a4e)); // +X lateral
    this.axesGroup.add(mk(new THREE.Vector3(0, 1, 0), 0x5fa657)); // +Z vertical (FreeCAD)
    this.axesGroup.add(mk(new THREE.Vector3(0, 0, -1), 0xc3d9f3)); // +Y longitudinal (FreeCAD)
  }

  private buildCylStrip() {
    const strip = document.getElementById('cyl-strip');
    if (!strip) return;
    strip.innerHTML = '';
    for (let c = 1; c <= 8; c++) {
      const div = document.createElement('div');
      div.className = 'cyl-cell';
      div.id = `cyl-cell-${c}`;
      div.innerHTML = `C${c}<br><span>—</span>`;
      strip.appendChild(div);
    }
  }

  private async loadFury() {
    this.setLoader(true, 'LOADING FREECAD GEOMETRY', 8);
    try {
      const res = await fetch('./models/fury-v8-kinematic-meta.json');
      const data = (await res.json()) as KinMeta;
      this.eng = data.engine;
      this.meta = data.components;
      for (const info of Object.values(this.meta)) {
        if (info.cyl && info.firing_deg !== undefined) {
          this.cylFiring[info.cyl] = info.firing_deg;
        }
      }
    } catch {
      this.setLoader(true, 'METADATA LOAD FAILED', 0);
      return;
    }

    const loader = new GLTFLoader();
    loader.load(
      './models/fury-v8-kinematic.glb',
      (gltf) => {
        try {
          // Collect meshes FIRST so attachStencilPass() never mutates children during traverse()!
          const found: THREE.Mesh[] = [];
          gltf.scene.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh && !obj.userData.isStencil && !obj.userData.isEdge) {
              found.push(obj as THREE.Mesh);
            }
          });
          for (const m of found) {
            if (m.material instanceof THREE.MeshStandardMaterial) {
              const c = m.material.clone();
              c.envMapIntensity = 1.18;
              c.clippingPlanes = this.activePlanes;
              c.clipShadows = false;
              m.material = c;
            }
            this.meshes.set(m.name, m);
            this.attachStencilPass(m);
          }
          this.furyRoot.add(gltf.scene);
          this.buildTree();
          this.applyKinematics(0);
          this.updateSectionPlanes();
          this.updateHUD(true);
          this.setView('iso', true);
          this.setLoader(false, '', 100);
        } catch (err) {
          console.error('Fury V8 scene setup error:', err);
          const msg = err instanceof Error ? err.message : 'SETUP ERROR';
          this.setLoader(true, `CAD INIT ERROR: ${msg.slice(0, 48).toUpperCase()}`, 0);
        }
      },
      (evt) => {
        if (evt.total > 0) {
          this.setLoader(true, 'STREAMING KINEMATIC CAD GLB', Math.min(98, Math.round((evt.loaded / evt.total) * 88) + 10));
        }
      },
      (err) => {
        console.error('GLB load error:', err);
        this.setLoader(true, 'GLB LOAD FAILED', 0);
      },
    );
  }

  private attachStencilPass(mesh: THREE.Mesh) {
    const base = {
      depthWrite: false,
      depthTest: false,
      colorWrite: false,
      stencilWrite: true,
      stencilFunc: THREE.AlwaysStencilFunc,
      clippingPlanes: this.activePlanes,
    };
    const backMat = new THREE.MeshBasicMaterial({
      ...base,
      side: THREE.BackSide,
      stencilFail: THREE.IncrementWrapStencilOp,
      stencilZFail: THREE.IncrementWrapStencilOp,
      stencilZPass: THREE.IncrementWrapStencilOp,
    });
    const frontMat = new THREE.MeshBasicMaterial({
      ...base,
      side: THREE.FrontSide,
      stencilFail: THREE.DecrementWrapStencilOp,
      stencilZFail: THREE.DecrementWrapStencilOp,
      stencilZPass: THREE.DecrementWrapStencilOp,
    });
    const bm = new THREE.Mesh(mesh.geometry, backMat);
    bm.renderOrder = 1;
    bm.userData.isStencil = true;
    bm.visible = false;
    const fm = new THREE.Mesh(mesh.geometry, frontMat);
    fm.renderOrder = 1;
    fm.userData.isStencil = true;
    fm.visible = false;
    mesh.add(bm);
    mesh.add(fm);
    this.stencilBackMeshes.push(bm);
    this.stencilFrontMeshes.push(fm);
  }

  private async loadTelemetry() {
    try {
      const r = await fetch('./models/fury-v8-telemetry.json');
      if (r.ok) {
        this.telemetry = (await r.json()) as TelemetryData;
        if (document.getElementById('drawer-data')?.classList.contains('open')) {
          this.renderDataTab();
        }
      }
    } catch {
      // Telemetry optional if offline missing
    }
  }

  private async ensureFeaLoaded(): Promise<boolean> {
    if (this.feaIndex && this.feaBuffer) return true;
    this.setLoader(true, 'LOADING CALCULIX FRD MESHES', 25);
    try {
      const [ir, br] = await Promise.all([
        fetch('./models/fury-v8-fea-index.json'),
        fetch('./models/fury-v8-fea-pack.bin'),
      ]);
      if (!ir.ok || !br.ok) throw new Error('HTTP');
      this.feaIndex = (await ir.json()) as FeaIndex;
      this.feaBuffer = await br.arrayBuffer();
      this.setLoader(false, '', 100);
      return true;
    } catch {
      this.setLoader(false, 'FEA PACK MISSING', 0);
      return false;
    }
  }

  private async showFeaMesh(key: string) {
    const ok = await this.ensureFeaLoaded();
    if (!ok || !this.feaIndex || !this.feaBuffer) return;
    const entry = this.feaIndex.meshes[key];
    if (!entry) return;

    this.activeFeaKey = key;
    if (this.feaMeshObj) {
      this.feaRoot.remove(this.feaMeshObj);
      this.feaMeshObj.geometry.dispose();
      (this.feaMeshObj.material as THREE.Material).dispose();
      this.feaMeshObj = null;
    }

    const vCount = entry.vertex_count;
    const tCount = entry.tri_count;
    const pos = new Float32Array(this.feaBuffer, entry.offsets.pos, vCount * 3);
    const scalars = new Float32Array(
      this.feaBuffer,
      this.feaField === 'vm' ? entry.offsets.vm : entry.offsets.disp,
      vCount,
    );
    const idx = new Uint32Array(this.feaBuffer, entry.offsets.idx, tCount * 3);

    // Clamp display ceiling at p99 for stress (avoids pin-hole singularity drowning the whole part in blue)
    const maxScale =
      this.feaField === 'vm' ? Math.max(entry.vm_p99_mpa, entry.vm_p95_mpa * 1.1, 1) : Math.max(entry.disp_max_mm, 0.001);
    const colors = new Float32Array(vCount * 3);
    for (let i = 0; i < vCount; i++) {
      const [r, g, b] = scientificColor(scalars[i] / maxScale);
      colors[i * 3] = r;
      colors[i * 3 + 1] = g;
      colors[i * 3 + 2] = b;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos.slice(), 3));
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geom.setIndex(new THREE.BufferAttribute(idx.slice(), 1));
    geom.computeVertexNormals();
    geom.computeBoundingSphere();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      metalness: 0.12,
      roughness: 0.45,
      side: THREE.DoubleSide,
      clippingPlanes: this.activePlanes,
    });
    this.feaMeshObj = new THREE.Mesh(geom, mat);
    this.feaMeshObj.name = `FEA_${entry.key}`;
    this.feaRoot.add(this.feaMeshObj);

    this.furyRoot.visible = false;
    this.pistonRoot.visible = false;
    this.feaRoot.visible = true;
    this.capMesh.visible = false;

    this.updateFeaColorbar(entry, maxScale);
    this.updateBanner();
    this.frameObject(this.feaMeshObj, true);
    this.renderDataTab();
  }

  private exitFeaMode() {
    this.activeFeaKey = null;
    this.feaRoot.visible = false;
    this.furyRoot.visible = this.activeProject === 'fury';
    this.pistonRoot.visible = this.activeProject === 'piston';
    document.getElementById('fea-colorbar')?.classList.add('hidden');
    this.updateSectionPlanes();
    this.updateBanner();
    this.setView('iso', false);
    this.renderDataTab();
  }

  private updateFeaColorbar(entry: FeaMeshEntry, maxScale: number) {
    const cb = document.getElementById('fea-colorbar');
    if (!cb) return;
    cb.classList.remove('hidden');
    cb.classList.toggle('shifted', document.getElementById('drawer-data')?.classList.contains('open') ?? false);
    const set = (id: string, txt: string) => {
      const el = document.getElementById(id);
      if (el) el.textContent = txt;
    };
    if (this.feaField === 'vm') {
      set('cb-title', 'VON MISES (MPa)');
      set('cb-max', `${maxScale.toFixed(0)}+`);
      set('cb-p99', `${(maxScale * 0.67).toFixed(0)}`);
      set('cb-p95', `${(maxScale * 0.33).toFixed(0)}`);
      set('cb-min', '0');
      set('cb-meta', `Peak node:\n${entry.vm_max_mpa.toFixed(0)} MPa\nSF p95: ${entry.sf_p95.toFixed(2)}`);
    } else {
      set('cb-title', 'DISP. (mm)');
      set('cb-max', `${entry.disp_max_mm.toFixed(3)}`);
      set('cb-p99', `${(entry.disp_max_mm * 0.67).toFixed(3)}`);
      set('cb-p95', `${(entry.disp_max_mm * 0.33).toFixed(3)}`);
      set('cb-min', '0.000');
      set('cb-meta', `${entry.etype}\n${entry.elements_total.toLocaleString()} el`);
    }
  }

  private async ensurePistonLoaded() {
    if (this.pistonLoaded) return;
    this.setLoader(true, 'LOADING 86 MM PISTON STL', 25);
    const stl = new STLLoader();
    stl.load(
      './assets/piston.stl',
      (geom) => {
        geom.computeVertexNormals();
        geom.center();
        geom.scale(0.004, 0.004, 0.004);
        const mat = new THREE.MeshStandardMaterial({
          color: 0xc8ccd2, metalness: 0.9, roughness: 0.24, clippingPlanes: this.activePlanes,
        });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.name = 'Piston86mm';
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.y = 0.06;
        this.pistonRoot.add(mesh);
        this.pistonMesh = mesh;
        this.pistonLoaded = true;
        this.setLoader(false, '', 100);
      },
      undefined,
      () => this.setLoader(false, 'STL ERROR', 0),
    );
  }

  /** EXACT finite-rod 720° slider-crank kinematics + 0.5× cam + 16 OHV valves + spinning turbo wheels */
  private applyKinematics(thetaDeg: number) {
    const r = this.eng.r_m;
    const L = this.eng.L_m;
    const thRad = thetaDeg * DEG2RAD;
    const ef = this.explodeFactor;

    for (const [name, m] of this.meshes.entries()) {
      const info = this.meta[name];
      if (!info) continue;
      const gf = this.subsysOn[info.group] ? ef : 0;
      const ex = info.explode[0] * gf;
      const ey = info.explode[1] * gf;
      const ez = info.explode[2] * gf;

      if (!info.moving) {
        m.position.set(info.home[0] + ex, info.home[1] + ey, info.home[2] + ez);
        continue;
      }

      if (info.kind === 'crank') {
        m.position.set(info.home[0] + ex, info.home[1] + ey, info.home[2] + ez);
        m.rotation.set(0, 0, -thRad);
      } else if (info.kind === 'cam') {
        m.position.set(info.home[0] + ex, info.home[1] + ey, info.home[2] + ez);
        m.rotation.set(0, 0, -thRad * 0.5);
      } else if (info.kind === 'turbo_wheel') {
        m.position.set(info.home[0] + ex, info.home[1] + ey, info.home[2] + ez);
        m.rotation.set(0, 0, -thRad * 4.2);
      } else if (info.kind === 'piston') {
        const beta = 45 * (info.bank ?? 1) * DEG2RAD;
        const phi = (thetaDeg + (info.pin_phase ?? 0)) * DEG2RAD;
        const alpha = phi - beta;
        const s = r * Math.cos(alpha) + Math.sqrt(L * L - Math.pow(r * Math.sin(alpha), 2));
        m.position.set(s * Math.sin(beta) + ex, s * Math.cos(beta) + ey, -(info.cyl_y ?? 0) + ez);
        m.rotation.set(0, 0, -beta);
      } else if (info.kind === 'conrod') {
        const beta = 45 * (info.bank ?? 1) * DEG2RAD;
        const phi = (thetaDeg + (info.pin_phase ?? 0)) * DEG2RAD;
        const alpha = phi - beta;
        const xc = r * Math.sin(phi);
        const yc = r * Math.cos(phi);
        const s = r * Math.cos(alpha) + Math.sqrt(L * L - Math.pow(r * Math.sin(alpha), 2));
        const xw = s * Math.sin(beta);
        const yw = s * Math.cos(beta);
        const gamma = Math.atan2(xw - xc, yw - yc);
        m.position.set(xc + ex, yc + ey, -(info.cyl_y ?? 0) + ez);
        m.rotation.set(0, 0, -gamma);
      } else if (info.kind === 'valve') {
        const beta = 45 * (info.bank ?? 1) * DEG2RAD;
        const lift = valveLiftM(thetaDeg, info.firing_deg ?? 0, info.vkind ?? 'intake');
        const sv = this.eng.deck_m + 0.002 - lift;
        m.position.set(sv * Math.sin(beta) + ex, sv * Math.cos(beta) + ey, -(info.cyl_y ?? 0) + ez);
        m.rotation.set(0, 0, -beta);
      }
    }
    this.updateBBox();
  }

  private cyl1Kinematics(thetaDeg: number, rpm: number) {
    const r = this.eng.r_m;
    const L = this.eng.L_m;
    const beta = 45 * DEG2RAD;
    const phi = thetaDeg * DEG2RAD;
    const alpha = phi - beta;
    const sinA = Math.sin(alpha);
    const cosA = Math.cos(alpha);
    const q = Math.sqrt(L * L - r * r * sinA * sinA);
    const s = r * cosA + q;
    const omega = (2 * Math.PI * rpm) / 60;
    const ds_da = -r * sinA - (r * r * sinA * cosA) / q;
    const v = ds_da * omega;
    const d2s_da2 =
      -r * cosA -
      (r * r * (cosA * cosA - sinA * sinA) * q + (r ** 4 * sinA * sinA * cosA * cosA) / q) / (q * q);
    const a = d2s_da2 * omega * omega;
    const gamma = Math.asin((r * sinA) / L) * RAD2DEG;
    return { sMm: s * 1000, vMs: v, aG: a / 9.80665, gammaDeg: gamma };
  }

  private updateSectionPlanes() {
    this.activePlanes.length = 0;

    if (this.secOn.x) {
      this.planeX.normal.set(-this.secFlip.x, 0, 0);
      this.planeX.constant = this.secFlip.x * (this.secValMm.x * 0.001);
      this.activePlanes.push(this.planeX);
    }
    if (this.secOn.y) {
      this.planeY.normal.set(0, -this.secFlip.y, 0);
      this.planeY.constant = this.secFlip.y * (this.secValMm.y * 0.001);
      this.activePlanes.push(this.planeY);
    }
    if (this.secOn.z) {
      this.planeZ.normal.set(0, 0, -this.secFlip.z);
      this.planeZ.constant = this.secFlip.z * (this.secValMm.z * 0.001);
      this.activePlanes.push(this.planeZ);
    }
    if (this.secOn.rot) {
      const az = this.secValMm.rotAz * DEG2RAD;
      const tilt = this.secValMm.rotTilt * DEG2RAD;
      const n = new THREE.Vector3(
        Math.cos(tilt) * Math.sin(az),
        Math.sin(tilt),
        Math.cos(tilt) * Math.cos(az),
      ).normalize().multiplyScalar(-this.secFlip.rot);
      this.planeRot.normal.copy(n);
      this.planeRot.constant = this.secFlip.rot * (this.secValMm.rotOff * 0.001);
      this.activePlanes.push(this.planeRot);
    }

    // Update materials on every CAD mesh (keeps clipPlanes array reference live!)
    const showStencil =
      this.secCapsOn &&
      this.activePlanes.length >= 1 &&
      !this.activeFeaKey &&
      this.activeProject === 'fury' &&
      this.renderMode === 'solid';

    const primary = this.activePlanes[0] ?? null;

    if (showStencil && primary) {
      // Align cap plane & guide plane directly onto primary active cutting plane
      const ptOnPlane = primary.normal.clone().multiplyScalar(-primary.constant);
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), primary.normal);
      this.capMesh.position.copy(ptOnPlane);
      this.capMesh.quaternion.copy(quat);
      // Clip the cap itself against any OTHER active planes for clean multi-plane sections
      this.capMat.clippingPlanes = this.activePlanes.slice(1);
      this.capMesh.visible = true;
    } else {
      this.capMesh.visible = false;
    }

    if (this.secGuideOn && primary) {
      const ptOnPlane = primary.normal.clone().multiplyScalar(-primary.constant);
      const quat = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), primary.normal);
      this.guideMesh.position.copy(ptOnPlane);
      this.guideMesh.quaternion.copy(quat);
      this.guideMesh.visible = true;
    } else {
      this.guideMesh.visible = false;
    }

    for (const bm of this.stencilBackMeshes) bm.visible = showStencil && (bm.parent?.visible ?? true);
    for (const fm of this.stencilFrontMeshes) fm.visible = showStencil && (fm.parent?.visible ?? true);

    if (this.pistonMesh?.material instanceof THREE.MeshStandardMaterial) {
      this.pistonMesh.material.clippingPlanes = this.activePlanes;
    }
    if (this.feaMeshObj?.material instanceof THREE.MeshStandardMaterial) {
      this.feaMeshObj.material.clippingPlanes = this.activePlanes;
    }
  }

  private applyRenderMode() {
    const showEdges = this.renderMode === 'edges';
    for (const [name, m] of this.meshes.entries()) {
      if (!(m.material instanceof THREE.MeshStandardMaterial)) continue;
      const mat = m.material;
      mat.wireframe = this.renderMode === 'wireframe';

      if (this.renderMode === 'transparent') {
        mat.transparent = true;
        mat.opacity = 0.28;
        mat.depthWrite = false;
      } else if (this.renderMode === 'xray' && XRAY_NAMES.has(name)) {
        mat.transparent = true;
        mat.opacity = name === 'EngineBlock' ? 0.22 : 0.16;
        mat.depthWrite = false;
      } else {
        mat.transparent = false;
        mat.opacity = 1.0;
        mat.depthWrite = true;
      }

      if (showEdges && !this.edgeLines.has(name)) {
        const eg = new THREE.EdgesGeometry(m.geometry, 28);
        const lm = new THREE.LineBasicMaterial({
          color: this.dark ? 0xc3d9f3 : 0x1d4e89, transparent: true, opacity: 0.42, clippingPlanes: this.activePlanes,
        });
        const ls = new THREE.LineSegments(eg, lm);
        ls.userData.isEdge = true;
        m.add(ls);
        this.edgeLines.set(name, ls);
      }
      const edge = this.edgeLines.get(name);
      if (edge) {
        edge.visible = showEdges;
        (edge.material as THREE.LineBasicMaterial).clippingPlanes = this.activePlanes;
      }
    }

    if (this.pistonMesh?.material instanceof THREE.MeshStandardMaterial) {
      this.pistonMesh.material.wireframe = this.renderMode === 'wireframe';
      this.pistonMesh.material.transparent = this.renderMode === 'transparent';
      this.pistonMesh.material.opacity = this.renderMode === 'transparent' ? 0.35 : 1.0;
    }

    this.updateSectionPlanes();
    document.querySelectorAll('#render-mode-group [data-render]').forEach((b) => {
      b.classList.toggle('active', (b as HTMLElement).dataset.render === this.renderMode);
    });
    document.getElementById('q-xray')?.classList.toggle('active', this.renderMode === 'xray');
  }

  private updateBBox() {
    if (this.bboxHelper) {
      this.scene.remove(this.bboxHelper);
      this.bboxHelper.dispose();
      this.bboxHelper = null;
    }
    if (!this.showBBox) return;
    const box = new THREE.Box3();
    if (this.activeFeaKey && this.feaMeshObj) {
      box.setFromObject(this.feaMeshObj);
    } else if (this.activeProject === 'piston' && this.pistonMesh) {
      box.setFromObject(this.pistonMesh);
    } else if (this.selectedName && this.meshes.has(this.selectedName)) {
      box.setFromObject(this.meshes.get(this.selectedName)!);
    } else {
      box.setFromObject(this.furyRoot);
    }
    if (!box.isEmpty()) {
      this.bboxHelper = new THREE.Box3Helper(box, new THREE.Color(this.dark ? 0xc3d9f3 : 0x1d4e89));
      this.scene.add(this.bboxHelper);
    }
  }

  private selectPart(name: string | null) {
    if (this.selectedName && this.meshes.has(this.selectedName)) {
      const prev = this.meshes.get(this.selectedName)!;
      if (prev.material instanceof THREE.MeshStandardMaterial) {
        prev.material.emissive.setHex(0x000000);
      }
    }
    this.selectedName = name;
    document.querySelectorAll('.tree-item').forEach((el) => {
      el.classList.toggle('active', (el as HTMLElement).dataset.part === name);
    });

    if (!name || !this.meta[name]) {
      const bboxTxt = this.computeObjBBoxText(this.furyRoot);
      this.setInfo(
        'ASSEMBLY REFERENCE', 'Project Fury V8', 'AXE-15-RC2', 'RC2_Rev04',
        '64 PARTS / 103,788 TRIS', 'CAD Vol × ρ (280 kg pub. ref.)', bboxTxt, '90° V8 Master',
        '90° twin-turbocharged V8 research digital twin. Crank r = 47.65 mm, rod L = 155.60 mm, raised cam at 134 mm (0.5× crank). Click any part in 3D or the component tree.',
      );
      this.updateBBox();
      return;
    }

    const m = this.meshes.get(name)!;
    if (m.material instanceof THREE.MeshStandardMaterial) {
      m.material.emissive.setHex(this.dark ? 0x1c3a5f : 0x123257);
    }
    const info = this.meta[name];
    const rel = info.kind === 'conrod'
      ? `Crankpin ${info.pin_phase ?? 0}° ↔ Piston Cyl ${info.cyl}`
      : info.kind === 'piston'
        ? `Bank ${info.bank === -1 ? 'L (-45°)' : 'R (+45°)'} · Cyl ${info.cyl}`
        : info.kind === 'valve'
          ? `${info.vkind} · Firing ${info.firing_deg}°`
          : info.kind === 'cam'
            ? '0.5× crank speed (central OHV)'
            : info.kind === 'turbo_wheel'
              ? 'Independent turbine/comp shaft'
              : info.group.toUpperCase();
    this.setInfo(
      info.group.toUpperCase(), info.name, info.id, info.revision,
      info.moving ? 'ACTIVE MECHANISM' : 'STATIC', info.mass,
      this.computeObjBBoxText(m), rel, info.function,
    );
    this.updateBBox();
    this.openDrawer('drawer-info');
  }

  private computeObjBBoxText(obj: THREE.Object3D): string {
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return '—';
    const s = box.getSize(new THREE.Vector3()).multiplyScalar(1000);
    // FreeCAD coords: X, Z(height), Y(length)
    return `${s.x.toFixed(1)} × ${s.z.toFixed(1)} × ${s.y.toFixed(1)}`;
  }

  private setInfo(
    kicker: string, name: string, id: string, rev: string,
    motion: string, mass: string, bbox: string, rel: string, desc: string,
  ) {
    const set = (k: string, v: string) => { const el = document.getElementById(k); if (el) el.textContent = v; };
    set('info-kicker', kicker); set('info-name', name); set('info-id', id); set('info-rev', rev);
    set('info-motion', motion); set('info-mass', mass); set('info-bbox', bbox); set('info-rel', rel); set('info-desc', desc);
  }

  private buildTree() {
    const list = document.getElementById('tree-list');
    if (!list) return;
    list.innerHTML = '';
    const groups: Record<string, string[]> = { structure: [], rotating: [], valvetrain: [], turbo: [], systems: [] };
    for (const [k, v] of Object.entries(this.meta)) {
      (groups[v.group] ?? groups.systems).push(k);
    }
    const labels: Record<string, string> = {
      structure: 'Structure', rotating: 'Rotating & Reciprocating',
      valvetrain: 'OHV Valvetrain (16×)', turbo: 'Twin Turbochargers', systems: 'Induction & Aux',
    };
    for (const [g, names] of Object.entries(groups)) {
      if (!names.length) continue;
      const gh = document.createElement('div');
      gh.className = 'tree-group';
      gh.textContent = labels[g] ?? g;
      list.appendChild(gh);
      for (const n of names) {
        const row = document.createElement('div');
        row.className = 'tree-item';
        row.dataset.part = n;
        const lbl = document.createElement('span');
        lbl.textContent = this.meta[n].name;
        const eye = document.createElement('button');
        eye.type = 'button';
        eye.className = 'tree-eye';
        eye.textContent = 'HIDE';
        eye.onclick = (e) => {
          e.stopPropagation();
          const mesh = this.meshes.get(n);
          if (!mesh) return;
          mesh.visible = !mesh.visible;
          eye.textContent = mesh.visible ? 'HIDE' : 'SHOW';
          this.updateSectionPlanes();
        };
        row.onclick = () => this.selectPart(n);
        row.appendChild(lbl);
        row.appendChild(eye);
        list.appendChild(row);
      }
    }
  }

  private pick(ev: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);

    let targets: THREE.Object3D[] = [];
    if (this.activeFeaKey && this.feaMeshObj) {
      targets = [this.feaMeshObj];
    } else if (this.activeProject === 'piston' && this.pistonMesh) {
      targets = [this.pistonMesh];
    } else {
      targets = Array.from(this.meshes.values()).filter((m) => m.visible);
    }

    const hits = this.raycaster.intersectObjects(targets, false).filter((h) => {
      if (h.object.userData.isStencil || h.object.userData.isEdge) return false;
      // Ignore hits on the clipped-away half of active GPU planes
      return this.activePlanes.every((pl) => pl.distanceToPoint(h.point) >= -0.0005);
    });
    if (!hits.length) return;
    const hit = hits[0];

    // Record surface pick point & normal in FreeCAD coords (mm)
    const p = hit.point;
    const pickEl = document.getElementById('info-pick');
    if (pickEl) {
      const nrm = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : new THREE.Vector3(0, 1, 0);
      pickEl.textContent =
        `Pt (mm): X ${(p.x * 1000).toFixed(1)}, Y ${(-p.z * 1000).toFixed(1)}, Z ${(p.y * 1000).toFixed(1)}\n` +
        `Nrm: (${nrm.x.toFixed(2)}, ${(-nrm.z).toFixed(2)}, ${nrm.y.toFixed(2)})`;
    }

    if (this.measureActive) {
      this.addMeasurePoint(p.clone());
      return;
    }

    if (this.activeProject === 'fury' && !this.activeFeaKey) {
      this.selectPart(hit.object.name);
    }
  }

  private addMeasurePoint(pt: THREE.Vector3) {
    const mkDot = (pos: THREE.Vector3) => {
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(0.008, 12, 12),
        new THREE.MeshBasicMaterial({ color: 0xc3d9f3, depthTest: false }),
      );
      m.position.copy(pos);
      m.renderOrder = 10;
      this.measGroup.add(m);
      return m;
    };

    if (!this.pendingPoint) {
      this.pendingPoint = pt;
      this.pendingMarker = mkDot(pt);
      this.updateBanner();
      return;
    }

    const p1 = this.pendingPoint;
    const p2 = pt;
    const m1 = this.pendingMarker!;
    const m2 = mkDot(p2);
    const geom = new THREE.BufferGeometry().setFromPoints([p1, p2]);
    const line = new THREE.Line(geom, new THREE.LineBasicMaterial({ color: 0xc3d9f3, depthTest: false }));
    line.renderOrder = 9;
    this.measGroup.add(line);

    const d = p1.distanceTo(p2) * 1000;
    const dx = Math.abs(p2.x - p1.x) * 1000;
    const dy = Math.abs((-p2.z) - (-p1.z)) * 1000;
    const dz = Math.abs(p2.y - p1.y) * 1000;
    this.measurements.push({ p1, p2, line, m1, m2, distMm: d, dxMm: dx, dyMm: dy, dzMm: dz });
    this.pendingPoint = null;
    this.pendingMarker = null;
    this.renderMeasureList();
    this.updateBanner();
  }

  private clearMeasurements() {
    for (const ms of this.measurements) {
      this.measGroup.remove(ms.line, ms.m1, ms.m2);
      ms.line.geometry.dispose();
    }
    this.measurements = [];
    if (this.pendingMarker) {
      this.measGroup.remove(this.pendingMarker);
      this.pendingMarker = null;
    }
    this.pendingPoint = null;
    this.renderMeasureList();
    this.updateBanner();
  }

  private renderMeasureList() {
    const el = document.getElementById('measure-list');
    if (!el) return;
    el.innerHTML = this.measurements
      .map(
        (m, i) =>
          `<div class="meas-item">M${i + 1}: ${m.distMm.toFixed(1)} mm (ΔX ${m.dxMm.toFixed(1)}, ΔY ${m.dyMm.toFixed(1)}, ΔZ ${m.dzMm.toFixed(1)})</div>`,
      )
      .join('');
  }

  private updateOverlays() {
    const w = this.mount.clientWidth;
    const h = this.mount.clientHeight;
    const proj = (v: THREE.Vector3) => {
      const p = v.clone().project(this.camera);
      if (p.z < -1 || p.z > 1) return null;
      return { x: (p.x * 0.5 + 0.5) * w, y: (-p.y * 0.5 + 0.5) * h };
    };

    // 2-Point measurement SVG labels
    const mo = document.getElementById('measure-overlay');
    if (mo) {
      const col = this.dark ? '#c3d9f3' : '#1d4e89';
      const bg = this.dark ? 'rgba(0,0,0,0.82)' : 'rgba(255,255,255,0.92)';
      mo.innerHTML = this.measurements
        .map((ms, i) => {
          const mid = proj(ms.p1.clone().add(ms.p2).multiplyScalar(0.5));
          if (!mid) return '';
          const txt = `M${i + 1} · ${ms.distMm.toFixed(1)} mm`;
          return `<rect x="${mid.x - 48}" y="${mid.y - 11}" width="96" height="18" fill="${bg}" stroke="${col}" stroke-width="0.9"/>
                  <text x="${mid.x}" y="${mid.y + 1.5}" text-anchor="middle" fill="${col}" font-size="9.5" font-family="JetBrains Mono, monospace">${txt}</text>`;
        })
        .join('');
    }

    // Reference dimension annotation pins
    const dmo = document.getElementById('dim-overlay');
    if (dmo) {
      if (!this.showDims || this.activeProject !== 'fury' || this.activeFeaKey) {
        dmo.innerHTML = '';
        return;
      }
      const pins: Array<[THREE.Vector3, string]> = [
        [new THREE.Vector3(0.20, 0.20, -0.05), 'BORE Ø104.8 mm'],
        [new THREE.Vector3(0.0, 0.0, -0.05), 'STROKE 95.3 mm'],
        [new THREE.Vector3(0.26, 0.26, -0.25), 'DECK 234.7 mm (est.)'],
        [new THREE.Vector3(0.0, 0.134, 0.02), 'CAM Z 134.0 mm'],
        [new THREE.Vector3(-0.34, 0.22, -0.25), '90° V-ANGLE'],
      ];
      const fg = this.dark ? '#ffffff' : '#111113';
      const lineC = this.dark ? '#c3d9f3' : '#1d4e89';
      const bg = this.dark ? 'rgba(0,0,0,0.78)' : 'rgba(255,255,255,0.88)';
      dmo.innerHTML = pins
        .map(([pt, label]) => {
          const s = proj(pt);
          if (!s) return '';
          const tw = label.length * 6.1 + 14;
          return `<circle cx="${s.x}" cy="${s.y}" r="2.8" fill="${lineC}"/>
                  <line x1="${s.x}" y1="${s.y}" x2="${s.x + 12}" y2="${s.y - 12}" stroke="${lineC}" stroke-width="0.9"/>
                  <rect x="${s.x + 12}" y="${s.y - 23}" width="${tw}" height="17" fill="${bg}" stroke="${lineC}" stroke-width="0.7"/>
                  <text x="${s.x + 19}" y="${s.y - 11.5}" fill="${fg}" font-size="8.8" font-family="JetBrains Mono, monospace">${label}</text>`;
        })
        .join('');
    }
  }

  private updateBanner() {
    const b = document.getElementById('mode-banner');
    const txt = document.getElementById('mode-banner-text');
    const act = document.getElementById('mode-banner-action');
    if (!b || !txt || !act) return;

    if (this.activeFeaKey && this.feaIndex) {
      const e = this.feaIndex.meshes[this.activeFeaKey];
      txt.textContent = `CALCULIX FEA · ${e.title.toUpperCase()} (${this.feaField === 'vm' ? 'VON MISES MPa' : 'DISP. mm'})`;
      act.textContent = 'EXIT FEA';
      b.classList.remove('hidden');
    } else if (this.measureActive) {
      txt.textContent = this.pendingPoint ? 'MEASURE · PICK POINT 2 OF 2 ON GEOMETRY' : 'MEASURE · PICK POINT 1 OF 2 ON GEOMETRY';
      act.textContent = 'DONE';
      b.classList.remove('hidden');
    } else {
      b.classList.add('hidden');
    }
  }

  private frameObject(obj: THREE.Object3D, instant: boolean) {
    const box = new THREE.Box3().setFromObject(obj);
    if (box.isEmpty()) return;
    const ctr = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.05);
    const dist = maxDim * 2.1;
    const pos = ctr.clone().add(new THREE.Vector3(dist * 0.72, dist * 0.45, dist * 0.78));
    if (instant) {
      this.controls.target.copy(ctr);
      this.camera.position.copy(pos);
      this.controls.update();
    } else {
      this.camGoalTarget = ctr;
      this.camGoalPos = pos;
    }
  }

  private setView(cam: CamPreset, instant = false) {
    let tgt = new THREE.Vector3(0, 0.09, -0.27);
    let pos = new THREE.Vector3(1.18, 0.68, 1.05);

    if (this.activeFeaKey && this.feaMeshObj) {
      this.frameObject(this.feaMeshObj, instant);
      return;
    }

    if (this.activeProject === 'piston') {
      tgt = new THREE.Vector3(0, 0.06, 0);
      const mp: Record<CamPreset, [number, number, number]> = {
        iso: [0.46, 0.34, 0.48], front: [0, 0.08, 0.62], rear: [0, 0.08, -0.62],
        left: [-0.62, 0.08, 0], right: [0.62, 0.08, 0], top: [0, 0.68, 0.01], bottom: [0, -0.56, 0.01],
      };
      pos = new THREE.Vector3(...mp[cam]);
    } else {
      const mp: Record<CamPreset, [number, number, number]> = {
        iso: [1.18, 0.68, 1.05], front: [0, 0.14, 1.55], rear: [0, 0.14, -2.05],
        left: [-1.75, 0.16, -0.27], right: [1.75, 0.16, -0.27], top: [0, 1.95, -0.26], bottom: [0, -1.75, -0.26],
      };
      pos = new THREE.Vector3(...mp[cam]);
    }

    if (instant) {
      this.controls.target.copy(tgt);
      this.camera.position.copy(pos);
      this.controls.update();
    } else {
      this.camGoalTarget = tgt;
      this.camGoalPos = pos;
    }
  }

  private renderDataTab() {
    const el = document.getElementById('data-content');
    if (!el) return;
    const t = this.telemetry;
    const curTheta = ((this.thetaDeg % 720) + 720) % 720;

    if (this.activeTab === 'kin') {
      const k = this.cyl1Kinematics(curTheta, this.rpm);
      const mbd = t?.mbd_summary;
      el.innerHTML = `
        <div class="kpi-grid">
          <div class="kpi-cell"><div class="kpi-val">${curTheta.toFixed(0)}°</div><div class="kpi-lbl">Crank Angle θ</div></div>
          <div class="kpi-cell"><div class="kpi-val">${k.sMm.toFixed(1)} mm</div><div class="kpi-lbl">Cyl 1 Pin Dist s</div></div>
          <div class="kpi-cell"><div class="kpi-val">${k.vMs.toFixed(1)} m/s</div><div class="kpi-lbl">Piston Velocity</div></div>
          <div class="kpi-cell"><div class="kpi-val">${k.aG.toFixed(0)} g</div><div class="kpi-lbl">Piston Accel.</div></div>
          <div class="kpi-cell"><div class="kpi-val">${k.gammaDeg.toFixed(1)}°</div><div class="kpi-lbl">ConRod Angle γ</div></div>
          <div class="kpi-cell"><div class="kpi-val">${this.rpm}</div><div class="kpi-lbl">Engine Speed RPM</div></div>
        </div>
        ${
          t
            ? svgLineChart({ x: t.mbd_arrays.theta, y: t.mbd_arrays.piston_s_mm, xLabel: 'Crank Angle (deg)', yLabel: 'Piston s (mm)', cursorX: curTheta }) +
              svgLineChart({ x: t.mbd_arrays.theta, y: t.mbd_arrays.pin_force_kn, xLabel: 'Crank Angle (deg)', yLabel: 'Cyl 1 Pin Force (kN, 8k rpm)', cursorX: curTheta })
            : ''
        }
        <p class="note-serif">
          Finite-rod equation: s = r·cos(α) + √(L² − r²·sin²(α)), r = 47.65 mm, L = 155.60 mm. Firing order 1-8-7-2-6-5-4-3 (assumed LS cross-plane).
          ${mbd ? `8,000 rpm MBD: ${mbd.peak_piston_acc_g.toFixed(0)} g peak, ${mbd.peak_rod_pin_kn.toFixed(2)} kN net rod-pin load, ${mbd.energy_balance_err_pct}% 720° energy balance err., min valve-piston ${mbd.min_in_clearance_mm}/${mbd.min_ex_clearance_mm} mm.` : ''}
        </p>
      `;
    } else if (this.activeTab === 'thermo') {
      if (!t) {
        el.innerHTML = `<p class="note-serif">Thermodynamic JSON loading...</p>`;
        return;
      }
      const ts = t.thermo_summary;
      el.innerHTML = `
        <div class="kpi-grid">
          <div class="kpi-cell"><div class="kpi-val">${ts.power_brk_bhp.toFixed(0)} bhp</div><div class="kpi-lbl">0D Sim @ 8k (2,031 pub.)</div></div>
          <div class="kpi-cell"><div class="kpi-val">${ts.p_peak_bar.toFixed(1)} bar</div><div class="kpi-lbl">Peak Cylinder P</div></div>
          <div class="kpi-cell"><div class="kpi-val">${ts.imep_bar.toFixed(1)} bar</div><div class="kpi-lbl">IMEP / BMEP ${ts.bmep_bar.toFixed(1)}</div></div>
          <div class="kpi-cell"><div class="kpi-val">${ts.eta_brk_pct.toFixed(1)}%</div><div class="kpi-lbl">Brake Thermal Eff.</div></div>
        </div>
        ${svgLineChart({ x: t.thermo_cycle.theta, y: t.thermo_cycle.P_bar, xLabel: 'Crank Angle (deg)', yLabel: 'Cylinder P (bar, 8k)', cursorX: curTheta })}
        ${svgPVChart(t.thermo_cycle.V_cc, t.thermo_cycle.P_bar)}
        ${svgLineChart({
          x: t.rpm_sweep.map((r) => r.rpm),
          y: t.rpm_sweep.map((r) => r.bhp),
          y2: t.rpm_sweep.map((r) => r.torque_nm),
          xLabel: 'Engine Speed (rpm)',
          yLabel: 'Sim bhp (solid) / Nm (dash)',
          refLineY: 2031,
          refLabel: '2,031 bhp pub.',
        })}
        ${svgLineChart({
          x: t.turbo_transient.t_s,
          y: t.turbo_transient.boost_psi,
          xLabel: 'Time (s) — Mean-Value Lumped',
          yLabel: 'Boost (psi, no 3D CFD)',
        })}
        <p class="note-serif">
          Simulated 0D Wiebe E85 cycle (+6.15% vs published 2,031 bhp; not tuned to match). Turbo curve is a mean-value Precision 76/80 lumped model — 3D CFD was NOT executed.
        </p>
      `;
    } else if (this.activeTab === 'fea') {
      const items = [
        ['conrod_171kn', 'ConRod Rev02 · -171.05 kN', 'Al 7075-T6 · p95 SF 1.22 / p99 SF 0.80 FAIL'],
        ['conrod_131kn', 'ConRod Rev02 · -131.33 kN', 'Al 7075-T6 · p95 SF 1.58 / p99 SF 1.04'],
        ['piston', 'Piston Rev01 · -169.06 kN', '2618-T6 Al · SF 2.12 hot (250°C)'],
        ['crankshaft', 'Crankshaft Rev01 · -131.33 kN', '4340 Steel · p95 SF 38.02 single-pin'],
        ['block_submodel', 'Block Bulkhead #1 Submodel', 'Cast Iron · SF 7.34 (full block failed Gmsh)'],
        ['head_submodel', 'Head Chamber #1 Submodel', 'A356-T6 Al · SF 15.31 (full head failed Gmsh)'],
      ];
      const matRows = (t?.rc2_conrod_materials ?? [])
        .map(
          (m) => `<tr>
            <td>${m.material}</td>
            <td>${m.sf_y_p99.toFixed(2)}</td>
            <td class="${m.pass_goodman ? 'tag-pass' : 'tag-fail'}">${m.goodman_sf_p95.toFixed(2)} ${m.pass_goodman ? 'PASS' : 'FAIL'}</td>
          </tr>`,
        )
        .join('');
      const modalList =
        this.activeFeaKey && this.feaIndex?.meshes[this.activeFeaKey]?.modal_hz?.length
          ? `<div class="sec-block"><div class="drawer-subhead">MODAL FREQUENCIES (HZ)</div>
             <div class="mono-block">${this.feaIndex.meshes[this.activeFeaKey].modal_hz.map((f, i) => `M${i + 1}: ${f.toFixed(1)}`).join(' · ')}</div></div>`
          : '';
      const activeNote =
        this.activeFeaKey && this.feaIndex?.meshes[this.activeFeaKey]
          ? `<div class="sec-block"><div class="drawer-subhead">ACTIVE SOLVE NOTE</div>
             <p class="note-serif">${this.feaIndex.meshes[this.activeFeaKey].note}</p></div>`
          : '';

      el.innerHTML = `
        <div class="preset-row mb-8" style="margin-bottom:10px">
          <button type="button" class="pill-btn-xs ${this.feaField === 'vm' ? 'active' : ''}" id="fea-fld-vm">STRESS (MPa)</button>
          <button type="button" class="pill-btn-xs ${this.feaField === 'disp' ? 'active' : ''}" id="fea-fld-disp">DISP. (mm)</button>
          ${this.activeFeaKey ? `<button type="button" class="pill-btn-xs" id="fea-exit-btn">BACK TO V8</button>` : ''}
        </div>
        <div class="fea-btn-list">
          ${items
            .map(
              ([k, title, sub]) => `<button type="button" class="fea-item-btn ${this.activeFeaKey === k ? 'active' : ''}" data-fea="${k}">
                <span class="fea-item-title">${title}</span>
                <span class="fea-item-sub">${sub}</span>
              </button>`,
            )
            .join('')}
        </div>
        ${activeNote}
        ${modalList}
        <div class="sec-block">
          <div class="drawer-subhead">RC2_REV03 CONROD GOODMAN FATIGUE (-171 kN)</div>
          <table class="data-table">
            <thead><tr><th>MATERIAL</th><th>SFy p99</th><th>GOODMAN p95</th></tr></thead>
            <tbody>${matRows}</tbody>
          </table>
        </div>
        <p class="note-serif mt-8">Real CalculiX 2.23 .frd exterior surface contours. Not synthetic heatmaps.</p>
      `;

      el.querySelectorAll<HTMLButtonElement>('[data-fea]').forEach((b) => {
        b.addEventListener('click', () => this.showFeaMesh(b.dataset.fea!));
      });
      el.querySelector('#fea-fld-vm')?.addEventListener('click', () => {
        this.feaField = 'vm';
        if (this.activeFeaKey) this.showFeaMesh(this.activeFeaKey);
        else this.renderDataTab();
      });
      el.querySelector('#fea-fld-disp')?.addEventListener('click', () => {
        this.feaField = 'disp';
        if (this.activeFeaKey) this.showFeaMesh(this.activeFeaKey);
        else this.renderDataTab();
      });
      el.querySelector('#fea-exit-btn')?.addEventListener('click', () => this.exitFeaMode());
    } else if (this.activeTab === 'audit') {
      const m = t?.meta;
      el.innerHTML = `
        <div class="kpi-grid">
          <div class="kpi-cell"><div class="kpi-val">${m ? m.displacement_calc_cc.toFixed(1) : '6577.0'} cc</div><div class="kpi-lbl">Calc. (vs ~6,555 prompt)</div></div>
          <div class="kpi-cell"><div class="kpi-val">${t?.rc2_cad_audit.pairs_clear ?? '17/17'}</div><div class="kpi-lbl">RC2 Static Pairs Clear</div></div>
        </div>
        ${(t?.limitations ?? [])
          .map(
            (lim) => `<div class="lim-card">
              <div class="lim-head">
                <span class="lim-id">${lim.id} · ${lim.title}</span>
                <span class="lim-status">${lim.status}</span>
              </div>
              <p class="note-serif">${lim.detail}</p>
            </div>`,
          )
          .join('')}
      `;
    }
  }

  private syncDrawerChrome() {
    const lefts = ['drawer-tree', 'drawer-section', 'drawer-tools'];
    const anyLeft = lefts.some((d) => document.getElementById(d)?.classList.contains('open'));
    document.getElementById('project-stamp')?.classList.toggle('dim', anyLeft);
    document.querySelectorAll<HTMLButtonElement>('[data-drawer]').forEach((b) => {
      b.classList.toggle('active', document.getElementById(b.dataset.drawer!)?.classList.contains('open') ?? false);
    });
    const cb = document.getElementById('fea-colorbar');
    if (cb && !cb.classList.contains('hidden')) {
      cb.classList.toggle('shifted', document.getElementById('drawer-data')?.classList.contains('open') ?? false);
    }
  }

  private openDrawer(id: string | null) {
    const lefts = ['drawer-tree', 'drawer-section', 'drawer-tools'];
    const rights = ['drawer-info', 'drawer-data'];
    const target = id ? document.getElementById(id) : null;
    if (!target) {
      [...lefts, ...rights].forEach((d) => document.getElementById(d)?.classList.remove('open'));
    } else {
      const wasOpen = target.classList.contains('open');
      const group = lefts.includes(id!) ? lefts : rights;
      group.forEach((d) => document.getElementById(d)?.classList.remove('open'));
      if (!wasOpen) target.classList.add('open');
    }
    this.syncDrawerChrome();
    if (document.getElementById('drawer-data')?.classList.contains('open')) {
      this.renderDataTab();
    }
  }

  private setTheme(dark: boolean) {
    this.dark = dark;
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    this.scene.background = new THREE.Color(dark ? 0x0a0a0b : 0xececef);
    this.scene.remove(this.grid);
    this.grid = new THREE.GridHelper(3.4, 34, dark ? 0x2a2a2e : 0xbec0c7, dark ? 0x1a1a1d : 0xd9dade);
    this.grid.position.y = -0.22;
    this.grid.visible = this.showGrid;
    this.scene.add(this.grid);
    this.capMat.map = makeHatchTexture(dark);
    this.capMat.needsUpdate = true;
    const bt = document.getElementById('btn-theme');
    if (bt) bt.textContent = dark ? 'LIGHT' : 'DARK';
    this.updateBBox();
  }

  private setLoader(show: boolean, label: string, pct: number) {
    document.getElementById('cad-loader')?.classList.toggle('hidden', !show);
    const l = document.getElementById('loader-label'); if (l && label) l.textContent = label;
    const p = document.getElementById('loader-pct'); if (p) p.textContent = `${pct}%`;
  }

  private stepAngle(deltaDeg: number) {
    this.playing = false;
    const bp = document.getElementById('btn-play');
    if (bp) { bp.classList.remove('active'); bp.textContent = 'PLAY'; }
    this.thetaDeg = (this.thetaDeg + deltaDeg + 720) % 720;
    this.applyKinematics(this.thetaDeg);
    this.updateHUD(true);
  }

  private updateHUD(forceData = false) {
    const t = ((this.thetaDeg % 720) + 720) % 720;
    const a = document.getElementById('val-angle'); if (a) a.textContent = `${Math.round(t)}°`;
    const s = document.getElementById('scrub-angle') as HTMLInputElement | null; if (s) s.value = String(Math.round(t));

    for (let c = 1; c <= 8; c++) {
      const cell = document.getElementById(`cyl-cell-${c}`);
      if (!cell) continue;
      const st = strokeCode(t, this.cylFiring[c] ?? 0);
      cell.className = `cyl-cell ${st.cls}`;
      const sp = cell.querySelector('span');
      if (sp) sp.textContent = st.code;
    }

    if (forceData && this.activeTab === 'kin' && document.getElementById('drawer-data')?.classList.contains('open')) {
      this.renderDataTab();
    }
  }

  private onKey(e: KeyboardEvent) {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    const k = e.key.toLowerCase();
    if (k === ' ') {
      e.preventDefault();
      document.getElementById('btn-play')?.click();
    } else if (k === 'arrowright') this.stepAngle(e.shiftKey ? 15 : 1);
    else if (k === 'arrowleft') this.stepAngle(e.shiftKey ? -15 : -1);
    else if (k === 's') this.openDrawer('drawer-section');
    else if (k === 'x') {
      this.renderMode = this.renderMode === 'xray' ? 'solid' : 'xray';
      this.applyRenderMode();
    } else if (k === 'e') {
      this.explodeTarget = this.explodeTarget > 0.5 ? 0 : 1;
      const se = document.getElementById('scrub-explode') as HTMLInputElement | null;
      if (se) se.value = String(Math.round(this.explodeTarget * 100));
      document.getElementById('val-explode-pct')!.textContent = `${Math.round(this.explodeTarget * 100)}%`;
      document.getElementById('q-explode')?.classList.toggle('active', this.explodeTarget > 0.5);
    } else if (k === 'm') document.getElementById('btn-measure-toggle')?.click();
    else if (k === 'a') {
      this.showAxes = !this.showAxes;
      this.axesGroup.visible = this.showAxes;
      const chk = document.getElementById('chk-axes') as HTMLInputElement | null;
      if (chk) chk.checked = this.showAxes;
    } else if (k === 'r') document.getElementById('btn-reset')?.click();
    else if (k === '1') this.setView('iso');
    else if (k === '2') this.setView('front');
    else if (k === '3') this.setView('rear');
    else if (k === '4') this.setView('left');
    else if (k === '5') this.setView('right');
    else if (k === '6') this.setView('top');
    else if (k === '7') this.setView('bottom');
  }

  private bindUI() {
    document.querySelectorAll<HTMLButtonElement>('[data-drawer]').forEach((b) => {
      b.addEventListener('click', () => this.openDrawer(b.dataset.drawer!));
    });
    document.querySelectorAll<HTMLButtonElement>('[data-close]').forEach((b) => {
      b.addEventListener('click', () => {
        document.getElementById(b.dataset.close!)?.classList.remove('open');
        this.syncDrawerChrome();
      });
    });
    document.getElementById('btn-theme')?.addEventListener('click', () => this.setTheme(!this.dark));

    // Project switcher
    document.querySelectorAll<HTMLButtonElement>('.proj-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const proj = btn.dataset.project as 'fury' | 'piston';
        this.activeProject = proj;
        if (this.activeFeaKey) {
        this.activeFeaKey = null;
        this.feaRoot.visible = false;
        document.getElementById('fea-colorbar')?.classList.add('hidden');
        this.updateBanner();
      }
        document.querySelectorAll('.proj-btn').forEach((b) => {
          b.classList.toggle('active', b === btn);
          b.setAttribute('aria-selected', String(b === btn));
        });
        const mc = document.getElementById('motion-controls');
        if (proj === 'piston') {
          await this.ensurePistonLoaded();
          this.furyRoot.visible = false;
          this.pistonRoot.visible = true;
          if (mc) mc.style.display = 'none';
          document.getElementById('stamp-kicker')!.textContent = 'ALIEN X · P01-86F-2618';
          document.getElementById('stamp-title')!.textContent = '86 MM PISTON';
          document.getElementById('stamp-sub')!.textContent = 'FreeCAD 26.3 Forged Aluminum STL';
          this.setInfo('PISTON STL', '86 mm Forged Piston', 'P01-86F-2618', 'Rev A', 'STATIC', '2618-T6 Al', 'Ø86.0 mm', 'Single Solid', 'Standalone forged piston CAD model. Supports GPU sectioning, wireframe, edges, and 2-point measurement.');
        } else {
          this.furyRoot.visible = true;
          this.pistonRoot.visible = false;
          if (mc) mc.style.display = '';
          document.getElementById('stamp-kicker')!.textContent = 'ALIEN X ENGINEERING · RC1 FROZEN / RC2 BRANCH';
          document.getElementById('stamp-title')!.textContent = 'PROJECT FURY V8';
          document.getElementById('stamp-sub')!.textContent = '90° Twin-Turbocharged V8 Research Digital Twin';
          this.selectPart(null);
        }
        this.updateSectionPlanes();
        this.setView('iso');
      });
    });

    // Motion controls
    const bp = document.getElementById('btn-play');
    bp?.addEventListener('click', () => {
      this.playing = !this.playing;
      bp.classList.toggle('active', this.playing);
      bp.textContent = this.playing ? 'PAUSE' : 'PLAY';
    });
    const bd = document.getElementById('btn-dir');
    bd?.addEventListener('click', () => {
      this.dir *= -1;
      bd.textContent = this.dir > 0 ? 'FWD' : 'REV';
    });
    document.getElementById('btn-step-m15')?.addEventListener('click', () => this.stepAngle(-15));
    document.getElementById('btn-step-m1')?.addEventListener('click', () => this.stepAngle(-1));
    document.getElementById('btn-step-p1')?.addEventListener('click', () => this.stepAngle(1));
    document.getElementById('btn-step-p15')?.addEventListener('click', () => this.stepAngle(15));

    (document.getElementById('scrub-angle') as HTMLInputElement)?.addEventListener('input', (e) => {
      this.playing = false;
      if (bp) { bp.classList.remove('active'); bp.textContent = 'PLAY'; }
      this.thetaDeg = parseFloat((e.target as HTMLInputElement).value);
      this.applyKinematics(this.thetaDeg);
      this.updateHUD(true);
    });
    (document.getElementById('scrub-rpm') as HTMLInputElement)?.addEventListener('input', (e) => {
      this.rpm = parseFloat((e.target as HTMLInputElement).value);
      document.getElementById('val-rpm')!.textContent = String(this.rpm);
    });
    (document.getElementById('scrub-spd') as HTMLInputElement)?.addEventListener('input', (e) => {
      this.speedScale = parseFloat((e.target as HTMLInputElement).value);
      document.getElementById('val-spd')!.textContent = `${this.speedScale.toFixed(3)}×`;
    });

    // Tree actions
    document.getElementById('btn-show-all')?.addEventListener('click', () => {
      this.isolated = false;
      this.meshes.forEach((m) => { m.visible = true; });
      document.querySelectorAll('.tree-eye').forEach((e) => { e.textContent = 'HIDE'; });
      this.updateSectionPlanes();
    });
    document.getElementById('btn-isolate')?.addEventListener('click', () => {
      if (!this.selectedName) return;
      this.isolated = !this.isolated;
      this.meshes.forEach((m, nm) => { m.visible = !this.isolated || nm === this.selectedName; });
      this.updateSectionPlanes();
    });
    document.getElementById('btn-hide-sel')?.addEventListener('click', () => {
      if (!this.selectedName) return;
      const m = this.meshes.get(this.selectedName);
      if (m) m.visible = false;
      this.updateSectionPlanes();
    });
    document.querySelectorAll<HTMLInputElement>('[data-subsys]').forEach((chk) => {
      chk.addEventListener('change', () => {
        this.subsysOn[chk.dataset.subsys!] = chk.checked;
        this.applyKinematics(this.thetaDeg);
      });
    });

    // Render mode & explode
    document.querySelectorAll<HTMLButtonElement>('#render-mode-group [data-render]').forEach((b) => {
      b.addEventListener('click', () => {
        this.renderMode = b.dataset.render as RenderMode;
        this.applyRenderMode();
      });
    });
    const setExp = (pct: number) => {
      this.explodeTarget = pct / 100;
      const se = document.getElementById('scrub-explode') as HTMLInputElement | null;
      if (se) se.value = String(pct);
      document.getElementById('val-explode-pct')!.textContent = `${pct}%`;
      document.getElementById('q-explode')?.classList.toggle('active', pct > 0);
    };
    (document.getElementById('scrub-explode') as HTMLInputElement)?.addEventListener('input', (e) => {
      setExp(parseInt((e.target as HTMLInputElement).value, 10));
    });
    document.getElementById('btn-exp-0')?.addEventListener('click', () => setExp(0));
    document.getElementById('btn-exp-100')?.addEventListener('click', () => setExp(100));

    // Reference aids
    document.getElementById('chk-axes')?.addEventListener('change', (e) => {
      this.showAxes = (e.target as HTMLInputElement).checked;
      this.axesGroup.visible = this.showAxes;
    });
    document.getElementById('chk-grid')?.addEventListener('change', (e) => {
      this.showGrid = (e.target as HTMLInputElement).checked;
      this.grid.visible = this.showGrid;
    });
    document.getElementById('chk-bbox')?.addEventListener('change', (e) => {
      this.showBBox = (e.target as HTMLInputElement).checked;
      this.updateBBox();
    });
    document.getElementById('chk-dims')?.addEventListener('change', (e) => {
      this.showDims = (e.target as HTMLInputElement).checked;
    });

    // Measure tool
    const toggleMeas = () => {
      this.measureActive = !this.measureActive;
      if (!this.measureActive && this.pendingMarker) {
        this.measGroup.remove(this.pendingMarker);
        this.pendingMarker = null;
        this.pendingPoint = null;
      }
      const btn = document.getElementById('btn-measure-toggle');
      if (btn) {
        btn.classList.toggle('active', this.measureActive);
        btn.textContent = this.measureActive ? 'EXIT MEASURE MODE' : 'START 2-POINT MEASURE';
      }
      document.getElementById('q-measure')?.classList.toggle('active', this.measureActive);
      this.mount.style.cursor = this.measureActive ? 'crosshair' : '';
      this.updateBanner();
    };
    document.getElementById('btn-measure-toggle')?.addEventListener('click', toggleMeas);
    document.getElementById('q-measure')?.addEventListener('click', toggleMeas);
    document.getElementById('btn-meas-clear')?.addEventListener('click', () => this.clearMeasurements());

    document.getElementById('mode-banner-action')?.addEventListener('click', () => {
      if (this.activeFeaKey) this.exitFeaMode();
      else if (this.measureActive) toggleMeas();
    });

    // Section plane bindings
    const syncSecUI = () => {
      (['x', 'y', 'z'] as const).forEach((ax) => {
        (document.getElementById(`sec-${ax}-on`) as HTMLInputElement).checked = this.secOn[ax];
        (document.getElementById(`sec-${ax}-val`) as HTMLInputElement).value = String(this.secValMm[ax]);
        document.getElementById(`sec-${ax}-read`)!.textContent = `${this.secValMm[ax]} mm`;
      });
      (document.getElementById('sec-rot-on') as HTMLInputElement).checked = this.secOn.rot;
      (document.getElementById('sec-rot-az') as HTMLInputElement).value = String(this.secValMm.rotAz);
      (document.getElementById('sec-rot-tilt') as HTMLInputElement).value = String(this.secValMm.rotTilt);
      (document.getElementById('sec-rot-off') as HTMLInputElement).value = String(this.secValMm.rotOff);
      document.getElementById('sec-rot-az-read')!.textContent = `${this.secValMm.rotAz}°`;
      document.getElementById('sec-rot-tilt-read')!.textContent = `${this.secValMm.rotTilt}°`;
      document.getElementById('sec-rot-off-read')!.textContent = `${this.secValMm.rotOff} mm`;
      this.updateSectionPlanes();
    };
    (['x', 'y', 'z'] as const).forEach((ax) => {
      document.getElementById(`sec-${ax}-on`)?.addEventListener('change', (e) => {
        this.secOn[ax] = (e.target as HTMLInputElement).checked;
        this.updateSectionPlanes();
      });
      document.getElementById(`sec-${ax}-val`)?.addEventListener('input', (e) => {
        this.secValMm[ax] = parseFloat((e.target as HTMLInputElement).value);
        document.getElementById(`sec-${ax}-read`)!.textContent = `${this.secValMm[ax]} mm`;
        this.updateSectionPlanes();
      });
      document.getElementById(`sec-${ax}-flip`)?.addEventListener('click', () => {
        this.secFlip[ax] *= -1;
        this.updateSectionPlanes();
      });
    });
    document.getElementById('sec-rot-on')?.addEventListener('change', (e) => {
      this.secOn.rot = (e.target as HTMLInputElement).checked;
      this.updateSectionPlanes();
    });
    document.getElementById('sec-rot-flip')?.addEventListener('click', () => {
      this.secFlip.rot *= -1;
      this.updateSectionPlanes();
    });
    (['az', 'tilt', 'off'] as const).forEach((k) => {
      document.getElementById(`sec-rot-${k}`)?.addEventListener('input', (e) => {
        const val = parseFloat((e.target as HTMLInputElement).value);
        if (k === 'az') { this.secValMm.rotAz = val; document.getElementById('sec-rot-az-read')!.textContent = `${val}°`; }
        if (k === 'tilt') { this.secValMm.rotTilt = val; document.getElementById('sec-rot-tilt-read')!.textContent = `${val}°`; }
        if (k === 'off') { this.secValMm.rotOff = val; document.getElementById('sec-rot-off-read')!.textContent = `${val} mm`; }
        this.updateSectionPlanes();
      });
    });
    document.getElementById('sec-caps-on')?.addEventListener('change', (e) => {
      this.secCapsOn = (e.target as HTMLInputElement).checked;
      this.updateSectionPlanes();
    });
    document.getElementById('sec-guide-on')?.addEventListener('change', (e) => {
      this.secGuideOn = (e.target as HTMLInputElement).checked;
      this.updateSectionPlanes();
    });
    document.querySelectorAll<HTMLButtonElement>('[data-sec-preset]').forEach((b) => {
      b.addEventListener('click', () => {
        const pr = b.dataset.secPreset!;
        document.querySelectorAll('[data-sec-preset]').forEach((x) => x.classList.toggle('active', x === b));
        this.secOn = { x: false, y: false, z: false, rot: false };
        if (pr === 'x') { this.secOn.x = true; this.secValMm.x = 0; }
        else if (pr === 'y') { this.secOn.y = true; this.secValMm.y = 180; }
        else if (pr === 'z') { this.secOn.z = true; this.secValMm.z = -270; }
        else if (pr === 'xz') { this.secOn.x = true; this.secOn.z = true; this.secValMm.x = 0; this.secValMm.z = -270; }
        syncSecUI();
      });
    });
    document.getElementById('btn-sec-reset')?.addEventListener('click', () => {
      this.secOn = { x: false, y: false, z: false, rot: false };
      this.secFlip = { x: 1, y: 1, z: 1, rot: 1 };
      syncSecUI();
    });

    // Data tabs
    document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((b) => {
      b.addEventListener('click', () => {
        this.activeTab = b.dataset.tab as DataTab;
        document.querySelectorAll('.tab-btn').forEach((x) => x.classList.toggle('active', x === b));
        this.renderDataTab();
      });
    });

    // Quick dock pills
    document.getElementById('q-xray')?.addEventListener('click', () => {
      this.renderMode = this.renderMode === 'xray' ? 'solid' : 'xray';
      this.applyRenderMode();
    });
    document.getElementById('q-explode')?.addEventListener('click', () => {
      setExp(this.explodeTarget > 0.5 ? 0 : 100);
    });
    document.getElementById('q-fea')?.addEventListener('click', () => {
      this.activeTab = 'fea';
      document.querySelectorAll('.tab-btn').forEach((x) => x.classList.toggle('active', (x as HTMLElement).dataset.tab === 'fea'));
      const d = document.getElementById('drawer-data');
      if (!d?.classList.contains('open')) this.openDrawer('drawer-data');
      else this.renderDataTab();
    });

    // Camera presets & reset
    document.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((b) => {
      b.addEventListener('click', () => this.setView(b.dataset.cam as CamPreset));
    });
    document.getElementById('btn-reset')?.addEventListener('click', () => {
      if (this.activeFeaKey) this.exitFeaMode();
      this.thetaDeg = 0;
      this.explodeTarget = 0;
      this.renderMode = 'solid';
      this.isolated = false;
      this.secOn = { x: false, y: false, z: false, rot: false };
      this.secFlip = { x: 1, y: 1, z: 1, rot: 1 };
      setExp(0);
      syncSecUI();
      this.meshes.forEach((m) => { m.visible = true; });
      document.querySelectorAll('.tree-eye').forEach((e) => { e.textContent = 'HIDE'; });
      this.applyRenderMode();
      this.selectPart(null);
      this.applyKinematics(0);
      this.updateHUD(true);
      this.clearMeasurements();
      this.setView('iso');
    });
  }

  private onResize() {
    const w = Math.max(this.mount.clientWidth, 320);
    const h = Math.max(this.mount.clientHeight, 320);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private loop(now: number) {
    requestAnimationFrame((t) => this.loop(t));
    const dt = Math.min(0.05, (now - this.lastT) / 1000);
    this.lastT = now;

    if (this.camGoalPos && this.camGoalTarget) {
      this.camera.position.lerp(this.camGoalPos, 0.12);
      this.controls.target.lerp(this.camGoalTarget, 0.12);
      if (this.camera.position.distanceTo(this.camGoalPos) < 0.004) {
        this.camGoalPos = null;
        this.camGoalTarget = null;
      }
    }

    if (this.activeProject === 'fury' && !this.activeFeaKey) {
      const eChanged = Math.abs(this.explodeFactor - this.explodeTarget) > 0.001;
      if (eChanged) this.explodeFactor += (this.explodeTarget - this.explodeFactor) * 0.12;

      if (this.playing) {
        this.thetaDeg = (this.thetaDeg + this.dir * this.rpm * 6.0 * this.speedScale * dt + 720) % 720;
      }
      if (this.playing || eChanged) {
        this.applyKinematics(this.thetaDeg);
      }
      if (now - this.lastHudT > 55) {
        this.updateHUD(this.playing);
        this.lastHudT = now;
      }
    } else if (this.pistonRoot.visible && this.playing && !this.activeFeaKey) {
      this.pistonRoot.rotation.y += dt * 0.22;
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.updateOverlays();
  }
}

const mount = document.getElementById('cad-mount');
if (mount) new CADWorkspace(mount);
