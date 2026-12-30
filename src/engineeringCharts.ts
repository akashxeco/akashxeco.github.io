/** Scientific monochrome + ice-blue SVG charts and FEA Turbo colormap. */

export function scientificColor(tRaw: number): [number, number, number] {
  const t = Math.max(0, Math.min(1, tRaw));
  // Calibrated blue -> cyan -> green -> amber -> red FEA scale (desaturated for clean CAD legibility)
  const stops: Array<[number, number, number, number]> = [
    [0.0, 0.14, 0.24, 0.56],
    [0.25, 0.16, 0.56, 0.72],
    [0.5, 0.28, 0.74, 0.42],
    [0.75, 0.88, 0.72, 0.22],
    [1.0, 0.82, 0.20, 0.18],
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (t >= a[0] && t <= b[0]) {
      const u = (t - a[0]) / (b[0] - a[0]);
      return [
        a[1] + (b[1] - a[1]) * u,
        a[2] + (b[2] - a[2]) * u,
        a[3] + (b[3] - a[3]) * u,
      ];
    }
  }
  return [0.82, 0.20, 0.18];
}

export function svgLineChart(opts: {
  x: number[];
  y: number[];
  y2?: number[];
  width?: number;
  height?: number;
  xLabel: string;
  yLabel: string;
  cursorX?: number;
  refLineY?: number;
  refLabel?: string;
  stroke1?: string;
  stroke2?: string;
  yMinOverride?: number;
  yMaxOverride?: number;
}): string {
  const W = opts.width ?? 290;
  const H = opts.height ?? 116;
  const pL = 36;
  const pR = 8;
  const pT = 10;
  const pB = 22;
  const iw = W - pL - pR;
  const ih = H - pT - pB;

  const xMin = Math.min(...opts.x);
  const xMax = Math.max(...opts.x);
  const allY = opts.y2 ? opts.y.concat(opts.y2) : opts.y;
  const yMin = opts.yMinOverride ?? Math.min(...allY);
  const yMax = opts.yMaxOverride ?? Math.max(...allY);
  const xSpan = xMax - xMin || 1;
  const ySpan = yMax - yMin || 1;

  const sx = (v: number) => pL + ((v - xMin) / xSpan) * iw;
  const sy = (v: number) => pT + ih - ((v - yMin) / ySpan) * ih;

  const poly = (ys: number[]) =>
    opts.x.map((xv, i) => `${sx(xv).toFixed(1)},${sy(ys[i]).toFixed(1)}`).join(' ');

  const c1 = opts.stroke1 ?? 'var(--chart-line)';
  const c2 = opts.stroke2 ?? 'var(--chart-line-2)';

  let extra = '';
  if (opts.refLineY !== undefined && opts.refLineY >= yMin && opts.refLineY <= yMax) {
    const ry = sy(opts.refLineY).toFixed(1);
    extra += `<line x1="${pL}" y1="${ry}" x2="${W - pR}" y2="${ry}" stroke="#d4a017" stroke-width="0.9" stroke-dasharray="3 3" />`;
    if (opts.refLabel) {
      extra += `<text x="${W - pR - 2}" y="${(sy(opts.refLineY) - 3).toFixed(1)}" text-anchor="end" fill="#d4a017" font-size="7.5" font-family="var(--font-mono)">${opts.refLabel}</text>`;
    }
  }
  if (opts.cursorX !== undefined && opts.cursorX >= xMin && opts.cursorX <= xMax) {
    const cx = sx(opts.cursorX).toFixed(1);
    extra += `<line data-cursor="1" x1="${cx}" y1="${pT}" x2="${cx}" y2="${pT + ih}" stroke="var(--accent)" stroke-width="1" stroke-dasharray="2 2" />`;
  }

  return `<svg viewBox="0 0 ${W} ${H}" class="eng-svg" role="img" aria-label="${opts.yLabel} vs ${opts.xLabel}">
    <line x1="${pL}" y1="${pT}" x2="${pL}" y2="${pT + ih}" stroke="var(--hairline-strong)" stroke-width="0.8"/>
    <line x1="${pL}" y1="${pT + ih}" x2="${W - pR}" y2="${pT + ih}" stroke="var(--hairline-strong)" stroke-width="0.8"/>
    <line x1="${pL}" y1="${pT + ih / 2}" x2="${W - pR}" y2="${pT + ih / 2}" stroke="var(--hairline)" stroke-width="0.6"/>
    ${extra}
    <polyline fill="none" stroke="${c1}" stroke-width="1.35" points="${poly(opts.y)}" />
    ${opts.y2 ? `<polyline fill="none" stroke="${c2}" stroke-width="1.15" stroke-dasharray="3 2" points="${poly(opts.y2)}" />` : ''}
    <text x="${pL - 4}" y="${pT + 7}" text-anchor="end" fill="var(--muted)" font-size="7.5" font-family="var(--font-mono)">${yMax.toFixed(0)}</text>
    <text x="${pL - 4}" y="${pT + ih}" text-anchor="end" fill="var(--muted)" font-size="7.5" font-family="var(--font-mono)">${yMin.toFixed(0)}</text>
    <text x="${pL}" y="${H - 6}" text-anchor="start" fill="var(--muted)" font-size="7.5" font-family="var(--font-mono)">${xMin.toFixed(0)}</text>
    <text x="${(pL + W - pR) / 2}" y="${H - 6}" text-anchor="middle" fill="var(--muted)" font-size="7.5" font-family="var(--font-mono)">${opts.xLabel}</text>
    <text x="${W - pR}" y="${H - 6}" text-anchor="end" fill="var(--muted)" font-size="7.5" font-family="var(--font-mono)">${xMax.toFixed(0)}</text>
    <text x="${pL + 4}" y="${pT + 8}" fill="var(--ink)" font-size="7.5" font-family="var(--font-mono)">${opts.yLabel}</text>
  </svg>`;
}

export function svgPVChart(volCc: number[], pBar: number[]): string {
  const W = 290;
  const H = 112;
  const pL = 36;
  const pR = 8;
  const pT = 10;
  const pB = 22;
  const iw = W - pL - pR;
  const ih = H - pT - pB;

  const vMin = Math.min(...volCc);
  const vMax = Math.max(...volCc);
  const pMax = Math.max(...pBar);
  const sx = (v: number) => pL + ((v - vMin) / (vMax - vMin || 1)) * iw;
  const sy = (p: number) => pT + ih - (p / (pMax || 1)) * ih;

  const pts = volCc.map((v, i) => `${sx(v).toFixed(1)},${sy(pBar[i]).toFixed(1)}`).join(' ');
  return `<svg viewBox="0 0 ${W} ${H}" class="eng-svg" role="img" aria-label="P-V Indicator Diagram">
    <line x1="${pL}" y1="${pT}" x2="${pL}" y2="${pT + ih}" stroke="var(--hairline-strong)" stroke-width="0.8"/>
    <line x1="${pL}" y1="${pT + ih}" x2="${W - pR}" y2="${pT + ih}" stroke="var(--hairline-strong)" stroke-width="0.8"/>
    <polygon points="${pts}" fill="var(--accent-soft)" stroke="var(--accent)" stroke-width="1.2"/>
    <text x="${pL - 4}" y="${pT + 7}" text-anchor="end" fill="var(--muted)" font-size="7.5" font-family="var(--font-mono)">${pMax.toFixed(0)}</text>
    <text x="${pL - 4}" y="${pT + ih}" text-anchor="end" fill="var(--muted)" font-size="7.5" font-family="var(--font-mono)">0</text>
    <text x="${pL}" y="${H - 6}" text-anchor="start" fill="var(--muted)" font-size="7.5" font-family="var(--font-mono)">${vMin.toFixed(0)}</text>
    <text x="${(pL + W - pR) / 2}" y="${H - 6}" text-anchor="middle" fill="var(--muted)" font-size="7.5" font-family="var(--font-mono)">Volume (cc)</text>
    <text x="${W - pR}" y="${H - 6}" text-anchor="end" fill="var(--muted)" font-size="7.5" font-family="var(--font-mono)">${vMax.toFixed(0)}</text>
    <text x="${pL + 4}" y="${pT + 8}" fill="var(--ink)" font-size="7.5" font-family="var(--font-mono)">P–V Loop (bar)</text>
  </svg>`;
}
