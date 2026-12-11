'use strict';

/*
 * Data cleaning for service usage exports.
 *
 * Everything here is deliberately tolerant: real exports contain string
 * numbers, mixed date formats, duplicate rows, missing days and the odd
 * impossible value. The sanitizer never silently invents data: it either
 * coerces, corrects, drops, or keeps a value as `null` ("no data") and records
 * exactly what happened in `dataQuality`.
 */

const FIELD_ALIASES = {
  date: ['date', 'day', 'timestamp', 'time', 'period', 'usage_date', 'usageDate'],
  service: ['service', 'name', 'service_name', 'serviceName', 'app', 'product', 'component'],
  requests: ['requests', 'request_count', 'requestCount', 'calls', 'count', 'volume', 'hits', 'total_requests'],
  errors: ['errors', 'error_count', 'errorCount', 'failures', 'failed', '5xx', 'total_errors'],
  latency: [
    'p95_latency_ms',
    'p95LatencyMs',
    'latency_p95_ms',
    'p95',
    'latency',
    'latency_ms',
    'avg_latency_ms',
    'response_time_ms',
  ],
  users: ['active_users', 'activeUsers', 'users', 'unique_users', 'users_active'],
  cost: ['cost_usd', 'costUsd', 'cost', 'spend', 'spend_usd', 'usage_cost'],
};

function pickField(obj, aliases) {
  for (const key of aliases) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      return { key, value: obj[key] };
    }
  }
  return { key: undefined, value: undefined };
}

function toISODateUTC(date) {
  return date.toISOString().slice(0, 10);
}

/** Accepts YYYY-MM-DD, YYYY/MM/DD, or an ISO timestamp. Returns null if invalid. */
function parseDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : toISODateUTC(value);
  }
  const text = String(value).trim();
  const match = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      return null;
    }
    return toISODateUTC(date);
  }
  // Fall back to the platform parser for other shapes (e.g. "Nov 5 2026").
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return null;
  return toISODateUTC(parsed);
}

/** " Payments " / "API Gateway" / "Media_UPLOAD" -> payments / api-gateway / media-upload */
function normalizeService(value) {
  if (typeof value !== 'string') return null;
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return normalized || null;
}

/** Parses numbers, including "15,234", "$4.20", "310 ms", "12%". */
function parseNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/[,\s$€£%]/g, '').replace(/ms$/i, '');
  if (cleaned === '' || cleaned === '-' || /^n\/?a$/i.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function readNumber(row, aliases) {
  const picked = pickField(row, aliases);
  if (picked.key === undefined) {
    return { value: null, present: false, coerced: false };
  }
  const value = parseNumber(picked.value);
  return {
    value,
    present: true,
    coerced: typeof picked.value === 'string' && value !== null,
  };
}

function sameRow(a, b) {
  return (
    a.date === b.date &&
    a.service === b.service &&
    a.requests === b.requests &&
    a.errors === b.errors &&
    a.latency === b.latency &&
    a.users === b.users &&
    a.cost === b.cost
  );
}

function eachDate(from, to) {
  const out = [];
  const start = new Date(from + 'T00:00:00Z').getTime();
  const end = new Date(to + 'T00:00:00Z').getTime();
  for (let t = start; t <= end; t += 86400000) {
    out.push(toISODateUTC(new Date(t)));
  }
  return out;
}

function extractRows(input) {
  if (Array.isArray(input)) return input;
  if (!input || typeof input !== 'object') return [];
  for (const key of ['records', 'data', 'rows', 'items', 'usage']) {
    if (Array.isArray(input[key])) return input[key];
  }
  return [];
}

function sanitize(input, options = {}) {
  const now = options.now ? new Date(options.now) : new Date();
  const todayIso = toISODateUTC(now);
  const rawRows = extractRows(input);

  const quality = {
    rowsIn: rawRows.length,
    rowsOut: 0,
    dropped: { notObject: 0, invalidDate: 0, missingService: 0, futureDate: 0 },
    duplicatesRemoved: 0,
    conflictsResolved: 0,
    coercedValues: 0,
    missingValues: { requests: 0, errors: 0, latency: 0, users: 0, cost: 0 },
    corrected: { negativeRequests: 0, negativeErrors: 0, errorsExceedRequests: 0, invalidLatency: 0, negativeCost: 0 },
    normalizedServices: [],
    missingDays: [],
    serviceGaps: [],
    notes: [],
  };

  const variants = new Map();
  const byKey = new Map();

  for (const raw of rawRows) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      quality.dropped.notObject++;
      continue;
    }

    const date = parseDate(pickField(raw, FIELD_ALIASES.date).value);
    if (!date) {
      quality.dropped.invalidDate++;
      continue;
    }
    if (date > todayIso) {
      quality.dropped.futureDate++;
      continue;
    }

    const rawService = pickField(raw, FIELD_ALIASES.service).value;
    const service = normalizeService(rawService);
    if (!service) {
      quality.dropped.missingService++;
      continue;
    }
    if (typeof rawService === 'string' && rawService !== service) {
      const previous = variants.get(rawService) || new Set();
      previous.add(service);
      variants.set(rawService, previous);
    }

    const requests = readNumber(raw, FIELD_ALIASES.requests);
    const errors = readNumber(raw, FIELD_ALIASES.errors);
    const latency = readNumber(raw, FIELD_ALIASES.latency);
    const users = readNumber(raw, FIELD_ALIASES.users);
    const cost = readNumber(raw, FIELD_ALIASES.cost);

    for (const metric of [requests, errors, latency, users, cost]) {
      if (metric.coerced) quality.coercedValues++;
    }

    const row = {
      date,
      service,
      requests: requests.value,
      errors: errors.value,
      latency: latency.value,
      users: users.value,
      cost: cost.value,
    };

    // Missing metrics stay null ("no data") instead of becoming a fake zero.
    if (row.requests === null) quality.missingValues.requests++;
    if (row.errors === null) quality.missingValues.errors++;
    if (row.latency === null) quality.missingValues.latency++;
    if (row.users === null) quality.missingValues.users++;
    if (row.cost === null) quality.missingValues.cost++;

    // Impossible values: correct where a sensible correction exists.
    if (row.requests !== null && row.requests < 0) {
      row.requests = 0;
      quality.corrected.negativeRequests++;
    }
    if (row.errors !== null && row.errors < 0) {
      row.errors = 0;
      quality.corrected.negativeErrors++;
    }
    if (row.requests !== null) row.requests = Math.round(row.requests);
    if (row.errors !== null) row.errors = Math.round(row.errors);
    if (row.requests !== null && row.requests < 0) row.requests = 0;

    if (row.errors !== null && row.requests !== null && row.errors > row.requests) {
      // More failures than requests is impossible. Do not clamp to 100% (that
      // would invent an outage); keep requests and mark the error count as
      // unavailable so it is excluded from error-rate maths.
      row.errors = null;
      quality.corrected.errorsExceedRequests++;
      quality.missingValues.errors++;
    }
    if (row.latency !== null && row.latency <= 0) {
      row.latency = null;
      quality.corrected.invalidLatency++;
    }
    if (row.users !== null && row.users < 0) row.users = 0;
    if (row.cost !== null && row.cost < 0) {
      row.cost = 0;
      quality.corrected.negativeCost++;
    }

    const key = row.date + '|' + row.service;
    if (byKey.has(key)) {
      if (sameRow(byKey.get(key), row)) {
        quality.duplicatesRemoved++;
        continue; // keep the first identical copy
      }
      quality.conflictsResolved++; // same day/service, different numbers: last wins
    }
    byKey.set(key, row);
  }

  const rows = [...byKey.values()].sort(
    (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.service.localeCompare(b.service)),
  );
  quality.rowsOut = rows.length;

  if (variants.size > 0) {
    quality.normalizedServices = [...variants.keys()].slice(0, 6);
  }

  // Missing global export days (days where no service reported anything).
  if (rows.length > 0) {
    const dates = [...new Set(rows.map((r) => r.date))].sort();
    const present = new Set(dates);
    quality.missingDays = eachDate(dates[0], dates[dates.length - 1]).filter((d) => !present.has(d));
    const globalMissing = new Set(quality.missingDays);

    // Per-service gaps, only within that service's own active span. Days the
    // whole export missed are reported once above, not repeated per service.
    const byService = new Map();
    for (const row of rows) {
      if (!byService.has(row.service)) byService.set(row.service, []);
      byService.get(row.service).push(row.date);
    }
    for (const [service, serviceDates] of byService) {
      const sorted = [...new Set(serviceDates)].sort();
      const index = new Set(sorted);
      const missing = eachDate(sorted[0], sorted[sorted.length - 1]).filter(
        (d) => !index.has(d) && !globalMissing.has(d),
      );
      if (missing.length > 0) {
        quality.serviceGaps.push({ service, missing, first: sorted[0], last: sorted[sorted.length - 1] });
      }
    }
  }

  quality.notes = buildNotes(quality);

  return { rows, quality };
}

function buildNotes(q) {
  const notes = [];
  const add = (condition, message) => {
    if (condition) notes.push(message);
  };

  add(q.duplicatesRemoved > 0, `${q.duplicatesRemoved} exact duplicate row(s) removed.`);
  add(
    q.conflictsResolved > 0,
    `${q.conflictsResolved} conflicting duplicate row(s) (same service and date) resolved by keeping the last occurrence.`,
  );
  add(q.dropped.invalidDate > 0, `${q.dropped.invalidDate} row(s) dropped: missing or invalid date.`);
  add(q.dropped.missingService > 0, `${q.dropped.missingService} row(s) dropped: no usable service name.`);
  add(q.dropped.futureDate > 0, `${q.dropped.futureDate} future-dated row(s) ignored.`);
  add(q.dropped.notObject > 0, `${q.dropped.notObject} malformed row(s) dropped.`);
  add(
    q.coercedValues > 0,
    `${q.coercedValues} numeric value(s) arrived as text (e.g. "15,234", "$4.20", "310 ms") and were parsed.`,
  );

  const missing = Object.values(q.missingValues).reduce((a, b) => a + b, 0);
  add(missing > 0, `${missing} missing metric value(s) kept as "no data" rather than treated as zero.`);

  const corrected = Object.values(q.corrected).reduce((a, b) => a + b, 0);
  add(
    corrected > 0,
    `${corrected} impossible value(s) corrected: negative requests/cost, invalid latency, or errors greater than requests.`,
  );

  add(
    q.normalizedServices.length > 0,
    `Service names normalised (for example ${q.normalizedServices.map((s) => `"${s}"`).join(', ')}).`,
  );

  add(q.missingDays.length > 0, `No export rows at all for: ${q.missingDays.join(', ')}.`);
  for (const gap of q.serviceGaps) {
    add(
      true,
      `${gap.service}: ${gap.missing.length} missing day(s) inside its active range (${gap.first} to ${gap.last}).`,
    );
  }
  return notes;
}

module.exports = {
  sanitize,
  parseDate,
  parseNumber,
  normalizeService,
  toISODateUTC,
  extractRows,
};
