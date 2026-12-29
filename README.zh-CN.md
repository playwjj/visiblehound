# VisibleHound

[English](README.md)

**AI 看得见你的网站吗？** VisibleHound 是在你自己机器上运行的开源 AI 可见度检测工具。它把三类数据分开呈现并分别标注：

| 层 | 性质 | 回答的问题 | 状态 |
|---|---|---|---|
| 1. AI 可读性审计 | 确定性，零 API 成本 | AI 爬虫进得来、读得懂吗？ | **可用（CLI）** |
| 2. 日志信号 | 确定性 | 哪些 AI 爬虫来过，带来多少流量？ | 计划 v1.x |
| 3. 引用采样 | 估算，自带 API key | AI 回答提及、引用你的频率？ | 计划 v2.x |

> 可读性分 = **准备程度，不是引用率**。真实引用率对全行业都是黑盒：除 AI 厂商外，没人看得到用户问了什么。

## 快速开始

需要 Node.js 22 以上。npm 包尚未发布，目前从源码构建：

```bash
pnpm install && pnpm build
node packages/cli/dist/cli.js audit example.com
```

发布后等价于 `npx visiblehound audit example.com`。

```bash
visiblehound audit example.com --format html,pdf,json,md       # 输出报告
visiblehound audit example.com --compare rival-a.com,rival-b.com   # 竞品并排对比
visiblehound audit example.com --min-score 70 --fail-on-flag   # CI 门禁
visiblehound audit http://localhost:3000 --allow-private       # 审计本地开发站
visiblehound fix robots example.com --training block           # 生成 robots.txt 片段，核对后粘贴
visiblehound fix llms example.com                              # 生成 llms.txt 草稿
visiblehound crawlers update                                   # 更新社区爬虫名单
visiblehound ci-template                                       # GitHub Actions 模板
```

退出码：`0` 成功，`1` 门禁未过，`2` 出错。PDF 使用本机已装的 Chrome、Chromium 或 Edge。`--lang zh|en` 切换语言。

本地覆盖名单放在 `~/.config/visiblehound/crawlers.json`，格式为 `{"crawlers": [{"token": "MyBot", "purpose": "search", "core": true}], "remove": ["CCBot"]}`；`core: true` 的爬虫才计分。社区名单只作提示，不影响分数。

## 检查什么

- **A 可抓取性（50 分，证据强）**：逐个 AI 搜索爬虫的 robots.txt 判定、以爬虫 UA 实抓、原始 HTML 是否含正文、sitemap、可索引性、响应情况。
- **B 内容可引用性（40 分，证据中）**：标题是否贴近提问、每节首段是否自包含、具体事实、可见日期、传统 SEO 地基。
- **C 卫生项（10 分）**：结构化数据、Open Graph、基础项。没有结构化数据或 llms.txt 不扣分，因为没有对照证据表明它们能提升引用。

四类问题无论总分多高都单独红标：搜索爬虫被封、WAF 拦截、纯客户端渲染、整站 noindex。页面读不到时**不给总分**，不猜。

权重可用 `--weights` 调整。校准结果与局限见 [docs/calibration.md](docs/calibration.md)。

### B 组的两个档位

默认的规则版用段落长度、数字密度等代理指标。`--deep` 改由 Claude 评判最多 5 页的标题、自包含程度与事实。两档分数不可比较，报告始终注明档位。

`--deep` 是唯一会把页面正文发给第三方（Anthropic API）的功能，费用计入你自己的账户。默认模型 `claude-opus-5-6` 要求 30 天数据保留，可用 `--model` 更换。

```bash
ant auth login   # 或设置 ANTHROPIC_API_KEY；ant CLI：https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

### 如何看待 WAF 结果

本工具能模仿爬虫的 UA，不能模仿它的 IP。按 IP 验真的 WAF 可能拦下模仿者而放行真爬虫，所以这类结论标为**疑似**，请到 WAF 或访问日志中核实。

## 不做什么

1. 不承诺引用率，不把审计分包装成可见度分。
2. 不爬 ChatGPT、Perplexity 的网页版，采样只走官方 API。
3. 不卖玄学，每项检查都标明证据等级。
4. 不批量生成内容、不刷品牌提及、不编造统计数据。
5. 无遥测，无托管后端。

## 抓取礼仪

以 `VisibleHound` 身份遵守 robots.txt（含 Crawl-delay），每个主机每秒最多发起两次请求，默认最多抽样 50 页。`--ignore-robots` 只用于你自己的站点，对竞品永不生效。对内网与保留地址的请求在建立连接时即被拒绝。

## 开发

```bash
pnpm typecheck && pnpm build && pnpm test
pnpm calibrate   # 访问真实站点
```

`packages/core` 是引擎，`packages/cli` 是命令行；后续 Web 版复用同一引擎。设计与研究见 [docs/plan.md](docs/plan.md)。

## 许可证

MIT
