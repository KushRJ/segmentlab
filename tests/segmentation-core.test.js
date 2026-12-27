import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mulberry32, parseTransactionsCSV, parseDate, parseAmount, computeRFM,
  quintileScores, classicSegment, scoreRFM, standardise, rfmFeatures,
  kmeans, nameSegments, flagChurnRisk, profileSegments, segmentCustomers,
  buildInsights, buildCampaignCSV, buildMarkdownReport,
} from '../js/segmentation-core.js';
import { generateSampleTransactions, SAMPLE_META } from '../js/sample-data.js';

const txn = (customerId, date, amount, orders = 1) =>
  ({ customerId, date, time: parseDate(date), amount, orders });

/* RNG + sample */
test('mulberry32 is deterministic per seed and differs across seeds', () => {
  const a = mulberry32(7), b = mulberry32(7), c = mulberry32(8);
  const seqA = [a(), a(), a()];
  assert.deepEqual(seqA, [b(), b(), b()]);
  assert.notDeepEqual(seqA, [c(), c(), c()]);
  assert.ok(seqA.every((v) => v >= 0 && v < 1));
});

test('sample data: ~200 customers, deterministic, planted structure present', () => {
  const t1 = generateSampleTransactions();
  const t2 = generateSampleTransactions();
  assert.deepEqual(t1, t2);
  assert.equal(new Set(t1.map((t) => t.customerId)).size, SAMPLE_META.customers);
  assert.equal(SAMPLE_META.customers, 200);
  assert.ok(t1.length > 1000);
  assert.ok(t1.every((t) => t.amount > 0 && t.orders === 1));
});

/* CSV parser */
test('parser: basic customer_id,date,amount', () => {
  const { transactions, skipped } = parseTransactionsCSV(
    'customer_id,date,amount\nA,2026-12-01,10.50\nA,2026-12-03,20\nB,2026-11-01,5');
  assert.equal(transactions.length, 3);
  assert.equal(skipped, 0);
  assert.equal(transactions[0].customerId, 'A');
  assert.equal(transactions[0].amount, 10.5);
});

test('parser: aliases, quoted fields, currency, BOM, CRLF, orders column', () => {
  const csv = '\uFEFFCustomer,Order_Date,Revenue,Orders\r\n"Smith, J",01/12/2026,"$1,234.50",2\r\nB,2026-12-02,€40,1\r\n';
  const { transactions } = parseTransactionsCSV(csv);
  assert.equal(transactions.length, 2);
  assert.equal(transactions[0].customerId, 'Smith, J');
  assert.equal(transactions[0].amount, 1234.5);
  assert.equal(transactions[0].orders, 2);
  assert.equal(transactions[0].date, '2026-12-01'); // DD/MM/YYYY
});

test('parser: invalid rows are skipped and counted, valid rows survive', () => {
  const { transactions, skipped, warnings } = parseTransactionsCSV(
    'customer_id,date,amount\nA,2026-12-01,10\n,2026-12-01,10\nB,not-a-date,10\nC,2026-12-01,abc\nD,2026-12-02,7');
  assert.equal(transactions.length, 2);
  assert.equal(skipped, 3);
  assert.match(warnings[0], /Skipped 3/);
});

test('parser: missing columns / empty / all-invalid throw friendly errors', () => {
  assert.throws(() => parseTransactionsCSV(''), /No CSV/);
  assert.throws(() => parseTransactionsCSV('a,b\n1,2'), /Missing required column/);
  assert.throws(() => parseTransactionsCSV('customer_id,date,amount\nX,,\n'), /No valid transactions/);
  assert.throws(() => parseTransactionsCSV('customer_id,date,amount\n"A,2026-12-01,10'), /unclosed/);
});

test('parseDate / parseAmount edge cases', () => {
  assert.equal(new Date(parseDate('2026-02-03')).toISOString().slice(0, 10), '2026-02-03');
  assert.equal(new Date(parseDate('03/02/2026')).toISOString().slice(0, 10), '2026-02-03');
  assert.ok(Number.isNaN(parseDate('nope')));
  assert.equal(parseAmount(' ₹2,500 '), 2500);
  assert.ok(Number.isNaN(parseAmount('')));
});

/* RFM */
test('computeRFM: recency vs max date, frequency, monetary, orders column', () => {
  const { customers, referenceDate } = computeRFM([
    txn('A', '2026-12-01', 100), txn('A', '2026-12-11', 50, 2), txn('B', '2026-11-11', 30),
  ]);
  assert.equal(referenceDate, '2026-12-11');
  const a = customers.find((c) => c.customerId === 'A');
  const b = customers.find((c) => c.customerId === 'B');
  assert.deepEqual([a.recencyDays, a.frequency, a.monetary], [0, 3, 150]);
  assert.equal(b.recencyDays, 30);
  assert.equal(a.avgOrderValue, 50);
  assert.equal(a.lastDate, '2026-12-11');
});

test('computeRFM: empty input and explicit reference date', () => {
  assert.deepEqual(computeRFM([]).customers, []);
  const { customers } = computeRFM([txn('A', '2026-12-01', 10)], parseDate('2026-12-31'));
  assert.equal(customers[0].recencyDays, 30);
});

test('quintileScores: spread, direction, ties share a score, small n', () => {
  assert.deepEqual(quintileScores([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], true),
    [1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
  // Recency: lower is better, so the smallest value scores 5.
  assert.deepEqual(quintileScores([0, 100], false), [4, 2]);
  const tied = quintileScores([5, 5, 5, 9], true);
  assert.equal(tied[0], tied[1]); assert.equal(tied[1], tied[2]);
  assert.ok(tied[3] > tied[0]);
  assert.deepEqual(quintileScores([7, 7, 7], true), [3, 3, 3]); // all equal → 3
  assert.deepEqual(quintileScores([7], true), [3]);               // n = 1
});

test('classicSegment rules cover the named segments', () => {
  assert.equal(classicSegment(5, 5, 5), 'Champions');
  assert.equal(classicSegment(5, 1, 2), 'New');
  assert.equal(classicSegment(1, 4, 4), 'At Risk');
  assert.equal(classicSegment(1, 1, 5), 'At Risk'); // high spend, gone quiet
  assert.equal(classicSegment(2, 2, 2), 'Hibernating');
  assert.equal(classicSegment(4, 3, 3), 'Loyal');
  assert.equal(classicSegment(3, 2, 2), 'Potential');
});

test('scoreRFM attaches scores, digit string and classic label', () => {
  const scored = scoreRFM([
    { customerId: 'A', recencyDays: 0, frequency: 20, monetary: 1000 },
    { customerId: 'B', recencyDays: 300, frequency: 1, monetary: 20 },
  ]);
  assert.match(scored[0].rfmScore, /^[1-5]{3}$/);
  assert.ok(scored[0].rfmTotal > scored[1].rfmTotal);
  assert.ok(scored.every((c) => c.classicSegment));
});

/* Standardisation + features */
test('standardise: zero mean, unit population std, zero-variance column safe', () => {
  const { scaled, means } = standardise([[1, 5], [2, 5], [3, 5], [4, 5]]);
  assert.deepEqual(means, [2.5, 5]);
  const col0 = scaled.map((r) => r[0]);
  assert.ok(Math.abs(col0.reduce((s, v) => s + v, 0)) < 1e-9);
  const variance = col0.reduce((s, v) => s + v * v, 0) / col0.length;
  assert.ok(Math.abs(variance - 1) < 1e-9);
  assert.ok(scaled.every((r) => r[1] === 0));
  assert.deepEqual(standardise([]).scaled, []);
});

test('rfmFeatures square-roots each dimension (skew dampening)', () => {
  assert.deepEqual(rfmFeatures({ recencyDays: 100, frequency: 9, monetary: 400 }), [10, 3, 20]);
});

/* K-means */
const BLOBS = [
  [0, 0], [0.1, -0.1], [-0.1, 0.1], [0.2, 0],
  [10, 10], [10.1, 9.9], [9.9, 10.1], [10, 10.2],
];

test('kmeans separates obvious blobs', () => {
  const r = kmeans(BLOBS, { k: 2, seed: 42 });
  assert.equal(r.assignments[0], r.assignments[3]);
  assert.equal(r.assignments[4], r.assignments[7]);
  assert.notEqual(r.assignments[0], r.assignments[4]);
  assert.ok(r.converged);
});

test('kmeans is deterministic for a fixed seed', () => {
  const a = kmeans(BLOBS, { k: 3, seed: 123 });
  const b = kmeans(BLOBS, { k: 3, seed: 123 });
  assert.deepEqual(a.assignments, b.assignments);
  assert.deepEqual(a.centroids, b.centroids);
  assert.equal(a.inertia, b.inertia);
});

test('kmeans inertia history is non-increasing and final inertia is smallest', () => {
  const r = kmeans(BLOBS, { k: 3, seed: 5 });
  for (let i = 1; i < r.inertiaHistory.length; i++) {
    assert.ok(r.inertiaHistory[i] <= r.inertiaHistory[i - 1] + 1e-9,
      `inertia rose at iteration ${i}`);
  }
  assert.ok(r.inertia <= r.inertiaHistory.at(-1) + 1e-9);
  assert.ok(r.iterations >= 1 && r.iterations <= 100);
});

test('kmeans validates k and handles k = n and duplicate points', () => {
  assert.throws(() => kmeans(BLOBS, { k: 99 }), RangeError);
  assert.throws(() => kmeans([], { k: 1 }), /at least one/);
  assert.throws(() => kmeans(BLOBS, { k: 0 }), RangeError);
  const dup = kmeans([[1, 1], [1, 1], [1, 1], [5, 5]], { k: 2, seed: 3 });
  assert.equal(dup.assignments.length, 4);
  assert.ok(Number.isFinite(dup.inertia));
});

/* Naming + churn + profiles */
const BASE = Array.from({ length: 100 }, (_, i) => ({
  customerId: `C${i}`, recencyDays: 20 + i * 3, frequency: 1 + (i % 12), monetary: 50 + i * 15,
}));

test('nameSegments derives names from centroids, not index order', () => {
  // Deliberately shuffled centroid order.
  const names = nameSegments([
    [300, 2, 120],    // stale, low value
    [5, 18, 2800],    // recent, frequent, high spend
    [260, 10, 1200],  // stale but valuable
    [8, 1.5, 90],     // very recent, few orders
  ], BASE);
  assert.deepEqual(names, ['Hibernating', 'Champions', 'At Risk', 'New']);
});

test('nameSegments de-duplicates split clusters with a qualified variant', () => {
  const names = nameSegments([[300, 2, 120], [280, 3, 200], [5, 18, 2800]], BASE);
  assert.equal(new Set(names).size, 3);
  assert.ok(names.filter((n) => n.startsWith('Hibernating')).length === 2);
  assert.ok(names.includes('Champions'));
});

test('flagChurnRisk flags stale-but-valuable, not recent or low-value', () => {
  const customers = scoreRFM([
    ...Array.from({ length: 20 }, (_, i) => ({
      customerId: `R${i}`, recencyDays: 5, frequency: 3, monetary: 200,
    })),
    { customerId: 'STALE-VALUABLE', recencyDays: 250, frequency: 15, monetary: 3000 },
    { customerId: 'STALE-CHEAP', recencyDays: 260, frequency: 1, monetary: 30 },
    { customerId: 'RECENT-VALUABLE', recencyDays: 2, frequency: 15, monetary: 3000 },
  ]);
  const flagged = flagChurnRisk(customers);
  assert.ok(flagged.has('STALE-VALUABLE'));
  assert.ok(!flagged.has('STALE-CHEAP'));
  assert.ok(!flagged.has('RECENT-VALUABLE'));
});

test('profileSegments: sizes, averages and revenue shares sum correctly', () => {
  const customers = [
    { segment: 'Champions', recencyDays: 5, frequency: 10, monetary: 1000, churnRisk: false },
    { segment: 'Champions', recencyDays: 15, frequency: 20, monetary: 3000, churnRisk: false },
    { segment: 'Hibernating', recencyDays: 300, frequency: 1, monetary: 100, churnRisk: true },
  ];
  const profiles = profileSegments(customers);
  assert.equal(profiles[0].name, 'Champions'); // sorted by revenue
  assert.equal(profiles[0].size, 2);
  assert.equal(profiles[0].avgRecencyDays, 10);
  assert.ok(Math.abs(profiles.reduce((s, p) => s + p.revenueShare, 0) - 1) < 1e-9);
  assert.equal(profiles[1].churnRiskCount, 1);
});

/* Full pipeline on the sample */
test('segmentCustomers recovers planted segments at k=5', () => {
  const a = segmentCustomers(generateSampleTransactions(), { k: 5, seed: 42 });
  assert.equal(a.customers.length, 200);
  assert.ok(a.converged);
  const byName = Object.fromEntries(a.profiles.map((p) => [p.name, p]));
  for (const name of ['Champions', 'Loyal', 'At Risk', 'Hibernating', 'New']) {
    assert.ok(byName[name], `missing segment ${name}`);
  }
  // Planted: 24 Champions; clustering should land close and they should
  // punch far above their weight in revenue.
  assert.ok(byName.Champions.size >= 18 && byName.Champions.size <= 30);
  assert.ok(byName.Champions.revenueShare > 0.3);
  assert.ok(byName.Champions.sizeShare < 0.2);
  assert.ok(byName.Hibernating.avgRecencyDays > 180);
  assert.ok(a.customers.every((c) => c.segment && c.rfmScore && typeof c.churnRisk === 'boolean'));
});

test('segmentCustomers is reproducible and validates tiny inputs', () => {
  const tx = generateSampleTransactions();
  const a = segmentCustomers(tx, { k: 4, seed: 9 });
  const b = segmentCustomers(tx, { k: 4, seed: 9 });
  assert.deepEqual(a.customers.map((c) => c.segment), b.customers.map((c) => c.segment));
  assert.throws(() => segmentCustomers([txn('A', '2026-12-01', 10)]), /at least 3/);
  // k larger than customer count is clamped, not fatal.
  const small = segmentCustomers(
    [txn('A', '2026-12-01', 10), txn('B', '2026-12-02', 20), txn('C', '2026-11-01', 5)],
    { k: 6, seed: 1 });
  assert.equal(small.k, 3);
});

test('buildInsights states the champions concentration with real numbers', () => {
  const a = segmentCustomers(generateSampleTransactions(), { k: 5, seed: 42 });
  const insights = buildInsights(a);
  assert.ok(insights.length >= 3);
  assert.match(insights[0], /Champions are \d+% of customers/);
  assert.match(insights[0], /% of revenue/);
});

/* Exports */
test('buildCampaignCSV: header, per-segment filter, escaping, sort order', () => {
  const a = segmentCustomers(generateSampleTransactions(), { k: 5, seed: 42 });
  const all = buildCampaignCSV(a.customers);
  const lines = all.trim().split('\n');
  assert.equal(lines[0],
    'customer_id,segment,classic_rfm_segment,recency_days,frequency,monetary,rfm_score,churn_risk,last_purchase');
  assert.equal(lines.length, 201);
  const champions = buildCampaignCSV(a.customers, 'Champions').trim().split('\n');
  const expected = a.customers.filter((c) => c.segment === 'Champions').length;
  assert.equal(champions.length, expected + 1);
  assert.ok(champions.slice(1).every((l) => l.includes(',Champions,')));
  // Sorted by monetary descending within the export.
  const amounts = champions.slice(1).map((l) => Number(l.split(',')[5]));
  assert.deepEqual(amounts, [...amounts].sort((x, y) => y - x));
});

test('buildMarkdownReport contains method, segment table and honest labels', () => {
  const a = segmentCustomers(generateSampleTransactions(), { k: 5, seed: 42 });
  const md = buildMarkdownReport(a, 'bundled sample');
  assert.match(md, /# SegmentLab/);
  assert.match(md, /k-means/);
  assert.match(md, /Champions/);
  assert.match(md, /not a predictive model/);
  assert.match(md, /No LLM/);
  assert.match(md, /No data left the browser/);
});
