import './bugatti.css';
import { FuryViewer3D } from './portfolio3d';

const mount = document.getElementById('fury-canvas-mount');
const statusBox = document.getElementById('viewer-status');
const statusText = document.getElementById('viewer-status-text');
const statusPct = document.getElementById('viewer-status-pct');

const insName = document.getElementById('ins-name');
const insId = document.getElementById('ins-id');
const insRev = document.getElementById('ins-rev');
const insMass = document.getElementById('ins-mass');
const insDesc = document.getElementById('ins-desc');

if (mount) {
  const viewer = new FuryViewer3D(mount, {
    onProgress: (pct, text) => {
      if (statusText) statusText.textContent = text;
      if (statusPct) statusPct.textContent = `${pct}%`;
    },
    onReady: () => {
      statusBox?.classList.add('hidden');
    },
    onError: (msg) => {
      if (statusText) statusText.textContent = msg;
      if (statusPct) statusPct.textContent = 'ERR';
    },
    onSelect: (info) => {
      if (!info) {
        if (insName) insName.textContent = 'Full Assembly';
        if (insId) insId.textContent = 'AXE-15-RC2';
        if (insRev) insRev.textContent = 'RC2_Rev04 (44 Parts)';
        if (insMass) insMass.textContent = 'Real CAD Volume × Material Density';
        if (insDesc) {
          insDesc.textContent = 'Click any engine component in the 3D viewport to inspect its component ID, revision, material mass, and engineering notes.';
        }
        return;
      }
      if (insName) insName.textContent = info.name;
      if (insId) insId.textContent = info.id;
      if (insRev) insRev.textContent = info.revision;
      if (insMass) insMass.textContent = info.mass;
      if (insDesc) insDesc.textContent = info.description;
    },
  });

  document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.view as 'hero' | 'front' | 'side' | 'top' | 'rear';
      viewer.setView(v);
    });
  });

  const btnExplode = document.getElementById('btn-explode');
  btnExplode?.addEventListener('click', () => {
    const on = viewer.toggleExplode();
    btnExplode.classList.toggle('active', on);
    btnExplode.textContent = on ? 'Assemble View' : 'Exploded View';
  });

  const btnSpin = document.getElementById('btn-spin');
  btnSpin?.addEventListener('click', () => {
    const on = viewer.toggleAutoRotate();
    btnSpin.classList.toggle('active', on);
    btnSpin.textContent = on ? 'Orbit On' : 'Orbit Off';
  });

  document.getElementById('btn-reset')?.addEventListener('click', () => {
    viewer.reset();
    btnExplode?.classList.remove('active');
    if (btnExplode) btnExplode.textContent = 'Exploded View';
  });
}

// Mobile nav toggle
const toggle = document.getElementById('nav-toggle');
const navLinks = document.getElementById('nav-links');
toggle?.addEventListener('click', () => {
  navLinks?.classList.toggle('open');
});
navLinks?.querySelectorAll('a').forEach((a) => {
  a.addEventListener('click', () => navLinks.classList.remove('open'));
});
