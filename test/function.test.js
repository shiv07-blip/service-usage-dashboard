'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { handler } = require('../netlify/functions/api');

test('Netlify function serves health', async () => {
  const response = await handler({
    rawUrl: 'https://example.netlify.app/api/health',
    path: '/api/health',
  });

  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.equal(body.ok, true);
  assert.ok(body.rows > 0);
});

test('Netlify function serves a filtered summary', async () => {
  const response = await handler({
    rawUrl: 'https://example.netlify.app/api/summary?service=payments&from=2026-12-05&to=2026-12-11',
    path: '/api/summary',
  });

  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.deepEqual(body.servicesInScope, ['payments']);
  assert.equal(body.series.length, 7);
  assert.ok(body.insights.length > 0);
});

test('Netlify function also accepts the rewritten function path', async () => {
  const response = await handler({
    rawUrl: 'https://example.netlify.app/.netlify/functions/api/summary',
    path: '/.netlify/functions/api/summary',
  });

  assert.equal(response.statusCode, 200);
  assert.ok(JSON.parse(response.body).table.length > 0);
});

test('Netlify function returns JSON 404 for unknown routes', async () => {
  const response = await handler({
    rawUrl: 'https://example.netlify.app/api/nope',
    path: '/api/nope',
  });

  assert.equal(response.statusCode, 404);
  assert.equal(JSON.parse(response.body).error, 'Unknown API route');
});
