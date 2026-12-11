'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { sanitize, parseDate, parseNumber, normalizeService } = require('../lib/sanitize');

const NOW = new Date('2026-12-11T12:00:00Z');

test('parseNumber accepts messy but recoverable text', () => {
  assert.equal(parseNumber('15,234'), 15234);
  assert.equal(parseNumber('$4.20'), 4.2);
  assert.equal(parseNumber('310 ms'), 310);
  assert.equal(parseNumber('12%'), 12);
  assert.equal(parseNumber(42), 42);
  assert.equal(parseNumber(''), null);
  assert.equal(parseNumber('N/A'), null);
  assert.equal(parseNumber(null), null);
});

test('parseDate accepts mixed formats and rejects impossible dates', () => {
  assert.equal(parseDate('2026-11-20'), '2026-11-20');
  assert.equal(parseDate('2026/11/20'), '2026-11-20');
  assert.equal(parseDate('2026-11-20T00:00:00Z'), '2026-11-20');
  assert.equal(parseDate('2026-02-30'), null);
  assert.equal(parseDate('nonsense'), null);
});

test('normalizeService collapses casing, whitespace and separators', () => {
  assert.equal(normalizeService(' Payments '), 'payments');
  assert.equal(normalizeService('API Gateway'), 'api-gateway');
  assert.equal(normalizeService('Media_UPLOAD'), 'media-upload');
  assert.equal(normalizeService('   '), null);
});

test('sanitize cleans duplicates, future rows, bad values and records what it did', () => {
  const input = {
    records: [
      { date: '2026-11-01', service: 'api', requests: '1,000', errors: '10', p95_latency_ms: 100, cost_usd: '$2.50' },
      { date: '2026-11-01', service: 'api', requests: 1000, errors: 10, p95_latency_ms: 100, cost_usd: 2.5 }, // duplicate
      { date: '2026-11-02', service: ' API ', requests: 500, errors: 900, p95_latency_ms: -5, cost_usd: -1 },
      { date: '2026/11/03', service: 'api', requests: 600, errors: null, p95_latency_ms: 120, cost_usd: 3 },
      { date: '2026-12-20', service: 'api', requests: 999, errors: 1, p95_latency_ms: 100, cost_usd: 1 }, // future
      { date: '2026-11-04', service: '', requests: 10, errors: 0, p95_latency_ms: 50, cost_usd: 0 }, // no service
      { date: 'not-a-date', service: 'api', requests: 10, errors: 0, p95_latency_ms: 50, cost_usd: 0 },
    ],
  };

  const { rows, quality } = sanitize(input, { now: NOW });

  assert.equal(rows.length, 3);
  assert.equal(quality.dropped.futureDate, 1);
  assert.equal(quality.dropped.missingService, 1);
  assert.equal(quality.dropped.invalidDate, 1);
  assert.equal(quality.duplicatesRemoved, 1);
  assert.ok(quality.coercedValues >= 3);

  const day2 = rows.find((row) => row.date === '2026-11-02');
  assert.equal(day2.service, 'api');
  assert.equal(day2.errors, null, 'errors greater than requests become no data, not a 100% outage');
  assert.equal(day2.latency, null, 'negative latency becomes no data');
  assert.equal(day2.cost, 0, 'negative cost is clamped');

  const day3 = rows.find((row) => row.date === '2026-11-03');
  assert.equal(day3.requests, 600);
  assert.equal(day3.errors, null, 'missing errors stay null, not zero');
  assert.equal(quality.corrected.errorsExceedRequests, 1);
  assert.equal(quality.corrected.invalidLatency, 1);
  assert.equal(quality.corrected.negativeCost, 1);
  assert.equal(quality.missingValues.errors, 2);
});

test('sanitize resolves conflicting duplicates by keeping the last row', () => {
  const { rows, quality } = sanitize(
    [
      { date: '2026-11-01', service: 'api', requests: 100 },
      { date: '2026-11-01', service: 'api', requests: 200 },
    ],
    { now: NOW },
  );

  assert.equal(rows.length, 1);
  assert.equal(rows[0].requests, 200);
  assert.equal(quality.conflictsResolved, 1);
});

test('sanitize reports missing export days and per-service gaps', () => {
  const { quality } = sanitize(
    [
      { date: '2026-11-01', service: 'api', requests: 100 },
      { date: '2026-11-03', service: 'api', requests: 100 },
      { date: '2026-11-01', service: 'web', requests: 100 },
      { date: '2026-11-02', service: 'web', requests: 100 },
      { date: '2026-11-03', service: 'web', requests: 100 },
    ],
    { now: NOW },
  );

  assert.deepEqual(quality.missingDays, [], 'every calendar day has at least one service');
  assert.equal(quality.serviceGaps.length, 1);
  assert.equal(quality.serviceGaps[0].service, 'api');
  assert.deepEqual(quality.serviceGaps[0].missing, ['2026-11-02']);
});
