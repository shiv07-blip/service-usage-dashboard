#!/usr/bin/env node
/*
 * Generates data/service-usage.json.
 *
 * The take-home brief links a `service-usage.json` download that was not
 * available in the build environment, so this script produces a realistic
 * stand-in: 30 days x 8 services, plus deliberately messy rows so the app can
 * demonstrate (and test) its data cleaning.
 *
 * Replace data/service-usage.json with the real export and the loader will
 * still work as long as it is a JSON array or { records: [...] } / { data: [...] }.
 *
 * Usage: node scripts/generate-data.js
 */
const fs = require('node:fs');
const path = require('node:path');

// Deterministic PRNG so the sample file is reproducible.
function mulberry32(seed) {
  return function () {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(20261211);
const between = (lo, hi) => lo + rand() * (hi - lo);
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

const END = new Date(Date.UTC(2026, 11, 11)); // 2026-12-11
const DAYS = 30;
const DATE_LIST = [];
for (let i = DAYS - 1; i >= 0; i--) {
  const d = new Date(END.getTime() - i * 86400000);
  DATE_LIST.push(d.toISOString().slice(0, 10));
}

const services = [
  { name: 'api-gateway', requests: [14000, 17000], errRate: 0.004, p95: 210, users: 1300, costPerReq: 0.00006 },
  { name: 'payments', requests: [3200, 3900], errRate: 0.006, p95: 180, users: 720, costPerReq: 0.0002, decline: true },
  { name: 'search', requests: [9000, 11500], errRate: 0.011, p95: 320, users: 2100, costPerReq: 0.00009 },
  { name: 'auth', requests: [5000, 6200], errRate: 0.003, p95: 140, users: 1600, costPerReq: 0.00003 },
  { name: 'notifications', requests: [1800, 2500], errRate: 0.019, p95: 90, users: 900, costPerReq: 0.00004 },
  { name: 'recommendations', requests: [7000, 8800], errRate: 0.009, p95: 410, users: 1900, costPerReq: 0.00012 },
  { name: 'billing-worker', requests: [600, 950], errRate: 0.014, p95: 520, users: 120, costPerReq: 0.00031 },
  { name: 'media-upload', requests: [2200, 2900], errRate: 0.01, p95: 350, users: 640, costPerReq: 0.00018, spike: true },
];

const rows = [];

for (const svc of services) {
  for (let dayIndex = 0; dayIndex < DATE_LIST.length; dayIndex++) {
    const date = DATE_LIST[dayIndex];
    const daysFromEnd = DATE_LIST.length - 1 - dayIndex;
    const weekend = [0, 6].includes(new Date(date + 'T00:00:00Z').getUTCDay());
    const seasonal = (weekend ? 0.82 : 1) * between(0.9, 1.1);

    let requests = Math.round(between(svc.requests[0], svc.requests[1]) * seasonal);
    let errRate = svc.errRate * between(0.75, 1.25);
    let latency = Math.round(svc.p95 * between(0.88, 1.15));
    const users = Math.round(svc.users * between(0.85, 1.15) * (weekend ? 0.8 : 1));

    // A service that is genuinely getting worse over the last 7 days.
    if (svc.decline && daysFromEnd <= 7) {
      errRate *= 4.2;
      latency = Math.round(latency * 1.45);
    }
    // A short latency regression plus a single bot-traffic spike.
    if (svc.spike && daysFromEnd <= 3) {
      latency = Math.round(latency * 1.9);
      if (daysFromEnd === 2) {
        requests = Math.round(requests * 7.5);
        latency = 3200;
      }
    }

    const errors = Math.max(0, Math.round(requests * errRate * between(0.85, 1.15)));
    const cost = Number((requests * svc.costPerReq * between(0.9, 1.1)).toFixed(2));

    rows.push({
      date,
      service: svc.name,
      requests,
      errors,
      p95_latency_ms: latency,
      active_users: users,
      cost_usd: cost,
    });
  }
}

// ---------------------------------------------------------------------------
// Deliberate rough edges (the kind real exports have)
// ---------------------------------------------------------------------------

// 1. Exact duplicate rows.
rows.push({ ...rows[10] }, { ...rows[60] });

// 2. Numeric strings, some with thousands separators / currency symbols.
const stringed = [3, 47, 91, 133];
for (const i of stringed) {
  rows[i].requests = rows[i].requests.toLocaleString('en-US'); // "15,234"
  rows[i].errors = String(rows[i].errors);
}
rows[52].cost_usd = '$' + rows[52].cost_usd;
rows[101].p95_latency_ms = rows[101].p95_latency_ms + ' ms';

// 3. Missing values.
rows[7].requests = null;
rows[31].errors = null;
rows[88].p95_latency_ms = null;
rows[120].cost_usd = null;

// 4. Impossible values: negative latency, errors > requests, negative cost.
rows[65].p95_latency_ms = -12;
rows[77].errors = rows[77].requests + 240;
rows[142].cost_usd = -3.5;

// 5. Inconsistent service casing / whitespace.
rows[19].service = ' Payments ';
rows[36].service = 'API Gateway';
rows[110].service = 'auth ';
rows[160].service = 'Media_UPLOAD';

// 6. Mixed date formats.
rows[6].date = rows[6].date.replace(/-/g, '/'); // 2026/11/17
rows[44].date = rows[44].date + 'T00:00:00Z'; // ISO timestamp
rows[130].date = rows[130].date.replace(/-/g, '/');

// 7. A future-dated row that should not count.
rows.push({
  date: '2026-12-15',
  service: 'payments',
  requests: 4000,
  errors: 20,
  p95_latency_ms: 190,
  active_users: 700,
  cost_usd: 8.1,
});

// 8. A row with no usable service name.
rows.push({ date: '2026-11-20', service: '', requests: 100, errors: 1, p95_latency_ms: 100, active_users: 10, cost_usd: 0.1 });

// 9. A whole missing export day (all services) and a per-service gap.
const missingDay = '2026-11-28';
const missingServiceDays = new Set(['notifications|2026-11-21', 'notifications|2026-11-22']);
const cleaned = rows.filter((row) => {
  const date = String(row.date).slice(0, 10).replace(/\//g, '-');
  const service = String(row.service).trim().toLowerCase();
  if (date === missingDay) return false;
  if (missingServiceDays.has(service + '|' + date)) return false;
  return true;
});

const output = {
  generatedAt: new Date().toISOString(),
  note: 'Synthetic sample standing in for the brief\'s service-usage.json download. 30 days, 8 services, with intentional data-quality defects.',
  records: cleaned,
};

const outPath = path.join(__dirname, '..', 'data', 'service-usage.json');
fs.writeFileSync(outPath, JSON.stringify(output, null, 2));
console.log(`Wrote ${cleaned.length} records to ${outPath}`);
