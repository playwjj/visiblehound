# VisibleHound

[中文](README.zh-CN.md)

**Is your website visible to AI?** VisibleHound is an open-source AI visibility checker for SEO/GEO that runs on your own machine. It keeps three kinds of data apart and labels each one:

| Layer | Nature | Question | Status |
|---|---|---|---|
| 1. AI-readability audit | Deterministic, no API cost | Can AI crawlers get in and read your site? | **Available (CLI)** |
| 2. Log signals | Deterministic | Which AI crawlers came, and what traffic did AI send? | Planned, v1.x |
| 3. Citation sampling | Estimate, your own API key | How often do AI answers mention or cite you? | Planned, v2.x |

> The readability score measures **readiness, not citation rate**. Real citation rates are a black box for the whole industry: nobody outside the AI vendors can see what users asked.

## Quick start

Needs Node.js 22 or newer. The npm package is not published yet, so build from source:

```bash
pnpm install && pnpm build
node packages/cli/dist/cli.js audit example.com
```

Once published, the same command is `npx visiblehound audit example.com`.

```bash
visiblehound audit example.com --format html,pdf,json,md       # write reports
visiblehound audit example.com --compare rival-a.com,rival-b.com
visiblehound audit example.com --min-score 70 --fail-on-flag   # CI gate
visiblehound audit http://localhost:3000 --allow-private       # your dev server
visiblehound fix robots example.com --training block           # robots.txt rules to review and paste
visiblehound fix llms example.com                              # llms.txt draft
visiblehound crawlers update                                   # refresh the community crawler list
visiblehound ci-template                                       # GitHub Actions workflow
```

Exit codes: `0` success, `1` CI gate failed, `2` error. PDF uses the Chrome, Chromium or Edge already on your machine. `--lang zh|en` sets the language.

## What it checks

- **A. Crawlability (50 points, strong evidence):** robots.txt rules per AI search crawler, live fetches with crawler user agents, text in raw HTML, sitemap, indexability, delivery.
- **B. Citable content (40 points, medium evidence):** question-like headings, self-contained openings, specific facts, visible dates, SEO foundations.
- **C. Hygiene (10 points):** structured data, Open Graph, basics. Missing structured data and llms.txt cost nothing, because no controlled evidence shows that they raise citations.

Four problems are red-flagged whatever the score: blocked search crawlers, WAF refusals, client-only rendering, and site-wide noindex. If the pages cannot be read, there is **no total score** rather than a guess.

Weights can be changed with `--weights`. See the [calibration results](docs/calibration.md) and their limits.

### Two tiers for group B

The default tier uses measurable proxies such as paragraph length and number density. `--deep` asks Claude to judge headings, self-containment and facts on up to 5 pages instead. Scores from the two tiers are not comparable, and reports always name the tier.

`--deep` is the only feature that sends page text to a third party (the Anthropic API), and it is billed to your account. The default model, `claude-opus-5-6`, requires 30-day data retention; choose another with `--model`.

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

### Reading the WAF result

VisibleHound can imitate a crawler's user agent but not its IP address. A WAF that verifies IPs may refuse the imitation and still admit the real crawler, so these findings are marked **suspected**. Confirm them in your WAF or access logs.

## What it will not do

1. Promise citation rates, or present the audit score as visibility.
2. Scrape the ChatGPT or Perplexity web apps. Sampling will use official APIs only.
3. Sell folklore. Every check shows its evidence grade.
4. Generate bulk content, seed brand mentions or invent statistics.
5. Send telemetry. There is no hosted backend.

## Crawling manners

It obeys robots.txt (including Crawl-delay) under the `VisibleHound` agent, starts at most two requests per second per host, and samples up to 50 pages by default. `--ignore-robots` is for sites you own and never applies to competitors. Requests to private or reserved addresses are refused at connection time.

## Development

```bash
pnpm typecheck && pnpm build && pnpm test
pnpm calibrate   # live sites
```

`packages/core` is the engine and `packages/cli` the command line. The planned web app will reuse the engine. Design and research: [docs/plan.md](docs/plan.md) (Chinese).

## License

MIT
