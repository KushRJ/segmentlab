/**
 * app.js — DOM wiring for SegmentLab.
 * All computation lives in segmentation-core.js; drawing in charts.js;
 * the bundled fictional sample in sample-data.js. Nothing leaves the tab.
 */
import {
  parseTransactionsCSV, segmentCustomers, buildInsights,
  buildCampaignCSV, buildMarkdownReport, formatMoney, formatPct,
} from './segmentation-core.js';
import { generateSampleTransactions, SAMPLE_META } from './sample-data.js';
import { drawScatter, drawSegmentBars, segmentColor } from './charts.js';

const $ = (id) => document.getElementById(id);
const els = {
  file: $('csv-file'), paste: $('csv-paste'), parsePaste: $('parse-paste'),
  loadSample: $('load-sample'), status: $('dataset-status'),
  error: $('error-box'), warning: $('warning-box'),
  k: $('k-select'), seed: $('seed-input'), scatterX: $('scatter-x'), rerun: $('rerun'),
  runSummary: $('run-summary'), kpis: $('kpi-cards'),
  segmentCards: $('segment-cards'), segmentTable: $('segment-table').querySelector('tbody'),
  bars: $('bars-chart'), scatter: $('scatter-chart'), legend: $('scatter-legend'),
  scatterSummary: $('scatter-summary'), insights: $('insights-list'),
  filter: $('segment-filter'), customerTable: $('customer-table').querySelector('tbody'),
  tableSummary: $('table-summary'), empty: $('empty-state'),
  exportCampaign: $('export-campaign'), exportAll: $('export-all'),
  exportReport: $('export-report'), copySummary: $('copy-summary'),
  exportStatus: $('export-status'),
};

let transactions = [];
let datasetLabel = 'bundled sample';
let analysis = null;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function showError(message) {
  els.error.textContent = message;
  els.error.hidden = !message;
}
function showWarning(message) {
  els.warning.textContent = message;
  els.warning.hidden = !message;
}

function download(filename, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  els.exportStatus.textContent = `Downloaded ${filename}.`;
}

function render() {
  if (!analysis) return;
  const { customers, profiles, totalRevenue } = analysis;
  const churnCount = customers.filter((c) => c.churnRisk).length;

  els.runSummary.textContent =
    `k-means (k=${analysis.k}, seed ${analysis.seed}): ${analysis.converged ? 'converged' : 'hit iteration cap'} ` +
    `in ${analysis.iterations} iterations · final inertia ${analysis.inertia.toFixed(1)} · ` +
    `reference date ${analysis.referenceDate}. Same data + seed always reproduces these segments.`;

  const kpis = [
    ['Customers', customers.length.toLocaleString(), `${analysis.transactionCount.toLocaleString()} transactions`],
    ['Total revenue', formatMoney(totalRevenue), `avg ${formatMoney(totalRevenue / customers.length)} per customer`],
    ['Segments', String(profiles.length), profiles.map((p) => p.name).join(' · ')],
    ['Churn-risk flags', String(churnCount), 'heuristic — see method note'],
  ];
  els.kpis.innerHTML = kpis.map(([label, value, sub]) =>
    `<article class="kpi-card"><p class="kpi-label">${esc(label)}</p>` +
    `<p class="kpi-value">${esc(value)}</p><p class="kpi-sub">${esc(sub)}</p></article>`).join('');

  els.segmentCards.innerHTML = profiles.map((p) => `
    <article class="segment-card" style="border-top-color:${segmentColor(p.name)}">
      <h3>${esc(p.name)}</h3>
      <p><strong>${p.size}</strong> customers (${formatPct(p.sizeShare)})</p>
      <p><strong>${formatMoney(p.revenue)}</strong> revenue (${formatPct(p.revenueShare)})</p>
      <p>Avg recency ${p.avgRecencyDays.toFixed(0)}d · ${p.avgFrequency.toFixed(1)} orders · ${formatMoney(p.avgMonetary)} spend</p>
      ${p.churnRiskCount ? `<p class="churn-flag">${p.churnRiskCount} churn-risk</p>` : ''}
    </article>`).join('');

  els.segmentTable.innerHTML = profiles.map((p) => `<tr>
    <td><span class="pill" style="background:${segmentColor(p.name)}">${esc(p.name)}</span></td>
    <td class="num">${p.size}</td><td class="num">${formatPct(p.sizeShare)}</td>
    <td class="num">${p.avgRecencyDays.toFixed(0)}d</td><td class="num">${p.avgFrequency.toFixed(1)}</td>
    <td class="num">${formatMoney(p.avgMonetary)}</td><td class="num">${formatMoney(p.revenue)}</td>
    <td class="num">${formatPct(p.revenueShare)}</td>
    <td class="num">${p.churnRiskCount || '—'}</td></tr>`).join('');

  els.legend.innerHTML = profiles.map((p) =>
    `<li><span class="swatch" style="background:${segmentColor(p.name)}" aria-hidden="true"></span>${esc(p.name)} (${p.size})</li>`).join('');

  drawSegmentBars(els.bars, profiles);
  drawScatter(els.scatter, customers, els.scatterX.value);
  const top = profiles[0];
  els.scatterSummary.textContent =
    `${customers.length} customers plotted. Largest revenue segment: ${top.name} — ` +
    `${formatPct(top.sizeShare, 0)} of customers, ${formatPct(top.revenueShare, 0)} of revenue.`;

  els.insights.innerHTML = buildInsights(analysis).map((i) => `<li>${esc(i)}</li>`).join('');

  const previous = els.filter.value;
  els.filter.innerHTML = '<option value="">All segments</option>' +
    profiles.map((p) => `<option value="${esc(p.name)}">${esc(p.name)} (${p.size})</option>`).join('');
  if (profiles.some((p) => p.name === previous)) els.filter.value = previous;
  renderCustomers();
}

function renderCustomers() {
  if (!analysis) return;
  const segment = els.filter.value;
  const rows = analysis.customers.filter((c) => !segment || c.segment === segment);
  els.empty.hidden = rows.length > 0;
  els.tableSummary.textContent = segment
    ? `Showing ${rows.length} customers in ${segment}.`
    : `Showing all ${rows.length} customers, sorted by lifetime spend.`;
  els.customerTable.innerHTML = rows.map((c) => `<tr>
    <td>${esc(c.customerId)}</td>
    <td><span class="pill" style="background:${segmentColor(c.segment)}">${esc(c.segment)}</span></td>
    <td>${esc(c.classicSegment)}</td>
    <td class="num">${c.recencyDays}</td><td class="num">${c.frequency}</td>
    <td class="num">${formatMoney(c.monetary)}</td><td class="num">${c.rfmScore}</td>
    <td>${esc(c.lastDate)}</td>
    <td>${c.churnRisk ? '<span class="churn-flag">⚑ yes</span>' : '—'}</td></tr>`).join('');
}

function run(label) {
  showError('');
  try {
    const seed = Number.parseInt(els.seed.value, 10);
    analysis = segmentCustomers(transactions, {
      k: Number(els.k.value),
      seed: Number.isFinite(seed) ? seed : 42,
    });
    datasetLabel = label;
    els.status.textContent =
      `${label}: ${analysis.customers.length} customers from ${analysis.transactionCount} transactions.`;
    render();
  } catch (err) {
    analysis = null;
    showError(err.message);
    els.status.textContent = 'Could not segment this data — see the error below.';
  }
}

function loadSample() {
  transactions = generateSampleTransactions();
  showWarning('');
  run(`Bundled sample (${SAMPLE_META.description})`);
}

els.loadSample.addEventListener('click', loadSample);
els.rerun.addEventListener('click', () => run(datasetLabel));
els.k.addEventListener('change', () => run(datasetLabel));
els.scatterX.addEventListener('change', () => {
  if (analysis) drawScatter(els.scatter, analysis.customers, els.scatterX.value);
});
els.filter.addEventListener('change', renderCustomers);

els.parsePaste.addEventListener('click', () => {
  try {
    const { transactions: parsed, warnings } = parseTransactionsCSV(els.paste.value);
    transactions = parsed;
    showWarning(warnings.join(' '));
    run('Pasted CSV');
  } catch (err) { showError(err.message); }
});

els.file.addEventListener('change', async () => {
  const file = els.file.files?.[0];
  if (!file) return;
  try {
    const { transactions: parsed, warnings } = parseTransactionsCSV(await file.text());
    transactions = parsed;
    showWarning(warnings.join(' '));
    run(`Uploaded file ${file.name}`);
  } catch (err) { showError(err.message); }
});

els.exportCampaign.addEventListener('click', () => {
  if (!analysis) return;
  const segment = els.filter.value || null;
  const slug = segment ? segment.toLowerCase().replace(/[^a-z0-9]+/g, '-') : 'all';
  download(`segmentlab-campaign-${slug}.csv`,
    buildCampaignCSV(analysis.customers, segment), 'text/csv');
});
els.exportAll.addEventListener('click', () => {
  if (analysis) download('segmentlab-customers.csv', buildCampaignCSV(analysis.customers), 'text/csv');
});
els.exportReport.addEventListener('click', () => {
  if (analysis) download('segmentlab-report.md', buildMarkdownReport(analysis, datasetLabel), 'text/markdown');
});
els.copySummary.addEventListener('click', async () => {
  if (!analysis) return;
  const text = buildInsights(analysis).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    els.exportStatus.textContent = 'Summary copied to clipboard.';
  } catch {
    els.exportStatus.textContent = 'Clipboard unavailable in this browser — download the Markdown report instead.';
  }
});

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (!analysis) return;
    drawSegmentBars(els.bars, analysis.profiles);
    drawScatter(els.scatter, analysis.customers, els.scatterX.value);
  }, 150);
});

loadSample();
