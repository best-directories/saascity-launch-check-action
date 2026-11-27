'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {
  normalizeUrl,
  auditHtmlDocument,
  callMcpReadiness,
  evaluatePass,
  renderMarkdownSummary,
} = require('../lib/audit');

test('normalizeUrl prepends https:// for bare domains and rejects invalid URLs', () => {
  assert.equal(normalizeUrl('example.com'), 'https://example.com/');
  assert.equal(normalizeUrl('https://saascity.io/mcp'), 'https://saascity.io/mcp');
  assert.throws(() => normalizeUrl(''), /required/i);
  assert.throws(() => normalizeUrl('ftp://example.com'), /protocol/i);
});

test('auditHtmlDocument scores a well-formed static SaaS landing page as ready', () => {
  const html = `<!doctype html>
  <html lang="en">
    <head>
      <title>Acme Cloud - Fast Deployments for Indie Teams</title>
      <meta name="description" content="Deploy full-stack SaaS apps globally in seconds with zero-config previews, automatic SSL, and instant rollbacks." />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta property="og:title" content="Acme Cloud" />
      <meta property="og:description" content="Deploy full-stack SaaS apps globally in seconds." />
      <meta property="og:image" content="https://acme.example/og.png" />
      <meta name="twitter:card" content="summary_large_image" />
      <link rel="canonical" href="https://acme.example/" />
      <link rel="icon" href="/favicon.ico" />
      <script type="application/ld+json">{"@context":"https://schema.org","@type":"SoftwareApplication"}</script>
    </head>
    <body>
      <h1>Ship SaaS releases without infrastructure toil</h1>
      <p>Acme Cloud handles preview environments, observability, zero-downtime rollbacks, and automated SSL certificates for modern product teams building web software.</p>
    </body>
  </html>`;

  const report = auditHtmlDocument({
    url: 'https://acme.example/',
    finalUrl: 'https://acme.example/',
    httpStatus: 200,
    responseMs: 140,
    headers: {},
    html,
    ogImageOk: true,
    robotsRes: { ok: true, status: 200, text: 'User-agent: *\nAllow: /\n' },
    sitemapRes: { ok: true, status: 200 },
  });

  assert.equal(report.score, 100);
  assert.equal(report.verdict, 'ready');
  assert.equal(evaluatePass(report, 80), true);
  assert.equal(report.modeUsed, 'local');
});

test('auditHtmlDocument fails critical checks when noindex or Disallow:/ is present', () => {
  const html = `<html><head><title>Blocked</title><meta name="robots" content="noindex, nofollow"></head><body></body></html>`;
  const report = auditHtmlDocument({
    url: 'https://blocked.example/',
    finalUrl: 'https://blocked.example/',
    httpStatus: 200,
    responseMs: 90,
    headers: {},
    html,
    ogImageOk: false,
    robotsRes: { ok: true, status: 200, text: 'User-agent: *\nDisallow: /\n' },
    sitemapRes: { ok: false, status: 404 },
  });

  assert.equal(report.verdict, 'not_ready');
  assert.equal(evaluatePass(report, 10), false);
  const indexCheck = report.checks.find((c) => c.id === 'indexable');
  const robotsCheck = report.checks.find((c) => c.id === 'robots_txt');
  assert.equal(indexCheck.status, 'fail');
  assert.equal(robotsCheck.status, 'fail');
});

test('callMcpReadiness parses JSON-RPC structuredContent from MCP endpoint', async () => {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const parsed = JSON.parse(body);
      assert.equal(parsed.method, 'tools/call');
      assert.equal(parsed.params.name, 'check_launch_readiness');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: parsed.id,
          result: {
            content: [{ type: 'text', text: 'Ready to launch - score 92/100' }],
            structuredContent: {
              url: parsed.params.arguments.url,
              finalUrl: parsed.params.arguments.url,
              httpStatus: 200,
              responseMs: 112,
              score: 92,
              verdict: 'ready',
              saascityBadge: false,
              checks: [{ id: 'https', label: 'HTTPS', status: 'pass', detail: 'HTTP 200', critical: true }],
            },
            isError: false,
          },
        }),
      );
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const report = await callMcpReadiness('https://example.com/', {
      mcpEndpoint: `http://127.0.0.1:${port}/api/mcp`,
      timeoutMs: 5000,
    });
    assert.equal(report.score, 92);
    assert.equal(report.verdict, 'ready');
    assert.equal(report.modeUsed, 'mcp');

    const md = renderMarkdownSummary(report, { minScore: 70, passed: true });
    assert.match(md, /92\/100/);
    assert.match(md, /https:\/\/saascity\.io\/mcp/);
  } finally {
    server.close();
  }
});
