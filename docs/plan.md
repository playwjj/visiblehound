# VisibleHound 策划书

> 开源自架的 AI 可见度检测工具：输入域名，回答三个问题——AI 爬虫进得来、读得懂吗？AI 实际来抓过、带过流量吗？AI 回答里提到、引用我了吗？
> 版本：v0.1 策划稿，2026-12-28。研究结论均附来源链接；价格与 star 数为 2026 年 12 月快照，会变动。

## 一、定位与红线

**一句话定位**：自架、BYOK、数据诚实分层的 AI 可见度工具——审计 + 日志 + 采样三合一，单容器部署，MIT 开源。

**核心事实（产品设计的地基）**：真实引用率对全行业是黑盒。不向 AI 提问，就不可能知道网站被引用多少次；商业工具卖的是提示词采样估算，同样看不到真实用户问了什么。因此 VisibleHound 把数据严格分三层并在界面上分开标注，绝不混成一个「AI 可见度分数」：

| 层 | 数据性质 | 成本 | 回答的问题 |
|---|---|---|---|
| 1. AI 可读性审计 | 确定性 | 零 API 成本 | AI 进得来、读得懂吗？（准备好了没有） |
| 2. 日志信号 | 确定性 | 零 API 成本 | AI 实际抓了什么、带了多少流量？ |
| 3. 引用采样 | 估算（标注样本量） | BYOK，用户自带 key | AI 回答里提及/引用我的频率（采样趋势） |

**红线（不做什么，写进 README）**：

1. **不承诺真实引用率**。采样结果永远标注引擎、口径（API / 消费端）、样本量与时间窗；不把审计分包装成可见度分。
2. **不爬网页版 AI 界面**。不驱动未登录浏览器、不维护登录态去抓 ChatGPT/Perplexity 网页版——违反 ToS、随时被封、运维成本转嫁用户。采样只走官方 API。
3. **不卖玄学**。审计项按证据强度分级标注（见第四节）；llms.txt、Schema 等无实证提升引用的项只作卫生检查并明说，不当引用杠杆推荐。
4. **不做内容农场工具**。不生成批量变体页、不刷品牌提及、不自动编造统计数据（实证显示机械「加统计」经常起反作用，见研究附录）。
5. **数据不出自架实例**。无遥测、无托管网关、无「开源外壳 + 付费后端」——全部功能在单容器内完整可用。

## 二、目标用户

1. **站长 / 独立开发者**（首要）：有自己的站，想知道 AI 爬虫能不能读、被抓了多少、回答里有没有自己；不愿为采样估算付 $29–495/月（商业工具价格带，见第六节），愿意自架 Docker。
2. **中小商家 / B2B 企业市场人员**：与 CatalogHound、QuoteHound 用户群重叠；关心品牌在 AI 回答中的提及与竞品对比，数据要留在自己服务器。
3. **SEO/GEO 代理商**：多站点审计与报告；v1 先服务单用户多站点，代理商多租户不在 v1 范围。
4. **中文站长**（差异化人群）：关心豆包、DeepSeek、Kimi、通义、元宝、文心等中文引擎——现有开源工具在此是真空（见第六节），商业海外工具覆盖也有限。

非目标用户：需要「保证被引用」承诺的人；需要消费端网页版采样口径的人（明确不做，见红线 2）。

## 三、三层功能设计

### 3.1 v1：AI 可读性审计层（先行，零 API 成本）

输入域名 URL → 抓取首页 + sitemap 抽样页面（默认上限可配，如 50 页）→ 逐项检查 → 可读性分数（0–100）+ 按证据强度排序的修复清单。每项检查标注证据等级：【强】官方文档/日志实测、【中】实证研究、【卫生】低成本无害但无实证提升。

**检查项清单（v1）**：

A. 可抓取性【强——证据最硬的一组】
- robots.txt 存在且可解析；逐个 AI 爬虫判定放行/封锁，并按用途分类呈现：搜索索引类（OAI-SearchBot、Claude-SearchBot、PerplexityBot、Googlebot、meta-webindexer、Amzn-SearchBot）、训练类（GPTBot、ClaudeBot、Google-Extended、Applebot-Extended、CCBot、meta-externalagent、Amazonbot）、用户触发类（ChatGPT-User、Claude-User、Perplexity-User、meta-externalfetcher、Amzn-User）。关键提示逻辑：封训练类不影响搜索可见度；封搜索类等于主动退出该引擎回答；用户触发类多家声明 robots 可能不适用（Anthropic 例外，声明遵守），界面明说。爬虫名单内置并可更新，参考社区维护的 ai.robots.txt（4,328 star）；名单做成可远程拉取的社区名单 + 本地覆盖（v1），审计报告标注名单版本日期——内置名单必然过期，过期名单判出的放行/封锁结论不可信。
- 用各搜索类爬虫 UA 实抓首页与抽样页，验证实际返回（200 / 403 / 挑战页 / 429），与 robots 声明对照——声明放行但 WAF 实际拦截是最常见的隐形故障。
- 服务端渲染检测：原始 HTML 是否含正文（curl 口径）。主流 AI 爬虫不执行 JS（Vercel+MERJ 数亿次抓取日志实测：GPTBot、ClaudeBot、PerplexityBot 等均不渲染 JS；Googlebot/Bingbot/Applebot 例外），纯客户端渲染 = 对多数 AI 引擎隐形。这是权重最高的单项。
- sitemap.xml 存在、可解析、URL 可达抽样；页面可索引性（noindex、canonical、状态码链）。
- HTTPS、响应时间、页面体积（抓取预算卫生项）。

B. 内容可引用性【中——实证方向一致，效应小于营销话术】
- 标题与段落的问题匹配度：标题层级是否用用户提问措辞、每节首段是否自包含直接回答（多伦多大学 468,037 次引用分析：段落匹配 +15.5%/标准差、标题匹配 +14.1%，是唯一通过全部检验的页面特征；FAQ 区块、列表、表格、作者框在同站比较后效应消失——故不为 FAQ 形式给分）。
- 具体事实密度：页面是否含可核验的数字、日期、名称、出处标注（未被引用案例中 65.5% 是缺问题所问的具体事实；普林斯顿 GEO 论文中加统计/引语/出处在模拟环境提升可见度，但独立复现 C-SEO Bench 未能确认普遍性——只提示「补真实事实」，不承诺提升幅度）。
- 内容时效信号：发布/更新日期可见性（中文引擎被引页面时效半衰期约 39–68 天，预印本证据）。
- 传统 SEO 地基：title/meta description、内链结构、页面主题聚焦（检索排名解释约 32% 的引用差异，页面组件仅约 2.8%——先赢检索）。

**B 组判定方式（v1 必做，两档）**：「段落自包含」「事实密度」这类语义判断靠规则只能测代理指标、靠 LLM 又违背零 API 成本，不写清 B 组 40 分就无法落地。故分两档并在报告中标注判定档位：① 规则版（默认，零 API 成本）：标题疑问式/提问措辞匹配、段落长度与首段长度、数字/日期/专名密度、出处链接密度等可测代理指标打分；② BYOK 深度判定（可选）：用户自带 key 时用 LLM 评段落自包含程度与事实质量，覆盖规则版的语义盲区。两档分数不可直接横向比较，报告须注明本档位。

C. 卫生项【卫生——做不扣分，缺了只提示，不当杠杆】
- Schema.org 结构化数据：有无、类型是否与可见内容一致。明说：Google 官方称生成式 AI 搜索不需要结构化数据，Ahrefs 对照研究未测出引用提升；保留价值在富结果与实体消歧。关键事实只写在 JSON-LD 而不在可见正文 = 警告（实测各引擎实时抓取不读 JSON-LD）。
- llms.txt：有无。明说：Google 明确忽略，Ahrefs 数据 97% 的 llms.txt 整月零请求；开发者文档站为编程 Agent 放一份无妨，不计入分数权重（或权重极低并标注）。
- Open Graph / 社交卡片、favicon 等常规项。

**评分模型**：
- 总分 0–100 = A 组 50 分（可抓取性，含 SSR 单项最高权重）+ B 组 40 分（内容可引用性）+ C 组 10 分（卫生）。
- 一票否决项单独红标、不被总分掩盖：搜索类爬虫被封、实抓被 WAF 拦截、纯 CSR 无正文、整站 noindex。
- 分数旁永远标注：「可读性分 = 准备程度，不是引用率」。
- 历史趋势：定时复检（每日/每周），分数与检查项变化告警（邮件/webhook）。
- **评分校准（v1 必做）**：A50/B40/C10 只是初始权重，未经校准的分数就是玄学、与批判商业工具的立场自相矛盾。v1 须建校准集：选一批已知好坏的站点（自有三站 + 公开的文档站/新闻站/纯 CSR 站等典型形态）跑分、公开结果与判定依据，权重可配、调整留痕；校准集随版本更新，分数变化须能在 changelog 里查到原因。

**竞品对比审计（v1，差异化）**：同一报告并排审自己与竞品域名（逐项对照分数与检查项差异）。审计层零 API 成本即可做，商业工具却把竞品对比绑在采样付费墙后面；代理商与商家最想要的恰是这个。抓取竞品站沿用同一套限速与合规护栏（见风险 5）。

**修复片段生成器（v1 明确功能）**：不止指出问题，直接生成可粘贴的确定性修复文件供用户确认后使用——robots.txt 的 AI 爬虫段（按搜索/训练/用户触发三类分别给放行/封锁片段）、llms.txt 草稿（基于 sitemap 与页面标题）。生成内容标注证据等级，llms.txt 草稿附「无实证提升引用」的明说（红线 3）。

### 3.2 v2：日志信号层（确定性）

- 日志导入：Nginx/Apache access log 上传或挂载目录增量读取；Cloudflare 优先走 API（GraphQL，复用 FlareHound 的通道经验）拉取 AI 爬虫请求。预期管理（后置记一笔）：Cloudflare 免费档 GraphQL 为采样数据、保留期与查询额度有限，日志层在免费档只能给趋势级信号，界面须标注采样口径；要精确计数走 access log 导入或付费档 Logpush。
- AI 爬虫来访分析：按厂商/用途（训练/搜索/用户触发）分类，抓取页面 Top、频率趋势、状态码构成；官方 IP 网段验真（各家公布 IP 列表，如 Perplexity、Anthropic bots.json），区分真爬虫与 UA 冒充。
- 引荐流量：chatgpt.com、perplexity.ai 等 AI 平台 referrer 统计（有点击必然先被引用；量小且部分平台不带 referrer，界面标注口径）。
- 与审计层联动：robots 声明放行但日志零来访、或来访全是 403，直接定位故障。

### 3.3 v3：引用采样层（BYOK，标注估算）

- 引擎接入（官方 API only）：Perplexity 优先（Agent API 的引用是正文里的 `[1]` / `[web:1]` 标记，对应 search_results 的 id，2026-12-29 核实；web_search 工具费 $2.50/千次、Fast $1.00/千次，另加模型 token 费）；OpenAI Responses API web_search（$10/千次调用 + token，返回 url_citation；明说 API 回答 ≠ ChatGPT 产品回答）；Gemini grounding（返回 groundingChunks 来源；Gemini 3 付费档每月 5,000 次免费搜索请求，超出 $14/千次）。中文引擎按 API 可用性逐个评估（DeepSeek、通义、Kimi、豆包等有无带引用的搜索 API，逐项核实后接入；无官方引用返回的只测提及并标注）。
- 提示词集管理：品牌词 / 行业词 / 竞品对比词分组，意图标签；可从站点内容半自动生成候选提示词，用户确认后启用。提示词集设计是采样质量的关键，提供模板与分组建议（如品牌词约两成、意图配比参考商业工具做法）。
- 采样执行：定时任务（每日/每周），每提示词每引擎可配重复次数；原始回答全文落盘可审计；结果报提及率、引用率、引用 URL、竞品声量，**永远附样本量**，小样本时标注置信度低；提及率/引用率给置信区间、不给点估计（后置记一笔，与「口径透明」招牌配套——小样本的点估计是伪精确）。
- 成本护栏：每引擎月度预算上限、超限停采告警；采样前预估费用。
- 口径透明：每个数字标注来源引擎与 API 口径；不同口径不平均、不合并成单一分数。

## 四、证据分级（审计项的依据，写进产品）

研究共识（详见附录来源）：证据最强的 GEO 是「能被检索到 + 问题匹配的自包含段落 + 可核验的具体事实」；Schema、FAQ 区块、llms.txt 只有相关性或已被对照实验/官方否认。VisibleHound 的审计权重按此排，并把每项的证据等级展示给用户——这是与商业工具「玄学清单」拉开差距的地方，也是开源社区可共建、可质疑的部分。

## 五、技术栈与架构

**形态定版（2026-12-28 用户拍板）：核心引擎一份代码，两个壳，先 CLI 后 Web。** 审计层本质是一次性任务，CLI 天然适合且传播门槛最低；日志与采样层需要常驻服务与历史存储，归 Web 版。引擎与壳分离，CLI 不被 Web 拖慢，Web 不重写审计逻辑。

- **CLI（v1 先行，不用 Docker）**：安装包附在 GitHub Release，用 `npx <安装包网址> audit example.com` 直接跑（不发布到 npm），可进 CI、可脚本化；以后可再出单文件二进制。不做 PDF 导出（v0.3.0 起移除），需要时在浏览器里打印 HTML 报告。**CI 门禁 v1 必做**：`visiblehound audit --min-score 70` 以退出码控制通过/失败，GitHub Action 模板随包发布——CLI 传播靠这个，不等「之后看反馈」。
- **Web（v2 起，Docker 单容器）**：沿用 Hound 家族同栈。Node + TypeScript、NestJS、Kysely、MariaDB（日志层大表按月分区或汇总表，避免原始日志无限膨胀；原始日志保留期可配）；Vue 3 + Element Plus；报告页可分享只读链接（可选开关）。pnpm monorepo、单 Docker 镜像（不含 Chromium，见下方报告格式）、GitHub Actions CI + v* tag 发 Docker Hub `passport888/visiblehound`、MIT 许可证、README 双语、中文文档为准。
- **报告三格式分工**：Web 报告页为主（分数、检查项、趋势可交互，历史对比靠它）；自包含 HTML 文件供分享（给客户/老板的正式报告，品牌头+分数+问题清单+修复建议，自带打印样式，可在浏览器里另存为 PDF；v0.3.0 起移除 PDF 导出，因为 Chromium 占镜像八成体积；白标换 logo/品牌名，商业工具的付费项开源版直接给）；JSON/Markdown 供机器读（API、CI、贴工单）。
- **抓取**：服务端 HTTP 抓取（不跑无头浏览器做审计——审计对象正是「无 JS 时 AI 看到什么」，跑浏览器反而测错）；严格限速、遵守目标站 robots 的 Crawl-delay、标识自身 UA。
- **SSRF 与抓取安全（v1 必做）**：审计任意 URL 是 Web 版的命门——禁内网/保留地址段（含 DNS 解析后校验、防重绑定）、限重定向链长度、限响应体积与超时、限协议为 http/https。CLI 本地跑风险低但同一引擎共用同一套防护，Web 版上线前必须过安全自查。
- **任务**：DB 队列跑定时审计/采样，失败重试与告警；API key 加密存储（AES-256-GCM，同 ChatHound 做法）。
- **账号**：单管理员起步（自架工具惯例），多用户/多站点权限放 v2 后评估。
- **与家族联动（可选、后置）**：QuoteHound/CatalogHound 站点一键审计；FlareHound 的 Cloudflare 通道复用经验。v1 不做硬集成。

## 六、竞品与差异化（2026-12 研究）

### 商业工具：贵、同质化、无人自架

| 工具 | 价格带 | 备注 |
|---|---|---|
| Otterly.ai | $29–489/月 | 入门最低，有 GEO 审计 |
| Peec AI | $95–495/月（自助） | 3 模型起，代理商版另计 |
| AthenaHQ | 免费档 / $295/月起 | 2026-11 被 Bloomreach 收购（第三方报道） |
| Scrunch | $250/月起 | AXP 边缘下发为差异点；归 Sitecore（第三方报道） |
| Goodie | $295–999/月（年付） | 电商 SKU 级 |
| Evertune | $60 / $800/月（年付） | 每题最多采样 100 次，主打统计严谨 |
| Profound | 仅企业定制（第三方中位约 $36,000/年） | 真实提问量数据；自助档已停售 |
| Bluefish | 未公开，企业定制 | 事实核查/品牌事实库 |

共性：每日跑固定提示词集，报可见度/位置/情感/声量/竞品 + 引用来源 + 行动建议；计价单位不统一（提示词/credits/回答数）。**八家无一提供自架、开源或 BYOK。** 多家被评测指为驱动公开 Web 界面采样而非走 API（第三方说法），口径不透明。中文引擎覆盖有限（Peec 自助档可选文心，DeepSeek/千问多在企业档）。

### 开源同类：不空白，但交集空白

必须诚实修正最初判断：「没有开源 AI 可见度工具」不成立。2026 年已相当拥挤：

- **采样追踪**：Elmo（962 star，MIT，多引擎提及/引用/声量/趋势，Docker Compose+PostgreSQL，BYOK；明确不做爬虫统计与页面审计）、Limelit Open（427 star，Go 单二进制+SQLite，open-core pre-release）、OneGlanse（真消费端浏览器采样）、GEO/AEO Tracker、GetCito、Ansvisor 等。
- **技术审计**：geo-optimizer-skill（1,548 star，0–100 分、27 爬虫、47 项检查，CLI/MCP；明说不观察引擎实际回答）、geo-seo-claude（12.5k star，Claude Code skill 包，非可部署平台）。
- **数据层**：llms.txt 规范（2,755 star）、ai.robots.txt 爬虫名单（4,328 star）均有社区维护。
- **方法论事实**：12 个头部开源 tracker 中 9 个的「ChatGPT」数字来自 API 而非 chatgpt.com 且不标注（Unity Horizon 2026-12-23 代码核查）。

**成立的空白（VisibleHound 的立足点）**：

1. **三合一闭环无人做**：审计、采样、日志三个圈子互不相交。没有开源项目把「爬虫实际抓了什么 → 就绪度 → 回答是否提及/引用 → 引荐流量」串成可归因链。
2. **轻量自架与完整功能二选一**：完整的要 Postgres+worker/Supabase/付费抓取服务/自维护浏览器登录态；轻量的是 open-core 阉割版。单容器、无功能阉割、BYOK 的查无此物。
3. **中文引擎自架真空**：覆盖豆包/元宝/Kimi/千问的开源项目要么走付费网关（NiubiGEO 实时探测按量付费）、要么后端完整性未核实且捆绑建站营销（蓝鲸GEO，AGPL）。可自架 BYOK 覆盖中文 AI 搜索的工具不存在。
4. **口径透明**：分开标注 API/消费端口径、保留原始回答、标注样本量的，几乎没有。

### 差异化一句话

不做「又一个 prompt tracker」或「又一个 llms.txt checker」；做**审计+日志+采样三合一、单机轻量自架、中文引擎 BYOK、口径透明**的交集，并以证据分级审计作为可信度招牌。

## 七、明确不做什么

- 不爬 AI 网页版界面、不维护登录态采样（红线 2）。
- 不承诺引用率、不卖「保证被引用」式报告。
- 不做内容生成农场：不批量生成 GEO 文章、不自动改写全站文风、不编造统计数据。修复建议止步于指出问题与方向；至多生成 llms.txt/robots 片段等确定性文件供用户确认后使用（即 3.1 的修复片段生成器，v1 明确功能，边界止于确定性文件）。
- 不做多租户 SaaS、不做计费系统（自架单实例；代理商靠多实例或多站点）。
- 不做传统 SEO 全家桶（关键词排名、外链分析等已有成熟工具）；只做与 AI 可见度直接相关的审计项。
- v1 不做情感分析、prompt 量估算、购物 SKU 追踪（商业工具的边缘功能，非核心闭环）。

## 八、版本路线图

- **v0.1–v1.0 审计层（CLI 先行）**：域名审计（A/B/C 三组检查项 + 评分 + 修复清单；B 组规则版判定默认、BYOK 深度判定可选），GitHub Release 安装包 `npx <安装包网址> audit <域名>`（不发布到 npm），报告出 HTML/JSON/Markdown。v1 同步交付：竞品对比审计、修复片段生成器（robots.txt AI 爬虫段 + llms.txt 草稿）、CI 门禁（`--min-score` 退出码 + GitHub Action 模板随包发布）、爬虫名单远程拉取 + 本地覆盖（报告标注名单版本）、SSRF/抓取安全防护、评分校准集公开。验收标准：拿 404401.xyz、starngage.com、gzhaohong.com 三个自有站实测，检查项结论与已知事实（robots 规则、SSR 情况、爬虫拦截）逐项对得上。
- **v1.x Web 壳 + 日志层**：同一引擎装进 Docker 单容器（NestJS+Vue+MariaDB）；多站点、定时复检与变化告警、历史趋势、报告分享链接、报告白标；access log 导入 + Cloudflare API 通道、AI 爬虫分类与 IP 验真、引荐流量、审计-日志联动诊断。
- **v2.x 采样层**：提示词集管理、Perplexity 先行、OpenAI/Gemini 跟进、原始回答落盘、成本护栏、竞品声量；中文引擎逐个核实 API 引用能力后接入。
- **之后看反馈**：MCP 接口（让 Agent 查自家可见度）、与 QuoteHound/CatalogHound 联动；在线演示实例（只跑审计层、限流）作传播，效果比 README 强，但须先过 SSRF 安全自查再公开。

节奏原则（同家族）：每版可独立使用、验收后发布；采样层不阻塞审计层先行交付价值。

## 九、风险

1. **采样非确定性**：同题多次回答引用不同，小样本结论噪声大。对策：标注样本量、支持重复采样、只报趋势不报伪精确小数；Evertune 每题 100 次采样的做法说明严谨采样成本不低，BYOK 下把选择权与成本透明交给用户。
2. **API 政策与形态变动**：Perplexity Sonar 已于 2026-09-27 终止、迁移 Agent API（实例证明形态会变）；各家定价、引用返回格式都可能改。对策：引擎适配层隔离、每引擎独立开关、文档标注核实日期。
3. **审计项实证强度参差**：GEO 研究本身在快速演进，今天的权重明天可能被推翻（普林斯顿论文 vs C-SEO Bench 的冲突即是例子）。对策：证据分级公开、权重可配、检查项模块化，社区可质疑可贡献。
4. **开源竞品已占位**：Elmo 等采样工具成熟，geo-optimizer 审计成熟；VisibleHound 若只做单层必输。对策：坚持三合一交集与中文引擎，不在单层功能数上内卷。
5. **抓取合规**：审计抓取目标站须限速、标识 UA、尊重 robots；采样只走官方 API。用户审计他人站点（竞品）的频率与深度需有护栏。
6. **中文引擎 API 不确定性**：豆包/元宝等有无带引用的官方搜索 API 未核实，可能只能测提及或无法接入。对策：v2 逐项核实后再承诺，核实不了的引擎明确标注不支持，不走灰色抓取补位。
7. **需求真实性**：geo-seo-claude 12.5k star 证明审计需求大，但自架平台形态的需求未经验证。对策：v1 审计层先行、小步发布，用真实使用反馈决定日志/采样投入。
8. **SSRF 与评分可信度**：Web 版审计任意 URL，若防护不到位会被当内网跳板；评分若未经校准则沦为玄学、砸「证据分级」招牌。对策：SSRF 防护与评分校准集均列 v1 必做（见 3.1 与第五节），在线演示实例在安全自查通过前不公开。

## 附录：研究来源（2026-12-28 检索）

**商业工具**：Profound/Peec/Otterly/AthenaHQ/Scrunch/Goodie/Evertune/Bluefish 定价与功能主要来自第三方对官网定价页的读取记录（neuralminute、ranknightly、growthcontent、angleout、lureon、geolyze 等，2026-11 至 12 月），价格变动快、采购前需核官网；中文引擎覆盖对比见 https://georca.com/zh/blog/best-geo-tools 。

**开源同类**：Surfacedd 六项目对比（2026-11-19，GitHub API 数据）https://surfacedd.com/alternatives/open-source-ai-visibility-trackers ；Unity Horizon 12 个 tracker 代码核查（2026-12-23）https://unity-horizon.com/blog/ai-visibility-tracking-api-vs-app ；Elmo https://github.com/elmohq/elmo ；geo-seo-claude https://github.com/zubair-trabzada/geo-seo-claude ；ai.robots.txt https://github.com/ai-robots-txt/ai.robots.txt ；llms.txt 规范 https://github.com/AnswerDotAI/llms-txt 。star 数为带日期快照。

**爬虫与 API**：Anthropic https://privacy.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler ；Perplexity https://docs.perplexity.ai/docs/resources/perplexity-crawlers 与定价 https://docs.perplexity.ai/docs/getting-started/pricing ；Google-Extended https://developers.google.com/crawling/docs/google-extended ；Apple https://support.apple.com/en-sg/119829 ；Amazon https://developer.amazon.com/ja/docs/amazonbot/amazonbot.html ；Common Crawl https://commoncrawl.org/ccbot ；OpenAI web search https://developers.openai.com/api/docs/guides/tools-web-search 与定价 https://developers.openai.com/api/docs/pricing ；Gemini 定价 https://aistudio.google.com/docs/pricing 。未核实：OpenAI/Meta 爬虫页官方完整 URL（内容为二手转述）、Bytespider 的 AI 用途与 robots 承诺、OpenAI/Anthropic 是否读取他人 llms.txt。

**GEO 实证**：Aggarwal et al. GEO 论文 https://arxiv.org/pdf/2311.09735 ；C-SEO Bench 复现综述 https://beket.ai/blog/what-research-says-getting-cited-by-ai-engines-guide-2026/ ；Chen & Koudas 引用结构分析转述 https://www.genready.ai/blog/your-faq-block-isnt-why-ai-cites-you-what-468037-citations-show ；Google AI 优化指南 https://developers.google.com/search/docs/fundamentals/ai-optimization-guide ；llms.txt 日志证据 https://www.optimizely.com/field-notes/articles/does-llms-txt-work ；AI 爬虫不执行 JS https://agentsready.dev/guides/do-ai-crawlers-run-javascript 。

---

*定版记录（2026-12-29）：项目名 VisibleHound（CiteHound/AnswerHound 同赛道已被占用、GeoHound 为已有 GIS 扩展、AIHound 为 Netwrix 凭证扫描器、RankHound/WatchHound 已占用，均弃用；VisibleHound 已核同赛道产品/npm/GitHub 无同名、visiblehound.com/.dev/.io/.ai 均未注册；SniffHound 为备选名）；形态先 CLI 后 Web、报告三格式。待拍板：中文引擎优先级。*
*补充并入（2026-12-29，用户批准）：v1 必做新增 B 组判定两档（规则版默认 + BYOK 深度判定）、SSRF/抓取安全、评分校准集、竞品对比审计、修复片段生成器、CI 门禁（--min-score + GitHub Action 模板）、爬虫名单远程拉取 + 本地覆盖；后置记一笔：采样置信区间、Cloudflare 免费档 GraphQL 采样限制标注、在线演示实例。*
