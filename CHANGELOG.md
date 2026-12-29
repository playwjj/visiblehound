# Changelog

Any change to weights, thresholds or checks that can move a score is listed under **Scoring**.

## 0.1.0 (unreleased)

- First version of the AI-readability audit: engine and CLI.
- Reports in HTML, PDF, JSON and Markdown, in Chinese and English, with competitor comparison.
- Fix generators for robots.txt and llms.txt, CI gate, GitHub Actions template.
- Crawler list with community updates (ai.robots.txt) and a local override.
- Optional LLM tier for group B (`--deep`).

**Scoring**

- Initial weights: A 50, B 40, C 10. Missing structured data and llms.txt cost no points.
- No total score when page content could not be read.
