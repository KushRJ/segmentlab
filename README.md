# SegmentLab

**Customer segmentation in your browser.** Drop in a transactions CSV and SegmentLab computes
per-customer RFM (recency / frequency / monetary), quintile-scores it, clusters customers with
k-means into named segments — Champions, Loyal, Potential, New, At Risk, Hibernating — flags
churn risk, writes template-generated insights and exports per-segment campaign lists plus a
Markdown report.

> **Classical ML implemented from scratch — no server, no API keys, no LLM.** K-means (seeded
> k-means++ initialisation, Lloyd's iterations), RFM scoring and the CSV parser are hand-written
> vanilla JavaScript. Everything runs client-side; your data never leaves the tab.

Part of [Kush Jain's portfolio](https://kushrj.github.io) — Data Scientist working on GenAI,
search/NLP and ML pipelines. SegmentLab is the zero-cost, static-site distillation of the classic
CRM-analytics workflow: who are our best customers, who is drifting away, and who should get
which campaign?

## The problem

Most businesses can export transactions but cannot answer basic questions about them: which
customers drive revenue, which valuable ones have gone quiet, which new ones need a second-
purchase nudge. The usual route — a BI tool, a notebook, a data-science ticket — is slow for a
question that should take minutes, and uploading customer data to a third-party tool raises
privacy eyebrows. SegmentLab does the whole loop (parse → RFM → cluster → name → profile →
campaign list) locally in the browser, deterministically, so the same data and seed always
produce the same segments you can defend in a meeting.

## Features

- **Bring your own data** — upload or paste a transactions CSV
  (`customer_id,date,amount`, optional `orders`; aliases like `order_date`/`revenue` accepted,
  quoted fields, currency symbols, BOM/CRLF, `YYYY-MM-DD` and `DD/MM/YYYY` dates). Invalid rows
  are skipped and counted, not fatal. Or explore the bundled sample instantly.
- **Bundled sample data** — 200 fictional customers / ~1,455 transactions generated
  deterministically in code (seeded PRNG, no fetch, works offline) with planted Champions /
  Loyal / New / At Risk / Hibernating segments for the clustering to find. At the default
  k = 5 it recovers them closely: Champions are 12% of customers but 42% of revenue.
- **RFM computation + quintile scoring** — recency in days vs the latest transaction date,
  frequency as total orders, monetary as total spend; each scored 1–5 by a rank-percentile
  method so ties always share a score and small samples degrade gracefully. Classic rule-based
  RFM segment shown alongside the clustered one.
- **K-means from scratch** — square-root transform for skew, z-score standardisation, seeded
  k-means++ initialisation, Lloyd's iterations with empty-cluster re-seeding. k configurable
  3–6, seed configurable, re-run button; iterations, convergence and final inertia are displayed.
  Same data + same seed ⇒ identical segments.
- **Rule-based segment naming** — names derived from cluster centroids (z-scores vs the base),
  never from the arbitrary cluster index, so they are stable across seeds. Split clusters get
  qualified variants (e.g. "Hibernating (deep)") instead of misleading names.
- **Segment profiles** — size, share, average recency/frequency/spend, revenue and revenue
  share, churn-risk counts, as cards and a table.
- **Churn-risk heuristic flags** — stalest recency quintiles who were historically frequent or
  high-spend. Honestly a heuristic, not a trained churn model.
- **Canvas charts** — customer scatter (frequency vs monetary, or recency vs monetary) coloured
  by segment with churn-risk rings, plus segment share-of-customers vs share-of-revenue bars.
  Hand-rolled, HiDPI-aware, no chart library; every chart is paired with a data table.
- **Auto insights** — e.g. "Champions are 12% of customers but 42% of revenue", win-back pool
  sizing, revenue concentration. Template-generated from computed statistics; no LLM.
- **Exports** — campaign-list CSV per segment (or all customers), a full Markdown report with
  method, segment table, insights and suggested campaign actions, and copy-to-clipboard summary.
- **Production polish** — validation with friendly errors, empty states, responsive layout,
  keyboard-accessible controls with labels/focus styles/`aria-live` regions, semantic HTML.

## How the segmentation works

1. **Aggregate** transactions per customer → recency days (vs max date in data), frequency
   (sum of `orders`, default 1/row), monetary (sum of `amount`).
2. **Score** each dimension 1–5: `p = (# strictly worse + ½·# equal) / n`,
   `score = clamp(ceil(5p), 1, 5)`. All-equal input scores everyone 3.
3. **Transform + standardise**: square-root each RFM dimension (frequency and spend are heavily
   right-skewed; without dampening, k-means wastes clusters splitting Champions by spend instead
   of separating Loyal from At Risk), then z-score each column.
4. **Cluster** with k-means: k-means++ seeding driven by a seeded mulberry32 PRNG, then Lloyd's
   iterations until assignments stop changing (max 100). Inertia is tracked and is
   non-increasing; empty clusters are re-seeded at the farthest point.
5. **Name** each cluster from its centroid z-scores (zR recency — low is good — zF, zM),
   first match wins:
   - stale (`zR > 0.25`) and historically frequent/valuable (`zF > 0` or `zM > 0`) → **At Risk**
   - stale and low value → **Hibernating**
   - recent-ish (`zR < 0.25`), frequent (`zF > 0.5`), high spend (`zM > 0.5`) → **Champions**
   - very recent (`zR < −0.5`), few orders (`zF < −0.25`) → **New**
   - frequent (`zF > 0`) and not stale → **Loyal**
   - otherwise → **Potential**
6. **Flag churn risk** per customer: recency score ≤ 2 and (frequency score ≥ 4 or monetary
   score ≥ 4).

## Honest technique notes

| Piece | Technique | Limitation |
| --- | --- | --- |
| CSV parsing | Hand-written state machine (quotes, `""` escapes, CRLF, BOM), header aliases, currency stripping | Comma delimiter only; slash dates read as DD/MM/YYYY; refunds/negative amounts are summed as-is |
| RFM | Recency vs latest date in the file; frequency = orders; monetary = spend | No time-window/decay weighting; one whale order can dominate monetary |
| Quintiles | Rank-percentile with tie-sharing | Scores are relative to *this* dataset — a "5" here is not a "5" elsewhere |
| K-means | From scratch: sqrt transform, standardisation, seeded k-means++, Lloyd's | Spherical-cluster assumption; k is user-chosen (no elbow/silhouette auto-selection yet); sqrt is a mild skew fix, extreme whales still pull centroids |
| Segment names | Documented centroid rules | Thresholds are judgement calls; at k = 3 groups merge and names describe the merged centroid (e.g. a broad "Champions") |
| Churn-risk | Quintile heuristic | Relative flag, not a probability; in a uniformly recent base it still flags the quietest valuable customers |
| Insights | Deterministic templates over computed stats | No LLM, no causal claims — describes, does not explain *why* |

## Architecture

```mermaid
flowchart LR
    A[Upload / paste CSV<br/>or bundled sample] --> B[parseTransactionsCSV<br/>tolerant parser]
    B --> C[computeRFM<br/>per-customer R/F/M]
    C --> D[scoreRFM<br/>quintiles 1-5 + classic label]
    D --> E[sqrt transform +<br/>standardise]
    E --> F[kmeans<br/>seeded k-means++ + Lloyd]
    F --> G[nameSegments<br/>centroid rules]
    G --> H[profileSegments +<br/>churn-risk flags]
    H --> I[Cards · tables ·<br/>canvas charts]
    H --> J[Insights · campaign CSV ·<br/>Markdown report]
    K[sample-data.js<br/>seeded generator] --> A
```

```
segmentlab/
├── index.html                  # semantic page shell
├── css/styles.css              # dark theme (bg #0b0f17, accents #5b9dff / #38d9a9)
├── js/
│   ├── segmentation-core.js    # pure logic: parser, RFM, quintiles, k-means, naming, exports
│   ├── sample-data.js          # deterministic fictional sample (planted segments)
│   ├── charts.js               # hand-rolled canvas scatter + bars
│   └── app.js                  # DOM wiring only
├── tests/
│   └── segmentation-core.test.js
├── package.json                # { type: module, test: node --test } — zero dependencies
├── LICENSE                     # MIT
└── README.md
```

The core module has no DOM or network dependencies, which is what makes it directly unit-testable
in Node and reusable in a production pipeline.

## Run locally

No build step, no dependencies. Either open `index.html` in a browser, or serve the folder
(recommended, so ES modules load exactly as they do on GitHub Pages):

```bash
npm start            # python3 -m http.server 8000
# then visit http://localhost:8000
```

## Tests

```bash
npm test             # node --test — 27 tests, zero dependencies
```

Coverage includes RFM maths, quintile scoring with ties and small n, standardisation,
k-means blob separation / determinism (same seed ⇒ same assignments, centroids and inertia) /
non-increasing inertia, segment-naming rules and de-duplication, the churn-risk heuristic,
CSV parser tolerance and error cases, planted-segment recovery on the sample, and export shapes.

## Deploy (GitHub Pages, branch-based, zero cost)

1. Push this folder to a GitHub repository (e.g. `KushRJ/segmentlab`) on branch `main`.
2. In the repo: **Settings → Pages → Build and deployment → Source: Deploy from a branch**.
3. Choose branch **`main`** and folder **`/ (root)`**, then Save.
4. The site publishes at `https://<username>.github.io/segmentlab/` within a minute or two.

No GitHub Actions workflow, no build, no secrets — it is plain static files, so branch deployment
is all it needs. (That is also why there is deliberately no `.github/` folder.)

## Privacy

All parsing, scoring and clustering happens in the browser tab. There is no server, no analytics,
no tracking, no API key and no network call of any kind; an uploaded customer CSV never leaves
the machine. The bundled sample is entirely fictional and generated in code. If you fork this for
real customer data, that property is the point — keep it.

## Limitations

- K-means assumes roughly spherical, similarly-sized clusters in transformed RFM space; very
  different customer behaviours can still merge or split awkwardly. Try k = 3–6 and compare
  inertia and profiles rather than trusting one run.
- RFM ignores product mix, channel, margin, returns behaviour and seasonality; two customers
  with identical RFM can need opposite treatment.
- Recency is measured against the newest transaction in the file, so a stale export makes
  everyone look artificially recent.
- Churn-risk and segment names are heuristics with documented thresholds, not fitted models.
- Very large CSVs (100k+ rows) will work but the customer table renders every row; filter by
  segment or export instead of scrolling.

## Production upgrade path

The pure core is designed to lift into a real stack unchanged:

1. **Data**: scheduled warehouse export (dbt/BigQuery/Snowflake) → the same RFM aggregation in
   SQL, with a fixed reference date and refund handling.
2. **Model**: keep k-means for transparency, or move to Gaussian mixtures / HDBSCAN in Python
   (scikit-learn) with silhouette-based k selection, stability checks across seeds, and
   segment-migration tracking week over week.
3. **Churn**: replace the heuristic with a supervised model (gradient boosting on recency
   trajectories, inter-purchase gaps, support tickets) with calibrated probabilities.
4. **Activation**: push segment membership to the CRM/email platform via API instead of CSV,
   with suppression rules for Hibernating and holdout groups to measure campaign lift.
5. **Serving**: this static page can remain the zero-cost front end, reading a precomputed
   segment JSON from object storage — no app server needed until write-back is required.

## License

MIT © 2026 Kush Jain. See [LICENSE](LICENSE).
