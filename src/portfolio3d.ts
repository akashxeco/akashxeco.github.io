import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

interface CompMeta {
  name: string;
  id: string;
  revision: string;
  mass: string;
  description: string;
  explode: [number, number, number];
}

interface MetaFile {
  components: Record<string, CompMeta>;
  total_triangles: number;
  node_count: number;
}

export class FuryViewer3D {
  private container: HTMLElement;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private renderer: THREE.WebGLRenderer;
  private controls: OrbitControls;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private meshes: THREE.Mesh[] = [];
  private basePos = new Map<string, THREE.Vector3>();
  private meta: Record<string, CompMeta> = {};
  private exploded = false;
  private explodeFactor = 0;
  private autoRotate = true;
  private selected: THREE.Mesh | null = null;
  private savedEmissive = new THREE.Color(0x000000);
  private onSelect: (info: CompMeta | null) => void;
  private onProgress: (pct: number, text: string) => void;
  private onReady: () => void;
  private onError: (msg: string) => void;
  private rafId = 0;

  constructor(
    container: HTMLElement,
    callbacks: {
      onSelect: (info: CompMeta | null) => void;
      onProgress: (pct: number, text: string) => void;
      onReady: () => void;
      onError: (msg: string) => void;
    }
  ) {
    this.container = container;
    this.onSelect = callbacks.onSelect;
    this.onProgress = callbacks.onProgress;
    this.onReady = callbacks.onReady;
    this.onError = callbacks.onError;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x050505);

    const w = Math.max(container.clientWidth, 320);
    const h = Math.max(container.clientHeight, 360);
    this.camera = new THREE.PerspectiveCamera(34, w / h, 0.02, 20);
    this.camera.position.set(1.25, 0.72, 1.38);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    container.appendChild(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(2.8, 3.5, 2.5);
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0xc3d9f3, 1.1);
    rim.position.set(-2.5, 1.8, -2.5);
    this.scene.add(rim);

    const floor = new THREE.GridHelper(3.2, 24, 0x262626, 0x141414);
    floor.position.y = -0.32;
    this.scene.add(floor);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.minDistance = 0.35;
    this.controls.maxDistance = 4.2;
    this.controls.autoRotate = true;
    this.controls.autoRotateSpeed = 0.85;
    this.controls.target.set(0, 0.04, 0);

    this.controls.addEventListener('start', () => {
      this.autoRotate = false;
      this.controls.autoRotate = false;
    });

    this.renderer.domElement.addEventListener('pointerup', this.handlePick);
    window.addEventListener('resize', this.handleResize);
    this.loadAssets();
    this.animate();
  }

  private async loadAssets() {
    try {
      this.onProgress(10, 'Fetching CAD metadata');
      const mRes = await fetch('./models/fury-v8-metadata.json');
      if (!mRes.ok) throw new Error('Unable to load metadata JSON');
      const metaFile = (await mRes.json()) as MetaFile;
      this.meta = metaFile.components;

      const loader = new GLTFLoader();
      loader.load(
        './models/fury-v8-rc2.glb',
        (gltf) => {
          gltf.scene.traverse((child) => {
            if ((child as THREE.Mesh).isMesh) {
              const mesh = child as THREE.Mesh;
              this.meshes.push(mesh);
              this.basePos.set(mesh.name, mesh.position.clone());
              if (mesh.material instanceof THREE.MeshStandardMaterial) {
                const mat = mesh.material.clone();
                mat.envMapIntensity = 1.25;
                mesh.material = mat;
              }
            }
          });
          this.scene.add(gltf.scene);
          this.onReady();
        },
        (evt) => {
          if (evt.total > 0) {
            const pct = Math.min(98, Math.round((evt.loaded / evt.total) * 90) + 10);
            this.onProgress(pct, `Loading GLB CAD (${(evt.loaded / 1048576).toFixed(1)} MB)`);
          }
        },
        () => this.onError('Failed to load Fury V8 GLB geometry.')
      );
    } catch (e) {
      this.onError(e instanceof Error ? e.message : 'Viewer initialisation error.');
    }
  }

  private handlePick = (ev: PointerEvent) => {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.meshes, false);
    if (hits.length === 0) return;
    const hit = hits[0].object as THREE.Mesh;
    this.highlight(hit);
    this.onSelect(this.meta[hit.name] ?? null);
  };

  private highlight(mesh: THREE.Mesh | null) {
    if (this.selected && this.selected.material instanceof THREE.MeshStandardMaterial) {
      this.selected.material.emissive.copy(this.savedEmissive);
    }
    this.selected = mesh;
    if (mesh && mesh.material instanceof THREE.MeshStandardMaterial) {
      this.savedEmissive.copy(mesh.material.emissive);
      mesh.material.emissive.setHex(0x284366);
    }
  }

  public setView(view: 'hero' | 'front' | 'side' | 'top' | 'rear') {
    this.autoRotate = false;
    this.controls.autoRotate = false;
    this.controls.target.set(0, 0.04, 0);
    const map: Record<typeof view, [number, number, number]> = {
      hero: [1.25, 0.72, 1.38],
      front: [0.0, 0.14, 1.78],
      side: [1.85, 0.18, 0.0],
      top: [0.0, 2.05, 0.02],
      rear: [0.0, 0.14, -1.78],
    };
    const [x, y, z] = map[view];
    this.camera.position.set(x, y, z);
    this.controls.update();
  }

  public toggleExplode(): boolean {
    this.exploded = !this.exploded;
    return this.exploded;
  }

  public toggleAutoRotate(): boolean {
    this.autoRotate = !this.autoRotate;
    this.controls.autoRotate = this.autoRotate;
    return this.autoRotate;
  }

  public reset() {
    this.exploded = false;
    this.highlight(null);
    this.onSelect(null);
    this.setView('hero');
    this.autoRotate = true;
    this.controls.autoRotate = true;
  }

  private handleResize = () => {
    const w = Math.max(this.container.clientWidth, 320);
    const h = Math.max(this.container.clientHeight, 360);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  };

  private animate = () => {
    this.rafId = requestAnimationFrame(this.animate);
    const target = this.exploded ? 1.0 : 0.0;
    if (Math.abs(this.explodeFactor - target) > 0.001) {
      this.explodeFactor += (target - this.explodeFactor) * 0.09;
      for (const m of this.meshes) {
        const bp = this.basePos.get(m.name);
        const info = this.meta[m.name];
        if (!bp || !info) continue;
        m.position.set(
          bp.x + info.explode[0] * this.explodeFactor,
          bp.y + info.explode[1] * this.explodeFactor,
          bp.z + info.explode[2] * this.explodeFactor
        );
      }
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  public dispose() {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    this.renderer.domElement.removeEventListener('pointerup', this.handlePick);
    this.controls.dispose();
    this.renderer.dispose();
  }
}
