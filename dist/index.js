'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { DEFAULT_MCP_ENDPOINT, runAudit, evaluatePass, renderMarkdownSummary } = require('../lib/audit');

function getInput(name, fallback = '') {
  const key = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
  const value = process.env[key];
  return value === undefined || value === '' ? fallback : value.trim();
}

function setOutput(name, value) {
  const outputPath = process.env.GITHUB_OUTPUT;
  const serialized = String(value ?? '');
  if (!outputPath) return;
  const delimiter = `saascity_${crypto.randomBytes(8).toString('hex')}`;
  fs.appendFileSync(outputPath, `${name}<<${delimiter}\n${serialized}\n${delimiter}\n`, 'utf8');
}

function appendStepSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  fs.appendFileSync(summaryPath, `${markdown}\n`, 'utf8');
}

function escapeAnnotation(msg) {
  return String(msg || '')
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A');
}

async function main() {
  const url = getInput('url');
  const minScoreRaw = getInput('min-score', '70');
  const minScore = Number.parseInt(minScoreRaw, 10);
  if (!Number.isFinite(minScore) || minScore < 0 || minScore > 100) {
    throw new Error(`Input "min-score" must be an integer between 0 and 100 (got "${minScoreRaw}").`);
  }

  const failOnError = getInput('fail-on-error', 'false').toLowerCase() === 'true';
  const mode = getInput('mode', 'auto');
  const mcpEndpoint = getInput('mcp-endpoint', DEFAULT_MCP_ENDPOINT);
  const timeoutMs = Number.parseInt(getInput('timeout-ms', '15000'), 10) || 15000;

  const report = await runAudit({ url, mode, mcpEndpoint, timeoutMs });
  const passed = evaluatePass(report, minScore);
  const checksPassed = (report.checks || []).filter((c) => c.status === 'pass').length;
  const checksTotal = (report.checks || []).length;

  setOutput('score', report.score);
  setOutput('verdict', report.verdict);
  setOutput('passed', String(passed));
  setOutput('checks-passed', checksPassed);
  setOutput('checks-total', checksTotal);
  setOutput('mode-used', report.modeUsed || mode);
  setOutput('report-json', JSON.stringify(report));

  const markdown = renderMarkdownSummary(report, { minScore, passed });
  appendStepSummary(markdown);

  console.log(`SaaSCity Launch Readiness: ${report.score}/100 (${report.verdict}) via ${report.modeUsed}`);
  for (const check of report.checks || []) {
    console.log(`  [${String(check.status).toUpperCase()}] ${check.label}: ${check.detail}`);
    if (check.status === 'fail') {
      const level = failOnError ? 'error' : 'warning';
      console.log(`::${level} title=Launch Readiness: ${escapeAnnotation(check.label)}::${escapeAnnotation(check.detail)}`);
    }
  }

  if (failOnError && !passed) {
    console.error(`::error::Launch readiness audit failed: score ${report.score}/100 (minimum ${minScore}) or critical check failed.`);
    process.exitCode = 1;
  }
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`::error::${escapeAnnotation(message)}`);
  process.exitCode = 1;
});
