# SaaSCity Launch Readiness Check Action

A zero-dependency GitHub Action that audits any SaaS or product homepage before launch and posts a structured Markdown scorecard to your GitHub Actions Job Summary.

By default (`mode: auto`), the action calls [SaaSCity](https://saascity.io)'s keyless remote Streamable HTTP MCP server (`https://saascity.io/api/mcp`, tool `check_launch_readiness` — docs at [saascity.io/mcp](https://saascity.io/mcp)) and falls back to its built-in Node 20 static HTML auditor when running offline or against preview environments.

## What It Checks

Directory scrapers, social link-preview bots, and search crawlers inspect static HTML without executing client-side JavaScript. This action verifies:

- **HTTPS & HTTP 200 status** and response latency
- **Indexability** (`<meta name="robots">` and `X-Robots-Tag` for accidental `noindex`)
- **Title tag & Meta description** presence and length bounds
- **Open Graph metadata** (`og:title`, `og:description`, `og:image`) and live `og:image` reachability
- **X / Twitter Card** (`twitter:card`)
- **Canonical URL**, **Mobile viewport**, **Primary `<h1>`**, **Favicon**, and **JSON-LD structured data**
- **`robots.txt`** (catches accidental `Disallow: /` staging rules) and **`sitemap.xml`**
- **Static visible HTML content** (catches blank client-rendered JS shells)

## Quick Start

Add the step to any deploy or release workflow:

```yaml
name: Launch Readiness Check

on:
  workflow_dispatch:
  push:
    branches: [main]

jobs:
  launch-check:
    runs-on: ubuntu-latest
    steps:
      - name: Run SaaSCity Launch Readiness Check
        id: launch_check
        uses: best-directories/saascity-launch-check-action@v1
        with:
          url: https://yourproduct.com
          min-score: '80'
          fail-on-error: 'true'

      - name: Print readiness score
        run: echo "Score ${{ steps.launch_check.outputs.score }}/100 (${{ steps.launch_check.outputs.verdict }})"
```

## Inputs

| Input | Required | Default | Description |
| :--- | :---: | :--- | :--- |
| `url` | Yes | — | Homepage URL or domain to audit (e.g. `https://example.com`). |
| `min-score` | No | `'70'` | Minimum readiness score (`0`–`100`) required for `passed=true`. |
| `fail-on-error` | No | `'false'` | Exit with code `1` if `score < min-score` or any critical check fails. |
| `mode` | No | `'auto'` | `auto` (SaaSCity keyless MCP with local HTML fallback), `mcp` (MCP only), or `local` (local Node 20 HTML audit only). |
| `mcp-endpoint` | No | `'https://saascity.io/api/mcp'` | Streamable HTTP MCP endpoint URL. |
| `timeout-ms` | No | `'15000'` | HTTP request timeout in milliseconds. |

## Outputs

| Output | Description |
| :--- | :--- |
| `score` | Readiness score from `0` to `100`. |
| `verdict` | One of `ready`, `almost_ready`, or `not_ready`. |
| `passed` | `'true'` when `score >= min-score` and zero critical checks failed. |
| `checks-passed` | Count of passing checks. |
| `checks-total` | Total checks evaluated. |
| `mode-used` | Backend used (`mcp` or `local`). |
| `report-json` | Full JSON readiness report for downstream workflow steps. |

## Related SaaSCity Launch Tools

- [SaaSCity](https://saascity.io) — Interactive SaaS launch directory and founder benchmarks.
- [SaaSCity Keyless MCP Server](https://saascity.io/mcp) — Connect Claude Code, Cursor, Codex, and Windsurf directly to `https://saascity.io/api/mcp`.
- [Best SaaS Directories (2026 Dataset)](https://saascity.io/best-saas-directories) — 1,667+ launch directories scored with Ahrefs Domain Rating and link type.
- [Free Launch & SEO Tools](https://saascity.io/free-tools) — Browser-based Domain Rating checker, `robots.txt` validator, and `llms.txt` generator.

## License

MIT — see [LICENSE](./LICENSE).
