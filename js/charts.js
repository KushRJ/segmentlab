/**
 * charts.js — hand-rolled canvas charts (no chart library, no CDN).
 * HiDPI-aware; every chart in the page is paired with a data table /
 * text summary for screen-reader and keyboard users.
 */

const BASE_COLORS = [
  ['Champions', '#38d9a9'],
  ['Near-Champions', '#2dd4bf'],
  ['Loyal', '#5b9dff'],
  ['Potential', '#a78bfa'],
  ['New', '#fbbf24'],
  ['At Risk', '#fb7185'],
  ['Hibernating', '#94a3b8'],
];

export function segmentColor(name) {
  const hit = BASE_COLORS.find(([base]) => name.startsWith(base));
  return hit ? hit[1] : '#e2e8f0';
}

function setupCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 640;
  const height = canvas.clientHeight || 340;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.font = '12px system-ui, sans-serif';
  return { ctx, width, height };
}

const AXIS = '#5b6b87';
const GRID = 'rgba(120,140,175,0.16)';
const LABEL = '#a7b3c7';

function niceMax(v) {
  if (v <= 0) return 1;
  const pow = 10 ** Math.floor(Math.log10(v));
  return Math.ceil(v / pow) * pow;
}

/**
 * Scatter of customers coloured by segment.
 * xKey: 'frequency' | 'recencyDays'; y is always monetary.
 */
export function drawScatter(canvas, customers, xKey = 'frequency') {
  const { ctx, width, height } = setupCanvas(canvas);
  const pad = { l: 58, r: 14, t: 14, b: 40 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const xMax = niceMax(Math.max(...customers.map((c) => c[xKey]), 1) * 1.05);
  const yMax = niceMax(Math.max(...customers.map((c) => c.monetary), 1) * 1.05);
  const x = (v) => pad.l + (v / xMax) * plotW;
  const y = (v) => pad.t + plotH - (v / yMax) * plotH;

  ctx.strokeStyle = GRID; ctx.fillStyle = LABEL; ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const gy = pad.t + (plotH / 4) * i;
    ctx.beginPath(); ctx.moveTo(pad.l, gy); ctx.lineTo(width - pad.r, gy); ctx.stroke();
    const val = yMax * (1 - i / 4);
    ctx.textAlign = 'right';
    ctx.fillText(val >= 1000 ? `$${(val / 1000).toFixed(val >= 10000 ? 0 : 1)}k` : `$${val.toFixed(0)}`, pad.l - 6, gy + 4);
    const gx = pad.l + (plotW / 4) * i;
    ctx.textAlign = 'center';
    ctx.fillText(String(Math.round((xMax / 4) * i)), gx, height - pad.b + 18);
  }
  ctx.strokeStyle = AXIS;
  ctx.beginPath();
  ctx.moveTo(pad.l, pad.t); ctx.lineTo(pad.l, height - pad.b); ctx.lineTo(width - pad.r, height - pad.b);
  ctx.stroke();
  ctx.fillStyle = LABEL; ctx.textAlign = 'center';
  ctx.fillText(xKey === 'frequency' ? 'Frequency (orders) →' : 'Recency (days since last purchase) →',
    pad.l + plotW / 2, height - 6);
  ctx.save();
  ctx.translate(14, pad.t + plotH / 2); ctx.rotate(-Math.PI / 2);
  ctx.fillText('Monetary (lifetime spend) →', 0, 0);
  ctx.restore();

  // Deterministic tiny jitter on integer frequency so points don't stack.
  customers.forEach((c, i) => {
    const jitter = xKey === 'frequency' ? ((i * 37) % 11 - 5) / 22 : 0;
    ctx.beginPath();
    ctx.arc(x(c[xKey] + jitter), y(c.monetary), c.churnRisk ? 4.2 : 3.2, 0, Math.PI * 2);
    ctx.fillStyle = segmentColor(c.segment);
    ctx.globalAlpha = 0.82;
    ctx.fill();
    if (c.churnRisk) { ctx.globalAlpha = 1; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2; ctx.stroke(); }
  });
  ctx.globalAlpha = 1;
}

/** Grouped bars per segment: share of customers vs share of revenue. */
export function drawSegmentBars(canvas, profiles) {
  const { ctx, width, height } = setupCanvas(canvas);
  const pad = { l: 44, r: 14, t: 26, b: 52 };
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const maxShare = niceMax(Math.max(...profiles.flatMap((p) => [p.sizeShare, p.revenueShare]), 0.1) * 1.15);
  const y = (v) => pad.t + plotH - (v / maxShare) * plotH;

  ctx.strokeStyle = GRID; ctx.fillStyle = LABEL;
  for (let i = 0; i <= 4; i++) {
    const gy = pad.t + (plotH / 4) * i;
    ctx.beginPath(); ctx.moveTo(pad.l, gy); ctx.lineTo(width - pad.r, gy); ctx.stroke();
    ctx.textAlign = 'right';
    ctx.fillText(`${Math.round(maxShare * (1 - i / 4) * 100)}%`, pad.l - 6, gy + 4);
  }
  // Legend
  ctx.textAlign = 'left';
  ctx.fillStyle = '#5b9dff'; ctx.fillRect(pad.l, 6, 12, 12);
  ctx.fillStyle = LABEL; ctx.fillText('% of customers', pad.l + 17, 16);
  ctx.fillStyle = '#94a3b8'; ctx.fillRect(pad.l + 128, 6, 12, 12);
  ctx.fillStyle = LABEL; ctx.fillText('% of revenue (segment colour)', pad.l + 145, 16);

  const groupW = plotW / Math.max(1, profiles.length);
  const barW = Math.min(34, groupW / 3);
  profiles.forEach((p, i) => {
    const cx = pad.l + groupW * i + groupW / 2;
    ctx.fillStyle = '#5b9dff';
    ctx.fillRect(cx - barW - 2, y(p.sizeShare), barW, pad.t + plotH - y(p.sizeShare));
    ctx.fillStyle = segmentColor(p.name);
    ctx.fillRect(cx + 2, y(p.revenueShare), barW, pad.t + plotH - y(p.revenueShare));
    ctx.fillStyle = LABEL; ctx.textAlign = 'center';
    ctx.fillText(`${(p.sizeShare * 100).toFixed(0)}%`, cx - barW / 2 - 2, y(p.sizeShare) - 5);
    ctx.fillText(`${(p.revenueShare * 100).toFixed(0)}%`, cx + barW / 2 + 2, y(p.revenueShare) - 5);
    // Segment label (wrap long names crudely onto two lines)
    const words = p.name.split(' ');
    const lines = words.length > 1 && p.name.length > 11
      ? [words.slice(0, -1).join(' '), words.at(-1)] : [p.name];
    lines.forEach((line, li) => ctx.fillText(line, cx, height - pad.b + 18 + li * 14));
  });
  ctx.strokeStyle = AXIS;
  ctx.beginPath(); ctx.moveTo(pad.l, pad.t + plotH); ctx.lineTo(width - pad.r, pad.t + plotH); ctx.stroke();
}
