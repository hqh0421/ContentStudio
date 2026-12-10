# ContentStudio · 项目长期记忆

更新：2026-12-10（产品评审整改已落地为 0.4.41 并推送 gitee，tag `v0.4.41`；下一步过「3 篇真稿在平台内走完全程」验收门，走完之前不加新功能，见 `2026-12-10.md`；验证与未验项见 `docs/qa/test-report-0.4.41.md`）；此前 2026-12-09（v1.6 / v1.7 已拍板（按对话大脑规划开发，先做 C1；GEO 联动挂起，很可能不再联动），见下「下一轮排期建议」「平台功能模块规划」两节；以下沿用 2026-12-08 的记录：v1.5 视频动效立项，同日完成 16 条头部视频的动效拆解并落盘文字配方库 `docs/research/motion-teardown/`；待拍板项见下「视频动效」节；运行侧沿用 2026-11-17 记录：v0.4.24 已部署；首篇全流程真发稿已推草稿箱；开机后若 8787 不通，在根目录 `docker compose up -d` 拉起；取数桥在 `app/` 下 `node scripts/mp-bridge.mjs`，扫码态按需登录）

> **记忆同步约定（2026-11-17 起）**：`.workbuddy/memory/` 已纳入版本管理（`.gitignore` 用 `.workbuddy/*` + `!.workbuddy/memory/`），**多端同步靠 `git pull`**。收尾时把新增日志一起提交（`git add .workbuddy/memory && git commit`），否则另一台机器拿到的是旧上下文。写记忆时路径尽量用环境变量名或相对表述（如 `WECHAT_CSV_DIR`、`app/data`），别写死盘符——另一台可能是 `E:` 或不同用户名；**明文密钥永不入记忆**（只留 key 尾号与所在文件位置）。

> **推送约定（2026-12-10 起，用户原话「推送gitee，然后开发完自己推送」）**：每轮开发做完，自己走完整条收尾——本地提交 → `git fetch` 确认没分叉 → `git push origin main`；发版时打注解 tag 并一并 `git push origin <tag>`，推完核对 `git status -sb` 与远端 tag。不用停下来问要不要推。远端只有 `origin` 一个（gitee，直连可用）。强推、改写历史不在约定内，要先问（这一句边界是执行时补的理解，不是用户原话）。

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

- **模型配置（2026-12-10）**：全局（大脑 / 写稿 / 纠错 / 拆卡）已切 `zhipu-coding` 预设 glm-5.3-flash（coding 端点，key 走 env，用户拍板「用 glm5.3-flash 当大脑」）；平台内调用吃 Coding Plan 额度。教训：**glm-4-flash 免费档不能当大脑**——台账看得见但派活时幻觉拒绝、不调 delegate 工具（2026-12-10 两次复现）；写卡 / 纠错它能跑但质量一般。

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

## 视频动效（v1.5 立项，2026-12-08，待拍板）
- 范围：用户要求找做 vibe motion 的 skill 并集成进项目，用于视频号 / 抖音 / 小红书创作；主 PRD 顶部 v1.5 指针 + 独立模块 PRD `docs/product/prd/content-studio-video-2026-12-08-v1.0.md` + 调研 `docs/research/vibe-motion-*`。
- 选型结论：HyperFrames（Apache-2.0）主引擎，`remotion-code-motion-explainer`（MIT）讲解导演，`vibe-motion/skills` 特效仅自用（无许可证），配音字幕用本机已装的 `video-agent-kit`。**业务号禁用非商用许可的 skill**（`video-talkcraft`、`anything2explainer`）；Remotion 框架对超过 3 人的公司收费，不进产品依赖。
- 未决：内容形态 / 首期范围（M-V0 先用 skill 出片，还是直接平台内闭环）/ PRD 章节——三项已提问未获答复；是否安装 skill 已确认。**产品代码未动**。拍板前不要替用户选。
- **skill 已装（2026-12-08）**：HyperFrames 核心 6 个（v0.10.23）+ `remotion-code-motion-explainer` 在 `~/.agents/skills`；builder 三份拷贝（`.zcode` / `.agents` / `.claude`）都有视频路由。ffprobe 已于 2026-12-09 经用户同意装好（9.1，在 `D:\AI\ffmpeg\bin`，没动 ffmpeg 7.1；`doctor` 通过；CLI 已漂到 0.10.25，产品侧接入要锁版本），标准 render 仍未验证（Chrome 渲染内核未下载，首次渲染会自动下载，需用户同意）；`skills check` / 更新要 `NODE_USE_ENV_PROXY=1` + 本机代理；遥测与渲染后反馈默认开。待用户定遥测 / HeyGen 登录两项。完整记录在视频 PRD 附录 D 与当日日志。**别在仓库根目录 `hyperframes init`**（会生成 AGENTS.md / CLAUDE.md）。
- **合并方案（2026-12-08 下午，未拍板）**：建议「ZCode 出工程、工作台管账 + 预览 + 渲染 + 闸门」——平台不自研制作循环，只调 HyperFrames CLI 的确定性命令，渲染放独立 worker，工程目录当交接物；依据、要防的坑与待拍板项见当日日志。
- 视频稿沿用图文纪律：拍板点（选题复用 / 脚本 / 样片 / 发布前人工确认）、只读闸门（增 AI 合成标识与素材授权检查项）、手工发布后才登记、量化基线【待确认】。三平台规格与规则全部【待验证】。
- **动效拆解与配方库（2026-12-08，研究侧）**：`docs/research/motion-teardown/`（入口 README，结论看汇总报告）——16 条头部 UP 主视频的拆解卡、71 个手法 + 243 处实例、11 种钩子、8 种结构骨架、节奏基准、两份调研、拆解流水线。**只含文字不含画面**：素材市场模板的许可基本禁止再分发进产品，内置库只能走自研 + 开源 + 企业授权。素材库里的「视频拆解」「动效配方」两类资产怎么入库、先复刻哪些、是否做「拆用户自己提供的视频」均【待确认】，未写素材库代码；不把「从平台下载视频来拆」做成产品能力。再拆新片的流程见该目录 `pipeline/PLAYBOOK.md`；写进卡里的字幕引文和数字必须用全尺寸单帧核对（480p 拼图会读错）。

## 下一轮排期建议（2026-12-09，待拍板）
- 用户思路：文章与视频创作一体；先服务自己这类 AI 博主；关键环节是找对标、模仿对标做内容输出；找爆款靠数据分析；做产品的过程也是素材。
- 现状事实：对标内容只能桥拉后台列表或手工粘贴公众号链接入库，对方阅读量拿不到；初稿 Agent 没有对标工具，初稿不参照样本；原型里的「20 个数据源 + 8 个对标账号」是演示数据，运行库里没有。选题池 0 条。
- 建议（写在 `roadmap.md`「下一轮排期建议」）：M-B1 找对标 · 找爆款 → M-B2 模仿产出 · 文章 → M-B3 模仿产出 · 视频 → M-B4 回流对照；最先做「开发日志进素材库」。多账号 M-A2~A5 与 GEO 联合闭环建议后置。
- **用户已定（2026-12-09）**：赛道 = AI 博主；视频不收窄平台——一次制作，B 站 / 视频号 / 抖音 / 小红书手工分发（不要再提「视频先主攻公众号 + 视频号」）。据此建议 M-B3 加「一稿多端」、M-B4 扩到四平台回流（待确认）。
- **爆款视频渠道（2026-12-09 调研，全文 `docs/research/爆款视频数据渠道-调研-2026-12-09.md`）**：没有合规渠道能自动采下四个平台上别人的爆款视频。开放程度 B 站 > 抖音 > 小红书 > 视频号（视频号无公开榜单、无网页详情页、无对外接口）。商业数据平台不卖视频文件、不覆盖全部四平台、价格不公开、数据是预估且禁止外传。开源下载工具属灰色：MediaCrawler 已于 2026-12-07 永久停更删码，bilibili-API-collect 于 2026-01-28 收到 B 站律师函后删档。B 站热门与排行接口未登录可读（2026-12-09 实测，搜索与单条详情被拦），但属非公开接口。本机没装 whisper 等本地转写工具，也没有任何视频下载工具；`video-agent-kit` 自带转写（走 ZCode 官方语音识别，不需要 key），未实测。B 站不登录时字幕清单为空（实测），拿字幕要登录态。
- 仍待拍板：找爆款的数据从哪来（订不订第三方 / 要不要让工作台低频读 B 站公开榜单接口）、首批对标账号、每周投入与节奏、多账号与 GEO 线后置与否。拍板前不写 PRD 增补、不开工。

## 平台功能模块规划 v1.7（2026-12-09，待拍板）
- 用户方向（原话「你直接嵌套到我们平台里面去；……统一入口还是一个大模型的对话；他作为一个大脑；里面内嵌agent来分发任务」）：拆脚本做进平台；统一入口 = 对话大脑，内嵌 agent 分发任务。
- 规划稿在 `docs/product/module-plan.md`：大脑只做「听懂 → 派活 → 汇报」，只有五个工具（派活 / 看任务 / 读账本 / 请拍板 / 开面板），没有直接写业务数据的权限；内嵌 agent 按动词分「找 / 拆 / 定 / 写 / 做 / 发 / 盘」，互不调用（沿用「不自研 harness」，只两层）；对话是入口、面板是账本，面板按钮 = 预设话术；拍板用对话里的确认卡，红线由代码守。
- 「链接 → 拆脚本」：新增独立媒体执行器（compose 加 worker：下载工具 + ffmpeg + whisper.cpp；以后渲染也放这里；平台镜像不动）；B 站链接代下、默认只取音频，其余平台收上传文件；拆脚本只需转写稿不需抽帧。ZCode 的 `video-agent-kit` 转写给不了平台用（只在宿主内、靠宿主身份鉴权）。
- 运行版事实（只读探查）：`server.js` 1337 行承载全部路由与进程内任务；`llm.js` 不支持流式、无跨请求会话；agent 上限 8 轮、并发 2；镜像 `node:22-alpine` 无 ffmpeg / python；无文件上传接口；`topics.run_id` 与 `agent_runs` 已能追到运行。
- 排期改排为 C1 对话大脑 + 拆解首切片 → C2 接入现有能力 → C3 找对标·找爆款 → M-B2 → M-B3 → M-B4；估量均【估算，未验证】。
- **已拍板（2026-12-09）**：「先按照这个来开发」——按 v1.7 开发，先做 C1；大脑权限、取视频范围（仅 B 站代下、默认只取音频）、转写通道（本地 whisper.cpp，工具与模型安装视为已获批）、面板收法均按建议值，要偏离先问。**GEO 联动整块挂起**（原话「geo那块的东西都先不管挂起；很可能不会跟geo联动了」）：M2 与交接单 up / reflex 不再排期，已有代码保留不删；共享契约不动；多账号是否后置仍待定。
- **C1 第一步工具链已跑通（2026-12-09）**：yt-dlp 2026.12.06 + whisper.cpp **v1.9.2**（v1.9.3+ 无 Windows 预编译包，钉死；CLI 是 `whisper-cli.exe`）+ base-q5_1 / small-q5_1 模型，全在 D:/AI/cs-tools/ 不进仓库。模型从 hf-mirror.com 的 ggerganov/whisper.cpp 路径直连下（ggml-org 路径 404，huggingface.co 对代理出口 401，429 退避 20s 重试即过）。**B 站代下三坑**：国内 upos 镜像 DNS 层被拦且代理 567，必须循环 -g 重取直链直到 akamaized；akamaized 拒全量 GET，必须 UA+Referer+Range 分段；API 直连可用、-g 要挂代理。口播抽检已完成（罗翔说刑法视频）：small-q5_1 拆脚本够用（骨架 / 句序可读），错字集中在同音字（尸骨→诗骨、罪刑法定→罪行法定），平台内加一步 GLM 纠错 + 繁转简即可，不上 medium。下载配方固化为「每段落盘验大小再拼接」（命令替换接二进制会丢 null 字节）。C1 第一步完成，第 ② 步「按钮版拆解」进平台。详见当日日志。
- 仍待拍板：找爆款的数据来源（订不订第三方 / 要不要低频读 B 站公开榜单接口）、首批对标账号（四个平台 5–10 个）、每周投入与节奏、多账号 M-A2~A5 是否后置。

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
