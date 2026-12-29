# VisibleHound

**Is your website visible to AI?** VisibleHound is an open-source, self-hosted AI visibility checker for SEO/GEO. Give it a domain; it answers three questions, honestly separated:

1. **AI-readability audit** (deterministic, zero API cost) — can AI crawlers get in and read your site? robots.txt rules for GPTBot/ClaudeBot/PerplexityBot and friends, llms.txt, sitemap, structured data, server-side rendering, citation-ready content structure. Scored, with fix suggestions and evidence grades per check.
2. **Log signals** (deterministic) — which AI crawlers actually fetched what, and how much referral traffic chatgpt.com / perplexity.ai sent you.
3. **Citation sampling** (BYOK, labelled as estimate) — bring your own API key (Perplexity first) and sample how often AI answers mention and cite your domain. Sample size and engine always shown; never dressed up as a real citation rate.

> Real citation rates are a black box for the whole industry — nobody can see what users actually asked. Commercial GEO tools sell prompt-sampling estimates. VisibleHound keeps the three layers separate and labelled, runs on your own machine, and your keys and data never leave it.

## Status

Planning stage. See [docs/plan.md](docs/plan.md) （中文策划书） for positioning, architecture, roadmap and research.

Planned shape: core engine with two shells — CLI first (`npx visiblehound audit example.com`, reports as HTML/PDF/JSON/Markdown), then a single-container Docker web app for log ingestion, history and scheduled sampling.

## License

MIT
