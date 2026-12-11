'use strict';

const { normalizeService } = require('./sanitize');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function addDays(isoDate, delta) {
  const base = new Date(isoDate + 'T00:00:00Z');
  base.setUTCDate(base.getUTCDate() + delta);
  return base.toISOString().slice(0, 10);
}

function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function aggregate(rows) {
  let requests = 0;
  let errors = 0;
  let latencySum = 0;
  let latencyCount = 0;
  let cost = 0;
  let usersSum = 0;
  let usersCount = 0;

  for (const row of rows) {
    if (row.requests !== null) requests += row.requests;
    if (row.errors !== null) errors += row.errors;
    if (row.latency !== null) {
      latencySum += row.latency;
      latencyCount++;
    }
    if (row.cost !== null) cost += row.cost;
    if (row.users !== null) {
      usersSum += row.users;
      usersCount++;
    }
  }

  return {
    requests,
    errors,
    errorRate: requests > 0 ? (errors / requests) * 100 : null,
    latency: latencyCount > 0 ? latencySum / latencyCount : null,
    cost,
    users: usersCount > 0 ? usersSum / usersCount : null,
    rows: rows.length,
  };
}

function inWindow(rows, from, to) {
  return rows.filter((row) => row.date >= from && row.date <= to);
}

function percentChange(current, previous) {
  if (previous === null || previous === undefined || previous === 0) return null;
  if (current === null || current === undefined) return null;
  return ((current - previous) / previous) * 100;
}

function trendFor(rows, anchor) {
  const last = aggregate(inWindow(rows, addDays(anchor, -6), anchor));
  const previous = aggregate(inWindow(rows, addDays(anchor, -13), addDays(anchor, -7)));
  return {
    last,
    previous,
    errorRateDeltaPts:
      last.errorRate !== null && previous.errorRate !== null ? last.errorRate - previous.errorRate : null,
    errorRateDeltaPct: percentChange(last.errorRate, previous.errorRate),
    latencyDeltaPct: percentChange(last.latency, previous.latency),
    requestsDeltaPct: percentChange(last.requests, previous.requests),
    hasComparison: previous.rows > 0,
  };
}

function round1(value) {
  return value === null || value === undefined ? null : Math.round(value * 10) / 10;
}

function buildInsights(serviceTrends, anomalies) {
  const insights = [];

  for (const item of serviceTrends) {
    const { service, trend } = item;
    if (!trend.hasComparison) continue;
    if (trend.last.requests < 50) continue; // too little traffic to be meaningful

    const errPts = trend.errorRateDeltaPts;
    const errPct = trend.errorRateDeltaPct;
    if (errPts !== null && errPts >= 0.3 && errPct !== null && errPct >= 25) {
      insights.push({
        severity: 'bad',
        kind: 'errors',
        service,
        title: `${service} errors are climbing`,
        detail: `Error rate rose from ${round1(trend.previous.errorRate)}% to ${round1(
          trend.last.errorRate,
        )}% over the last 7 days (+${round1(errPts)} pts).`,
        score: errPts,
      });
    }

    if (trend.latencyDeltaPct !== null && trend.latencyDeltaPct >= 25 && trend.last.latency !== null) {
      const deltaMs = trend.last.latency - (trend.previous.latency || 0);
      if (deltaMs >= 40) {
        insights.push({
          severity: 'bad',
          kind: 'latency',
          service,
          title: `${service} is slower this week`,
          detail: `Average p95 latency went from ${Math.round(
            trend.previous.latency,
          )} ms to ${Math.round(trend.last.latency)} ms (+${Math.round(deltaMs)} ms).`,
          score: deltaMs / 100,
        });
      }
    }

    if (trend.requestsDeltaPct !== null && trend.requestsDeltaPct <= -30 && trend.previous.requests >= 500) {
      insights.push({
        severity: 'watch',
        kind: 'volume',
        service,
        title: `${service} traffic dropped`,
        detail: `Requests fell ${Math.abs(Math.round(trend.requestsDeltaPct))}% versus the prior week. Worth checking whether that is demand or an outage.`,
        score: Math.abs(trend.requestsDeltaPct) / 100,
      });
    }

    if (errPts !== null && errPts <= -0.3 && errPct !== null && errPct <= -25) {
      insights.push({
        severity: 'good',
        kind: 'errors',
        service,
        title: `${service} is improving`,
        detail: `Error rate fell from ${round1(trend.previous.errorRate)}% to ${round1(
          trend.last.errorRate,
        )}% over the last 7 days.`,
        score: Math.abs(errPts),
      });
    }
  }

  for (const anomaly of anomalies) {
    insights.push({
      severity: 'watch',
      kind: 'anomaly',
      service: anomaly.service,
      title: `Unusual spike on ${anomaly.service}`,
      detail: anomaly.message,
      score: anomaly.magnitude,
    });
  }

  const rank = { bad: 0, watch: 1, good: 2 };
  insights.sort((a, b) => rank[a.severity] - rank[b.severity] || b.score - a.score);

  // Keep at most one positive item once there is a real problem to act on.
  const trimmed = [];
  let goodSeen = 0;
  for (const insight of insights) {
    if (insight.severity === 'good') {
      goodSeen++;
      if (goodSeen > 1) continue;
    }
    trimmed.push(insight);
    if (trimmed.length >= 4) break;
  }
  return trimmed;
}

function findAnomalies(rows) {
  const anomalies = [];
  const byService = new Map();
  for (const row of rows) {
    if (!byService.has(row.service)) byService.set(row.service, []);
    byService.get(row.service).push(row);
  }

  for (const [service, serviceRows] of byService) {
    const requestMedian = median(serviceRows.map((r) => r.requests).filter((v) => v !== null));
    const latencyMedian = median(serviceRows.map((r) => r.latency).filter((v) => v !== null));

    for (const row of serviceRows) {
      if (requestMedian && requestMedian > 0 && row.requests !== null && row.requests > requestMedian * 4) {
        const magnitude = row.requests / requestMedian;
        anomalies.push({
          service,
          date: row.date,
          magnitude,
          message: `${row.date}: requests were ${row.requests.toLocaleString()} (~${magnitude.toFixed(
            1,
          )}x the service's median). Kept in the totals; check for bot traffic or a retry storm.`,
        });
      }
      if (latencyMedian && latencyMedian > 0 && row.latency !== null && row.latency > latencyMedian * 3) {
        const magnitude = row.latency / latencyMedian;
        anomalies.push({
          service,
          date: row.date,
          magnitude,
          message: `${row.date}: p95 latency hit ${Math.round(row.latency)} ms (~${magnitude.toFixed(
            1,
          )}x the service's median). Kept; investigate that day's incidents.`,
        });
      }
    }
  }
  return anomalies.slice(0, 5);
}

function analyze(rows, quality, filters = {}) {
  const allServices = [...new Set(rows.map((row) => row.service))].sort();
  const availableFrom = rows.length > 0 ? rows[0].date : null;
  const availableTo = rows.length > 0 ? rows[rows.length - 1].date : null;

  const selectedService =
    filters.service && filters.service !== 'all' ? normalizeService(filters.service) : null;
  const search = typeof filters.q === 'string' ? filters.q.trim().toLowerCase() : '';

  // Base scope: service + search, but no date restriction (used for trends).
  let baseScope = rows;
  if (selectedService) baseScope = baseScope.filter((row) => row.service === selectedService);
  if (search) {
    const normalizedSearch = normalizeService(search);
    baseScope = baseScope.filter(
      (row) => row.service.includes(search) || (normalizedSearch && row.service.includes(normalizedSearch)),
    );
  }

  let from = DATE_RE.test(filters.from || '') ? filters.from : availableFrom;
  let to = DATE_RE.test(filters.to || '') ? filters.to : availableTo;
  if (from && to && from > to) [from, to] = [to, from];

  const scope = baseScope.filter((row) => (!from || row.date >= from) && (!to || row.date <= to));

  const dates = [...new Set(scope.map((row) => row.date))].sort();
  const byDate = new Map();
  for (const row of scope) {
    if (!byDate.has(row.date)) byDate.set(row.date, []);
    byDate.get(row.date).push(row);
  }

  const series = dates.map((date) => {
    const day = aggregate(byDate.get(date) || []);
    return {
      date,
      requests: day.requests,
      errors: day.errors,
      errorRate: day.errorRate,
      latency: day.latency,
    };
  });

  const totals = aggregate(scope);
  const anchor = to || availableTo;
  const overallTrend = anchor ? trendFor(baseScope, anchor) : null;

  const servicesInScope = [...new Set(scope.map((row) => row.service))].sort();
  const serviceTrends = servicesInScope.map((service) => ({
    service,
    trend: anchor ? trendFor(baseScope.filter((row) => row.service === service), anchor) : null,
  }));

  const serviceByDate = new Map();
  for (const row of scope) {
    const key = row.service + '|' + row.date;
    if (!serviceByDate.has(key)) serviceByDate.set(key, []);
    serviceByDate.get(key).push(row);
  }

  const table = servicesInScope.map((service) => {
    const serviceRows = scope.filter((row) => row.service === service);
    const agg = aggregate(serviceRows);
    const trend = serviceTrends.find((item) => item.service === service).trend;
    const spark = dates.map((date) => {
      const cells = serviceByDate.get(service + '|' + date);
      const day = cells ? aggregate(cells) : null;
      return {
        date,
        errorRate: day && day.errorRate !== null ? day.errorRate : null,
        requests: day ? day.requests : 0,
      };
    });
    return {
      service,
      requests: agg.requests,
      errors: agg.errors,
      errorRate: agg.errorRate,
      latency: agg.latency,
      cost: agg.cost,
      spark,
      trend,
    };
  });

  table.sort((a, b) => {
    const aBad = a.errorRate === null ? -1 : a.errorRate;
    const bBad = b.errorRate === null ? -1 : b.errorRate;
    return bBad - aBad;
  });

  const anomalies = findAnomalies(scope);
  const insights = buildInsights(serviceTrends, anomalies);

  if (insights.length === 0) {
    insights.push({
      severity: 'good',
      kind: 'stable',
      service: null,
      title: 'No regressions detected',
      detail:
        'Week-over-week error rate and latency are flat across the services in view. Nothing needs attention before you look at the table.',
      score: 0,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    range: { from, to, availableFrom, availableTo },
    filters: { service: selectedService || 'all', q: search },
    services: allServices,
    servicesInScope,
    totals,
    kpis: {
      requests: {
        value: totals.requests,
        deltaPct: overallTrend ? round1(overallTrend.requestsDeltaPct) : null,
      },
      errorRate: {
        value: round1(totals.errorRate),
        deltaPts: overallTrend ? round1(overallTrend.errorRateDeltaPts) : null,
        deltaPct: overallTrend ? round1(overallTrend.errorRateDeltaPct) : null,
      },
      latency: {
        value: totals.latency === null ? null : Math.round(totals.latency),
        deltaPct: overallTrend ? round1(overallTrend.latencyDeltaPct) : null,
      },
      cost: {
        value: Math.round(totals.cost * 100) / 100,
      },
    },
    series,
    table,
    insights,
    anomalies,
    dataQuality: {
      ...quality,
      rowsInRange: scope.length,
      coverage: dates.length,
    },
  };
}

module.exports = { analyze, aggregate, trendFor, addDays, percentChange, median };
