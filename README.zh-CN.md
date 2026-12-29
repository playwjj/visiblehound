<p align="center">
  <img src="docs/assets/logo.png" alt="VisibleHound logo" width="120">
</p>

# VisibleHound

[English](README.md)

**AI 看得见你的网站吗？** VisibleHound 是在你自己机器上运行的开源 AI 可见度检测工具。它把三类数据分开呈现并分别标注：

| 层 | 性质 | 回答的问题 | 状态 |
|---|---|---|---|
| 1. AI 可读性审计 | 确定性，零 API 成本 | AI 爬虫进得来、读得懂吗？ | **可用（CLI、Web）** |
| 2. 日志信号 | 确定性 | 哪些 AI 爬虫来过，带来多少流量？ | **可用（Web）** |
| 3. 引用采样 | 估算，自带 API key | AI 回答提及、引用你的频率？ | **实验性（Web），仅 Perplexity** |

> 可读性分 = **准备程度，不是引用率**。真实引用率对全行业都是黑盒：除 AI 厂商外，没人看得到用户问了什么。

<p align="center">
  <img src="docs/assets/screenshot-dashboard.png" alt="VisibleHound Web 站点列表：各站可读性分与红标" width="800">
</p>

<p align="center">
  <img src="docs/assets/screenshot-report.png" alt="VisibleHound 审计报告：总分、A/B/C 分组与逐项发现" width="800">
</p>

Web 界面：各站可读性分一目了然，审计报告逐项给出证据与修复建议。

## Web 版（Docker）

多站点、定时复审与变化告警、分数走势、日志分析、分享链接、白标报告。需要 Docker Compose，镜像为 [`passport888/visiblehound`](https://hub.docker.com/r/passport888/visiblehound)（amd64 与 arm64）：

```bash
cp .env.example .env    # 首次启动前修改 DB_PASSWORD
docker compose up -d    # 如需从源码构建，加 --build
docker compose logs visiblehound   # 查看首次设置所需的初始化码
```

打开 `http://localhost:8080`，输入初始化码并设置密码。数据库是同一 compose 里的 MariaDB，不对外开放端口。

- **对外提供访问时**请放在 HTTPS 反向代理之后，并把 `APP_URL` 设为 https 地址。
- **忘记密码**：`docker compose exec visiblehound node dist/main.js reset-password`。
- **备份**：两个数据卷都要备份。`/data/secret.key` 用来解密已保存的 token 和 webhook，丢失后需重新填写。
- 审计目标默认不能是内网地址；确有需要时设 `ALLOW_PRIVATE_TARGETS=1`。

### 日志信号

三种来源，可在站点里同时使用：

| 来源 | 用法 | 说明 |
|---|---|---|
| 上传文件 | 站点 → 日志 → 上传 | nginx/Apache combined、vhost_combined、JSON 行、Cloudflare Logpush，可为 `.gz` |
| 挂载目录 | `LOG_PATH` 指向日志目录，站点里填 `access.log*` | 每 15 分钟增量读取，识别轮转；文件须对 uid 1000 可读 |
| Cloudflare | 填 Zone ID 和 Analytics Read token | 每 6 小时同步。已用真实账号（免费套餐）验证 |

- **不保存原始日志和 IP**，只保存按天汇总的计数。IP 只在导入时用来核对厂商公布的网段。
- **访问日志与 Cloudflare 分开显示，从不相加**：两者会重叠；Cloudflare 是采样估算，零不等于没来过；免费套餐没有来源（referrer）数据。
- 源站日志看不到被 CDN 缓存或 WAF 拦下的请求。Amazon、Meta 等未公布机器可读网段的厂商无法验真。
- AI 平台带来的访问按来源页识别，是下限，很多 AI 应用不带来源信息。
- “诊断”把 robots.txt 判定与真实来访对照，例如“已放行但零来访”“真爬虫被拒绝”“疑似 WAF 红标可忽略”。

### 引用采样

> **实验性。**按 Perplexity 官方文档实现，用模拟 API 测试过，尚未用真实 key 验证。

在设置里填入你自己的 Perplexity API key，再到站点 → AI 回答里添加问题。VisibleHound 会把每个问题问几遍，统计有多少回答提到或引用了你。

- **这是估算，始终附样本量和 95% 区间。** API 的回答不等于用户在 Perplexity 网页或 App 里看到的回答。
- 含品牌名的问题不计入汇总。「引用」指回答正文标注了你的页面；只被搜索到、没有引用的单独统计。
- 原始回答全部保存，可以逐条查看。
- **预算**：默认每月 5 美元，全部站点合计。每次提问前先预留，再按 API 返回的费用结算；达到上限就停止并告警。金额是 API 给出的估算，请在 Perplexity 账户里也设好限额。
- 采样只把问题发给 Perplexity，不发送其他信息。key 加密保存。

告警 webhook 收到 JSON：`{"text", "site", "target", "changes", "url"}`。

## 命令行

需要 Node.js 22 以上。直接从 GitHub Release 运行：

```bash
npx --yes https://github.com/playwjj/visiblehound/releases/download/v0.4.1/visiblehound-0.4.1.tgz audit example.com
```

也可以用 `npm install -g` 加同一网址，安装 `visiblehound` 命令。本项目没有发布到 npm，请不要省略网址直接运行 `npx visiblehound`。从源码构建：先运行 `pnpm install && pnpm build`，再用 `node packages/cli/dist/cli.js`。

```bash
visiblehound audit example.com --format html,json,md       # 输出报告
visiblehound audit example.com --compare rival-a.com,rival-b.com   # 竞品并排对比
visiblehound audit example.com --min-score 70 --fail-on-flag   # CI 门禁
visiblehound audit http://localhost:3000 --allow-private       # 审计本地开发站
visiblehound fix robots example.com --training block           # 生成 robots.txt 片段，核对后粘贴
visiblehound fix llms example.com                              # 生成 llms.txt 草稿
visiblehound crawlers update                                   # 更新社区爬虫名单
visiblehound ci-template                                       # GitHub Actions 模板
```

退出码：`0` 成功，`1` 门禁未过，`2` 出错。HTML 报告是单个自包含文件；需要 PDF 时，在浏览器里打印并另存即可。`--lang zh|en` 切换语言。

本地覆盖名单放在 `~/.config/visiblehound/crawlers.json`，格式为 `{"crawlers": [{"token": "MyBot", "purpose": "search", "core": true}], "remove": ["CCBot"]}`；`core: true` 的爬虫才计分。社区名单只作提示，不影响分数。

## 检查什么

- **A 可抓取性（50 分，证据强）**：逐个 AI 搜索爬虫的 robots.txt 判定、以爬虫 UA 实抓、原始 HTML 是否含正文、sitemap、可索引性、响应情况。
- **B 内容可引用性（40 分，证据中）**：标题是否贴近提问、每节首段是否自包含、具体事实、可见日期、传统 SEO 地基。
- **C 卫生项（10 分）**：结构化数据、Open Graph、基础项。没有结构化数据或 llms.txt 不扣分，因为没有对照证据表明它们能提升引用。

四类问题无论总分多高都单独红标：搜索爬虫被封、WAF 拦截、纯客户端渲染、整站 noindex。页面读不到时**不给总分**，不猜。

权重可用 `--weights` 调整。校准结果与局限见 [docs/calibration.md](docs/calibration.md)。

### B 组的两个档位

> `--deep` 是**实验性**功能，尚未用真实 API 验证，只在命令行提供。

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
docker run -d --name visiblehound-devdb -p 127.0.0.1:13308:3306 -e MARIADB_ROOT_PASSWORD=test -e MARIADB_DATABASE=visiblehound mariadb:11.4   # 测试用数据库
pnpm typecheck && pnpm build && pnpm test
pnpm calibrate   # 访问真实站点
```

`packages/core` 是引擎，`packages/cli` 是命令行，`apps/api` 与 `apps/web` 是 Web 版。设计与研究见 [docs/plan.md](docs/plan.md)。

## 许可证

MIT
