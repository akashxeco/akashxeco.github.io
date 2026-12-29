import './cad-workspace.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

interface CompMeta {
  name: string;
  id: string;
  revision: string;
  mass: string;
  function: string;
  group: string;
  moving: boolean;
  kind?: 'crank' | 'cam' | 'piston' | 'conrod' | 'valve' | 'turbo_wheel';
  vkind?: 'intake' | 'exhaust';
  cyl?: number;
  bank?: number;
  pin_phase?: number;
  firing_deg?: number;
  cyl_y?: number;
  explode: [number, number, number];
  home: [number, number, number];
}

interface KinMeta {
  engine: { r_m: number; L_m: number; deck_m: number; cam_z_m: number };
  components: Record<string, CompMeta>;
}

const DEG2RAD = Math.PI / 180;
const XRAY_NAMES = new Set([
  'EngineBlock', 'CylinderHead_Left', 'CylinderHead_Right',
  'ValveCover_Left', 'ValveCover_Right', 'FrontCover', 'IntakeManifold', 'DrySumpPan',
]);

// Smooth raised-cosine OHV valve lift law (m)
function valveLiftM(thetaDeg: number, firingDeg: number, kind: 'intake' | 'exhaust'): number {
  const thRel = ((thetaDeg - firingDeg) % 720 + 720) % 720;
  const start = kind === 'intake' ? 345 : 120;
  const end = kind === 'intake' ? 595 : 380;
  const maxL = kind === 'intake' ? 0.0192 : 0.0180;
  if (thRel < start || thRel > end) return 0;
  const u = (thRel - start) / (end - start);
  return maxL * 0.5 * (1 - Math.cos(2 * Math.PI * u));
}

function strokeLabel(thetaDeg: number): string {
  const t = ((thetaDeg % 720) + 720) % 720;
  if (t < 180) return 'Cyl 1 · PWR';
  if (t < 360) return 'Cyl 1 · EXH';
  if (t < 540) return 'Cyl 1 · INT';
  return 'Cyl 1 · CMP';
}

class CADWorkspace {
  private mount: HTMLElement;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private controls: OrbitControls;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private grid: THREE.GridHelper;

  private furyRoot = new THREE.Group();
  private pistonRoot = new THREE.Group();
  private meshes = new Map<string, THREE.Mesh>();
  private meta: Record<string, CompMeta> = {};
  private eng = { r_m: 0.04765, L_m: 0.1556, deck_m: 0.2347, cam_z_m: 0.134 };

  private activeProject: 'fury' | 'piston' = 'fury';
  private pistonLoaded = false;

  private playing = true;
  private dir = 1;
  private rpm = 2400;
  private speedScale = 0.025;
  private thetaDeg = 0;
  private exploded = false;
  private explodeFactor = 0;
  private xray = false;
  private selectedName: string | null = null;
  private isolated = false;
  private dark = false;
  private lastT = performance.now();

  constructor(mount: HTMLElement) {
    this.mount = mount;
    const w = Math.max(mount.clientWidth, 320);
    const h = Math.max(mount.clientHeight, 320);

    this.scene.background = new THREE.Color(0xf5f5f7);
    this.camera = new THREE.PerspectiveCamera(34, w / h, 0.01, 25);
    this.camera.position.set(1.22, 0.72, 1.34);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    mount.appendChild(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const key = new THREE.DirectionalLight(0xffffff, 2.0);
    key.position.set(2.5, 3.8, 2.5);
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xdbe5f0, 1.1);
    fill.position.set(-2.5, 1.8, -2.0);
    this.scene.add(fill);

    this.grid = new THREE.GridHelper(3.4, 28, 0xc8c8d0, 0xdedee4);
    this.grid.position.y = -0.22;
    this.scene.add(this.grid);

    this.scene.add(this.furyRoot);
    this.scene.add(this.pistonRoot);
    this.pistonRoot.visible = false;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.minDistance = 0.14;
    this.controls.maxDistance = 4.5;
    this.controls.target.set(0, 0.09, -0.27);
    this.controls.update();

    this.bindUI();
    window.addEventListener('resize', () => this.onResize());
    this.renderer.domElement.addEventListener('pointerup', (e) => this.pick(e));

    this.loadFury();
    requestAnimationFrame((t) => this.loop(t));
  }

  private async loadFury() {
    this.setLoader(true, 'LOADING PROJECT FURY V8 GLB', 10);
    const res = await fetch('./models/fury-v8-kinematic-meta.json');
    const data = (await res.json()) as KinMeta;
    this.eng = data.engine;
    this.meta = data.components;

    const loader = new GLTFLoader();
    loader.load(
      './models/fury-v8-kinematic.glb',
      (gltf) => {
        gltf.scene.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            const m = obj as THREE.Mesh;
            if (m.material instanceof THREE.MeshStandardMaterial) {
              const c = m.material.clone();
              c.envMapIntensity = 1.15;
              m.material = c;
            }
            this.meshes.set(m.name, m);
          }
        });
        this.furyRoot.add(gltf.scene);
        this.buildTree();
        this.applyKinematics(0);
        this.setView('hero');
        this.setLoader(false, '', 100);
      },
      (evt) => {
        if (evt.total > 0) {
          this.setLoader(true, 'STREAMING KINEMATIC CAD', Math.min(98, Math.round((evt.loaded / evt.total) * 88) + 10));
        }
      },
      () => this.setLoader(true, 'GLB LOAD FAILED', 0)
    );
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
        const mat = new THREE.MeshStandardMaterial({ color: 0xc8ccd2, metalness: 0.92, roughness: 0.24 });
        const mesh = new THREE.Mesh(geom, mat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.y = 0.06;
        this.pistonRoot.add(mesh);
        this.pistonLoaded = true;
        this.setLoader(false, '', 100);
      },
      undefined,
      () => this.setLoader(false, 'STL ERROR', 0)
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
      const ex = info.explode[0] * ef;
      const ey = info.explode[1] * ef;
      const ez = info.explode[2] * ef;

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
        const xw = s * Math.sin(beta);
        const yw = s * Math.cos(beta);
        m.position.set(xw + ex, yw + ey, -(info.cyl_y ?? 0) + ez);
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
  }

  private applyXRay() {
    for (const [name, m] of this.meshes.entries()) {
      if (!(m.material instanceof THREE.MeshStandardMaterial)) continue;
      if (XRAY_NAMES.has(name) && this.xray) {
        m.material.transparent = true;
        m.material.opacity = name === 'EngineBlock' ? 0.22 : 0.16;
        m.material.depthWrite = false;
      } else {
        m.material.transparent = false;
        m.material.opacity = 1.0;
        m.material.depthWrite = true;
      }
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
      this.setInfo('PROJECT FURY V8', 'AXE-15-RC2', 'RC2_Rev04', 'CAD Vol × ρ', '104.8 × 95.3 mm',
        '90° twin-turbocharged V8 digital twin. Crank r = 47.65 mm, rod L = 155.60 mm, raised cam at 134 mm (0.5× crank).');
      return;
    }
    const m = this.meshes.get(name)!;
    if (m.material instanceof THREE.MeshStandardMaterial) {
      m.material.emissive.setHex(this.dark ? 0x154d8a : 0x004499);
    }
    const info = this.meta[name];
    this.setInfo(info.name, info.id, info.revision, info.mass, info.moving ? 'ACTIVE MECHANISM' : 'STATIC', info.function);
    document.getElementById('drawer-info')?.classList.add('open');
  }

  private setInfo(name: string, id: string, rev: string, mass: string, dims: string, desc: string) {
    const set = (k: string, v: string) => { const el = document.getElementById(k); if (el) el.textContent = v; };
    set('info-name', name); set('info-id', id); set('info-rev', rev); set('info-mass', mass); set('info-dims', dims); set('info-desc', desc);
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
      valvetrain: 'OHV Valves (16×)', turbo: 'Twin Turbochargers', systems: 'Induction & Auxiliaries',
    };
    for (const [g, names] of Object.entries(groups)) {
      if (!names.length) continue;
      const gh = document.createElement('div');
      gh.className = 'tree-group'; gh.textContent = labels[g] ?? g;
      list.appendChild(gh);
      for (const n of names) {
        const row = document.createElement('div');
        row.className = 'tree-item'; row.dataset.part = n;
        const lbl = document.createElement('span'); lbl.textContent = this.meta[n].name;
        const eye = document.createElement('button'); eye.type = 'button'; eye.className = 'tree-eye'; eye.textContent = 'Hide';
        eye.onclick = (e) => {
          e.stopPropagation();
          const mesh = this.meshes.get(n);
          if (!mesh) return;
          mesh.visible = !mesh.visible;
          eye.textContent = mesh.visible ? 'Hide' : 'Show';
        };
        row.onclick = () => this.selectPart(n);
        row.appendChild(lbl); row.appendChild(eye);
        list.appendChild(row);
      }
    }
  }

  private pick(ev: PointerEvent) {
    if (this.activeProject !== 'fury') return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const vis = Array.from(this.meshes.values()).filter((m) => m.visible);
    const hits = this.raycaster.intersectObjects(vis, false);
    if (hits.length > 0) this.selectPart(hits[0].object.name);
  }

  private setView(cam: 'hero' | 'front' | 'side' | 'top' | 'rear') {
    if (this.activeProject === 'piston') {
      this.controls.target.set(0, 0.06, 0);
      const mp: Record<typeof cam, [number, number, number]> = {
        hero: [0.46, 0.34, 0.48], front: [0, 0.08, 0.62], side: [0.62, 0.08, 0], top: [0, 0.68, 0.01], rear: [0, 0.08, -0.62],
      };
      this.camera.position.set(...mp[cam]);
      this.controls.update();
      return;
    }
    this.controls.target.set(0, 0.09, -0.27);
    const mp: Record<typeof cam, [number, number, number]> = {
      hero: [1.18, 0.68, 1.05], front: [0, 0.14, 1.55], side: [1.75, 0.16, -0.27], top: [0, 1.95, -0.26], rear: [0, 0.14, -2.05],
    };
    this.camera.position.set(...mp[cam]);
    this.controls.update();
  }

  private setTheme(dark: boolean) {
    this.dark = dark;
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    this.scene.background = new THREE.Color(dark ? 0x272729 : 0xf5f5f7);
    this.scene.remove(this.grid);
    this.grid = new THREE.GridHelper(3.4, 28, dark ? 0x3f3f44 : 0xd2d2d7, dark ? 0x313135 : 0xe5e5ea);
    this.grid.position.y = -0.22;
    this.scene.add(this.grid);
    const bt = document.getElementById('btn-theme');
    if (bt) bt.textContent = dark ? 'Light' : 'Dark';
  }

  private setLoader(show: boolean, label: string, pct: number) {
    const el = document.getElementById('cad-loader');
    el?.classList.toggle('hidden', !show);
    const l = document.getElementById('loader-label'); if (l && label) l.textContent = label;
    const p = document.getElementById('loader-pct'); if (p) p.textContent = `${pct}%`;
  }

  private bindUI() {
    document.getElementById('btn-tree')?.addEventListener('click', () => document.getElementById('drawer-tree')?.classList.toggle('open'));
    document.getElementById('close-tree')?.addEventListener('click', () => document.getElementById('drawer-tree')?.classList.remove('open'));
    document.getElementById('btn-info')?.addEventListener('click', () => document.getElementById('drawer-info')?.classList.toggle('open'));
    document.getElementById('close-info')?.addEventListener('click', () => document.getElementById('drawer-info')?.classList.remove('open'));
    document.getElementById('btn-theme')?.addEventListener('click', () => this.setTheme(!this.dark));

    document.querySelectorAll<HTMLButtonElement>('.proj-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const proj = btn.dataset.project as 'fury' | 'piston';
        this.activeProject = proj;
        document.querySelectorAll('.proj-btn').forEach((b) => { b.classList.toggle('active', b === btn); b.setAttribute('aria-selected', String(b === btn)); });
        const mc = document.getElementById('motion-controls');
        if (proj === 'piston') {
          await this.ensurePistonLoaded();
          this.furyRoot.visible = false;
          this.pistonRoot.visible = true;
          if (mc) mc.style.display = 'none';
          document.getElementById('stamp-kicker')!.textContent = 'ALIEN X · P01-86F-2618';
          document.getElementById('stamp-title')!.textContent = '86 MM FORGED PISTON';
          document.getElementById('stamp-sub')!.textContent = 'FREECAD / OPENCASCADE STL';
          this.setInfo('86 mm Forged Piston', 'P01-86F-2618', 'Rev A', '2618-T6 Al', 'Ø86.0 mm', 'Single-solid forged automotive piston modeled in FreeCAD 26.3.');
        } else {
          this.furyRoot.visible = true;
          this.pistonRoot.visible = false;
          if (mc) mc.style.display = '';
          document.getElementById('stamp-kicker')!.textContent = 'ALIEN X ENGINEERING · RC1 / RC2';
          document.getElementById('stamp-title')!.textContent = 'PROJECT FURY V8';
          document.getElementById('stamp-sub')!.textContent = 'ENGINEERING RESEARCH DIGITAL TWIN';
          this.selectPart(null);
        }
        this.setView('hero');
      });
    });

    const bPlay = document.getElementById('btn-play');
    bPlay?.addEventListener('click', () => {
      this.playing = !this.playing;
      bPlay.classList.toggle('active', this.playing);
      bPlay.textContent = this.playing ? 'Pause' : 'Play';
    });

    const bDir = document.getElementById('btn-dir');
    bDir?.addEventListener('click', () => {
      this.dir *= -1;
      bDir.textContent = this.dir > 0 ? 'Fwd' : 'Rev';
    });

    const bXray = document.getElementById('btn-xray');
    bXray?.addEventListener('click', () => {
      this.xray = !this.xray;
      bXray.classList.toggle('active', this.xray);
      this.applyXRay();
    });

    const bExp = document.getElementById('btn-explode');
    bExp?.addEventListener('click', () => {
      this.exploded = !this.exploded;
      bExp.classList.toggle('active', this.exploded);
    });

    document.getElementById('btn-show-all')?.addEventListener('click', () => {
      this.isolated = false;
      this.meshes.forEach((m) => { m.visible = true; });
      document.querySelectorAll('.tree-eye').forEach((e) => { e.textContent = 'Hide'; });
    });

    document.getElementById('btn-isolate')?.addEventListener('click', () => {
      if (!this.selectedName) return;
      this.isolated = !this.isolated;
      this.meshes.forEach((m, nm) => { m.visible = !this.isolated || nm === this.selectedName; });
    });

    (document.getElementById('scrub-angle') as HTMLInputElement)?.addEventListener('input', (e) => {
      this.playing = false;
      if (bPlay) { bPlay.classList.remove('active'); bPlay.textContent = 'Play'; }
      this.thetaDeg = parseFloat((e.target as HTMLInputElement).value);
      this.applyKinematics(this.thetaDeg);
      this.updateHUD();
    });

    (document.getElementById('scrub-rpm') as HTMLInputElement)?.addEventListener('input', (e) => {
      this.rpm = parseFloat((e.target as HTMLInputElement).value);
      document.getElementById('val-rpm')!.textContent = String(this.rpm);
    });

    (document.getElementById('scrub-spd') as HTMLInputElement)?.addEventListener('input', (e) => {
      this.speedScale = parseFloat((e.target as HTMLInputElement).value);
      document.getElementById('val-spd')!.textContent = `${this.speedScale.toFixed(3)}×`;
    });

    document.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((b) => {
      b.addEventListener('click', () => this.setView(b.dataset.cam as 'hero' | 'front' | 'side' | 'top' | 'rear'));
    });

    document.getElementById('btn-reset')?.addEventListener('click', () => {
      this.thetaDeg = 0; this.exploded = false; this.xray = false; this.isolated = false;
      bXray?.classList.remove('active'); bExp?.classList.remove('active');
      this.meshes.forEach((m) => { m.visible = true; });
      this.applyXRay(); this.selectPart(null); this.applyKinematics(0); this.updateHUD(); this.setView('hero');
    });
  }

  private updateHUD() {
    const t = Math.round(((this.thetaDeg % 720) + 720) % 720);
    const a = document.getElementById('val-angle'); if (a) a.textContent = `${t}°`;
    const s = document.getElementById('scrub-angle') as HTMLInputElement | null; if (s) s.value = String(t);
    const st = document.getElementById('val-stroke'); if (st) st.textContent = strokeLabel(t);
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

    if (this.activeProject === 'fury') {
      const targetE = this.exploded ? 1.0 : 0.0;
      const eChanged = Math.abs(this.explodeFactor - targetE) > 0.001;
      if (eChanged) this.explodeFactor += (targetE - this.explodeFactor) * 0.1;

      if (this.playing) {
        // Real physical deg/s = rpm * 6, scaled smoothly by speedScale so motion is crisp & inspectable!
        this.thetaDeg = (this.thetaDeg + this.dir * this.rpm * 6.0 * this.speedScale * dt + 720) % 720;
        this.updateHUD();
      }
      if (this.playing || eChanged) {
        this.applyKinematics(this.thetaDeg);
      }
    } else if (this.pistonRoot.visible) {
      this.pistonRoot.rotation.y += dt * 0.25;
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}

const mount = document.getElementById('cad-mount');
if (mount) new CADWorkspace(mount);
