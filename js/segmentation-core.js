/**
 * segmentation-core.js — pure, dependency-free customer-segmentation logic.
 *
 * Classical ML implemented from scratch in vanilla JavaScript:
 * RFM computation, quintile scoring, feature standardisation, k-means
 * clustering (seeded k-means++ initialisation), rule-based segment naming,
 * a churn-risk heuristic, template-generated insights and exports.
 * No LLM, no APIs, no network. Everything here is deterministic given a
 * seed and is unit-tested with `node --test`.
 */

/* ------------------------------------------------------------------ RNG */

/** mulberry32: small, fast, seedable PRNG. Same seed → same stream. */
export function mulberry32(seed = 42) {
  let a = (seed >>> 0) || 1;
  return function next() {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* -------------------------------------------------------------- helpers */

export const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

/** Population standard deviation. */
export function std(xs) {
  if (!xs.length) return 0;
  const m = mean(xs);
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2)));
}

/** Linear-interpolation percentile, p in [0, 1]. */
export function percentile(xs, p) {
  if (!xs.length) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  if (sorted.length === 1) return sorted[0];
  const rank = Math.min(1, Math.max(0, p)) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo);
}

export const formatMoney = (n) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
export const formatPct = (share, digits = 1) => `${(share * 100).toFixed(digits)}%`;

/* ----------------------------------------------------------- CSV parser */

/** Split CSV text into rows of fields (quotes, "" escapes, CRLF, BOM). */
export function splitCSV(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  const src = String(text ?? '').replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((f) => f.trim() !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  if (inQuotes) throw new Error('CSV has an unclosed quoted field.');
  row.push(field);
  if (row.some((f) => f.trim() !== '')) rows.push(row);
  return rows;
}

const HEADER_ALIASES = {
  customerId: ['customer_id', 'customerid', 'customer', 'cust_id', 'user_id', 'id', 'email'],
  date: ['date', 'order_date', 'transaction_date', 'purchased_at', 'timestamp', 'day'],
  amount: ['amount', 'revenue', 'total', 'spend', 'value', 'price', 'sales', 'order_value'],
  orders: ['orders', 'order_count', 'quantity', 'qty', 'units'],
};

/** Parse a date as UTC. Accepts YYYY-MM-DD, YYYY/MM/DD and DD/MM/YYYY. */
export function parseDate(value) {
  const s = String(value ?? '').trim();
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3]);
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1]); // DD/MM/YYYY
  const t = Date.parse(s);
  return Number.isNaN(t) ? NaN : t;
}

/** Parse a money-ish number: strips $, €, £, ₹, commas and spaces. */
export function parseAmount(value) {
  const s = String(value ?? '').trim().replace(/[$€£₹,\s]/g, '');
  if (s === '' || s === '-') return NaN;
  return Number(s);
}

/**
 * Tolerant transaction parser.
 * Expected header: customer_id,date,amount[,orders] (aliases accepted,
 * case-insensitive). Invalid rows are skipped and counted, not fatal —
 * unless nothing usable remains.
 * @returns {{transactions: object[], skipped: number, warnings: string[]}}
 */
export function parseTransactionsCSV(text) {
  if (!text || !String(text).trim()) throw new Error('No CSV content provided.');
  const rows = splitCSV(text);
  if (rows.length < 2) throw new Error('CSV needs a header row and at least one data row.');
  const header = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
  const col = {};
  for (const [key, aliases] of Object.entries(HEADER_ALIASES)) {
    col[key] = header.findIndex((h) => aliases.includes(h));
  }
  const missing = ['customerId', 'date', 'amount'].filter((k) => col[k] === -1);
  if (missing.length) {
    const names = { customerId: 'customer_id', date: 'date', amount: 'amount' };
    throw new Error(
      `Missing required column(s): ${missing.map((k) => names[k]).join(', ')}. ` +
      `Found: ${rows[0].join(', ')}. Expected e.g. customer_id,date,amount.`);
  }
  const transactions = [];
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const customerId = String(r[col.customerId] ?? '').trim();
    const time = parseDate(r[col.date]);
    const amount = parseAmount(r[col.amount]);
    const orders = col.orders >= 0 ? parseAmount(r[col.orders]) : 1;
    if (!customerId || Number.isNaN(time) || !Number.isFinite(amount) ||
        !Number.isFinite(orders) || orders <= 0) { skipped++; continue; }
    transactions.push({
      customerId,
      date: new Date(time).toISOString().slice(0, 10),
      time,
      amount,
      orders,
    });
  }
  if (!transactions.length) {
    throw new Error('No valid transactions found. Check that dates and amounts parse ' +
      '(e.g. 2026-12-01 and 129.99) and customer_id is not empty.');
  }
  const warnings = skipped ? [`Skipped ${skipped} invalid row(s).`] : [];
  return { transactions, skipped, warnings };
}

/* ------------------------------------------------------------------ RFM */

const DAY = 86400000;

/**
 * Aggregate transactions into per-customer RFM.
 * Recency = whole days between the customer's last transaction and the
 * reference date (default: the latest transaction date in the data, so
 * the most recent customer has recency 0). Frequency = total orders
 * (sum of the optional orders column, default 1 per row).
 * Monetary = total amount.
 */
export function computeRFM(transactions, referenceTime = null) {
  if (!transactions?.length) return { customers: [], referenceDate: null };
  const ref = referenceTime ?? Math.max(...transactions.map((t) => t.time));
  const byId = new Map();
  for (const t of transactions) {
    let c = byId.get(t.customerId);
    if (!c) {
      c = { customerId: t.customerId, frequency: 0, monetary: 0, firstTime: t.time, lastTime: t.time };
      byId.set(t.customerId, c);
    }
    c.frequency += t.orders ?? 1;
    c.monetary += t.amount;
    c.firstTime = Math.min(c.firstTime, t.time);
    c.lastTime = Math.max(c.lastTime, t.time);
  }
  const customers = [...byId.values()].map((c) => ({
    customerId: c.customerId,
    recencyDays: Math.max(0, Math.round((ref - c.lastTime) / DAY)),
    frequency: c.frequency,
    monetary: Math.round(c.monetary * 100) / 100,
    avgOrderValue: c.frequency ? Math.round((c.monetary / c.frequency) * 100) / 100 : 0,
    firstDate: new Date(c.firstTime).toISOString().slice(0, 10),
    lastDate: new Date(c.lastTime).toISOString().slice(0, 10),
  }));
  customers.sort((a, b) => b.monetary - a.monetary || a.customerId.localeCompare(b.customerId));
  return { customers, referenceDate: new Date(ref).toISOString().slice(0, 10) };
}

/**
 * Quintile scores 1–5 (5 = best), rank-percentile based so ties always
 * share a score and small samples degrade gracefully:
 *   p = (# strictly worse + 0.5 × # equal) / n;  score = clamp(ceil(5p), 1, 5)
 * All-equal input → everyone scores 3. A single value → 3.
 */
export function quintileScores(values, higherIsBetter = true) {
  const n = values.length;
  return values.map((v) => {
    let worse = 0, equal = 0;
    for (const u of values) {
      if (u === v) equal++;
      else if (higherIsBetter ? u < v : u > v) worse++;
    }
    const p = (worse + 0.5 * equal) / n;
    return Math.min(5, Math.max(1, Math.ceil(p * 5)));
  });
}

/** Classic rule-based RFM segment from 1–5 scores (first match wins). */
export function classicSegment(r, f, m) {
  if (r >= 4 && f >= 4 && m >= 3) return 'Champions';
  if (r >= 4 && f <= 1) return 'New';
  if (r <= 2 && (f >= 3 || m >= 4)) return 'At Risk';
  if (r <= 2) return 'Hibernating';
  if (r >= 3 && f >= 3) return 'Loyal';
  return 'Potential';
}

/** Attach r/f/m scores, the "RFM" digit string, total and classic label. */
export function scoreRFM(customers) {
  const rScores = quintileScores(customers.map((c) => c.recencyDays), false);
  const fScores = quintileScores(customers.map((c) => c.frequency), true);
  const mScores = quintileScores(customers.map((c) => c.monetary), true);
  return customers.map((c, i) => ({
    ...c,
    rScore: rScores[i], fScore: fScores[i], mScore: mScores[i],
    rfmScore: `${rScores[i]}${fScores[i]}${mScores[i]}`,
    rfmTotal: rScores[i] + fScores[i] + mScores[i],
    classicSegment: classicSegment(rScores[i], fScores[i], mScores[i]),
  }));
}

/* --------------------------------------------------------- standardising */

/**
 * Z-score each column (population std). A zero-variance column becomes
 * all zeros (effective std reported as 1 to avoid dividing by zero).
 */
export function standardise(matrix) {
  if (!matrix.length) return { scaled: [], means: [], stds: [] };
  const dims = matrix[0].length;
  const means = [], stds = [];
  for (let d = 0; d < dims; d++) {
    const col = matrix.map((row) => row[d]);
    means.push(mean(col));
    const s = std(col);
    stds.push(s === 0 ? 1 : s);
  }
  const scaled = matrix.map((row) => row.map((v, d) => (v - means[d]) / stds[d]));
  return { scaled, means, stds };
}

/* --------------------------------------------------------------- k-means */

const dist2 = (a, b) => a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0);

/** k-means++ seeding driven by the seeded RNG (deterministic per seed). */
export function kmeansPlusPlusInit(points, k, rng) {
  const centroids = [points[Math.floor(rng() * points.length)].slice()];
  while (centroids.length < k) {
    const weights = points.map((p) => Math.min(...centroids.map((c) => dist2(p, c))));
    const total = weights.reduce((s, w) => s + w, 0);
    if (total === 0) { // all points coincide with existing centroids
      centroids.push(points[Math.floor(rng() * points.length)].slice());
      continue;
    }
    let threshold = rng() * total;
    let idx = weights.length - 1;
    for (let i = 0; i < weights.length; i++) {
      threshold -= weights[i];
      if (threshold <= 0) { idx = i; break; }
    }
    centroids.push(points[idx].slice());
  }
  return centroids;
}

/**
 * Lloyd's k-means from scratch.
 * @param {number[][]} points
 * @param {{k?:number, seed?:number, maxIter?:number}} opts
 * @returns {{assignments:number[], centroids:number[][], iterations:number,
 *            inertia:number, inertiaHistory:number[], converged:boolean, k:number}}
 * Inertia (within-cluster sum of squares) is recorded after each assignment
 * step; it is non-increasing. Empty clusters are re-seeded at the point
 * farthest from its centroid. Same points + seed ⇒ identical result.
 */
export function kmeans(points, { k = 4, seed = 42, maxIter = 100 } = {}) {
  if (!points?.length) throw new Error('k-means needs at least one point.');
  if (!Number.isInteger(k) || k < 1) throw new RangeError('k must be a positive integer.');
  if (k > points.length) throw new RangeError(`k (${k}) cannot exceed the number of points (${points.length}).`);
  const rng = mulberry32(seed);
  let centroids = kmeansPlusPlusInit(points, k, rng);
  let assignments = new Array(points.length).fill(0);
  const inertiaHistory = [];
  let converged = false;
  let iterations = 0;

  for (let iter = 0; iter < maxIter; iter++) {
    iterations = iter + 1;
    const next = points.map((p) => {
      let best = 0, bestD = Infinity;
      centroids.forEach((c, ci) => { const d = dist2(p, c); if (d < bestD) { bestD = d; best = ci; } });
      return best;
    });
    const inertia = points.reduce((s, p, i) => s + dist2(p, centroids[next[i]]), 0);
    inertiaHistory.push(inertia);
    const changed = next.some((a, i) => a !== assignments[i]);
    assignments = next;
    if (!changed && iter > 0) { converged = true; break; }

    // Recompute centroids; re-seed any empty cluster at the farthest point.
    const dims = points[0].length;
    const sums = Array.from({ length: k }, () => new Array(dims).fill(0));
    const counts = new Array(k).fill(0);
    points.forEach((p, i) => { counts[assignments[i]]++; p.forEach((v, d) => { sums[assignments[i]][d] += v; }); });
    centroids = sums.map((sum, ci) => {
      if (counts[ci] > 0) return sum.map((v) => v / counts[ci]);
      let far = 0, farD = -1;
      points.forEach((p, i) => { const d = dist2(p, centroids[assignments[i]]); if (d > farD) { farD = d; far = i; } });
      return points[far].slice();
    });
  }
  const inertia = points.reduce((s, p, i) => s + dist2(p, centroids[assignments[i]]), 0);
  return { assignments, centroids, iterations, inertia, inertiaHistory, converged, k };
}

/* --------------------------------------------------- naming + profiling */

/**
 * Segment naming is rule-based on each cluster centroid, expressed as
 * z-scores vs the whole customer base (zR recency — low is good — zF
 * frequency, zM monetary). First matching rule wins:
 *   stale (zR > 0.25) and historically frequent/valuable (zF > 0 or zM > 0)
 *       → At Risk
 *   stale (zR > 0.25) and low value            → Hibernating
 *   recent-ish (zR < 0.25), frequent (zF > 0.5), high spend (zM > 0.5)
 *       → Champions
 *   very recent (zR < −0.5), few orders (zF < −0.25) → New
 *   frequent (zF > 0) and not stale           → Loyal
 *   otherwise (recent but still developing)   → Potential
 * Names come from the centroids, never the arbitrary cluster index, so
 * they are stable across seeds. If two clusters earn the same name (e.g.
 * k=6 splits Hibernating in two), the centroid with the strongest affinity
 * for that name keeps it plain and the other gets a qualified variant
 * ("Hibernating (deep)"), keeping segment labels unique for filtering and
 * campaign export without pretending the split cluster is something else.
 */
export const SEGMENT_NAMES = ['Champions', 'Loyal', 'Potential', 'New', 'At Risk', 'Hibernating'];

const AFFINITY = {
  Champions: (zR, zF, zM) => -zR + zF + zM,
  Loyal: (zR, zF, zM) => -0.5 * zR + zF + 0.5 * zM,
  Potential: (zR, zF, zM) => -zR + 0.25 * zF + 0.25 * zM,
  New: (zR, zF, zM) => -1.5 * zR - zF - 0.5 * zM,
  'At Risk': (zR, zF, zM) => zR + zF + zM,
  Hibernating: (zR, zF, zM) => 1.5 * zR - zF - zM,
};

const QUALIFIED = {
  Champions: 'Near-Champions',
  Loyal: 'Loyal (developing)',
  Potential: 'Potential (early)',
  New: 'New (most recent)',
  'At Risk': 'At Risk (deep)',
  Hibernating: 'Hibernating (deep)',
};

function ruleName(zR, zF, zM) {
  if (zR > 0.25) return (zF > 0 || zM > 0) ? 'At Risk' : 'Hibernating';
  if (zR < 0.25 && zF > 0.5 && zM > 0.5) return 'Champions';
  if (zR < -0.5 && zF < -0.25) return 'New';
  if (zF > 0) return 'Loyal';
  return 'Potential';
}

/**
 * Name clusters from their centroids in ORIGINAL RFM units.
 * @param {number[][]} centroidsOriginal [recencyDays, frequency, monetary][]
 * @param {object[]} customers scored RFM customers (for base means/stds)
 * @returns {string[]} one unique name per centroid, same order
 */
export function nameSegments(centroidsOriginal, customers) {
  const cols = [
    customers.map((c) => c.recencyDays),
    customers.map((c) => c.frequency),
    customers.map((c) => c.monetary),
  ];
  const means = cols.map(mean);
  const stds = cols.map((c) => std(c) || 1);
  const zs = centroidsOriginal.map((c) => c.map((v, d) => (v - means[d]) / stds[d]));
  const names = zs.map((z) => ruleName(...z));
  // De-duplicate: strongest affinity keeps the plain name.
  const seen = new Map();
  names.forEach((name, i) => {
    if (!seen.has(name)) seen.set(name, []);
    seen.get(name).push(i);
  });
  for (const [name, idxs] of seen) {
    if (idxs.length < 2) continue;
    const ranked = [...idxs].sort((a, b) => AFFINITY[name](...zs[b]) - AFFINITY[name](...zs[a]));
    ranked.slice(1).forEach((idx, j) => {
      names[idx] = j === 0 ? QUALIFIED[name] : `${QUALIFIED[name]} ${j + 1}`;
    });
  }
  return names;
}

/**
 * Churn-risk heuristic (NOT a predictive model): historically valuable
 * customers who have gone quiet relative to the base — recency quintile
 * score ≤ 2 (stalest 40%) AND (frequency score ≥ 4 OR monetary score ≥ 4 —
 * historically in the top two quintiles on at least one value dimension).
 * This is exactly the classic RFM "At Risk" rule, applied per customer
 * regardless of which k-means segment they land in. It is relative: in a
 * uniformly recent base it still flags the stalest valuable customers,
 * so read it as "quietest valuable customers", not a churn probability.
 * Returns a Set of flagged customerIds.
 */
export function flagChurnRisk(customers) {
  const scored = customers[0]?.rScore !== undefined ? customers : scoreRFM(customers);
  return new Set(scored
    .filter((c) => c.rScore <= 2 && (c.fScore >= 4 || c.mScore >= 4))
    .map((c) => c.customerId));
}

/** Per-segment profile: size, averages, revenue + share, churn flags. */
export function profileSegments(customers) {
  const totalRevenue = customers.reduce((s, c) => s + c.monetary, 0);
  const bySegment = new Map();
  for (const c of customers) {
    if (!bySegment.has(c.segment)) bySegment.set(c.segment, []);
    bySegment.get(c.segment).push(c);
  }
  return [...bySegment.entries()].map(([name, members]) => {
    const revenue = members.reduce((s, c) => s + c.monetary, 0);
    return {
      name,
      size: members.length,
      sizeShare: customers.length ? members.length / customers.length : 0,
      avgRecencyDays: mean(members.map((c) => c.recencyDays)),
      avgFrequency: mean(members.map((c) => c.frequency)),
      avgMonetary: mean(members.map((c) => c.monetary)),
      revenue,
      revenueShare: totalRevenue ? revenue / totalRevenue : 0,
      churnRiskCount: members.filter((c) => c.churnRisk).length,
    };
  }).sort((a, b) => b.revenue - a.revenue);
}

/**
 * Feature transform before standardising: square-root each RFM dimension.
 * Frequency and monetary are heavily right-skewed (a few champions spend
 * 20× the median); without dampening, k-means spends its clusters splitting
 * the champions by spend instead of separating behaviourally distinct
 * groups (e.g. Loyal vs At Risk, who differ mainly in recency). Square
 * root is gentler than log — it keeps zero at zero and preserves order —
 * and each transformed column is then z-score standardised, so the three
 * dimensions enter k-means on comparable scales.
 */
export function rfmFeatures(customer) {
  return [Math.sqrt(Math.max(0, customer.recencyDays)),
          Math.sqrt(Math.max(0, customer.frequency)),
          Math.sqrt(Math.max(0, customer.monetary))];
}

/**
 * Full pipeline: transactions → scored RFM → standardised k-means →
 * named segments + profiles + insights. This is what the UI calls.
 */
export function segmentCustomers(transactions, { k = 5, seed = 42 } = {}) {
  const { customers: rfm, referenceDate } = computeRFM(transactions);
  if (rfm.length < 3) {
    throw new Error(`Need at least 3 distinct customers to segment; found ${rfm.length}.`);
  }
  const scored = scoreRFM(rfm);
  const effectiveK = Math.min(k, scored.length);
  const matrix = scored.map(rfmFeatures);
  const { scaled } = standardise(matrix);
  const result = kmeans(scaled, { k: effectiveK, seed });
  // Cluster centres in original RFM units = mean of members (exact, unlike
  // inverse-transforming a centroid of square roots). Used for naming.
  const centroidsOriginal = Array.from({ length: effectiveK }, (_, ci) => {
    const members = scored.filter((_, i) => result.assignments[i] === ci);
    return members.length
      ? [mean(members.map((c) => c.recencyDays)), mean(members.map((c) => c.frequency)),
         mean(members.map((c) => c.monetary))]
      : [0, 0, 0];
  });
  const names = nameSegments(centroidsOriginal, scored);
  const churn = flagChurnRisk(scored);
  const customers = scored.map((c, i) => ({
    ...c,
    cluster: result.assignments[i],
    segment: names[result.assignments[i]],
    churnRisk: churn.has(c.customerId),
  }));
  const profiles = profileSegments(customers);
  return {
    customers, profiles, referenceDate,
    k: effectiveK, seed,
    iterations: result.iterations, converged: result.converged,
    inertia: result.inertia, inertiaHistory: result.inertiaHistory,
    centroidsOriginal, segmentNames: names,
    totalRevenue: customers.reduce((s, c) => s + c.monetary, 0),
    transactionCount: transactions.length,
  };
}

/* -------------------------------------------------------------- insights */

/** Template-generated insights over computed statistics. No LLM. */
export function buildInsights(analysis) {
  const { profiles, customers, totalRevenue } = analysis;
  const insights = [];
  if (!profiles.length) return insights;
  const top = profiles[0];
  insights.push(
    `${top.name} are ${formatPct(top.sizeShare, 0)} of customers (${top.size} of ${customers.length}) ` +
    `but ${formatPct(top.revenueShare, 0)} of revenue (${formatMoney(top.revenue)} of ${formatMoney(totalRevenue)}).`);
  const champions = profiles.find((p) => p.name === 'Champions');
  if (champions && champions !== top) {
    insights.push(`Champions average ${champions.avgFrequency.toFixed(1)} orders and ` +
      `${formatMoney(champions.avgMonetary)} lifetime spend, last buying ${Math.round(champions.avgRecencyDays)} days ago on average.`);
  }
  const quiet = profiles.filter((p) => p.name.startsWith('At Risk') || p.name.startsWith('Hibernating'));
  if (quiet.length) {
    const n = quiet.reduce((s, p) => s + p.size, 0);
    const rev = quiet.reduce((s, p) => s + p.revenue, 0);
    insights.push(`${n} customers (${formatPct(n / customers.length, 0)}) sit in ` +
      `${quiet.map((p) => p.name).join(' + ')} — historically worth ${formatMoney(rev)} ` +
      `(${formatPct(totalRevenue ? rev / totalRevenue : 0, 0)} of revenue) but not buying recently. ` +
      `A win-back campaign targets exactly this group.`);
  }
  const churnCount = customers.filter((c) => c.churnRisk).length;
  if (churnCount) {
    const atStake = customers.filter((c) => c.churnRisk).reduce((s, c) => s + c.monetary, 0);
    insights.push(`${churnCount} high-value customers are flagged churn-risk ` +
      `(stalest recency quintiles, historically frequent or high-spend): ${formatMoney(atStake)} of historic revenue is going quiet.`);
  }
  const fresh = profiles.find((p) => p.name === 'New' || p.name === 'Potential');
  if (fresh) {
    insights.push(`${fresh.name} (${fresh.size} customers) average only ${fresh.avgFrequency.toFixed(1)} orders — ` +
      `the cheapest growth lever is usually a second-purchase nudge here, not more acquisition.`);
  }
  const sorted = [...customers].sort((a, b) => b.monetary - a.monetary);
  const topDecile = sorted.slice(0, Math.max(1, Math.round(customers.length * 0.1)));
  const decileShare = totalRevenue ? topDecile.reduce((s, c) => s + c.monetary, 0) / totalRevenue : 0;
  insights.push(`Revenue concentration: the top 10% of customers by spend account for ${formatPct(decileShare, 0)} of all revenue.`);
  return insights;
}

/* ---------------------------------------------------------------- exports */

const csvEscape = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Campaign list CSV for one segment (or all when segmentName is null). */
export function buildCampaignCSV(customers, segmentName = null) {
  const rows = customers
    .filter((c) => !segmentName || c.segment === segmentName)
    .sort((a, b) => b.monetary - a.monetary);
  const header = 'customer_id,segment,classic_rfm_segment,recency_days,frequency,monetary,rfm_score,churn_risk,last_purchase';
  const lines = rows.map((c) => [
    c.customerId, c.segment, c.classicSegment, c.recencyDays, c.frequency,
    c.monetary.toFixed(2), c.rfmScore, c.churnRisk ? 'yes' : 'no', c.lastDate,
  ].map(csvEscape).join(','));
  return [header, ...lines].join('\n') + '\n';
}

/** Markdown report: method, segment table, insights, campaign actions. */
export function buildMarkdownReport(analysis, datasetLabel = 'dataset') {
  const { profiles, customers, totalRevenue, referenceDate, k, seed, iterations, converged, inertia } = analysis;
  const lines = [
    '# SegmentLab — customer segmentation report',
    '',
    `Dataset: ${datasetLabel} · ${customers.length} customers · ${analysis.transactionCount} transactions · ` +
    `reference date ${referenceDate} · total revenue ${formatMoney(totalRevenue)}`,
    '',
    '## Method',
    '',
    'RFM (recency / frequency / monetary) per customer, quintile-scored 1–5, then k-means ' +
    `(k=${k}, seeded k-means++ init, seed ${seed}) on square-root-transformed, standardised RFM — classical ML implemented ` +
    `from scratch in the browser. Converged: ${converged ? 'yes' : 'no'} in ${iterations} iterations, ` +
    `final inertia ${inertia.toFixed(2)}. Segment names are rule-based, derived from cluster centroids. ` +
    'Churn-risk is a heuristic flag (stalest recency quintiles + historically frequent/high-spend), not a predictive model. No LLM involved.',
    '',
    '## Segments',
    '',
    '| Segment | Customers | Share | Avg recency (days) | Avg orders | Avg spend | Revenue | Revenue share | Churn-risk flags |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...profiles.map((p) =>
      `| ${p.name} | ${p.size} | ${formatPct(p.sizeShare)} | ${p.avgRecencyDays.toFixed(0)} | ` +
      `${p.avgFrequency.toFixed(1)} | ${formatMoney(p.avgMonetary)} | ${formatMoney(p.revenue)} | ` +
      `${formatPct(p.revenueShare)} | ${p.churnRiskCount} |`),
    '',
    '## Insights',
    '',
    ...buildInsights(analysis).map((i) => `- ${i}`),
    '',
    '## Suggested campaign actions',
    '',
    '- **Champions** — early access / referral ask; protect, do not discount.',
    '- **Loyal** — loyalty rewards, cross-sell into adjacent categories.',
    '- **Potential / New** — second-purchase nudge within 14 days.',
    '- **At Risk** — personalised win-back before they lapse fully.',
    '- **Hibernating** — low-cost reactivation test, or suppress to save spend.',
    '',
    '_Generated locally by SegmentLab. No data left the browser._',
    '',
  ];
  return lines.join('\n');
}
