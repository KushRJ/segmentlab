/**
 * sample-data.js — bundled fictional sample, generated deterministically
 * in code (seeded PRNG, no fetch, works from file:// and GitHub Pages).
 *
 * ~200 fictional customers with planted segments so the clustering has
 * real structure to find:
 *   Champions    24  frequent, high spend, bought in the last ~3 weeks
 *   Loyal        44  regular buyers, moderate spend, recent
 *   New          36  1–3 orders, all within the last month
 *   At Risk      32  historically frequent/valuable, quiet 4–7 months
 *   Hibernating  64  few small orders, quiet 6–12 months
 * Customer IDs are assigned after a seeded shuffle, so ID order does not
 * reveal the planted segment. All names/amounts are invented.
 */
import { mulberry32 } from './segmentation-core.js';

export const SAMPLE_SEED = 20261227;
export const SAMPLE_REFERENCE_DATE = '2026-12-20';

const PLANTED = [
  // [label, customers, orders range, amount range, last-purchase recency days, typical gap days]
  ['Champions', 24, [14, 24], [80, 220], [1, 20], 16],
  ['Loyal', 44, [8, 13], [55, 140], [5, 45], 26],
  ['New', 36, [1, 3], [30, 95], [1, 25], 9],
  ['At Risk', 32, [7, 12], [70, 165], [115, 205], 24],
  ['Hibernating', 64, [1, 4], [25, 85], [185, 345], 55],
];

const DAY = 86400000;
const randInt = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const randRange = (rng, lo, hi) => lo + rng() * (hi - lo);

/**
 * Generate the sample transactions.
 * @returns {{customerId:string, date:string, time:number, amount:number, orders:number}[]}
 */
export function generateSampleTransactions(seed = SAMPLE_SEED) {
  const rng = mulberry32(seed);
  const ref = Date.parse(`${SAMPLE_REFERENCE_DATE}T00:00:00Z`);
  const customers = [];
  for (const [, count, ordersRange, amountRange, recencyRange, gap] of PLANTED) {
    for (let i = 0; i < count; i++) {
      const orderCount = randInt(rng, ordersRange[0], ordersRange[1]);
      const lastRecency = randInt(rng, recencyRange[0], recencyRange[1]);
      const txns = [];
      let recency = lastRecency;
      for (let o = 0; o < orderCount; o++) {
        const time = ref - recency * DAY;
        txns.push({
          date: new Date(time).toISOString().slice(0, 10),
          time,
          amount: Math.round(randRange(rng, amountRange[0], amountRange[1]) * 100) / 100,
          orders: 1,
        });
        recency += Math.max(2, Math.round(gap * randRange(rng, 0.55, 1.6)));
      }
      customers.push(txns);
    }
  }
  // Seeded shuffle so customer_id order does not leak the planted segment.
  for (let i = customers.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [customers[i], customers[j]] = [customers[j], customers[i]];
  }
  const transactions = [];
  customers.forEach((txns, i) => {
    const customerId = `CUST-${String(i + 1).padStart(3, '0')}`;
    for (const t of txns) transactions.push({ customerId, ...t });
  });
  transactions.sort((a, b) => a.time - b.time || a.customerId.localeCompare(b.customerId));
  return transactions;
}

export const SAMPLE_META = {
  customers: PLANTED.reduce((s, p) => s + p[1], 0),
  planted: PLANTED.map(([label, count]) => ({ label, count })),
  referenceDate: SAMPLE_REFERENCE_DATE,
  description: '200 fictional customers with planted Champions / Loyal / New / At Risk / Hibernating segments.',
};
