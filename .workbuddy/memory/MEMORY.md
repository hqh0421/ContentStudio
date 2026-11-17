# ContentStudio · 项目长期记忆

更新：2026-11-17（v0.4.24 已部署；首篇全流程真发稿已推草稿箱；开机后若 8787 不通，在根目录 `docker compose up -d` 拉起；取数桥在 `app/` 下 `node scripts/mp-bridge.mjs`，扫码态按需登录）

> **记忆同步约定（2026-11-17 起）**：`.workbuddy/memory/` 已纳入版本管理（`.gitignore` 用 `.workbuddy/*` + `!.workbuddy/memory/`），**多端同步靠 `git pull`**。收尾时把新增日志一起提交（`git add .workbuddy/memory && git commit`），否则另一台机器拿到的是旧上下文。写记忆时路径尽量用环境变量名或相对表述（如 `WECHAT_CSV_DIR`、`app/data`），别写死盘符——另一台可能是 `E:` 或不同用户名；**明文密钥永不入记忆**（只留 key 尾号与所在文件位置）。

## 产品定位与用户偏好
- 与 GEO-Scope 平级的独立自用工具，经 `ContentOS-Shared` 三种交接单（down/up/reflex）联动；不做可见度评分、AI 平台采集、信源监测。平台 = 微信公众号 + 小红书，流程对齐现有一手自媒体运营 SOP。
- UI：生动美观有设计感，不要教学式提示/开发者注解/「演示」标记。v1.4 视觉基线 = 暖色编辑部创作台 / light / 暖纸 `#FBF7F2` / 白卡 / 珊瑚橙 `#E0522D` / 软阴影 / 渐变仅用于 hero·封面·品牌；正文成稿区保持白纸。
- IA：模块少而大，固定 **总览/选题/创作/素材/运营** 五段；素材独立成模块（看别人内容是日频动作）。界面不展示 Agent 数量与分工，只给结果。
- 业务口径：四个 AI 拍板点、D-1 只读发布闸门、用户手工发布（`manual_publish=confirmed_by_user` 才登记资产）、闸门 FAIL 只写打回项、回流建议默认未决定。站外数据源/对标账号按可插拔配置建模，不接真实 API；一键发布、矩阵考核、多租户、广告报价、跨平台分发为战略省略。小红书规则/回流字段/量化基线等保留【待验证】不填默认值。

## 唯一真源（复用铁律，跨项目适用）
- 视觉框架 `D:\AI\ContentOS-Shared\prototype-base.css/.js`；契约 `ContentOS-Shared\contract.json`；演示数据 `demo-seed.json`；产品模板 `docs/product/prototypes/content-studio.src.html`（**不要手改构建产物 content-studio.html**）。构建：`node ContentOS-Shared\build.js` → `verify-prototypes.js`（ContentStudio 视图数=5，GEO-Scope=10）。视觉主题在共享层 `body.theme-studio`，产品 HTML 不写色值。
- 代码内：正文渲染/标题归一化=`lib/content.js`；公众号取数写库=`lib/wechat.js`；CSV 解析=`lib/csv-sources.js`；任务弹层轮询=`agentui.js pollModal()`；落稿=`tools.saveDraft`；公众号排版=`lib/wechat-format.js renderWechat()`；单篇详情聚合出口=`GET /api/articles/:id/detail`；DB schema=`lib/db.js`。改口径只改一处。

## 运行与部署
- `app/` = Node22 + Express5 + `node:sqlite` + 原生 ES Module SPA，无前端构建。端口 **8787 只绑本机**；数据卷 `./app/data:/data`（SQLite 在 `/data/contentstudio.db`），本地文件仅 media/import/报告/备份，配置在 `settings` 表、凭据在 `.env`（不入库）。认证默认关闭，公网前在 compose 设 `AUTH_USER/AUTH_PASS`。
- 启动：`cd D:/AI/ContentStudio && docker compose up -d`；镜像 `contentstudio:0.4.0`（176MB）。代理 `CONTENTSTUDIO_PROXY=http://host.docker.internal:7892`，DNS 223.5.5.5/114/8.8.8.8。
- 常用脚本（`cd app && node scripts/...`）：`smoke.mjs`（35 项 ALL PASS）、`import-wechat.mjs`、`collect-csv.mjs`、`backup.mjs`、`fetch-wechat-metrics.mjs --dry-run`。**端到端验证只在容器内跑**（宿主机+容器同写 SQLite 会丢写入）。
- 文档：`docs/architecture/01~04`（§7=0.3.2）、`docs/qa/test-report-0.2.0/0.3.0/0.3.1/0.3.2.md`、`docs/ops/deploy.md`（§12.7 存储、§13 后台取数）、`release-map.md`。

## 出稿与封面硬约束（实测）
- **小模型必须分节派任务**：`glm-4-flash` 一次写 1900 字会缩水到 700-800 字且同义反复（如「制造费用包括直接材料费」）。有效做法「每节给必写事实+指定字数+禁写项」，一次到 2000 字。付费模型（glm-4-plus/4.5/4.6/air）该 key 全 `429 余额不足`，OpenAI key 为空——一次成篇需先补 key。小模型常不调 `save_draft` 而把正文贴回复里，`agent.js` 统一兜底写回。
- **CogView 免费档带水印**：右下角固定「AI生成」，`watermark_enabled:false` 无效。`image.js` 智谱通道出 `1440x720`；2.35:1 无角标首图需后处理裁剪或 OpenAI `gpt-image-1`。用户要求封面风格跟历史一致：用 CogView 背景 + 账号原 `draw-overlay.ps1` 压字（ChatGPT 网页在 7892 代理下 OpenAI 域名 `ECONNRESET` 不可用）；账号模板 = `cover-bg.png` + `draw-overlay.ps1` → `封面图.png`。
- **正文样式**：用 `renderWechat()` 复刻账号内联样式（`#F7FAFD`/`#0A78D1`/`#EAF3FB`/`#F2F6FA`）+ 固定底部签名块。`listItem` 须走 `inline()` 并在出口兜底清残留 `**`/孤立 `*`（曾四条验收标准残留 `**` 被用户当场发现）。校验脚本 `validate_gzh_html.py`。
- **内链**：正文按标题引用（`《…》`）+ 编辑器手动挂历史文章超链接，**不要在 markdown 写死 `mp.weixin.qq.com/s/...`**（公众号正文外链不可点）；永久链接已回填 `wechat_publish_records.url`。
- **发布编号**以 `运营/已发文章索引.md` 为准：已发表表最大编号=后台已发篇数；新稿先在未发表区挂目录号，发表后才移表。索引与网盘 `文章/<编号、题材>/`、平台稿件三处对齐。**封面缺失会让冒烟挂**（取列表首篇已发布稿），补导历史稿务必补 `cover_path`。
- 内容必须属实：删除无官方文件的案例（如仅媒体来源的福州案例），只用财库〔2026〕2号、国卫财务函〔2026〕131号、财购〔2026〕18号等官方文书，防举报。标题/内容须贴合「AI 企业落地」人设。

## 外部通道与一键成稿（0.3.0）
- 目标：像 zcode/WorkBuddy 用 agent 串「写稿→封面→推草稿箱→拉数据」。新增 `lib/net.js`（undici ProxyAgent，境外走 7892，DNS 失败自动代理重试）、`content.js`、`image.js`、`wechat.js`、`pipeline.js`。流水线 draft 失败才中断，其余失败继续并如实汇总；推草稿箱复用已推过 media_id，不重复建草稿。
- 本机 `.env` 汇总 `~/.zcode/v2/config.json` 的 GLM key + `~/.wx-gzh-credentials.env` 公众号凭据；出图 `cogview-3-flash`（免费已实测）。无 OpenAI `sk-` key，填入后写作/封面自动切 ChatGPT。
- **写作模型 2026-11-17 起切 `glm-5.3-flash`（订阅付费，一次成篇能力强于免费档）**：`.env` 的 `GLM_API_KEY`（尾 r9Yn）是智谱 **Coding Plan 订阅 key**，只能走 OpenAI 兼容端点 `https://open.bigmodel.cn/api/coding/paas/v4`（走按量端点 `/api/paas/v4` 报 1113 余额不足，但免费档 glm-4-flash 在该端点仍正常，别被骗）。`agents.json` 用 `zhipu-coding` 预设（不动 `zhipu` 免费档），DB settings 切 provider=zhipu-coding + base_url + model，key 仍从 env 读。coding 端点兼容 OpenAI 格式含 tool_calls + `reasoning_content`，**平台零代码改动**。另：zcode 里此 key 的 `kind=anthropic`、`/api/anthropic` 也可调，但平台 OpenAI 协议用 coding 端点即可。小模型分节派任务的旧经验（见上）在 5.3 上可放宽，但仍建议给足必写事实。
- 微信 IP 白名单 `115.193.188.224` 已放行：`access_token`/素材/草稿箱增删改查可用；**datacube/freepublish/comment 对个人主体订阅号永久 `48001`**（需企业主体认证，别再说「认证后可解」）。同凭据 `material/get_materialcount` 正常。运营数据以 CSV/后台会话为主通道。
- 踩坑：全局 `FormData` 进 `undici.fetch` 会变字符串（微信素材须用 undici FormData + `node:buffer` File）；Windows Docker DNS 偶发 `EAI_AGAIN`。

## CSV 数据通道（0.3.2 九类）
- 九类：每日明细/总览/阅读来源/关注来源/文章累计/文章明细/投流记录/发表记录/文章转化+评论。文件名与按 mtime 取最新在 `csv-sources.js`，写库在 `metrics-csv.js`；import/REST/拉取/降级共用。`metrics_overview` 承接日趋势。
- 表：`article_details`（完读率/时长/点赞在看/分享回流）、`article_comments`、`promotion_records`、`wechat_publish_records`（业务发布登记 `publications` 语义不同，不复用）。
- 口径保护：默认只填 `reads IS NULL` 不覆盖历史累计（新旧口径不同，盲目覆盖会把 1529 改成 125）；发表记录只补空 msgid/日期。48001 时在线拉取自动降级 CSV 并如实标注来源，不伪装实时同步。
- **数据源没有 Excel**（全盘无 xlsx/xls，用户以为的 Excel 是文章标题）。网盘 `自媒体运营/wx公众号/运营/数据/每日数据/`；`collect-csv.mjs` 复制到 `app/data/import/`，页面点「导入最新导出数据」或「上传 CSV」。

## 后台会话取数（用户约定，0.4.0）
- **流程**：平台要拉数据时，opencli 打开 `mp.weixin.qq.com` 扫码登录页 → 用户微信扫码 → 在已登录会话里取数。**不要导出/保存 cookie**（实现是 goto 从 URL 取 token 访问 `/cgi-bin/...`，登录态由用户 Chrome 保管；抠 cookie 易过期且泄露）。opencli 在宿主机、平台在 Docker 内。
- 已产品化（提交 `60d1483`，0.4.1 补 scope）：宿主机桥 `app/scripts/mp-bridge.mjs`（端口 **19826**，`X-Bridge-Token`）+ `start-mp-bridge.cmd`；**自启走启动文件夹**（`%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\contentstudio-mp-bridge.cmd`，登录时 `/min` 拉起守护循环）——`schtasks` 与 `Register-ScheduledTask` 在本机分别被安全策略/管理员权限挡住，不要再去试计划任务；桥进程一旦挂在 WorkBuddy 会话下就会随会话结束而死，重启桥后**首次取数**可能报「没有已连接的浏览器会话」，0.4.24 起 `refresh()` 内已自动重探会话重试一次；平台侧 `lib/mp-bridge.js` 与 `/api/metrics/mp-status|mp-login|mp-refresh`；运营页**一个按钮**「一键更新数据」（0.4.23）走 `POST /api/metrics/full-sync`（jobId 轮询，7 步清单：九类取数 + 单篇详情 → 双写 → 入库 → 文章清单），低频补漏收进「数据工具」下拉 → 扫码弹层 → 3s 轮询（60s 刷新二维码）→ `POST /refresh {scope:all|pub|web}` 选 skill 脚本 → 双写 → `importMetrics()`；桥侧 `GET /progress` 提供实时步骤。原 48001 旧 API 分支已从前端删除（后端路由保留给脚本）。`fetch_web.py` 固定约 30 天窗口，更早缺口走 CSV 导入。路径全走环境变量（`WECHAT_CSV_DIR`/`MP_SKILL_DIR`/`MP_SESSION`/`MP_BRIDGE_*`），换电脑不改代码，见 deploy.md §13。
- **复用铁律**：不重写取数逻辑。九类 CSV 唯一真源 = 网盘 `.../skills/wx-data-daily/scripts/` 三个 Python 脚本 `fetch_web.py`/`fetch_publish.py`/`fetch_comments.py`（走 opencli 会话调后台 ajax、按口径 upsert）；桥只做编排并补「文章转化」（详情页内嵌 `articleData`）。
- **双写（用户 21:34 要求）**：脚本写网盘 `每日数据/`（同步到另一台电脑），桥 `discoverSources()` 复制九类到 `app/data/import/`（平台卷），两份一致后写 SQLite。策略「本地和平台各一份，慢慢往平台迁移」。原始 CSV 备份在 `每日数据/backup-20261115/`。
- detailpage 有频控：已改「发表日期倒序+跳过今日已取+批间 500ms+连续 2 次失败即停」，失败保留旧值并如实标注。

## Agent 执行器（0.2.0，关键决策）
- **结论**：千智没有「智能体引擎」（`公众号skills-通用分享版` 的 10 个 SKILL.md 是方法论资产，无执行能力）；真正在跑的是 zcode/claude/codex/workbuddy 这些 harness。不自研 harness，写薄执行器 `lib/llm.js`（OpenAI 兼容 chat）+`agent.js`（≤8 轮）+`tools.js`（白名单）+`skills.js`（SKILL.md 按 `##` 注入）。
- 工具：`list_recent_articles`/`get_performance_summary`/`list_topics`/`search_hot_topics`/`save_topic`/`save_draft`（传 `article_id` 写回原稿）。每 skill 在 `config/agents.json` 声明白名单，越权被拒。配置优先级 设置面板 > 环境变量 > agents.json；预设 DeepSeek/GLM/OpenAI/Kimi/自定义；key 存 `settings.agent.api_key`，接口只回显尾 4 位。选题注入 wx-topic-scout 全文，初稿只注入 article-pipeline 阶段 2/2b/3。
- 若将来要多 agent 编排/长任务压缩，迁 ZCode 最省事（LLM 层已 OpenAI 兼容）；`.dockerignore` 的 `*.md` 会排除 skills，必须加 `!app/config/skills/*.md`。

## 数据现状（0.4.0 导入后）
- 发表记录 92 条、单篇详情 79 篇、评论 46 条、每日明细 707 行、总览 78 天、阅读来源 196 行、关注来源 96 行；补了 21 篇 reads 空缺。文章 79 条（78 导入+测试稿 #80）/78 全文/76 封面。缺口如实保留：24 篇无指标、2 条短标题未匹配（#19/#20 不硬关联）、3 篇无日期、投流空表。
- 最新稿 #84：`30分钟交一张成本表：能交给 AI，数字一个字都不能让它编`，状态 scheduled（2026-11-16），封面 `/media/84/cover-house.png`，草稿 media_id `sxKrS2ZjcjRoBMNru3EwIlzWXn8TwsvlRA1BMShoN5vEQz4kEMJgNQzxc3pXV9oi`。平台与网盘正文/封面哈希一致。网盘目录 `D:/千智启源/BaiduSyncdisk/千智启源/自媒体运营/wx公众号/文章/82、低价说明函成本测算/`。
