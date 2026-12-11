'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze, addDays } = require('../lib/analyze');
const { sanitize } = require('../lib/sanitize');

function buildRows() {
  const rows = [];
  const start = '2026-11-28';
  for (let i = 0; i < 14; i++) {
    const date = addDays(start, i);
    const decaying = i >= 7; // last 7 days

    rows.push({
      date,
      service: 'payments',
      requests: 1000,
      errors: decaying ? 50 : 5,
      latency: decaying ? 300 : 180,
      users: 500,
      cost: 4,
    });
    rows.push({
      date,
      service: 'search',
      requests: 1000,
      errors: 10,
      latency: 250,
      users: 800,
      cost: 2,
    });
  }
  return rows;
}

const QUALITY = { notes: [], missingDays: [], serviceGaps: [] };
const RANGE = { from: '2026-11-28', to: '2026-12-11' };

test('analyze flags the service that got worse week over week', () => {
  const summary = analyze(buildRows(), QUALITY, RANGE);

  assert.equal(summary.table.length, 2);
  assert.equal(summary.kpis.requests.value, 28000);

  const bad = summary.insights.find((item) => item.service === 'payments' && item.severity === 'bad');
  assert.ok(bad, 'expected a bad insight for payments');
  assert.match(bad.detail, /Error rate rose/i);

  const payments = summary.table.find((row) => row.service === 'payments');
  assert.ok(payments.trend.last.errorRate > 4, 'payments error rate should be clearly elevated in the last week');
  assert.ok(payments.trend.errorRateDeltaPts > 0);
  assert.equal(payments.spark.filter((point) => point.errorRate !== null).length, 14);
});

test('service, date range and search filters narrow the result', () => {
  const rows = buildRows();

  const onlyPayments = analyze(rows, QUALITY, { ...RANGE, service: 'payments' });
  assert.deepEqual(onlyPayments.servicesInScope, ['payments']);
  assert.equal(onlyPayments.table.length, 1);
  assert.equal(onlyPayments.kpis.requests.value, 14000);

  const lastWeek = analyze(rows, QUALITY, { from: '2026-12-05', to: '2026-12-11' });
  assert.equal(lastWeek.series.length, 7);
  assert.equal(lastWeek.kpis.requests.value, 14000);
  assert.equal(lastWeek.kpis.errorRate.value, 3);

  const searched = analyze(rows, QUALITY, { ...RANGE, q: 'pay' });
  assert.deepEqual(searched.servicesInScope, ['payments']);

  const none = analyze(rows, QUALITY, { ...RANGE, q: 'does-not-exist' });
  assert.equal(none.table.length, 0);
  assert.equal(none.series.length, 0);
});

test('an empty selection returns an explicit no-regression insight instead of crashing', () => {
  const summary = analyze([], QUALITY, {});
  assert.equal(summary.table.length, 0);
  assert.equal(summary.kpis.requests.value, 0);
  assert.equal(summary.insights[0].kind, 'stable');
});

test('end-to-end: messy input is cleaned before analysis', () => {
  const { rows, quality } = sanitize(
    {
      records: [
        { date: '2026-12-10', service: 'API Gateway', requests: '2,000', errors: '20', p95_latency_ms: 200, cost_usd: '$1' },
        { date: '2026-12-10', service: 'api-gateway', requests: 2000, errors: 20, p95_latency_ms: 200, cost_usd: 1 },
        { date: '2026-12-11', service: 'api gateway', requests: 1000, errors: 10, p95_latency_ms: 210, cost_usd: 1 },
      ],
    },
    { now: new Date('2026-12-11T12:00:00Z') },
  );

  assert.equal(rows.length, 2);
  assert.equal(quality.duplicatesRemoved, 1);

  const summary = analyze(rows, quality, {});
  assert.deepEqual(summary.services, ['api-gateway']);
  assert.equal(summary.kpis.requests.value, 3000);
});
