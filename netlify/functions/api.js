'use strict';

/*
 * Netlify Function wrapper around the same sanitizer/analysis used by the
 * local server. Netlify cannot run a long-lived Node process, so the JSON API
 * lives here and the static page is served from public/.
 *
 * The data file is imported (not read at runtime) so Netlify's esbuild bundler
 * includes it in the function bundle.
 */
const { sanitize } = require('../../lib/sanitize');
const { analyze } = require('../../lib/analyze');
const rawData = require('../../data/service-usage.json');

let prepared = null;

function getData() {
  if (!prepared) {
    const { rows, quality } = sanitize(rawData);
    prepared = { rows, quality, sourceFile: 'service-usage.json' };
  }
  return prepared;
}

function json(statusCode, body) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
    body: JSON.stringify(body, null, 2),
  };
}

exports.handler = async (event) => {
  const requestUrl = event.rawUrl || `https://netlify.local${event.path || '/'}`;
  const url = new URL(requestUrl);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  // Via the /api/* rewrite Netlify may present either /api/summary or the
  // function's own /summary path; accept both.
  const route = pathname.endsWith('/health') ? 'health' : pathname.endsWith('/summary') ? 'summary' : null;

  if (route === 'health') {
    try {
      const data = getData();
      return json(200, {
        ok: true,
        rows: data.rows.length,
        file: data.sourceFile,
      });
    } catch (error) {
      return json(503, { ok: false, error: `Could not read data: ${error.message}` });
    }
  }

  if (route === 'summary') {
    try {
      const data = getData();
      const summary = analyze(data.rows, data.quality, {
        service: url.searchParams.get('service') || '',
        from: url.searchParams.get('from') || '',
        to: url.searchParams.get('to') || '',
        q: url.searchParams.get('q') || '',
      });
      summary.sourceFile = data.sourceFile;
      return json(200, summary);
    } catch (error) {
      return json(500, { error: `Analysis failed: ${error.message}` });
    }
  }

  return json(404, { error: 'Unknown API route' });
};
