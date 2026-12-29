# Changelog

Any change to weights, thresholds or checks that can move a score is listed under **Scoring**.

## 0.3.0 (unreleased)

- **Removed:** PDF export, in the web app and the CLI (`--format pdf`). The HTML report is one self-contained file; to get a PDF, print it from your browser. The Docker image no longer includes Chromium and is much smaller.
- Reports and alerts in the web app are now in English by default. A language already saved in Settings is kept; if none was saved, reports switch from Chinese to English.
- Compose: MariaDB gets more time on its first start.

**Scoring**

- No change.

## 0.2.0 (2026-12-29)

- Web app in one Docker image: several sites, scheduled audits, alerts by webhook and email, score history, share links, white-label reports.
- Log signals: AI crawler visits and AI referrals from uploaded logs, a mounted log directory or Cloudflare analytics (not yet verified against a real account). Crawler addresses are checked against published ranges. No raw lines or addresses are stored.
- Diagnosis that compares robots.txt and audit findings with real visits.
- More crawlers in the informational list, including Chinese vendors.
- `--deep` is now labelled experimental: it has not been verified against the real API.

**Scoring**

- No change.

## 0.1.0

- First version of the AI-readability audit: engine and CLI.
- Reports in HTML, PDF, JSON and Markdown, in Chinese and English, with competitor comparison.
- Fix generators for robots.txt and llms.txt, CI gate, GitHub Actions template.
- Crawler list with community updates (ai.robots.txt) and a local override.
- Optional LLM tier for group B (`--deep`).

**Scoring**

- Initial weights: A 50, B 40, C 10. Missing structured data and llms.txt cost no points.
- No total score when page content could not be read.
