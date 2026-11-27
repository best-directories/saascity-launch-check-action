'use strict';

const USER_AGENT = 'saascity-launch-check-action/1.0.0 (+https://saascity.io/mcp)';
const DEFAULT_MCP_ENDPOINT = 'https://saascity.io/api/mcp';

function normalizeUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    throw new Error('Input "url" is required.');
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error(`Invalid URL: "${trimmed}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol: "${parsed.protocol}"`);
  }
  return parsed.toString();
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        'User-Agent': USER_AGENT,
        ...(options.headers || {}),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function callMcpReadiness(targetUrl, { mcpEndpoint = DEFAULT_MCP_ENDPOINT, timeoutMs = 15000 } = {}) {
  const res = await fetchWithTimeout(
    mcpEndpoint,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'MCP-Protocol-Version': '2025-11-25',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'check_launch_readiness',
          arguments: { url: targetUrl },
        },
      }),
    },
    timeoutMs,
  );

  const rawText = await res.text();
  let payload;
  try {
    payload = JSON.parse(rawText);
  } catch {
    throw new Error(`MCP endpoint returned non-JSON response (HTTP ${res.status})`);
  }

  if (!res.ok) {
    const msg = payload?.error?.message || payload?.error || `HTTP ${res.status}`;
    throw new Error(`MCP endpoint error (${res.status}): ${msg}`);
  }

  if (payload.error) {
    throw new Error(`MCP RPC error ${payload.error.code}: ${payload.error.message}`);
  }

  const result = payload.result;
  if (!result || result.isError) {
    const text = result?.content?.[0]?.text || 'Unknown MCP tool error';
    throw new Error(`check_launch_readiness failed: ${text}`);
  }

  const structured = result.structuredContent;
  if (!structured || typeof structured.score !== 'number' || !Array.isArray(structured.checks)) {
    throw new Error('MCP response missing structuredContent report.');
  }

  return {
    ...structured,
    modeUsed: 'mcp',
  };
}

function extractTagAttr(html, regex) {
  const match = regex.exec(html);
  return match ? decodeHtmlEntities(match[1].trim()) : '';
}

function decodeHtmlEntities(text) {
  return String(text || '')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function getMetaContent(html, attrName, attrValue) {
  const escaped = attrValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tagRegex = new RegExp(`<meta\\b[^>]*\\b${attrName}\\s*=\\s*["']${escaped}["'][^>]*>`, 'i');
  const tag = tagRegex.exec(html);
  if (!tag) return '';
  const contentMatch = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag[0]);
  return contentMatch ? decodeHtmlEntities(contentMatch[1] ?? contentMatch[2] ?? '') : '';
}

function getLinkHref(html, relValue) {
  const escaped = relValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tagRegex = new RegExp(`<link\\b[^>]*\\brel\\s*=\\s*["'][^"']*\\b${escaped}\\b[^"']*["'][^>]*>`, 'i');
  const tag = tagRegex.exec(html);
  if (!tag) return '';
  const hrefMatch = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag[0]);
  return hrefMatch ? decodeHtmlEntities(hrefMatch[1] ?? hrefMatch[2] ?? '') : '';
}

function extractVisibleTextLength(html) {
  const withoutScripts = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return withoutScripts.length;
}

function checkRobotsBlocksAll(robotsText) {
  const lines = String(robotsText || '').split(/\r?\n/);
  let appliesToWildcard = false;
  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;
    const uaMatch = /^user-agent\s*:\s*(.+)$/i.exec(line);
    if (uaMatch) {
      appliesToWildcard = uaMatch[1].trim() === '*';
      continue;
    }
    if (appliesToWildcard && /^disallow\s*:\s*\/\s*$/i.test(line)) {
      return true;
    }
  }
  return false;
}

function auditHtmlDocument({ url, finalUrl, httpStatus, responseMs, headers = {}, html = '', ogImageOk = null, robotsRes = null, sitemapRes = null }) {
  const checks = [];
  const add = (id, label, status, detail, critical = false, weight = 6) => {
    checks.push({ id, label, status, detail, critical, weight });
  };

  const isHttps = finalUrl.startsWith('https://');
  if (httpStatus >= 200 && httpStatus < 300 && isHttps) {
    add('https', 'HTTPS & HTTP 200', 'pass', `Responded HTTP ${httpStatus} over HTTPS (${responseMs} ms)`, true, 12);
  } else if (httpStatus >= 200 && httpStatus < 300) {
    add('https', 'HTTPS & HTTP 200', 'warn', `Responded HTTP ${httpStatus} without HTTPS redirect (${finalUrl})`, false, 12);
  } else {
    add('https', 'HTTPS & HTTP 200', 'fail', `Homepage returned HTTP ${httpStatus || 'network error'} at ${finalUrl}`, true, 12);
  }

  const metaRobots = getMetaContent(html, 'name', 'robots').toLowerCase();
  const xRobots = String(headers['x-robots-tag'] || '').toLowerCase();
  if (/\bnoindex\b/.test(metaRobots) || /\bnoindex\b/.test(xRobots)) {
    add('indexable', 'Indexable (no noindex)', 'fail', `Blocked by noindex directive (meta="${metaRobots || 'none'}", X-Robots-Tag="${xRobots || 'none'}")`, true, 12);
  } else {
    add('indexable', 'Indexable (no noindex)', 'pass', 'No noindex directive in meta robots or X-Robots-Tag', true, 12);
  }

  const title = extractTagAttr(html, /<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (!title) {
    add('title', 'Title tag', 'fail', 'Missing <title> tag in static HTML', true, 8);
  } else if (title.length < 15 || title.length > 75) {
    add('title', 'Title tag', 'warn', `Title length is ${title.length} chars (recommended 15-70): "${title}"`, false, 8);
  } else {
    add('title', 'Title tag', 'pass', `${title.length} chars: "${title}"`, false, 8);
  }

  const description = getMetaContent(html, 'name', 'description');
  if (!description) {
    add('meta_description', 'Meta description', 'fail', 'Missing <meta name="description"> tag', false, 8);
  } else if (description.length < 50 || description.length > 170) {
    add('meta_description', 'Meta description', 'warn', `Description length is ${description.length} chars (recommended 50-160)`, false, 8);
  } else {
    add('meta_description', 'Meta description', 'pass', `${description.length} chars present`, false, 8);
  }

  const ogTitle = getMetaContent(html, 'property', 'og:title');
  const ogDesc = getMetaContent(html, 'property', 'og:description');
  const ogImage = getMetaContent(html, 'property', 'og:image');
  const missingOg = [!ogTitle && 'og:title', !ogDesc && 'og:description', !ogImage && 'og:image'].filter(Boolean);
  if (missingOg.length === 0) {
    add('og_tags', 'Open Graph tags', 'pass', 'og:title, og:description, and og:image all present', false, 8);
  } else if (missingOg.length < 3) {
    add('og_tags', 'Open Graph tags', 'warn', `Missing ${missingOg.join(', ')}`, false, 8);
  } else {
    add('og_tags', 'Open Graph tags', 'fail', 'Missing og:title, og:description, and og:image', false, 8);
  }

  if (ogImage) {
    if (ogImageOk === true) {
      add('og_image_live', 'Open Graph image loads', 'pass', `og:image is reachable (${ogImage})`, false, 6);
    } else if (ogImageOk === false) {
      add('og_image_live', 'Open Graph image loads', 'fail', `og:image failed to load (${ogImage})`, false, 6);
    } else {
      add('og_image_live', 'Open Graph image loads', 'warn', `og:image declared (${ogImage})`, false, 6);
    }
  } else {
    add('og_image_live', 'Open Graph image loads', 'fail', 'No og:image URL to verify for social/directory cards', false, 6);
  }

  const twitterCard = getMetaContent(html, 'name', 'twitter:card');
  if (twitterCard) {
    add('twitter_card', 'X / Twitter card', 'pass', `twitter:card="${twitterCard}"`, false, 4);
  } else {
    add('twitter_card', 'X / Twitter card', 'warn', 'Missing <meta name="twitter:card"> (recommended summary_large_image)', false, 4);
  }

  const canonical = getLinkHref(html, 'canonical');
  if (canonical) {
    add('canonical', 'Canonical URL', 'pass', `Canonical set to ${canonical}`, false, 6);
  } else {
    add('canonical', 'Canonical URL', 'warn', 'Missing <link rel="canonical">', false, 6);
  }

  const viewport = getMetaContent(html, 'name', 'viewport');
  if (viewport) {
    add('viewport', 'Mobile viewport', 'pass', `viewport="${viewport}"`, false, 4);
  } else {
    add('viewport', 'Mobile viewport', 'warn', 'Missing <meta name="viewport">', false, 4);
  }

  const h1 = extractTagAttr(html, /<h1\b[^>]*>([\s\S]*?)<\/h1>/i).replace(/<[^>]+>/g, '').trim();
  if (h1) {
    add('h1', 'Primary H1 heading', 'pass', `H1 found: "${h1.slice(0, 80)}"`, false, 5);
  } else {
    add('h1', 'Primary H1 heading', 'warn', 'No static <h1> found in HTML', false, 5);
  }

  const hasJsonLd = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>/i.test(html);
  if (hasJsonLd) {
    add('json_ld', 'Structured data (JSON-LD)', 'pass', 'JSON-LD schema block detected', false, 5);
  } else {
    add('json_ld', 'Structured data (JSON-LD)', 'warn', 'No application/ld+json structured data found', false, 5);
  }

  const favicon = getLinkHref(html, 'icon');
  if (favicon) {
    add('favicon', 'Favicon', 'pass', `Icon declared (${favicon})`, false, 4);
  } else {
    add('favicon', 'Favicon', 'warn', 'No <link rel="icon"> declared in HTML', false, 4);
  }

  if (robotsRes && robotsRes.ok) {
    if (checkRobotsBlocksAll(robotsRes.text)) {
      add('robots_txt', 'robots.txt', 'fail', 'robots.txt contains "Disallow: /" for User-agent: *', true, 6);
    } else {
      add('robots_txt', 'robots.txt', 'pass', 'robots.txt reachable and allows crawling', false, 6);
    }
  } else {
    add('robots_txt', 'robots.txt', 'warn', `robots.txt returned HTTP ${robotsRes ? robotsRes.status : 'error'}`, false, 6);
  }

  if (sitemapRes && sitemapRes.ok) {
    add('sitemap_xml', 'sitemap.xml', 'pass', 'sitemap.xml reachable (HTTP 200)', false, 5);
  } else {
    add('sitemap_xml', 'sitemap.xml', 'warn', `sitemap.xml returned HTTP ${sitemapRes ? sitemapRes.status : 'error'}`, false, 5);
  }

  const visibleChars = extractVisibleTextLength(html);
  if (visibleChars >= 120) {
    add('static_content', 'Static HTML content', 'pass', `${visibleChars} chars of visible static text`, false, 7);
  } else {
    add('static_content', 'Static HTML content', 'fail', `Only ${visibleChars} chars of visible static HTML (directory crawlers may see a blank JS shell)`, false, 7);
  }

  const totalWeight = checks.reduce((sum, c) => sum + c.weight, 0);
  const earnedWeight = checks.reduce((sum, c) => {
    if (c.status === 'pass') return sum + c.weight;
    if (c.status === 'warn') return sum + c.weight * 0.5;
    return sum;
  }, 0);
  const score = Math.round((earnedWeight / totalWeight) * 100);
  const hasCriticalFail = checks.some((c) => c.critical && c.status === 'fail');
  const verdict = hasCriticalFail || score < 60 ? 'not_ready' : score >= 80 ? 'ready' : 'almost_ready';
  const saascityBadge = /saascity\.io/i.test(html);

  return {
    url,
    finalUrl,
    httpStatus,
    responseMs,
    score,
    verdict,
    saascityBadge,
    modeUsed: 'local',
    checks: checks.map(({ weight, ...rest }) => rest),
  };
}

async function runLocalAudit(targetUrl, { timeoutMs = 15000 } = {}) {
  const started = Date.now();
  const res = await fetchWithTimeout(targetUrl, { redirect: 'follow' }, timeoutMs);
  const responseMs = Date.now() - started;
  const finalUrl = res.url || targetUrl;
  const html = (await res.text()).slice(0, 1_500_000);
  const headers = {};
  for (const [k, v] of res.headers.entries()) {
    headers[k.toLowerCase()] = v;
  }

  const origin = new URL(finalUrl).origin;
  const ogImageRaw = getMetaContent(html, 'property', 'og:image');
  let ogImageUrl = '';
  if (ogImageRaw) {
    try {
      ogImageUrl = new URL(ogImageRaw, finalUrl).toString();
    } catch {
      ogImageUrl = '';
    }
  }

  const [ogImageOk, robotsRes, sitemapRes] = await Promise.all([
    ogImageUrl
      ? fetchWithTimeout(ogImageUrl, { method: 'HEAD', redirect: 'follow' }, Math.min(timeoutMs, 8000))
          .then((r) => (r.ok ? true : fetchWithTimeout(ogImageUrl, { method: 'GET', redirect: 'follow' }, Math.min(timeoutMs, 8000)).then((g) => g.ok)))
          .catch(() => false)
      : Promise.resolve(null),
    fetchWithTimeout(`${origin}/robots.txt`, { redirect: 'follow' }, Math.min(timeoutMs, 8000))
      .then(async (r) => ({ ok: r.ok, status: r.status, text: r.ok ? (await r.text()).slice(0, 50_000) : '' }))
      .catch(() => ({ ok: false, status: 0, text: '' })),
    fetchWithTimeout(`${origin}/sitemap.xml`, { redirect: 'follow' }, Math.min(timeoutMs, 8000))
      .then((r) => ({ ok: r.ok, status: r.status }))
      .catch(() => ({ ok: false, status: 0 })),
  ]);

  return auditHtmlDocument({
    url: targetUrl,
    finalUrl,
    httpStatus: res.status,
    responseMs,
    headers,
    html,
    ogImageOk,
    robotsRes,
    sitemapRes,
  });
}

async function runAudit({ url, mode = 'auto', mcpEndpoint = DEFAULT_MCP_ENDPOINT, timeoutMs = 15000 }) {
  const targetUrl = normalizeUrl(url);
  const normalizedMode = String(mode || 'auto').trim().toLowerCase();

  if (!['auto', 'mcp', 'local'].includes(normalizedMode)) {
    throw new Error(`Invalid mode "${mode}". Expected auto, mcp, or local.`);
  }

  if (normalizedMode === 'local') {
    return runLocalAudit(targetUrl, { timeoutMs });
  }

  if (normalizedMode === 'mcp') {
    return callMcpReadiness(targetUrl, { mcpEndpoint, timeoutMs });
  }

  try {
    return await callMcpReadiness(targetUrl, { mcpEndpoint, timeoutMs });
  } catch (mcpErr) {
    const localReport = await runLocalAudit(targetUrl, { timeoutMs });
    return {
      ...localReport,
      fallbackReason: mcpErr instanceof Error ? mcpErr.message : String(mcpErr),
    };
  }
}

function evaluatePass(report, minScore = 70) {
  const hasCriticalFail = (report.checks || []).some((c) => c.critical && c.status === 'fail');
  return report.score >= minScore && !hasCriticalFail;
}

function renderMarkdownSummary(report, { minScore = 70, passed = true } = {}) {
  const verdictLabels = {
    ready: 'Ready to launch',
    almost_ready: 'Almost ready',
    not_ready: 'Not ready',
  };
  const statusBadge = {
    pass: 'PASS',
    warn: 'WARN',
    fail: 'FAIL',
  };
  const order = { fail: 0, warn: 1, pass: 2 };
  const sorted = [...(report.checks || [])].sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3));
  const passCount = sorted.filter((c) => c.status === 'pass').length;

  const lines = [
    `## SaaSCity Launch Readiness Check`,
    '',
    `- **URL:** ${report.finalUrl || report.url}`,
    `- **Score:** **${report.score}/100** (minimum required: ${minScore})`,
    `- **Verdict:** ${verdictLabels[report.verdict] || report.verdict} (${passed ? 'PASSED' : 'FAILED'})`,
    `- **Checks passed:** ${passCount}/${sorted.length}`,
    `- **Mode:** \`${report.modeUsed || 'mcp'}\``,
    '',
    '| Status | Check | Detail |',
    '| :--- | :--- | :--- |',
    ...sorted.map((c) => {
      const safeDetail = String(c.detail || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
      return `| **${statusBadge[c.status] || c.status}** | ${c.label} | ${safeDetail} |`;
    }),
    '',
    'Powered by [SaaSCity](https://saascity.io) · [Keyless MCP Server](https://saascity.io/mcp) · [SaaS Launch Directories](https://saascity.io/best-saas-directories)',
  ];

  return lines.join('\n');
}

module.exports = {
  DEFAULT_MCP_ENDPOINT,
  normalizeUrl,
  callMcpReadiness,
  auditHtmlDocument,
  runLocalAudit,
  runAudit,
  evaluatePass,
  renderMarkdownSummary,
};
