# 部署与运维（0.4.41）

## 1. 前置

- Docker 29+ / Docker Compose v2+，Linux 容器。
- Docker 文件统一在 `docker/` 目录：`Dockerfile`、`docker-compose.yml`、`Dockerfile.dockerignore`；构建上下文仍是仓库根目录。
- 数据目录：`app/data/`（数据库 + 媒体），首次导入后在宿主机生成。
- 源数据目录默认：`D:\千智启源\BaiduSyncdisk\千智启源\自媒体运营`，只读。

## 2. 首次部署

```bash
cd D:\AI\ContentStudio

# 1) 导入真实数据（宿主机执行，写入 app/data）
cd app
npm ci
node scripts/import-wechat.mjs
node scripts/backup.mjs
cd ..

# 2) 构建镜像（版本号取自 docker/docker-compose.yml，与根目录 VERSION 一致）
docker compose -f docker/docker-compose.yml build

# 3) 启动
docker compose -f docker/docker-compose.yml up -d
docker compose -f docker/docker-compose.yml ps
curl http://127.0.0.1:8787/api/health

# 4) 冒烟（不要直接对着真实实例跑，见下）：在镜像的临时容器里跑，跑完自动清理
cd app && npm run smoke:docker && cd ..
```

打开 <http://127.0.0.1:8787>。

> **冒烟只能在这两种地方跑**：镜像的临时容器里（`cd app && npm run smoke:docker`，测的就是要发的镜像），或宿主机的临时副本（`cd app && npm run smoke`）。冒烟会经接口写库（新建会话、刷新热点流、建临时稿），**不要**对着真实实例直接 `node scripts/smoke.mjs`——0.4.41 之前是「隔离实例挂真实数据卷」跑的，测试会话、热点条目都落进过生产库，新副本起来后 60 秒内还可能被定时任务带起一次全量取数。
>
> `npm run smoke`（`scripts/smoke-isolated.mjs`）做的事：拷一份真实库到临时目录 → 起服务前关掉定时任务（否则新副本 60 秒内会自己跑全量取数）→ 桥指向死端口、环境里的密钥不传 → 开跑前先过静态检查 → 跑完 `smoke.mjs` → 停服务并删临时目录。一个如实的边界：在设置面板里存过的凭据在库里，副本里也就有，所以桥一律指向死端口，冒烟用例也不触发推送和取数。

## 2.5 一键启动（日常，0.4.24 起；0.4.41 改为四步）

双击 `scripts/start-contentstudio.cmd`，按顺序拉起 **Docker daemon → 构建镜像 → 容器 → 宿主机桥**，幂等（已运行的组件自动跳过），最后自动打开工作台。适用于日常开机后恢复服务。所有启动/运维类 `.cmd` 统一放在仓库根目录的 `scripts/`；应用内部 `.mjs`（`npm run import/backup/smoke/check/doctor` 等）仍在 `app/scripts/`。

- **每次都构建镜像**（0.4.41 起）。构建上下文不含 `app/data` 和 `node_modules`，没改代码时走缓存只要几秒；改了就自动重建。此前只在镜像不存在时才构建，代码更新而版本号没动时容器会一直跑旧镜像。
- **媒体桥只在装了媒体工具的机器上启动**：脚本先找 `MEDIA_TOOLS_DIR`（默认 `D:\AI\cs-tools`），找不到就跳过并说明「这台机器做不了拆」。公众号桥两台机器都起。
- 桥无法容器化（依赖宿主机 opencli / Chrome 扩展登录态 / 网盘路径），只能与容器并列启动，故脚本把两者串在一起。
- 脚本为纯 ASCII、CRLF 行尾：cmd.exe 会按 ANSI 代码页预读 `.cmd`，中文提示即使 `chcp 65001` 也会乱码；`.gitattributes` 已把 `*.cmd` 固定为 CRLF，`app/scripts/check-modules.mjs` 会检查编码、行尾，以及注释行里有没有 `< > | &`（注释里的重定向符照样会被执行）。
- 页面运营页红条「后台会话服务未启动/不可达」指的就是公众号桥；桥起来后若仍提示未登录，是 Chrome 扩展会话问题——启动 Chrome + 扩展，在运营页点登录扫码即可（见 §13.3）。
- 停止容器仍用 `docker compose -f docker/docker-compose.yml down`。

## 2.6 自检（0.4.41 起）

两台机器的环境不一样——一台有 Docker Desktop、公众号桥和媒体工具，另一台只有代码。出问题时先跑体检，不要靠猜：

```bat
scripts\doctor.cmd                :: 逐项打印，每条带「怎么修」；双击运行窗口会停住
scripts\doctor.cmd --json         :: 机器可读
cd app && npm run check           :: 只做静态检查：模块图、版本号、脚本编码、技能白名单
```

`doctor` 查：代码（静态检查、未提交改动、版本标签）→ Docker（daemon、镜像是否存在、是否比代码旧、容器状态）→ 平台（在跑的版本、运行方式、库大小、最近备份、残留任务、每日任务上次结果、模型 / 公众号 / 封面 / 禁字表 / 赛道词表）→ 宿主机桥（公众号桥、媒体桥及其工具）→ 凭据（`.env` 只看键名，不打印值）→ 本机代理 → 开机自启项。

- **只读**：不改配置、不启停任何进程。
- **严重级别分场景**：「这台机器没配桥 / 没装媒体工具」是已知差异，报 WARN；平台不在线、镜像缺失、容器用的不是当前版本才是 FAIL。退出码：有 FAIL 为 1。
- 平台没在跑时库内状态查不了（库被服务进程独占），如实标 SKIP，启动后重跑。
- 库内状态来自 `GET /api/system/status`（0.4.41 新增，需登录口令时同样要口令）。

## 3. 数据卷

`docker/docker-compose.yml` 把仓库根目录的 `app/data` 挂到容器 `/data`：

```
app/data/contentstudio.db     SQLite（WAL）
app/data/media/<id>/          封面与正文插图
app/data/import-report.json   最近一次导入报告
app/data/backups/<时间戳>/    备份
app/data/logs/YYYY-MM-DD.log  结构化运行日志（按天，0.4.25 起）
```

换机器时复制整个 `app/data` 即可；`data/` 不进镜像。

## 3.5 日志与排障（0.4.25 起）

零依赖的轻量结构化日志（`app/lib/logger.js`），**stdout + `app/data/logs/` 按天落盘**双输出；compose 已给容器 stdout 配 `json-file` 轮转（10m × 3）。

- **格式**：单行 JSON，字段 `ts`(UTC ISO) / `level` / `trace` / `msg` / `ctx`。敏感字段（apiKey / token / authorization / 密码）自动打码；URL query 不落盘。
- **分级**：`CS_LOG_LEVEL` 控制，`debug < info < warn < error`，默认 `info`。`warn/error` 同时写 stderr。
- **trace 贯穿**：每个 API 请求由 `traceMiddleware` 分配/继承 `X-Request-Id`（响应头回传，用户报障时提供即可定位）。agent / pipeline 任务把这个 trace 存进 `agent_runs.trace_id` / `pipeline_runs.trace_id`，因此「一条日志行 → 一个任务 → 一次 LLM/微信调用」可串联穿透；异步链由 Node AsyncLocalStorage 自动继承。
- **记录点**：所有 `/api/` 请求的 method/path/status/耗时/IP（health 与静态资源降噪不记）；错误中间件记路径+状态+堆栈；`llm` 调用成败与 token 用量、`net` 网络失败与代理重试、`wechat` 接口 errcode（含 48001/40164）均落日志。
- **业务追溯**：Agent / 一键成稿 / 同步任务的完整步骤、结果、错误、用量仍在 DB 的 `agent_runs` / `pipeline_runs` / `wechat_sync_runs`，与日志文件互补。
- **排障命令**：`docker compose -f docker/docker-compose.yml logs -f contentstudio` 看 stdout；`type app\data\logs\contentstudio-YYYY-MM-DD.log | findstr "ERROR"`（或本机 `grep`）查错误；拿用户给的 `X-Request-Id` 过滤同一请求全链路。

## 4. 认证

默认无认证，且端口只绑 `127.0.0.1`，只适合本机。对局域网/公网开放前：

1. 把 `docker/docker-compose.yml` 的 `ports` 改为 `"8787:8787"`（或反代只转发）；
2. 取消 `AUTH_USER` / `AUTH_PASS` 注释并设置强密码；
3. 前置反向代理 + HTTPS，不要直接暴露 8787。

`/api/health` 不受认证保护，供容器健康检查；`/api/admin/backup` 受认证保护。设置认证后，`backup.mjs` 需带同样环境变量。

## 5. 更新数据

### 5.1 新文章与发表事实（首选：运营页「从微信同步文章」，0.4.6 起）

数据权威级见架构文档 ADR-8：**微信会话取数为第一信息源**。新文章入库、发表日期校正，首选运营页按钮（不用停容器、不用跑 CLI）：

> 运营页 → 「从微信同步文章」→ 首次填一次本账号昵称 → 桥拉全量已发清单 → 新文章自动入库、日期按微信实际刊出时间校正

前置：宿主机桥在线（`scripts/start-mp-bridge.cmd`）+ 后台已登录（未登录会引导扫码）。新文章正文与类型/话题等编辑元数据，跑一次 §5.2 的本地导入即可补齐（`source='wechat-api'` 的稿件不会被索引日期覆盖）。

### 5.2 本地导入（补编辑元数据 / 窗口外历史 / 索引外文章）

公众号后台导出 CSV / 文章更新后：

```bash
cd D:\AI\ContentStudio
docker compose -f docker/docker-compose.yml stop   # 避免导入时与容器争 SQLite 锁
cd app
node scripts/import-wechat.mjs      # 按 title_norm 幂等 upsert，不会重复建稿
node scripts/backup.mjs
cd ..
docker compose -f docker/docker-compose.yml start
curl http://127.0.0.1:8787/api/health
```

导入报告在 `app/data/import-report.json`，会列出无全文、无日期、无指标的具体篇目；不要用 0 或猜测值补齐。

**状态判定原则（ADR-8 微信优先，用户 2026-11-17 强调）**：导入器不再从索引备注文字猜「草稿/发表」——「已推草稿箱」这类工作状态曾被误判为 draft（#67）。导入只认：有发表日期=published、未来日期=scheduled、下架=archived；是否真正发表以微信已发清单为准，由同步任务（`runWechatArticleSync`）校正。

## 6. 备份与恢复

备份由**服务进程内**执行（Windows 数据卷上外部进程无法同时打开 SQLite）：

```bash
cd app
node scripts/backup.mjs      # 调 /api/admin/backup；DB 在线备份 + media 复制；默认保留 7 份
```

如果服务未启动，脚本会自动退化为离线 `VACUUM INTO`。备份在 `app/data/backups/<时间戳>/`，包含 `contentstudio.db` 与 `media/`。

恢复：`docker compose -f docker/docker-compose.yml down`，用备份中的 `contentstudio.db` 与 `media/` 覆盖 `app/data/`，再 `docker compose -f docker/docker-compose.yml up -d`。

## 7. 发布与回滚

版本映射与版本号口径见 `release-map.md`。每次发版：

1. 六处版本号一起改成新版本：根目录 `VERSION`、`app/package.json`、`app/package-lock.json`、`docker/Dockerfile` 的 `APP_VERSION`、`docker/docker-compose.yml` 的 `image` 与 `APP_VERSION`；
2. `cd app && npm run check`——静态检查会核对六处是否一致；
3. 在 `release-map.md` 登记；
4. `docker compose -f docker/docker-compose.yml build`；
5. 镜像里冒烟：`cd app && npm run smoke:docker`——库副本挂进这个镜像的临时容器，在容器里跑完自动清理。**不要** `docker exec` 进正式容器跑冒烟：正式容器挂的是真实数据卷，冒烟会直接写生产库；
6. `docker compose -f docker/docker-compose.yml up -d`，健康检查（`/api/health` 的版本应是新版本号）+ `scripts\doctor.cmd`；
7. 提交后打 annotated tag：`git tag -a v<版本> -m "说明"`。

回滚镜像到上一 tag；数据回滚用备份。禁止用 `latest` 覆盖发布。

**两台机器协作时**：镜像只在构建它的那台机器上，不随 git 同步。另一台 `git pull` 之后必须重新构建（一键启动脚本每次都会构建），否则容器里跑的还是旧代码——`doctor` 的「平台在跑的版本与代码不一致」「镜像比代码旧」两条就是查这个的。

## 8. 已知缺口

- 78 条记录中 3 篇无发布日期（#62 / #69 / #75），界面显示「日期未登记」；不猜日期。
- 76 篇已发布中 42 篇有阅读指标（55.3%），其余需从公众号后台补；导入报告列出缺口。
- 站外平台（X / Reddit / Discord / YouTube 等）未接真实 API，素材页只显示状态与限制，不展示虚构内容。
- 小红书只有 1 篇历史内容数据；平台规则仍待验证。
- `node:sqlite` 在 Node 22 仍标 experimental；升级 Node 前先跑冒烟与备份。

## 9. 模型配置（0.2.0 起，0.3.0 扩展为连接设置）

Agent 执行器走 OpenAI 兼容协议，配置有三种入口，优先级从高到低：

1. **界面配置**：右上角「设置」→ 服务商 / Base URL / 模型名 / API Key。保存后立即生效，不需要重启容器。
2. **环境变量**：在 `docker-compose.yml` 的 `environment` 里设 `LLM_API_KEY`（通用）或对应服务商的变量（`DEEPSEEK_API_KEY` / `GLM_API_KEY` / `OPENAI_API_KEY` / `MOONSHOT_API_KEY`）。
3. **默认值**：`app/config/agents.json` 里的 `providers`。

切换模型只改这三项，不改代码。密钥存在容器内 SQLite（`settings.agent.api_key`），接口只回显尾 4 位。

跑一次任务：

```bash
# 选题（读历史文章 + 抓热搜 → 写 3 张选题卡）
curl -X POST http://127.0.0.1:8787/api/agent/run \
  -H 'Content-Type: application/json' -d '{"skill":"topic"}'

# 查进度
curl http://127.0.0.1:8787/api/agent/runs/<run_id>
```

界面上：选题页「生成选题」、创作页「写正文」/「一键成稿」。0.3.0 起右上角「连接设置」把模型、代理、封面、公众号四段放在一起，可一键「检测全部连接」。

## 10. 补齐公众号指标

```bash
cd app
node scripts/fetch-wechat-metrics.mjs --dry-run              # 只看能补多少
node scripts/fetch-wechat-metrics.mjs                        # 补历史缺口
node scripts/fetch-wechat-metrics.mjs --recent --days=14      # 刷新最近 14 天
```

取数与写库逻辑只在 `app/lib/wechat.js` 一份，CLI 与服务端的 `/api/wechat/sync` 共用。凭据来源：`.env`（compose 注入）、环境变量 `WECHAT_APPID` / `WECHAT_APPSECRET`、设置面板，或 `~/.wx-gzh-credentials.env`。

**若报 40164**：到公众号后台「设置与开发 → 基本配置 → IP 白名单」，把错误信息里的 IP 加进去再重试。脚本只更新 `reads / shares / favorites`，不动标题与正文；公众号接口不提供单篇关注数，`follows` 保持原值。

## 11. 故障排查

| 现象 | 处理 |
|:--|:--|
| 页面 401 | 设置了 `AUTH_PASS`，用配置的账号密码登录 |
| `/api/health` 失败 | `docker compose -f docker/docker-compose.yml logs -f contentstudio`，确认 `/data` 可写 |
| 封面 404 | 检查 `app/data/media/<文章id>/` 是否随数据卷挂载 |
| 导入后数量翻倍 | 不要手动改标题；重跑导入按 `title_norm` 去重，若已重复用备份恢复后重导 |
| 搜索无结果 | 运营页搜索按标题 / 类型过滤，清空输入即可 |
| 40164 IP 白名单 | 在公众号后台把错误信息里的出口 IP 加入白名单，再到「连接设置」点检测（本机 `115.193.188.224` 已于 2026-11-15 放行） |
| 48001 数据接口未授权 | 该 AppID 是未认证的个人主体订阅号，微信不向个人主体开放数据统计 / 发布 / 评论接口（个人主体无法微信认证，详见 §12.3）。草稿箱 / 素材不受影响；运营数据走后台导出 CSV，流水线自动降级 |
| OpenAI 接口超时 | 确认宿主机 7892 代理在运行；容器内走 `host.docker.internal:7892` |
| 草稿箱丢图 | 正文图片会经 `media/uploadimg` 换成微信域名；本地 `/media` 外链在微信里不显示 |
| 拉了代码，页面还是旧的 | 容器里的镜像没重建。`docker compose -f docker/docker-compose.yml up -d --build`；一键启动脚本每次都会构建。`scripts\doctor.cmd` 会直接报「平台在跑的版本与代码不一致」 |
| 任务一直停在「进行中」 | 多半是平台重启时任务还在跑留下的残留。重启容器会自动标为「已中断」（0.4.41 起）；`doctor` 会报出挂了多久 |
| 每日自动取数没跑完 | 多半是公众号桥没在跑或登录态过期。运营页手动点一次「一键更新数据」看报错；需要时重新扫码。`doctor` 会带上次的结果原文 |
| 点「拆这条 / 转选题」提示模型未配置 | 这两个动作需要模型。右上角「设置 → ① 写作模型」填好再点；容器方式也可以用 `.env` 的 `GLM_API_KEY`，改完要重启容器 |
| 「拆」任务失败，提示媒体桥不可达 | 这台机器没装媒体工具（yt-dlp / whisper / ffmpeg）或媒体桥没起。到装了工具的那台机器上做，或 `scripts\start-media-bridge.cmd` |
| 页面打不开，提示「页面没能加载」 | 多半是某个模块的 import 写错了。`cd app && npm run check` 会指出是哪个文件、缺哪个导出 |
| `node server.js` 直跑时桥连不上 | 直跑不读 `.env`，桥地址默认是容器里的 `host.docker.internal`。启动前 `set MP_BRIDGE_URL=http://127.0.0.1:19826` 与 `set MEDIA_BRIDGE_URL=http://127.0.0.1:19827` |

## 12. 外部通道与一键成稿（0.3.0）

### 12.1 本机凭据

仓库根目录 `.env`（已被 `.gitignore` / `docker/Dockerfile.dockerignore` 排除）由本机已有凭据自动生成，compose 通过 `env_file` 注入容器，不进镜像：

```
GLM_API_KEY=...            # 智谱：默认写作模型 glm-4-flash + 封面 cogview-3-flash
WECHAT_APPID=...           # 公众号
WECHAT_APPSECRET=...
OPENAI_API_KEY=            # 可选：填了就用 ChatGPT 写稿 / 出图
```

优先级：设置面板 > 环境变量 / `.env` > 本机凭据文件 > `agents.json` 默认值。密钥只在本机 SQLite 或环境变量里，接口只回显尾 4 位。

### 12.2 代理

`app/lib/net.js` 只对配置的境外域名走代理（默认 `api.openai.com`、`chatgpt.com`、`api.deepseek.com`），微信与智谱直连，保证出口 IP 稳定。容器内默认 `http://host.docker.internal:7892`，由 `extra_hosts: host.docker.internal:host-gateway` 解析到宿主机；本机直接跑用 `http://127.0.0.1:7892`。在设置面板改代理地址即时生效，不必重启。

**封面通道与 opencli（0.4.11，ADR-8 同原则）**：设置面板「封面通道」三选——
- `ChatGPT（浏览器会话·opencli，无需 Key）`：桥 `POST /chatgpt-image` 驱动 Chrome 已登录的 chatgpt.com（临时会话，不进历史）生成封面，图片落平台数据卷后走既有封面管线。**前置**：Chrome 桥在线 + chatgpt.com 已登录；生成耗时 30~120 秒。chatgpt.com 为非官方契约接口，改版时按实际 XHR 核对；
- `ChatGPT / OpenAI`（官方 API，需 `OPENAI_API_KEY`，走 7892 代理）；
- `智谱 CogView`（`GLM_API_KEY`，直连）。
自动模式维持「有 OpenAI Key 用官方 API，否则智谱」；想走浏览器会话请显式选 chatgpt。

### 12.3 白名单与数据接口权限（2026-11-15 实测）

- **IP 白名单已放行** `115.193.188.224`：`access_token`、永久素材上传、草稿箱新增/更新/列表均实测成功，重复推送走 `draft/update`，不会堆重复稿。
- **数据统计接口未授权**：`getarticlesummary` / `getarticletotal` / `getusersummary` / `getuserread` / `getusershare` 一律返回 `48001 api unauthorized`。这是账号侧权限，不是代码、凭据、白名单或代理问题——同凭据的素材接口 `get_materialcount` 正常返回。2026-11-15 用 `getaccountbasicinfo` 复核：账号为订阅号（`account_type=1`）、个人主体（`principal_type=0`）、未认证（`wx_verify_info` 全 false）。微信官方文档明确「仅企业主体已认证账号可调用」且「2025 年 7 月起个人主体账号的调用权限被回收」；个人主体无法做微信认证，因此这类接口不会因等待而自动开放。要官方实时取数，只能变更为企业主体并完成微信认证。换任何调用工具（CLI / SDK / 浏览器）都绕不过服务端按 AppID 的权限判定。
- **应对**：运营数据主通道 = 公众号后台会话（opencli + 现成 skill 脚本）+ 网盘/平台双写 CSV；官方 datacube / freepublish 对个人主体永久 48001，不再作为运营页拉取按钮的在线通道。运营页「从后台刷新数据」跑全部、「拉取发表记录」只跑发表记录、「拉取最近 7 天 / 补历史缺口」跑约 30 天窗口的每日数据；「导入最新导出数据」「上传 CSV」用于补窗口外的历史缺口。一键流水线第四步遇到 48001 仍自动降级 CSV 并如实标注来源。

### 12.4 使用

- 创作页 → 选一篇草稿 → 「一键成稿」勾选步骤（默认四步全选）→ 开始执行，弹层逐步显示结果。
- 单步：「写正文」「生成封面」「推草稿箱」「复核草稿箱排版」（只读审计线上草稿是否残留 Markdown 标记）；运营页「从后台刷新数据」「拉取发表记录」「拉取最近 7 天」「补历史缺口」都走后台会话通道，未登录自动弹二维码；「导入最新导出数据」「上传 CSV」走本地 CSV。
- 右上角「连接设置」→「检测全部连接」：真实跑一次模型调用、检查封面 Key、只读探测公众号接口。
- 运营页顶部会显示已发现的导出类别、上次导入时间；导入后刷新「近 7 天运营走势」「阅读来源」「关注来源」。

### 12.5 接口

| 接口 | 用途 |
|:--|:--|
| `GET /api/connections` | 四段连接状态总览 |
| `POST /api/connections/test` | 检测 model / image / wechat |
| `POST /api/settings` | 保存代理、封面、公众号设置 |
| `POST /api/covers/generate` | 生成封面并写回稿件 |
| `GET /api/covers?article_id=` | 封面生成历史 |
| `POST /api/wechat/push-draft` | 上传素材 + 新增/更新草稿 |
| `GET /api/wechat/drafts` | 后台草稿列表 + 本站推送记录 |
| `POST /api/wechat/sync` | datacube 文章与用户数据回写（需账号具备数据统计权限） |
| `POST /api/wechat/delete-draft` | 撤回公众号草稿箱里的一条，本站记录标 `deleted` |
| `GET /api/metrics/sources` | 列出数据卷里已发现的后台导出 CSV |
| `POST /api/metrics/import` | 导入后台导出 CSV（`dry_run` / `overwrite`） |
| `POST /api/metrics/import/upload` | 前端直接上传 CSV 文件内容导入 |
| `POST /api/pipeline/run` | 一键成稿（异步） |
| `GET /api/pipeline/runs/:id` | 流水线逐步进度 |

Agent 工具也暴露了 `generate_cover` / `push_wechat_draft` / `list_wechat_drafts` / `fetch_wechat_metrics`，`deliver` 任务可以像在 zcode / WorkBuddy 里一样用对话方式逐步调用；工具白名单仍按 skill 授权。

### 12.6 后台导出 CSV 通道（0.3.1）

支持九类文件，自动取 mtime 最新的一份：`发表记录.csv`、`文章累计.csv`、`文章明细.csv`、`每日总览.csv`、`阅读来源.csv`、`关注来源.csv`、`文章转化.csv`（单篇详情）、`文章评论.csv`、`投流记录.csv`。

```
# 宿主机执行：把后台最新导出复制进容器能读到的数据卷
cd app
node scripts/collect-csv.mjs          # 默认源目录：自媒体运营/wx公众号/运营/数据（含「每日数据」子目录）
#   WECHAT_CSV_DIR=<别的目录> node scripts/collect-csv.mjs

# 然后在工作台「运营」点「导入最新导出数据」，或：
curl -X POST http://127.0.0.1:8787/api/metrics/import -H 'Content-Type: application/json' -d '{"dry_run":true}'
curl -X POST http://127.0.0.1:8787/api/metrics/import -H 'Content-Type: application/json' -d '{}'
```

也可以不复制文件，直接在运营页「上传 CSV」多选这九个文件（单次最多 12 个、每个不超过 2MB）。数据卷位置：`app/data/import/`，已被 `.gitignore` 排除。

**口径保护**：默认只填补 `reads IS NULL` 的文章，不覆盖已有累计指标，避免新旧导出口径不同把历史数字改小；需要强制刷新时传 `overwrite: true`。`发表记录` 只补空的 `msgid` 与发表日期，不改稿件状态。每日明细、总览、来源分布按唯一键 upsert，可重复导入。解析与写库只有一份实现：`app/lib/metrics-csv.js`；文件名与「取最新」规则在 `app/lib/csv-sources.js`，全量导入脚本 `import-wechat.mjs` 与运行版接口共用。

### 12.8 对标账号内容通道（0.4.2）

素材页「对标账号」板块，两条通道落同一张表（url 幂等去重）：

| 通道 | 入口 | 拿到什么 | 依赖 |
|:--|:--|:--|:--|
| 桥拉列表 | 素材页「拉取最新」/ `POST /api/benchmark/accounts/:id/pull` | 对标号已发文章列表：标题 / 链接 / 发布时间（每账号最新 20 篇，正文按需补抓） | 后台桥在线 + 已登录（借用后台「查找文章」内部接口，非官方契约，**频控严格**：批间 700ms、连续失败即停、错误 ret=200013 明确提示） |
| 手动导入 | 「粘贴链接导入」/ `POST /api/benchmark/import-url` | 标题 / 账号名 / 发布时间 / **正文**（抓公开文章页） | 只接受 `mp.weixin.qq.com` 域（SSRF 防护）；页面被微信环境校验拦截时如实报错 |

账号管理：`GET/POST /api/benchmark/accounts`、`DELETE /api/benchmark/accounts/:id`（连文章级联删）；fakeid 桥在线时自动解析、离线可先登记名称，首次拉取自动补。Agent 侧只读工具 `list_benchmark_articles` 已加入选题技能白名单。

**能力边界（如实）**：对方阅读量 / 分享 / 粉丝数据在微信客户端外拿不到，本通道不做任何估算；对标对比只做内容结构层面。内部接口可能随微信改版失效——排查方式同 §13.5：用 `opencli browser <session> network` 抓真实 XHR 核对路径。

### 12.7 发布记录、单篇详情与存储说明（0.3.2）

同一 AppID 下 `freepublish/batchget`（发布记录）、`freepublish/get`（单篇详情）、`comment/list`（评论）同样返回 `48001`；`draft/batchget`、`draft/get`、`material/*` 正常。因此这两项能力也是**后台会话优先 + CSV 兜底**：运营页「拉取发表记录」已改走 opencli 桥的 `fetch_publish.py`，不再使用官方接口；下面的旧接口保留给脚本/外部调用，个人主体会如实降级：

| 动作 | 入口 | 在线通道 | 降级 |
|:--|:--|:--|:--|
| 拉发表记录 | 运营页「拉取发表记录」→ `POST /api/metrics/mp-refresh {scope:'pub'}` → 桥 `fetch_publish.py` | 后台会话（opencli）→ 网盘/平台双写 → 入库 | 桥未启动 → 页面提示启动桥；更早缺口用「导入最新导出数据」补 CSV。`POST /api/publications/pull` 旧通道保留，48001 → CSV 并标注来源 |
| 拉单篇详情 | 单篇表现「查看」→ 弹层「重新拉取这一篇」 / `POST /api/articles/:id/detail/pull` | `freepublish/get` 取正文与原文链接 | 48001 / 无 msgid → 刷新 CSV 后返回聚合详情 |
| 查看单篇详情 | `GET /api/articles/:id/detail` | 聚合 `articles` + `article_details` + `wechat_publish_records` + `metrics_daily` + `article_comments` + 封面 + 草稿 | 只读，不依赖在线接口 |

九类导出新增落库位置：`发表记录.csv` → `wechat_publish_records`（含未匹配到本地文章的记录）；`文章转化.csv` → `article_details`（完读率、平均阅读时长、点赞在看、分享回流阅读等）；`文章评论.csv` → `article_comments`；`投流记录.csv` → `promotion_records`。业务发布登记表 `publications`（D-1 闸门 + 人工确认）语义不同，保持独立。**`文章转化.csv` 是单篇快照，只用于填补 `articles.reads` 的空缺，即使 `overwrite:true` 也不覆盖已有累计值**。

**存储形态**：结构化数据全部在 **SQLite 数据库**（Node 22 内置 `node:sqlite`），运行文件为 `/data/contentstudio.db`，经 `./app/data:/data` 卷持久化，容器内路径与宿主机 `app/data/contentstudio.db` 是同一份；配置存 `settings` 表，凭据只在本机 `.env`（不入库）。**本地文件**仅用于非结构化资产：封面与媒体文件 `app/data/media/`、后台导出原件 `app/data/import/`、导入报告 `app/data/import-report.json`、备份 `app/data/backups/`。备份走 `POST /api/admin/backup`（服务进程内在线备份，不要外部进程直接复制运行中的 SQLite）。

## 13. 公众号后台会话通道 + 网盘/平台双写（0.4.0）

### 13.1 为什么需要它

该号是**个人主体订阅号**，官方 `datacube` / `freepublish` / `comment` 接口永久 `48001`，且个人主体无法做微信认证。唯一能取到全量数据的通道是**已登录的 mp 后台浏览器会话**（后台页面自己的 ajax 接口）。平台跑在 Docker 内，opencli 与登录态在宿主机 Chrome 里，因此需要一个宿主机桥。

**不导出、不保存 cookie**：登录态始终由用户 Chrome 保管；桥只借用会话执行后台页面里的请求，token 仅临时用于拼 URL。

### 13.2 唯一真源与分工

| 层 | 位置 | 职责 |
|:--|:--|:--|
| 取数脚本（唯一真源） | 网盘 `自媒体运营/wx公众号/运营/skills/wx-data-daily/scripts/` | `fetch_web.py`（总览/关注来源/阅读来源/文章累计/文章明细/投流记录）、`fetch_publish.py`（发表记录）、`fetch_comments.py`（文章评论），按既有口径增量 upsert |
| 补充一类 | `app/scripts/mp-bridge.mjs` 的 `fetchDetails()` | 现成脚本未覆盖「文章转化」：从后台单篇详情页内嵌 `articleData` 提取完读率/阅读时长/点赞在看/分享回流，按 msgid 与旧 CSV 合并 |
| 宿主机桥 | `app/scripts/mp-bridge.mjs`（端口 19826） | 登录态检测、打开扫码页并回传二维码、编排取数、**双写复制** |
| 平台侧 | `app/lib/mp-bridge.js` + `server.js` 三个路由 | 转发桥调用，成功后复用 `importMetrics()` 写 SQLite |
| CSV 解析 | `app/lib/csv-sources.js` 的 `parseCsv` | 全项目唯一解析器，写库 / 导入脚本 / 宿主机桥共用 |

**双写约定**（用户要求「本地和平台各一份，慢慢往平台迁移」）：脚本输出直接写网盘 `数据/每日数据/`（本地一份，会同步到另一台电脑），再由桥 `discoverSources()` 取最新九类复制到 `app/data/import/`（平台数据卷一份），两份内容完全一致。平台随后写库。

### 13.3 启动（守护模式，0.4.12 起无需手动）

**桥为何不在 Docker 里**：桥的全部能力锚在宿主机三件套——opencli CLI（Windows .cmd，取数脚本经 `subprocess` 调用）、Chrome 扩展登录态、宿主机 Python/网盘路径；容器里没有这三样，也没有可直连的 opencli 守护端口。硬做「桥容器」只是把 opencli 调用挪到宿主机另一个常驻代理层，复杂度 +1、能力 +0，故桥保留在宿主机、以**受管理守护模式**常驻。

**已配置（一次到位）**：
- `scripts/start-mp-bridge.cmd` = 守护模式：崩溃 5 秒自动重启，日志 `%APPDATA%\ContentStudio\mp-bridge.log`（配合 `scripts/start-contentstudio.cmd` 一键拉起容器 + 桥）
- 开机自启：启动文件夹 `shell:startup\ContentStudio-MPBridge.cmd`（登录时最小化窗口拉起守护，无需管理员；卸载删该文件即可）

日常**不需要任何手动操作**。手动排查时：

```bash
# 1) 宿主机：确认浏览器桥在线
opencli doctor                    # Daemon / Extension / profile 全绿

# 2) 桥状态（守护挂了时手动拉起：双击仓库根 scripts/start-mp-bridge.cmd）
curl -H "X-Bridge-Token: <random-32-byte-hex-token>" http://127.0.0.1:19826/health

# 3) 平台：运营页「一键更新数据」（0.4.23 起主路径）
#    未登录 → 自动弹二维码 → 扫码 → 后台取数九类 + 单篇详情 + 评论 → 双写 → 入库
#    → 文章清单与日期校正，7 步清单实时点亮，失败项如实标红
#    低频补漏在「数据工具」下拉里：导入本地导出 / 上传 CSV / 只刷发表记录 /
#    只刷每日数据 / 补历史缺口 / 同步文章清单 / 复核草稿箱排版
#    web 脚本窗口约 30 天，窗口外的历史缺口用「导入本地导出数据」补 CSV
```

接口（均需 `X-Bridge-Token`，默认 `<random-32-byte-hex-token>`）：

| 路由 | 用途 |
|:--|:--|
| `GET /api/metrics/mp-status` | 桥可用性与后台登录态；桥没启动时返回 `available:false`，不算故障 |
| `POST /api/metrics/mp-login` | 未登录时打开扫码页，返回二维码 PNG（data URL） |
| `POST /api/metrics/full-sync` | **一键更新**：202 返回 `jobId`，后台串「取数(all) → 入库 → 文章清单」 |
| `GET /api/metrics/full-sync/:jobId` | 轮询一键更新进度：`phase` / `current` / 7 步 `steps`（`ok:null` 未开始）/ `failed` |
| `POST /api/metrics/mp-refresh` | 单项补拉：`{scope:'all'|'pub'|'web'}` 按范围取数 + 双写 + 写库，返回逐步报告 |
| `POST /api/wechat/audit-drafts` | 复核线上草稿箱排版（只读）：逐条检查残留 `##` / `**` / 孤立 `*`，返回每条问题计数与摘录；底层 `lib/render-check.js` 与推送闸门共用 |

桥的直接路由是 `GET /health`、`GET /status`、`GET /progress`、`POST /login`、`POST /refresh`（同样接受 `scope`）。
`/progress` 是内存态取数进度（`running` / `current` / `done[]`），一键更新每 4 秒轮询它把「正在跑哪一步」显示出来；旧版桥没有该路由时，进度会退化为「取数结束后一次性点亮」。官方 API 的 48001 不再影响页面取数。

### 13.4 换电脑 / 改路径

平台侧默认 `http://host.docker.internal:19826`（compose 已配 `extra_hosts: host-gateway`）。所有路径都可用环境变量覆盖，**不需要改代码**：

| 变量 | 默认值 | 说明 |
|:--|:--|:--|
| `WECHAT_CSV_DIR` | `D:/千智启源/.../运营/数据` | 网盘数据根目录；`MP_CSV_DIR` 可直接指定「每日数据」目录 |
| `MP_SKILL_DIR` | `<数据根目录>/../skills/wx-data-daily/scripts` | 现成取数脚本目录 |
| `MP_IMPORT_DIR` | `<app>/data/import` | 平台数据卷 import 目录 |
| `MP_SESSION` | 自动从 `opencli doctor` 取第一个 connected profile | opencli 会话名 |
| `MP_PYTHON` | `python` | Python 解释器（需标准库即可，无需 requests） |
- For standalone bridge use an explicit random 64-hex token shared with the client; see Host bridge configuration below.
| `MP_QR_DIR` | 系统临时目录 | 二维码截图缓存 |

另一台电脑的最小步骤：① 同步网盘（含 `skills/wx-data-daily` 与 `数据/每日数据`）→ ② 装 opencli 并连 Chrome 扩展 → ③ 设 `WECHAT_CSV_DIR`（盘符不同时）→ ④ 启动桥 → ⑤ `docker compose -f docker/docker-compose.yml up -d` → ⑥ 运营页点「一键更新数据」，首次扫码。结构化数据始终在 SQLite 数据卷里，网盘 CSV 是可读可搬的镜像副本。

### 13.5 边界

- 后台内部接口不是官方契约，微信改版时按 `SKILL.md` 的 Gotchas 用 `opencli browser <session> network` 抓真实 XHR 核对路径。
- 登录态数小时~数天过期，过期后平台会自动弹二维码；Chrome 与扩展需保持在线。
- `get_article_list` 窗口约 30 天且正在退役，历史明细靠 CSV 按键累积；「哪天发了什么」以 `发表记录.csv` 为准。
- `投流记录.csv` 仍是手工台账；`加热订单.csv` 需当前页打开「加热工具」才会自动拉。
- 单篇详情后台只对近期文章有数据，取不到的篇目保留旧 CSV 值，不伪造。

### 13.6 媒体桥（宿主机 media-bridge，0.4.29）

`app/scripts/media-bridge.mjs`（端口 19827，`X-Bridge-Token`，默认 `local-media-bridge-token`）：
B 站链接 → yt-dlp 代下音频（内置 akamaized 直链轮换 + Range 分段验大小配方）→ whisper.cpp small-q5_1 `-l zh`
转写（txt/srt/json 带时间戳），产物落 `app/data/media_samples/<jobId>/`（容器内 /data 可见），一次只跑一个任务。
平台侧经 `lib/media.js` 调用：素材页「爆款样本」页签贴链接 → 202 → 前端 3 秒轮询 `/api/samples/:id/status` 就地入库 →
GLM 纠错+繁转简 → 拆解卡（draft）→ 确认。

- 工具在宿主机 `D:/AI/cs-tools`（yt-dlp、whisper.cpp v1.9.2 + small-q5_1 模型）与 `D:/AI/ffmpeg/bin`，不进仓库不进镜像；
  环境变量 `MEDIA_TOOLS_DIR` / `MEDIA_FFMPEG_DIR` / `MEDIA_BRIDGE_*` / `MEDIA_DATA_DIR` 可覆盖。
- 守护：`scripts/start-media-bridge.cmd`（崩溃 5 秒重启 + 端口防重入，日志 `%APPDATA%\ContentStudio\media-bridge.log`）；
  自启 = 把它的快捷方式放进 `shell:startup`，与 mp-bridge 同套路。
- 红线：仅 B 站链接、低频单任务、默认只取音频；其余平台收用户上传文件（上传接口属 C1 后续块）。


### Host bridge configuration (desktop / Docker)

Desktop launcher generates an independent random token at startup and binds the bridge to loopback. For a standalone Docker-connected host bridge, set the same random 32-byte hexadecimal MP_BRIDGE_TOKEN on the host and in the container environment. Set MP_BRIDGE_BIND_HOST explicitly to a Docker-reachable host IP, and MP_BRIDGE_ALLOWED_HOST to the exact hostname used by the Docker client (normally host.docker.internal). Restrict the host firewall to the Docker network; do not publish the bridge port on an untrusted network. The bridge will not start with an absent or invalid token. Do not put tokens in committed files, logs, shell history, or shared command lines. Restart the desktop services as a pair if one stops. Existing OpenCLI daemons are not restarted by the launcher.
