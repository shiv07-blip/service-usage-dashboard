'use strict';

const state = { service: 'all', from: '', to: '', q: '' };

const els = {
  subtitle: document.getElementById('subtitle'),
  meta: document.getElementById('meta'),
  statusDot: document.getElementById('statusDot'),
  service: document.getElementById('service'),
  from: document.getElementById('from'),
  to: document.getElementById('to'),
  q: document.getElementById('q'),
  reset: document.getElementById('reset'),
  refresh: document.getElementById('refresh'),
  insights: document.getElementById('insights'),
  kpis: document.getElementById('kpis'),
  chart: document.getElementById('chart'),
  chartSub: document.getElementById('chartSub'),
  tbody: document.getElementById('tbody'),
  tableEmpty: document.getElementById('tableEmpty'),
  tableSub: document.getElementById('tableSub'),
  qualityDetails: document.getElementById('qualityDetails'),
  qualityBadge: document.getElementById('qualityBadge'),
  qualityBody: document.getElementById('qualityBody'),
  footerNote: document.getElementById('footerNote'),
  errorBanner: document.getElementById('errorBanner'),
};

/* Formatting -------------------------------------------------------------- */
const nf = new Intl.NumberFormat('en-US');
const cf = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

function fmtInt(value) {
  return value === null || value === undefined ? '—' : nf.format(Math.round(value));
}

function fmtCompact(value) {
  if (value === null || value === undefined) return '—';
  return value >= 10000 ? cf.format(value) : nf.format(Math.round(value));
}

function fmtPct(value) {
  if (value === null || value === undefined) return '—';
  return `${value >= 10 ? value.toFixed(1) : value.toFixed(2)}%`;
}

function fmtMs(value) {
  return value === null || value === undefined ? '—' : `${nf.format(Math.round(value))} ms`;
}

function fmtMoney(value) {
  if (value === null || value === undefined) return '—';
  return `$${value.toFixed(2)}`;
}

function fmtDelta(value, unit, { goodWhenDown = true } = {}) {
  if (value === null || value === undefined) {
    return { html: '<span class="delta neutral">no comparison</span>', cls: 'neutral' };
  }
  const rounded = Math.round(value * 10) / 10;
  const arrow = rounded > 0 ? '▲' : rounded < 0 ? '▼' : '•';
  const sign = rounded > 0 ? '+' : '';
  let cls = 'neutral';
  if (rounded !== 0) {
    const good = goodWhenDown ? rounded < 0 : rounded > 0;
    cls = good ? 'down-good' : 'up-bad';
  }
  return {
    html: `<span class="delta ${cls}">${arrow} ${sign}${rounded}${unit}</span>`,
    cls,
  };
}

function shortDate(iso) {
  const date = new Date(iso + 'T00:00:00Z');
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* State / URL ------------------------------------------------------------- */
function readUrl() {
  const params = new URLSearchParams(window.location.search);
  state.service = params.get('service') || 'all';
  state.from = params.get('from') || '';
  state.to = params.get('to') || '';
  state.q = params.get('q') || '';
}

function syncUrl() {
  const params = new URLSearchParams();
  if (state.service && state.service !== 'all') params.set('service', state.service);
  if (state.from) params.set('from', state.from);
  if (state.to) params.set('to', state.to);
  if (state.q) params.set('q', state.q);
  const query = params.toString();
  const url = query ? `?${query}` : window.location.pathname;
  window.history.replaceState(null, '', url);
}

function applyStateToInputs() {
  els.service.value = state.service;
  els.from.value = state.from;
  els.to.value = state.to;
  els.q.value = state.q;
}

/* Data -------------------------------------------------------------------- */
async function load() {
  const params = new URLSearchParams();
  if (state.service && state.service !== 'all') params.set('service', state.service);
  if (state.from) params.set('from', state.from);
  if (state.to) params.set('to', state.to);
  if (state.q) params.set('q', state.q);

  document.querySelector('main').classList.add('loading');

  try {
    const response = await fetch(`/api/summary?${params.toString()}`, { headers: { Accept: 'application/json' } });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.error || `Request failed (${response.status})`);
    }
    const data = await response.json();
    render(data);
    hideError();
    els.statusDot.className = 'status-dot ok';
    syncUrl();
  } catch (error) {
    els.statusDot.className = 'status-dot err';
    showError(error.message);
  } finally {
    document.querySelector('main').classList.remove('loading');
  }
}

function showError(message) {
  els.errorBanner.textContent = `Could not load data: ${message}`;
  els.errorBanner.hidden = false;
}

function hideError() {
  els.errorBanner.hidden = true;
}

/* Render ------------------------------------------------------------------ */
function render(data) {
  renderMeta(data);
  renderServices(data);
  renderInsights(data);
  renderKpis(data);
  renderChart(data);
  renderTable(data);
  renderQuality(data);
}

function renderMeta(data) {
  const shown = data.servicesInScope.length;
  const total = data.services.length;
  const days = data.series.length;
  const range =
    data.range.from && data.range.to
      ? `${shortDate(data.range.from)} – ${shortDate(data.range.to)}`
      : 'no data';
  els.subtitle.textContent = `${range} · ${shown} of ${total} services · ${days} day${days === 1 ? '' : 's'}`;
  const updated = new Date(data.generatedAt);
  els.meta.textContent = `${data.sourceFile} · updated ${updated.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })}`;

  if (data.range.availableFrom) {
    els.from.min = data.range.availableFrom;
    els.from.max = data.range.availableTo;
    els.to.min = data.range.availableFrom;
    els.to.max = data.range.availableTo;
  }
}

function renderServices(data) {
  const services = data.services;
  if (state.service !== 'all' && !services.includes(state.service)) {
    // Stale link (e.g. ?service=removed-service): fall back and refetch once.
    state.service = 'all';
    els.service.value = 'all';
    load();
    return;
  }
  const current = els.service.value;
  els.service.innerHTML =
    '<option value="all">All services</option>' +
    services.map((service) => `<option value="${escapeHtml(service)}">${escapeHtml(service)}</option>`).join('');
  els.service.value = services.includes(current) ? current : 'all';
}

function renderInsights(data) {
  const labels = { bad: 'Act', watch: 'Watch', good: 'Good' };
  const icons = { bad: '!', watch: '!', good: '✓' };

  els.insights.innerHTML = data.insights
    .map(
      (insight) => `
      <article class="insight ${insight.severity}">
        <div class="icon" aria-hidden="true">${icons[insight.severity] || '•'}</div>
        <div>
          <h3>${escapeHtml(insight.title)}<span class="tag">${labels[insight.severity] || ''}</span></h3>
          <p>${escapeHtml(insight.detail)}</p>
        </div>
      </article>`,
    )
    .join('');
}

function renderKpis(data) {
  const err = data.kpis.errorRate;
  const lat = data.kpis.latency;
  const req = data.kpis.requests;

  const errDelta = fmtDelta(err.deltaPts, ' pts');
  const latDelta = fmtDelta(lat.deltaPct, '%');
  const reqDelta = fmtDelta(req.deltaPct, '%', { goodWhenDown: false });

  const latencyWhen = lat.deltaPct === null ? 'vs prior 7 days' : 'vs prior 7 days';

  els.kpis.innerHTML = `
    <article class="kpi">
      <div class="label">Error rate</div>
      <div class="value">${err.value === null ? '—' : fmtPct(err.value).replace('%', '<small>%</small>')}</div>
      <div class="foot">${errDelta.html}<span>${err.deltaPts === null ? '' : 'vs prior 7 days'}</span></div>
    </article>
    <article class="kpi">
      <div class="label">P95 latency</div>
      <div class="value">${lat.value === null ? '—' : `${fmtInt(lat.value)}<small> ms</small>`}</div>
      <div class="foot">${latDelta.html}<span>${latencyWhen}</span></div>
    </article>
    <article class="kpi">
      <div class="label">Requests</div>
      <div class="value">${fmtCompact(req.value)}</div>
      <div class="foot">${reqDelta.html}<span>vs prior 7 days</span></div>
    </article>`;
}

function renderChart(data) {
  const series = data.series;
  if (series.length === 0) {
    els.chart.innerHTML = '<div class="chart-empty">No rows in this selection. Widen the date range or clear the filters.</div>';
    els.chartSub.textContent = 'Days with no export rows are skipped.';
    return;
  }

  els.chartSub.textContent = `${series.length} day${series.length === 1 ? '' : 's'} shown · days with no export rows are skipped.`;

  const width = Math.max(360, els.chart.clientWidth || 900);
  const height = 260;
  const pad = { left: 50, right: 50, top: 16, bottom: 30 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const baseline = pad.top + innerH;

  const requests = series.map((point) => point.requests || 0);
  const maxRequests = Math.max(1, ...requests);
  const maxErrors = Math.max(1, ...series.map((point) => point.errorRate || 0));

  const step = innerW / series.length;
  const barWidth = Math.max(3, Math.min(26, step * 0.55));

  const parts = [];
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="transparent"/>`);

  for (let i = 0; i <= 4; i++) {
    const y = pad.top + (innerH / 4) * i;
    const reqLabel = fmtCompact(maxRequests * (1 - i / 4));
    const errLabel = `${(maxErrors * (1 - i / 4)).toFixed(maxErrors >= 10 ? 0 : 1)}%`;
    parts.push(`<line class="grid-line" x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}"/>`);
    parts.push(`<text class="axis-text" x="${pad.left - 8}" y="${y + 3}" text-anchor="end">${reqLabel}</text>`);
    parts.push(`<text class="axis-text" x="${width - pad.right + 8}" y="${y + 3}" text-anchor="start">${errLabel}</text>`);
  }

  const labelEvery = Math.max(1, Math.ceil(series.length / 6));
  series.forEach((point, index) => {
    const x = pad.left + step * (index + 0.5);
    const barHeight = ((point.requests || 0) / maxRequests) * innerH;
    parts.push(
      `<rect class="req-bar" x="${(x - barWidth / 2).toFixed(2)}" y="${(baseline - barHeight).toFixed(
        2,
      )}" width="${barWidth.toFixed(2)}" height="${Math.max(0, barHeight).toFixed(2)}" rx="2">
        <title>${shortDate(point.date)} · ${fmtInt(point.requests)} requests · ${fmtPct(point.errorRate)} errors</title>
      </rect>`,
    );

    if (index % labelEvery === 0 || index === series.length - 1) {
      parts.push(
        `<text class="axis-text" x="${x.toFixed(2)}" y="${height - 8}" text-anchor="middle">${shortDate(
          point.date,
        )}</text>`,
      );
    }
  });

  const points = series
    .map((point, index) => {
      if (point.errorRate === null || point.errorRate === undefined) return null;
      const x = pad.left + step * (index + 0.5);
      const y = baseline - (point.errorRate / maxErrors) * innerH;
      return { x, y };
    })
    .filter(Boolean);

  if (points.length > 1) {
    parts.push(
      `<polyline class="err-line" points="${points.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ')}"/>`,
    );
  }
  const dotEvery = Math.max(1, Math.ceil(points.length / 18));
  points.forEach((point, index) => {
    if (index % dotEvery === 0 || index === points.length - 1) {
      parts.push(`<circle class="err-dot" cx="${point.x.toFixed(2)}" cy="${point.y.toFixed(2)}" r="2.6"/>`);
    }
  });

  els.chart.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Daily requests and error rate">${parts.join(
    '',
  )}</svg>`;
}

function sparkline(points) {
  const width = 112;
  const height = 28;
  const values = points.map((point) => point.errorRate);
  const present = values.filter((value) => value !== null && value !== undefined);
  if (present.length === 0) {
    return `<svg class="spark" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><text x="0" y="18" class="axis-text">no data</text></svg>`;
  }
  const max = Math.max(1, ...present);
  const step = values.length > 1 ? (width - 4) / (values.length - 1) : width;
  const coords = [];
  values.forEach((value, index) => {
    if (value === null || value === undefined) return;
    const x = 2 + step * index;
    const y = height - 3 - (value / max) * (height - 6);
    coords.push([x, y]);
  });
  const first = coords[0];
  const last = coords[coords.length - 1];
  const line = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `M${first[0].toFixed(1)},${height - 2} L${line.replace(/ /g, ' L')} L${last[0].toFixed(
    1,
  )},${height - 2} Z`;
  return `<svg class="spark" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" aria-hidden="true">
    <path d="${area}" fill="rgba(79,70,229,0.10)"/>
    <polyline points="${line}" fill="none" stroke="#4f46e5" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>
  </svg>`;
}

function trendBadge(trend) {
  if (!trend || !trend.hasComparison || trend.errorRateDeltaPts === null) {
    return '<span class="badge neutral">—</span>';
  }
  const delta = Math.round(trend.errorRateDeltaPts * 10) / 10;
  const arrow = delta > 0 ? '▲' : delta < 0 ? '▼' : '•';
  const sign = delta > 0 ? '+' : '';
  let cls = 'neutral';
  if (delta > 0.3) cls = 'bad';
  else if (delta < -0.3) cls = 'ok';
  return `<span class="badge ${cls}">${arrow} ${sign}${delta} pts</span>`;
}

function severityDot(trend) {
  if (!trend || trend.errorRateDeltaPts === null) return 'ok';
  if (trend.errorRateDeltaPts > 0.5) return 'bad';
  if (trend.errorRateDeltaPts > 0.1) return 'watch';
  return 'ok';
}

function renderTable(data) {
  const rows = data.table;
  els.tableSub.textContent = rows.length
    ? `Sorted by error rate · click a row to filter to that service · ${rows.length} service${rows.length === 1 ? '' : 's'}`
    : 'No services match the current filters.';

  if (rows.length === 0) {
    els.tbody.innerHTML = '';
    els.tableEmpty.hidden = false;
    return;
  }
  els.tableEmpty.hidden = true;

  els.tbody.innerHTML = rows
    .map((row) => {
      const dot = severityDot(row.trend);
      return `<tr data-service="${escapeHtml(row.service)}" tabindex="0">
        <td>
          <span class="service-name"><span class="dot ${dot}"></span>${escapeHtml(row.service)}</span>
        </td>
        <td class="num">${fmtInt(row.requests)}<span class="sub">${fmtCompact(row.requests)}</span></td>
        <td class="num">${fmtPct(row.errorRate)}<span class="sub">${fmtInt(row.errors)} errors</span></td>
        <td class="num">${fmtMs(row.latency)}</td>
        <td class="num">${trendBadge(row.trend)}</td>
        <td class="spark-col">${sparkline(row.spark)}</td>
        <td class="num cost-col">${fmtMoney(row.cost)}</td>
      </tr>`;
    })
    .join('');
}

function renderQuality(data) {
  const quality = data.dataQuality;
  const dropped = Object.values(quality.dropped || {}).reduce((a, b) => a + b, 0);
  const notes = quality.notes || [];
  const issues = dropped + (quality.duplicatesRemoved || 0) + (quality.conflictsResolved || 0);

  if (notes.length === 0) {
    els.qualityBadge.className = 'badge ok';
    els.qualityBadge.textContent = 'clean export';
  } else {
    els.qualityBadge.className = `badge ${issues > 0 ? 'watch' : 'ok'}`;
    els.qualityBadge.textContent = `${notes.length} note${notes.length === 1 ? '' : 's'}`;
  }

  const stats = [
    ['Rows in', fmtInt(quality.rowsIn)],
    ['Usable', fmtInt(quality.rowsOut)],
    ['In view', fmtInt(quality.rowsInRange)],
    ['Duplicates removed', fmtInt(quality.duplicatesRemoved)],
    ['Rows dropped', fmtInt(dropped)],
    ['Values corrected', fmtInt(Object.values(quality.corrected || {}).reduce((a, b) => a + b, 0))],
    ['Missing days', fmtInt((quality.missingDays || []).length)],
  ];

  els.qualityBody.innerHTML = `
    <div class="q-stats">
      ${stats.map(([label, value]) => `<span class="q-stat"><strong>${value}</strong>${escapeHtml(label)}</span>`).join('')}
    </div>
    ${
      notes.length
        ? notes.map((note) => `<p class="q-note">${escapeHtml(note)}</p>`).join('')
        : '<p class="q-empty">No cleaning was needed in this export.</p>'
    }
    <p class="q-empty" style="margin-top:10px">Nothing was invented: missing metrics stay “no data”, duplicates are removed, and impossible values are corrected rather than hidden.</p>`;

  els.footerNote.textContent = `Source: ${data.sourceFile} · ${fmtInt(quality.rowsOut)} usable rows · missing days are shown as gaps, not zeros.`;
}

/* Wiring ------------------------------------------------------------------ */
let debounceTimer = null;

function debounce(fn, delay) {
  return (...args) => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => fn(...args), delay);
  };
}

els.service.addEventListener('change', () => {
  state.service = els.service.value;
  load();
});

els.from.addEventListener('change', () => {
  state.from = els.from.value;
  load();
});

els.to.addEventListener('change', () => {
  state.to = els.to.value;
  load();
});

els.q.addEventListener(
  'input',
  debounce(() => {
    state.q = els.q.value.trim();
    load();
  }, 250),
);

els.reset.addEventListener('click', () => {
  state.service = 'all';
  state.from = '';
  state.to = '';
  state.q = '';
  applyStateToInputs();
  load();
});

els.refresh.addEventListener('click', load);

els.tbody.addEventListener('click', (event) => {
  const row = event.target.closest('tr[data-service]');
  if (!row) return;
  state.service = row.dataset.service;
  els.service.value = state.service;
  load();
});

els.tbody.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  const row = event.target.closest('tr[data-service]');
  if (!row) return;
  event.preventDefault();
  state.service = row.dataset.service;
  els.service.value = state.service;
  load();
});

readUrl();
applyStateToInputs();
load();
