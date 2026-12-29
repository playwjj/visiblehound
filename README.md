<p align="center">
  <img src="docs/assets/logo.png" alt="VisibleHound logo" width="120">
</p>

# VisibleHound

[中文](README.zh-CN.md)

**Is your website visible to AI?** VisibleHound is an open-source AI visibility checker for SEO/GEO that runs on your own machine. It keeps three kinds of data apart and labels each one:

| Layer | Nature | Question | Status |
|---|---|---|---|
| 1. AI-readability audit | Deterministic, no API cost | Can AI crawlers get in and read your site? | **Available (CLI, web)** |
| 2. Log signals | Deterministic | Which AI crawlers came, and what traffic did AI send? | **Available (web)** |
| 3. Citation sampling | Estimate, your own API key | How often do AI answers mention or cite you? | **Experimental (web), Perplexity only** |

> The readability score measures **readiness, not citation rate**. Real citation rates are a black box for the whole industry: nobody outside the AI vendors can see what users asked.

<p align="center">
  <img src="docs/assets/screenshot-dashboard-en.png" alt="VisibleHound web dashboard: sites with readability scores and red flags" width="800">
</p>

<p align="center">
  <img src="docs/assets/screenshot-report-en.png" alt="VisibleHound audit report: total score, A/B/C groups and per-check findings" width="800">
</p>

The web app: every site's readability score at a glance, and an audit report with per-check evidence and fixes.

## Web app (Docker)

Several sites, scheduled audits with change alerts, score history, log analysis, share links and white-label reports. Needs Docker Compose. The image is [`passport888/visiblehound`](https://hub.docker.com/r/passport888/visiblehound) (amd64 and arm64):

```bash
cp .env.example .env    # change DB_PASSWORD before the first start
docker compose up -d    # add --build to build from source instead
docker compose logs visiblehound   # shows the setup code
```

Open `http://localhost:8080`, enter the setup code and choose a password. MariaDB runs in the same compose file and publishes no port.

- **Exposing it:** put it behind an HTTPS reverse proxy and set `APP_URL` to the https address.
- **Lost password:** `docker compose exec visiblehound node dist/main.js reset-password`.
- **Backups:** save both volumes. `/data/secret.key` decrypts stored tokens and webhooks; without it you must enter them again.
- Private addresses are refused as audit targets unless `ALLOW_PRIVATE_TARGETS=1`.

### Log signals

| Source | How | Notes |
|---|---|---|
| Upload | Site → Logs → Upload | nginx/Apache combined, vhost_combined, JSON lines, Cloudflare Logpush, optionally `.gz` |
| Mounted directory | Point `LOG_PATH` at your logs, enter `access.log*` in the site | Read every 15 minutes, follows rotation; files must be readable by uid 1000 |
| Cloudflare | Zone ID and an Analytics Read token | Synced every 6 hours. Verified against real zones on the Free plan |

- **Raw lines and IP addresses are never stored**, only daily counts. Addresses are compared with the vendors' published ranges during import and then dropped.
- **Access logs and Cloudflare are shown separately and never added**, because they overlap. Cloudflare figures are sampled estimates: zero does not mean no visits. Its Free plan has no referrer data.
- An origin log misses requests that a CDN answered or a WAF refused. Vendors without machine-readable ranges, such as Amazon and Meta, cannot be verified.
- Visits from AI platforms are recognised by referrer. This is a minimum, since many AI apps send none.
- The diagnosis compares robots.txt with real visits: allowed but absent, real crawlers refused, suspected WAF flag that can be ignored.

### Citation sampling

> **Experimental.** Built from the official Perplexity documentation and tested against a simulated API; not yet verified with a real key.

Enter your own Perplexity API key in Settings, then add questions under Site → AI answers. VisibleHound asks each question several times and counts how many answers mention or cite you.

- **An estimate, always shown with its sample size and a 95% interval.** API answers are not what people see in the Perplexity site or app.
- Questions that name your brand are left out of the summary. "Cited" means the answer refers to your page; pages that were only found by the search are counted separately.
- Every raw answer is stored and can be read.
- **Budget:** $5 a month by default, for all sites together. An amount is booked before each call and corrected to the cost the API returns; sampling stops and alerts at the limit. These are the API's estimates, so set a limit in your Perplexity account too.
- Sampling sends your questions to Perplexity and nothing else about you. The key is stored encrypted.

Alert webhooks receive JSON: `{"text", "site", "target", "changes", "url"}`.

## Command line

Needs Node.js 22 or newer. Run it straight from the GitHub release:

```bash
npx --yes https://github.com/playwjj/visiblehound/releases/download/v0.4.1/visiblehound-0.4.1.tgz audit example.com
```

Or install the `visiblehound` command with `npm install -g` and the same address. VisibleHound is not published on npm, so do not run `npx visiblehound` without the address. To build from source, run `pnpm install && pnpm build`, then `node packages/cli/dist/cli.js`.

```bash
visiblehound audit example.com --format html,json,md       # write reports
visiblehound audit example.com --compare rival-a.com,rival-b.com
visiblehound audit example.com --min-score 70 --fail-on-flag   # CI gate
visiblehound audit http://localhost:3000 --allow-private       # your dev server
visiblehound fix robots example.com --training block           # robots.txt rules to review and paste
visiblehound fix llms example.com                              # llms.txt draft
visiblehound crawlers update                                   # refresh the community crawler list
visiblehound ci-template                                       # GitHub Actions workflow
```

Exit codes: `0` success, `1` CI gate failed, `2` error. The HTML report is one self-contained file; to get a PDF, print it from your browser. `--lang zh|en` sets the language.

## What it checks

- **A. Crawlability (50 points, strong evidence):** robots.txt rules per AI search crawler, live fetches with crawler user agents, text in raw HTML, sitemap, indexability, delivery.
- **B. Citable content (40 points, medium evidence):** question-like headings, self-contained openings, specific facts, visible dates, SEO foundations.
- **C. Hygiene (10 points):** structured data, Open Graph, basics. Missing structured data and llms.txt cost nothing, because no controlled evidence shows that they raise citations.

Four problems are red-flagged whatever the score: blocked search crawlers, WAF refusals, client-only rendering, and site-wide noindex. If the pages cannot be read, there is **no total score** rather than a guess.

Weights can be changed with `--weights`. See the [calibration results](docs/calibration.md) and their limits.

### Two tiers for group B

> `--deep` is **experimental**. It has not been verified against the real API and is only in the CLI.

The default tier uses measurable proxies such as paragraph length and number density. `--deep` asks Claude to judge headings, self-containment and facts on up to 5 pages instead. Scores from the two tiers are not comparable, and reports always name the tier.

`--deep` is the only feature that sends page text to a third party (the Anthropic API), and it is billed to your account. The default model, `claude-opus-5-6`, requires 30-day data retention; choose another with `--model`.

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

### Reading the WAF result

VisibleHound can imitate a crawler's user agent but not its IP address. A WAF that verifies IPs may refuse the imitation and still admit the real crawler, so these findings are marked **suspected**. Confirm them in your WAF or access logs.

## What it will not do

1. Promise citation rates, or present the audit score as visibility.
2. Scrape the ChatGPT or Perplexity web apps. Sampling uses official APIs only.
3. Sell folklore. Every check shows its evidence grade.
4. Generate bulk content, seed brand mentions or invent statistics.
5. Send telemetry. There is no hosted backend.

## Crawling manners

It obeys robots.txt (including Crawl-delay) under the `VisibleHound` agent, starts at most two requests per second per host, and samples up to 50 pages by default. `--ignore-robots` is for sites you own and never applies to competitors. Requests to private or reserved addresses are refused at connection time.

## Development

```bash
docker run -d --name visiblehound-devdb -p 127.0.0.1:13308:3306 -e MARIADB_ROOT_PASSWORD=test -e MARIADB_DATABASE=visiblehound mariadb:11.4   # test database
pnpm typecheck && pnpm build && pnpm test
pnpm calibrate   # live sites
```

`packages/core` is the engine, `packages/cli` the command line, and `apps/api` and `apps/web` the web app. Design and research: [docs/plan.md](docs/plan.md) (Chinese).

## License

MIT
