'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const { sanitize } = require('./lib/sanitize');
const { analyze } = require('./lib/analyze');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_FILE = process.env.DATA_FILE
  ? path.resolve(process.cwd(), process.env.DATA_FILE)
  : path.join(__dirname, 'data', 'service-usage.json');

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

let cache = { mtimeMs: -1, payload: null, error: null };

function loadData() {
  let stat;
  try {
    stat = fs.statSync(DATA_FILE);
  } catch {
    return { payload: null, error: `Data file not found at ${DATA_FILE}` };
  }

  if (cache.mtimeMs === stat.mtimeMs && (cache.payload || cache.error)) {
    return cache;
  }

  try {
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    const { rows, quality } = sanitize(raw);
    cache = {
      mtimeMs: stat.mtimeMs,
      payload: { rows, quality, sourceFile: path.basename(DATA_FILE) },
      error: null,
    };
  } catch (error) {
    cache = { mtimeMs: stat.mtimeMs, payload: null, error: `Could not parse data file: ${error.message}` };
  }
  return cache;
}

function sendJson(res, status, body) {
  const json = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(json),
  });
  res.end(json);
}

function serveStatic(req, res, pathname) {
  const requested = pathname === '/' ? '/index.html' : pathname;
  const safePath = path.normalize(requested).replace(/^(\.\.[\\/])+/, '');
  const filePath = path.join(PUBLIC_DIR, safePath);

  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (error, content) => {
    if (error) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': CONTENT_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  if (url.pathname === '/api/health') {
    const data = loadData();
    sendJson(res, data.error ? 503 : 200, {
      ok: !data.error,
      error: data.error,
      rows: data.payload ? data.payload.rows.length : 0,
      file: path.basename(DATA_FILE),
    });
    return;
  }

  if (url.pathname === '/api/summary') {
    const data = loadData();
    if (data.error) {
      sendJson(res, 503, { error: data.error });
      return;
    }

    const filters = {
      service: url.searchParams.get('service') || '',
      from: url.searchParams.get('from') || '',
      to: url.searchParams.get('to') || '',
      q: url.searchParams.get('q') || '',
    };

    try {
      const summary = analyze(data.payload.rows, data.payload.quality, filters);
      summary.sourceFile = data.payload.sourceFile;
      sendJson(res, 200, summary);
    } catch (error) {
      sendJson(res, 500, { error: `Analysis failed: ${error.message}` });
    }
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    sendJson(res, 404, { error: 'Unknown API route' });
    return;
  }

  serveStatic(req, res, url.pathname);
});

if (require.main === module) {
  server.listen(PORT, () => {
    const data = loadData();
    if (data.error) {
      console.warn(`[warn] ${data.error}`);
    } else {
      console.log(`Loaded ${data.payload.rows.length} usable rows from ${path.basename(DATA_FILE)}`);
    }
    console.log(`Service usage dashboard: http://localhost:${PORT}`);
  });
}

module.exports = { server, loadData, DATA_FILE };
