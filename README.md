# Service usage dashboard

A one-screen operations dashboard for 30 days of usage across eight services. It is built to be opened for ten minutes each morning: the page leads with what changed and what needs attention, then gives three numbers, a filterable table, and a chart.

No framework, no build step, no dependencies. Node's built-in HTTP server serves a small JSON API and a vanilla HTML/CSS/JS page.

## Run it

```bash
npm start
```

Then open <http://localhost:3000>. (Equivalent: `node server.js`.)

Run the tests:

```bash
npm test
```

There is nothing to install: `package.json` has no dependencies and requires Node 18+.

## Deploy to Netlify

Netlify cannot run a long-lived Node server, so the repo includes a Netlify Function (`netlify/functions/api.js`) that wraps the same sanitiser and analysis, plus a `netlify.toml` that serves `public/` and rewrites `/api/*` to the function.

### Option A — connect the GitHub repo (recommended)

1. Go to <https://app.netlify.com/start> and sign in with GitHub.
2. Choose **Import an existing project** → **GitHub** → `shiv07-blip/service-usage-dashboard`.
3. Netlify reads `netlify.toml`, so leave the defaults:
   - **Build command:** empty (no build needed)
   - **Publish directory:** `public`
   - **Functions directory:** `netlify/functions`
4. Click **Deploy site**. Wait for the deploy to finish.
5. Open `https://<your-site>.netlify.app` and check `https://<your-site>.netlify.app/api/health`.

Every push to `master` redeploys automatically. When you replace the data file, commit and push and the function is rebuilt with the new data.

### Option B — deploy from the CLI

```bash
npm install -g netlify-cli
netlify login
cd service-dashboard
netlify init          # create a new Netlify site, or link an existing one
netlify deploy --prod --dir=public --functions=netlify/functions
```

The CLI prints the live URL. If you already linked a site, only the last command is needed.

### Verify the deployment

```bash
curl https://<your-site>.netlify.app/api/health
curl "https://<your-site>.netlify.app/api/summary?service=payments"
```

Both should return JSON. If `/api/summary` returns 404, confirm the function directory is `netlify/functions` and the site was deployed with the `netlify.toml` at the repo root.

## About the bundled data

> **Before submitting, replace `data/service-usage.json` with the real export from the brief.**
> The download link was not available in the environment where this was built, so the repo ships a realistic 30-day, 8-service stand-in with intentional defects (duplicates, mixed date formats, string numbers, missing days, impossible values). The loader accepts the real file without code changes, and reads either a JSON array or `{ "records": [...] }` / `{ "data": [...] }` / `{ "rows": [...] }`.

Point at a different file with `DATA_FILE=path/to/export.json npm start`. The field names are also tolerant: for example `requests`, `request_count`, `calls` or `volume` are all understood.

## What the page does

- **Three headline numbers**: error rate, p95 latency and request volume, each with a week-over-week change against the prior seven days.
- **Automatic findings** at the top: a service whose error rate or latency is climbing, a traffic drop, a positive improvement, or an unusual spike. These are computed, not hard-coded.
- **Filter by service** from the dropdown.
- **Date range and search** (the optional stretch): `from` / `to` date inputs and a service search box. Filters are reflected in the URL so a view can be shared.
- **Service table** sorted by error rate, showing requests, error rate, p95 latency, a seven-day trend badge and an error-rate sparkline. Click a row to filter to it.
- **Data quality panel** that says exactly what was dropped, fixed or normalised. Missing data is never shown as zero.

## API

`GET /api/summary?service=&from=&to=&q=` returns everything the page needs:

- `kpis` – totals plus week-over-week deltas
- `series` – one row per day in view
- `table` – per-service aggregates and sparkline data
- `insights` – generated findings, ranked
- `dataQuality` – counts and human-readable notes from cleaning

`GET /api/health` returns the row count and data file status.

## How the data is cleaned

Each defect is handled without inventing data, and is reported in the panel:

| Rough edge | Handling |
| --- | --- |
| Exact duplicate rows | Removed |
| Same service + date with different numbers | Last occurrence wins; counted as a conflict |
| String numbers (`"15,234"`, `"$4.20"`, `"310 ms"`) | Parsed |
| Mixed dates (`2026/11/20`, ISO timestamps) | Normalised to `YYYY-MM-DD` |
| Service name variants (`" Payments "`, `API Gateway`, `Media_UPLOAD`) | Normalised to `payments`, `api-gateway`, `media-upload` |
| Missing metrics | Kept as `null` ("no data"), excluded from averages |
| Negative requests/cost, non-positive latency | Corrected or set to no data |
| Errors greater than requests | Error count set to no data rather than inventing a 100% outage |
| Future-dated rows | Ignored |
| Rows with no service name / invalid date | Dropped |
| Whole missing export days and per-service gaps | Reported; charts skip the day instead of drawing a fake zero |
| Extreme spikes | Kept, but surfaced as a finding so they do not silently skew decisions |

Error rate is `sum(errors) / sum(requests)`. The seven-day trend compares the last seven days of the selected window with the seven before it. A finding needs both a meaningful absolute change (e.g. +0.3 error-rate points) and a relative change (e.g. +25%), so low-traffic noise does not trigger it.

## Tests

`test/sanitize.test.js` covers parsing, deduplication, conflicting duplicates, impossible values, missing metrics and gap detection. `test/analyze.test.js` covers the regression finding, all three filters, the empty state, and a messy-input-to-summary end-to-end path.

## Project layout

```
server.js                  HTTP server + JSON API (local / any Node host)
lib/sanitize.js            tolerant data cleaning and quality reporting
lib/analyze.js             aggregates, trends, findings
public/                    index.html, styles.css, app.js
data/service-usage.json
scripts/generate-data.js   regenerates the stand-in dataset
netlify.toml               static publish dir + /api rewrite
netlify/functions/api.js   Netlify Function wrapping the same API
test/                      node:test suites (including the function handler)
```

## Decisions and what I would change

- **No dependencies** so the "one command" promise is real and the review surface is small.
- **Missing is not zero.** A missing day is a gap, not a drop to zero traffic.
- **Conflicting duplicates use "last wins".** With real source metadata I would instead prefer rows from the latest export batch, or ask the source for `updated_at`.
- **One thing I would change with more time:** add a proper time-series store / rolling baseline per service (e.g. compare against same weekday over four weeks) instead of a flat seven-day comparison, and add anomaly detection that separates a one-day spike from a sustained regression. The current page flags both, but a smarter baseline would reduce noise.

## How the coding agent was used

I used the agent to read the brief, propose the API shape and page layout, and then generate the server, sanitiser, analysis and tests. I rejected an early "clean the data and call it done" approach in favour of keeping a visible data-quality report, changed duplicate handling from "clamp errors to requests" to "treat impossible errors as no data", and removed the idea of silently capping outliers because that hides a real operating signal. I also trimmed the KPI row from six cards to three so the page answers one question fast.
