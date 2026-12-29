# Changelog

Any change to weights, thresholds or checks that can move a score is listed under **Scoring**.

## Unreleased

- Built-in crawler list: added AhrefsBot (informational, purpose `other`). A site that blocks it in robots.txt is now reported under *Other AI crawlers (not scored)* instead of "None blocked", and it appears in log statistics. It is an SEO index crawler, not an AI answer engine, so blocking it raises no search warning.

**Scoring**

- No change.

## 0.4.1 (2026-12-29)

- Web: a competitor's audit now has 5 minutes. A competitor that asks for a long Crawl-delay used to hold back your own result for ten minutes or more. Fewer of its sitemaps and pages are read so that it fits (sitemaps that could not be read are not judged); if it cannot fit, it is skipped with the reason in the report notes.

**Scoring**

- No change for your own site. A competitor with a Crawl-delay may be scored on fewer pages.

## 0.4.0 (2026-12-29)

- **New, experimental:** citation sampling through the official Perplexity Agent API, with your own key. Ask your own questions on demand, daily or weekly, and see how many answers mention or cite your site, always with the sample size and a 95% interval. Raw answers and their sources are kept. Tested against a simulated API; not yet verified with a real key.
- Sampling has a monthly budget ($5 by default) that is booked before each call. It stops and alerts when the budget is reached.
- The database is upgraded on the first start. Back it up first if you may want to go back to 0.3.x.

**Scoring**

- No change.

## 0.3.2 (2026-12-29)

- Log statistics now count `Baiduspider-render` as Baiduspider. Before, most Baidu visits could be missing.
- Unverified requests under a crawler's name for sensitive files (`/.env`, `/.git/HEAD`, `/.aws/credentials` and similar) are reported as suspected scanning and left out of the crawler statistics. Before, they could show up as dead links. This also applies to data already imported.
- The diagnosis warns when such a file was answered with a 2xx status.
- Cloudflare sync is now verified against real zones on the Free plan.

**Scoring**

- No change.

## 0.3.1 (2026-12-29)

- Search crawlers outside the scored list, such as ExaSearchBot, are now reported when robots.txt blocks them. Before, the audit could say "None blocked" even after `crawlers update`. The check is now called *Other AI crawlers (not scored)* and shows a warning in this case.
- That check no longer says "None blocked" when robots.txt could not be read.
- Built-in crawler list: added ExaSearchBot, LinkupBot, Applebot and Baiduspider (informational). They also appear in log statistics from now on.
- The advice for groups that only have Crawl-delay is corrected: copy the rules of the `*` group. Adding just `Allow: /` would open paths that `*` disallows.

**Scoring**

- No change.

## 0.3.0 (2026-12-29)

- **Removed:** PDF export, in the web app and the CLI (`--format pdf`). The HTML report is one self-contained file; to get a PDF, print it from your browser. The Docker image no longer includes Chromium and is much smaller.
- Reports and alerts in the web app are now in English by default. A language already saved in Settings is kept; if none was saved, reports switch from Chinese to English.
- Compose: MariaDB gets more time on its first start.

**Scoring**

- A short page that loads a script but has a real sentence in its raw HTML no longer counts as client-rendered. Its server-rendering points are restored and the red flag is gone.
- Other short pages that are unclear get a *suspected* red flag instead of a confirmed one, so `--fail-on-flag` ignores them. Points do not change.
- Pages of under 100 words whose visible text asks for JavaScript now count as client-rendered.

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
