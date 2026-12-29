import './styles.css';
import { PistonViewer3D } from './viewer3d';
import type {
  PistonMetadata,
  RayProbeResult,
  ReviewComment,
  SectionAxis,
  ViewPreset,
} from './types';

const STORAGE_KEY = 'p01_piston_review_comments_v1';

const state: {
  view: ViewPreset;
  sectionAxis: SectionAxis;
  sectionPos: number;
  sectionFlip: boolean;
  showSectionPlane: boolean;
  activeFeatureId: string | null;
} = {
  view: 'iso',
  sectionAxis: 'off',
  sectionPos: 0,
  sectionFlip: false,
  showSectionPlane: false,
  activeFeatureId: null,
};

let metadata: PistonMetadata | null = null;
let viewer: PistonViewer3D | null = null;
let toastTimer = 0;

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function showToast(msg: string): void {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 2400);
}

function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function buildShareUrl(): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.searchParams.set('view', state.view);
  if (state.sectionAxis !== 'off') {
    url.searchParams.set('section', `${state.sectionAxis}:${state.sectionPos.toFixed(1)}:${state.sectionFlip ? 1 : 0}`);
  }
  if (state.activeFeatureId) {
    url.searchParams.set('feature', state.activeFeatureId);
  }
  return url.toString();
}

function updateShareInput(): void {
  const input = document.getElementById('share-url-input') as HTMLInputElement | null;
  if (input) input.value = buildShareUrl();
}

function parseInitialQuery(): void {
  const q = new URLSearchParams(window.location.search);
  const v = q.get('view') as ViewPreset | null;
  if (v && ['iso', 'front', 'rear', 'left', 'right', 'top', 'bottom'].includes(v)) {
    state.view = v;
  }
  const sec = q.get('section');
  if (sec) {
    const [axis, posStr, flipStr] = sec.split(':');
    if (axis === 'x' || axis === 'y' || axis === 'z') {
      state.sectionAxis = axis;
      const n = Number(posStr);
      if (Number.isFinite(n)) state.sectionPos = n;
      state.sectionFlip = flipStr === '1';
    }
  }
  const feat = q.get('feature');
  if (feat) state.activeFeatureId = feat;
}

function populateDashboard(meta: PistonMetadata): void {
  const { project, measured_properties: mp, validation, design_assumptions: da, asset } = meta;

  $('hdr-comp-id').textContent = project.component_id;
  $('hdr-rev').textContent = project.revision;
  $('hdr-stage').textContent = project.stage;
  $('hdr-project-name').textContent = project.name;
  $('hud-cad-source').textContent = `${project.cad_system} · ${project.geometry_kernel} · ${project.units}`;
  $('rev-tag').textContent = project.revision;

  const validBadge = $('hdr-valid-badge');
  const allOk = validation.brep_valid && validation.watertight_closed && validation.single_solid && validation.stl_watertight;
  validBadge.classList.toggle('invalid', !allOk);
  validBadge.innerHTML = `<span class="status-dot"></span> ${allOk ? 'Valid Single Solid' : 'Check Geometry'}`;
  $('val-summary-tag').textContent = allOk ? 'All Checks Passed' : 'Attention';

  // KPI cards (clearly separating measured vs conceptual mass)
  $('kpi-grid').innerHTML = `
    <div class="kpi-card">
      <div class="kpi-label">Piston Diameter</div>
      <div class="kpi-value">${mp.piston_diameter_mm.toFixed(2)} mm</div>
      <div class="kpi-sub">Measured nominal OD</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Overall Height</div>
      <div class="kpi-value">${mp.overall_height_mm.toFixed(2)} mm</div>
      <div class="kpi-sub">CH ${mp.compression_height_mm.toFixed(2)} mm</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Wrist-Pin Bore</div>
      <div class="kpi-value">${mp.wrist_pin_diameter_mm.toFixed(2)} mm</div>
      <div class="kpi-sub">${mp.boss_rod_bay_width_mm.toFixed(1)} mm rod bay</div>
    </div>
    <div class="kpi-card">
      <div class="kpi-label">Est. Mass (2618)*</div>
      <div class="kpi-value">${da.estimated_mass_g.toFixed(1)} g</div>
      <div class="kpi-sub">Assumed ${da.assumed_density_g_cm3} g/cm³</div>
    </div>
  `;

  // Measured B-Rep table
  $('measured-table').innerHTML = `
    <tr><td>Volume</td><td>${mp.volume_mm3.toLocaleString('en-US', { minimumFractionDigits: 2 })} mm³</td></tr>
    <tr><td>Volume (cm³)</td><td>${mp.volume_cm3.toFixed(2)} cm³</td></tr>
    <tr><td>Surface Area</td><td>${mp.surface_area_mm2.toLocaleString('en-US', { minimumFractionDigits: 2 })} mm²</td></tr>
    <tr><td>Center of Mass (CAD)</td><td>(${mp.center_of_mass_mm.map((v) => v.toFixed(2)).join(', ')}) mm</td></tr>
    <tr><td>Crown Min Thickness</td><td>${mp.crown_min_thickness_mm.toFixed(2)} mm</td></tr>
    <tr><td>Bowl (Ø × Depth)</td><td>${mp.crown_bowl_diameter_mm.toFixed(1)} × ${mp.crown_bowl_depth_mm.toFixed(1)} mm</td></tr>
    <tr><td>Skirt Wall Thickness</td><td>${mp.skirt_wall_thickness_mm.toFixed(2)} mm</td></tr>
    <tr><td>Oil Drain Holes</td><td>${mp.oil_drain_holes.count} × Ø ${mp.oil_drain_holes.diameter_mm.toFixed(1)} mm</td></tr>
    <tr><td>Mesh Bounding Box</td><td>${asset.mesh_bbox_mm.size_xyz.map((v) => v.toFixed(2)).join(' × ')} mm</td></tr>
    <tr><td>B-Rep Topology</td><td>${mp.topology.faces} F · ${mp.topology.edges} E · ${mp.topology.vertices} V</td></tr>
    <tr><td>Web STL Mesh</td><td>${asset.triangle_count.toLocaleString('en-US')} tris (${(asset.file_size_bytes / 1024 / 1024).toFixed(2)} MB)</td></tr>
  `;

  // Assumptions table & unresolved list
  $('assumptions-table').innerHTML = `
    <tr><td>Material Assumption</td><td>${escapeHtml(da.material_alloy)}</td></tr>
    <tr><td>Assumed Density</td><td>${da.assumed_density_g_cm3.toFixed(2)} g/cm³</td></tr>
    <tr><td>Conceptual Mass*</td><td>${da.estimated_mass_g.toFixed(2)} g</td></tr>
    <tr><td>Production Tolerances</td><td>Pending Validation</td></tr>
  `;
  $('unresolved-list').innerHTML = da.unresolved_items.map((item) => `<li>${escapeHtml(item)}</li>`).join('');

  // Validation grid
  const checks = [
    ['B-Rep Valid', validation.brep_valid],
    ['Watertight Closed', validation.watertight_closed],
    ['Single Solid', validation.single_solid],
    ['Pin Bore Clear', validation.pin_bore_clear],
    ['3 Ring Grooves Clear', validation.all_ring_grooves_clear],
    ['6 Oil Drains Open', validation.all_oil_drains_open],
    ['STL Watertight', validation.stl_watertight],
    ['Zero Non-Manifolds', !validation.stl_non_manifolds],
  ] as const;

  $('validation-grid').innerHTML = checks
    .map(
      ([label, ok]) => `
        <div class="check-item ${ok ? 'pass' : 'fail'}">
          <span class="check-mark">${ok ? '✓' : '✕'}</span>
          <span>${label}</span>
        </div>`,
    )
    .join('');

  // Ring groove table
  $('ring-table').innerHTML = `
    <thead>
      <tr><th>ID</th><th>Width</th><th>Depth</th><th>Z Span</th></tr>
    </thead>
    <tbody>
      ${mp.ring_grooves_mm
        .map(
          (g) => `
          <tr>
            <td>${g.id}</td>
            <td>${g.width_mm.toFixed(2)}</td>
            <td>${g.depth_mm.toFixed(2)}</td>
            <td>${g.z_min_mm.toFixed(1)}–${g.z_max_mm.toFixed(1)}</td>
          </tr>`,
        )
        .join('')}
    </tbody>
  `;

  // Feature cards
  const featListEl = $('feature-list');
  featListEl.innerHTML = meta.feature_zones
    .map(
      (z) => `
        <button type="button" class="feature-card" data-zone-id="${z.id}">
          <div class="feature-card-title">${escapeHtml(z.title)}</div>
          <div class="feature-card-sub">${escapeHtml(z.subtitle)}</div>
          <p class="feature-card-desc">${escapeHtml(z.summary)}</p>
          <div class="feature-pills">
            ${z.metrics.map((m) => `<span class="feature-pill">${escapeHtml(m)}</span>`).join('')}
          </div>
        </button>`,
    )
    .join('');

  featListEl.querySelectorAll<HTMLButtonElement>('.feature-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.zoneId || '';
      selectFeatureZone(id);
    });
  });

  // FreeCAD feature tree list
  $('tree-count-tag').textContent = `${validation.feature_count} Features`;
  $('cad-tree-list').innerHTML = validation.features
    .map((f) => `<li>${escapeHtml(f.name)} <span class="tree-type">(${escapeHtml(f.type)})</span></li>`)
    .join('');

  // Project info table
  $('project-info-table').innerHTML = `
    <tr><td>Project</td><td>${escapeHtml(project.name)}</td></tr>
    <tr><td>Component ID</td><td>${escapeHtml(project.component_id)}</td></tr>
    <tr><td>Revision</td><td>${escapeHtml(project.revision)}</td></tr>
    <tr><td>Status</td><td>${escapeHtml(project.stage)}</td></tr>
    <tr><td>Authoring CAD</td><td>${escapeHtml(project.cad_system)}</td></tr>
    <tr><td>Geometry Kernel</td><td>${escapeHtml(project.geometry_kernel)}</td></tr>
    <tr><td>Updated</td><td>${escapeHtml(project.updated_date)}</td></tr>
    <tr><td>Public CAD Download</td><td>Disabled (view-only STL)</td></tr>
  `;

  // Revision log
  $('revision-list').innerHTML = meta.revision_history
    .map(
      (r) => `
        <div class="revision-item">
          <div class="revision-head">
            <span>${escapeHtml(r.revision)} · ${escapeHtml(r.author)}</span>
            <span>${escapeHtml(r.date)}</span>
          </div>
          <p>${escapeHtml(r.summary)}</p>
        </div>`,
    )
    .join('');
}

function selectFeatureZone(zoneId: string): void {
  if (!metadata || !viewer) return;
  const zone = metadata.feature_zones.find((z) => z.id === zoneId);
  if (!zone) return;

  state.activeFeatureId = zone.id;
  viewer.highlightFeatureZone(zone);

  document.querySelectorAll('.feature-card').forEach((el) => {
    el.classList.toggle('active', (el as HTMLElement).dataset.zoneId === zone.id);
  });
  $('feature-banner-title').textContent = zone.title;
  $('feature-banner-sub').textContent = zone.subtitle;
  $('feature-banner').classList.remove('hidden');
  updateShareInput();
}

function clearFeatureZone(): void {
  state.activeFeatureId = null;
  viewer?.clearFeatureHighlight();
  document.querySelectorAll('.feature-card').forEach((el) => el.classList.remove('active'));
  $('feature-banner').classList.add('hidden');
  updateShareInput();
}

function syncSectionUI(): void {
  const axis = state.sectionAxis;
  const slider = $('section-slider') as HTMLInputElement;
  const valEl = $('section-value');
  const tagEl = $('section-axis-tag');
  const quickBtn = $('btn-toggle-section-quick');

  document.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.axis === axis);
  });

  const enabled = axis !== 'off';
  slider.disabled = !enabled;
  ($('btn-section-center') as HTMLButtonElement).disabled = !enabled;
  ($('btn-section-flip') as HTMLButtonElement).disabled = !enabled;
  ($('btn-section-plane-vis') as HTMLButtonElement).disabled = !enabled;
  quickBtn.classList.toggle('active', enabled);

  if (!enabled) {
    tagEl.textContent = 'Off';
    valEl.textContent = 'Off';
  } else if (axis === 'z') {
    slider.min = '0';
    slider.max = '65';
    tagEl.textContent = 'Z · Height';
    valEl.textContent = `${state.sectionPos.toFixed(1)} mm`;
  } else {
    slider.min = '-43';
    slider.max = '43';
    tagEl.textContent = axis === 'x' ? 'X · Pin' : 'Y · Thrust';
    valEl.textContent = `${state.sectionPos.toFixed(1)} mm`;
  }
  slider.value = String(state.sectionPos);

  viewer?.setSection(axis, state.sectionPos, state.sectionFlip, state.showSectionPlane);
  updateShareInput();
}

function renderProbeResult(res: RayProbeResult): void {
  const [x, y, z] = res.cadPoint;
  const [nx, ny, nz] = res.cadNormal;
  const hud = $('hud-probe');
  hud.classList.remove('hidden');
  $('hud-probe-text').textContent = `${res.zoneLabel} · (${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)}) mm`;

  $('probe-card').innerHTML = `
    <div style="font-weight:600;color:var(--color-ink);margin-bottom:2px;">${escapeHtml(res.zoneLabel)}</div>
    <div class="probe-grid">
      <div class="probe-cell"><span>CAD X</span><strong>${x.toFixed(2)}</strong></div>
      <div class="probe-cell"><span>CAD Y</span><strong>${y.toFixed(2)}</strong></div>
      <div class="probe-cell"><span>CAD Z</span><strong>${z.toFixed(2)}</strong></div>
    </div>
    <div style="display:flex;justify-content:space-between;font-family:var(--font-mono);font-size:10.5px;color:var(--color-ink-muted-80);">
      <span>R = ${res.radialMm.toFixed(2)} mm</span>
      <span>N = (${nx.toFixed(2)}, ${ny.toFixed(2)}, ${nz.toFixed(2)})</span>
    </div>
    <div style="margin-top:6px;font-size:10.5px;color:var(--color-ink-muted-48);">
      Single-STL surface raycast (zone inferred from verified CAD coordinates).
    </div>
  `;
}

function loadComments(): ReviewComment[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveComments(comments: ReviewComment[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(comments));
  } catch {
    showToast('Local storage unavailable; comment kept for this session only.');
  }
}

function renderComments(): void {
  const list = $('comments-list');
  const comments = loadComments();
  if (comments.length === 0) {
    list.innerHTML = `<p class="muted tiny">No review comments recorded yet.</p>`;
    return;
  }
  list.innerHTML = comments
    .map(
      (c) => `
        <article class="comment-card">
          <div class="comment-head">
            <span class="comment-author">${escapeHtml(c.author)}</span>
            <span class="tag">${escapeHtml(c.category)}</span>
          </div>
          <div class="comment-meta">${escapeHtml(c.role || 'Reviewer')} · ${escapeHtml(c.createdAt)}</div>
          <p class="comment-body">${escapeHtml(c.comment)}</p>
          ${c.context ? `<div class="comment-ctx">${escapeHtml(c.context)}</div>` : ''}
        </article>`,
    )
    .join('');
}

async function copyText(text: string, successMsg: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
  } catch {
    // Fallback for restricted clipboard contexts
    const tmp = document.createElement('textarea');
    tmp.value = text;
    document.body.appendChild(tmp);
    tmp.select();
    document.execCommand('copy');
    tmp.remove();
    showToast(successMsg);
  }
}

function switchTab(tabName: string): void {
  document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll<HTMLButtonElement>('[data-tab-link]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tabLink === tabName);
  });
  document.querySelectorAll<HTMLElement>('.tab-pane').forEach((pane) => {
    pane.classList.toggle('active', pane.id === `pane-${tabName}`);
  });
}

function wireUI(): void {
  // Tabs (inspector bar + Apple global nav links)
  document.querySelectorAll<HTMLButtonElement>('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.tab) switchTab(btn.dataset.tab);
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-tab-link]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tabLink;
      if (!target) return;
      switchTab(target);
      const panelEl = $('inspector-panel');
      if (panelEl.classList.contains('collapsed')) {
        panelEl.classList.remove('collapsed');
        $('btn-panel-toggle').setAttribute('aria-expanded', 'true');
      }
    });
  });

  // Camera presets
  document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = btn.dataset.view as ViewPreset;
      state.view = preset;
      document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', b === btn));
      viewer?.setViewPreset(preset);
      updateShareInput();
    });
  });

  $('btn-reset-cam').addEventListener('click', () => {
    state.view = 'iso';
    document.querySelectorAll('[data-view]').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.view === 'iso'));
    clearFeatureZone();
    viewer?.resetCamera();
    updateShareInput();
  });

  $('btn-clear-feature').addEventListener('click', clearFeatureZone);

  // Dimensions toggle (toolbar + checkbox synced)
  const setDims = (checked: boolean): void => {
    ($('chk-dims') as HTMLInputElement).checked = checked;
    $('btn-toggle-dims').classList.toggle('active', checked);
    viewer?.setShowDims(checked);
  };
  $('btn-toggle-dims').addEventListener('click', () => setDims(!$('btn-toggle-dims').classList.contains('active')));
  $('chk-dims').addEventListener('change', (e) => setDims((e.target as HTMLInputElement).checked));

  // Wireframe / edges overlay toggle
  const setWire = (checked: boolean): void => {
    ($('chk-wire') as HTMLInputElement).checked = checked;
    $('btn-toggle-wire').classList.toggle('active', checked);
    viewer?.setShowEdges(checked);
  };
  $('btn-toggle-wire').addEventListener('click', () => setWire(!$('btn-toggle-wire').classList.contains('active')));
  $('chk-wire').addEventListener('change', (e) => setWire((e.target as HTMLInputElement).checked));

  // Grid & Axes toggles
  $('chk-grid').addEventListener('change', (e) => viewer?.setShowGrid((e.target as HTMLInputElement).checked));
  $('chk-axes').addEventListener('change', (e) => viewer?.setShowAxes((e.target as HTMLInputElement).checked));

  // Section plane controls
  document.querySelectorAll<HTMLButtonElement>('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = (btn.dataset.axis || 'off') as SectionAxis;
      state.sectionAxis = next;
      state.sectionPos = next === 'z' ? 48 : 0;
      syncSectionUI();
    });
  });

  $('btn-toggle-section-quick').addEventListener('click', () => {
    if (state.sectionAxis === 'off') {
      state.sectionAxis = 'y';
      state.sectionPos = 0;
      state.showSectionPlane = true;
      switchTab('section');
    } else {
      state.sectionAxis = 'off';
    }
    syncSectionUI();
  });

  $('section-slider').addEventListener('input', (e) => {
    state.sectionPos = Number((e.target as HTMLInputElement).value);
    syncSectionUI();
  });

  $('btn-section-center').addEventListener('click', () => {
    state.sectionPos = state.sectionAxis === 'z' ? 32.5 : 0;
    syncSectionUI();
  });

  $('btn-section-flip').addEventListener('click', () => {
    state.sectionFlip = !state.sectionFlip;
    syncSectionUI();
  });

  $('btn-section-plane-vis').addEventListener('click', () => {
    state.showSectionPlane = !state.showSectionPlane;
    $('btn-section-plane-vis').textContent = state.showSectionPlane ? 'Hide Plane' : 'Show Plane';
    syncSectionUI();
  });

  // Fullscreen toggle
  $('btn-fullscreen').addEventListener('click', async () => {
    try {
      if (!document.fullscreenElement) {
        await $('viewport-area').requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      showToast('Fullscreen is not available in this browser context.');
    }
  });

  // Screenshot capture
  $('btn-screenshot').addEventListener('click', () => {
    if (!viewer || !metadata) return;
    const dataUrl = viewer.captureScreenshot();
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${metadata.project.component_id}_${metadata.project.revision}_${state.view}.png`;
    a.click();
    showToast('Viewport screenshot captured (PNG).');
  });

  // Share buttons
  $('btn-share-top').addEventListener('click', () => {
    updateShareInput();
    void copyText(buildShareUrl(), 'Shareable view link copied.');
  });
  $('btn-copy-share').addEventListener('click', () => {
    void copyText(buildShareUrl(), 'Shareable view link copied.');
  });
  $('btn-copy-whatsapp').addEventListener('click', () => {
    const comp = metadata?.project.component_id ?? 'P01-86F-2618';
    const rev = metadata?.project.revision ?? 'Rev A';
    const text = `ALIEN X — High-Performance Automotive Piston (${comp}, ${rev}) · Created by Akash Gupta: ${buildShareUrl()}`;
    void copyText(text, 'WhatsApp review message copied.');
  });

  // Mobile drawer toggle
  const panel = $('inspector-panel');
  const toggleBtn = $('btn-panel-toggle');
  if (window.innerWidth <= 960) {
    panel.classList.add('collapsed');
    toggleBtn.setAttribute('aria-expanded', 'false');
  }
  toggleBtn.addEventListener('click', () => {
    const collapsed = panel.classList.toggle('collapsed');
    toggleBtn.setAttribute('aria-expanded', String(!collapsed));
  });

  // Feedback form
  $('feedback-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const author = ($('fb-name') as HTMLInputElement).value.trim();
    const role = ($('fb-role') as HTMLInputElement).value.trim();
    const category = ($('fb-category') as HTMLSelectElement).value as ReviewComment['category'];
    const comment = ($('fb-comment') as HTMLTextAreaElement).value.trim();
    const attach = ($('fb-attach-view') as HTMLInputElement).checked;
    if (!author || !comment) return;

    const ctxParts: string[] = [];
    if (attach) {
      ctxParts.push(`View: ${state.view.toUpperCase()}`);
      if (state.sectionAxis !== 'off') {
        ctxParts.push(`Section: ${state.sectionAxis.toUpperCase()}=${state.sectionPos.toFixed(1)} mm`);
      }
      if (state.activeFeatureId) {
        ctxParts.push(`Zone: ${state.activeFeatureId}`);
      }
    }

    const entry: ReviewComment = {
      id: `${Date.now()}`,
      author,
      role,
      category,
      comment,
      createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
      context: ctxParts.length ? ctxParts.join(' · ') : undefined,
    };

    const next = [entry, ...loadComments()];
    saveComments(next);
    renderComments();
    ($('fb-comment') as HTMLTextAreaElement).value = '';
    showToast('Review comment saved locally.');
  });

  $('btn-export-comments').addEventListener('click', () => {
    const payload = {
      component_id: metadata?.project.component_id ?? 'P01-86F-2618',
      revision: metadata?.project.revision ?? 'Rev A',
      exported_at: new Date().toISOString(),
      comments: loadComments(),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${payload.component_id}_review_comments.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Exported comments JSON.');
  });

  // Retry button on error
  $('btn-retry-load').addEventListener('click', () => {
    window.location.reload();
  });
}

async function bootstrap(): Promise<void> {
  parseInitialQuery();
  wireUI();
  renderComments();

  try {
    const metaUrl = `${import.meta.env.BASE_URL}assets/piston-metadata.json`;
    const res = await fetch(metaUrl, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`Metadata HTTP ${res.status}`);
    metadata = (await res.json()) as PistonMetadata;
    populateDashboard(metadata);
    updateShareInput();

    viewer = new PistonViewer3D(
      $('canvas-mount'),
      document.getElementById('dim-svg') as unknown as SVGSVGElement,
      $('dim-labels'),
      metadata,
      {
        onProgress: (pct, text) => {
          $('loading-bar').style.width = `${Math.min(100, Math.max(4, pct))}%`;
          $('loading-sub').textContent = text;
        },
        onLoaded: ({ loadMs, triangleCount }) => {
          $('loading-overlay').classList.add('hidden');
          $('perf-tag').textContent = `${triangleCount.toLocaleString('en-US')} tris · ${loadMs} ms`;
          viewer?.setViewPreset(state.view, true);
          document.querySelectorAll('[data-view]').forEach((b) =>
            b.classList.toggle('active', (b as HTMLElement).dataset.view === state.view),
          );
          if (state.sectionAxis !== 'off') syncSectionUI();
          if (state.activeFeatureId) selectFeatureZone(state.activeFeatureId);
        },
        onError: (msg) => {
          $('loading-overlay').classList.add('hidden');
          $('error-message').textContent = msg;
          $('error-overlay').classList.remove('hidden');
        },
        onProbe: (result) => renderProbeResult(result),
      },
    );

    await viewer.loadModel();
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to initialize viewer.';
    $('loading-overlay').classList.add('hidden');
    $('error-message').textContent = msg;
    $('error-overlay').classList.remove('hidden');
  }
}

void bootstrap();
