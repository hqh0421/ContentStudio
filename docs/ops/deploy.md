# 部署与运维（0.2.0）

## 1. 前置

- Docker 29+ / Docker Compose v2+，Linux 容器。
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

# 2) 构建镜像（显式版本）
docker build -t contentstudio:0.1.0 .

# 3) 启动
docker compose up -d
docker compose ps
curl http://127.0.0.1:8787/api/health

# 4) 冒烟
cd app && node scripts/smoke.mjs
```

打开 <http://127.0.0.1:8787>。

## 3. 数据卷

`docker-compose.yml` 把 `./app/data` 挂到容器 `/data`：

```
app/data/contentstudio.db     SQLite（WAL）
app/data/media/<id>/          封面与正文插图
app/data/import-report.json   最近一次导入报告
app/data/backups/<时间戳>/    备份
```

换机器时复制整个 `app/data` 即可；`data/` 不进镜像。

## 4. 认证

默认无认证，且端口只绑 `127.0.0.1`，只适合本机。对局域网/公网开放前：

1. 把 `docker-compose.yml` 的 `ports` 改为 `"8787:8787"`（或反代只转发）；
2. 取消 `AUTH_USER` / `AUTH_PASS` 注释并设置强密码；
3. 前置反向代理 + HTTPS，不要直接暴露 8787。

`/api/health` 不受认证保护，供容器健康检查；`/api/admin/backup` 受认证保护。设置认证后，`backup.mjs` 需带同样环境变量。

## 5. 更新数据

公众号后台导出 CSV / 文章更新后：

```bash
cd D:\AI\ContentStudio
docker compose stop                 # 避免导入时与容器争 SQLite 锁
cd app
node scripts/import-wechat.mjs      # 按 title_norm 幂等 upsert，不会重复建稿
node scripts/backup.mjs
cd ..
docker compose start
curl http://127.0.0.1:8787/api/health
```

导入报告在 `app/data/import-report.json`，会列出无全文、无日期、无指标的具体篇目；不要用 0 或猜测值补齐。

## 6. 备份与恢复

备份由**服务进程内**执行（Windows 数据卷上外部进程无法同时打开 SQLite）：

```bash
cd app
node scripts/backup.mjs      # 调 /api/admin/backup；DB 在线备份 + media 复制；默认保留 7 份
```

如果服务未启动，脚本会自动退化为离线 `VACUUM INTO`。备份在 `app/data/backups/<时间戳>/`，包含 `contentstudio.db` 与 `media/`。

恢复：`docker compose down`，用备份中的 `contentstudio.db` 与 `media/` 覆盖 `app/data/`，再 `docker compose up -d`。

## 7. 发布与回滚

版本映射见 `release-map.md`。每次发版：

1. 改 `VERSION` 与 `docker-compose.yml` 的 `APP_VERSION` / `image`；
2. 在 `release-map.md` 登记；
3. `docker build -t contentstudio:<版本> .`；
4. `docker compose up -d`；
5. 健康检查 + `smoke.mjs`。

回滚镜像到上一 tag；数据回滚用备份。禁止用 `latest` 覆盖发布。

## 8. 已知缺口

- 78 条记录中 3 篇无发布日期（#62 / #69 / #75），界面显示「日期未登记」；不猜日期。
- 76 篇已发布中 42 篇有阅读指标（55.3%），其余需从公众号后台补；导入报告列出缺口。
- 站外平台（X / Reddit / Discord / YouTube 等）未接真实 API，素材页只显示状态与限制，不展示虚构内容。
- 小红书只有 1 篇历史内容数据；平台规则仍待验证。
- `node:sqlite` 在 Node 22 仍标 experimental；升级 Node 前先跑冒烟与备份。

## 9. 模型配置（0.2.0 新增）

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

界面上：选题页「生成选题」、创作页空白稿件的「写初稿」。

## 10. 补齐公众号指标

```bash
cd app
node scripts/fetch-wechat-metrics.mjs --dry-run   # 只看能补多少
node scripts/fetch-wechat-metrics.mjs             # 真写
```

凭据来源：环境变量 `WECHAT_APPID` / `WECHAT_APPSECRET`，或 `~/.wx-gzh-credentials.env`。

**若报 40164**：到公众号后台「设置与开发 → 基本配置 → IP 白名单」，把错误信息里的 IP 加进去再重试。脚本只更新 `reads / shares / favorites`，不动标题与正文；公众号接口不提供单篇关注数，`follows` 保持原值。

## 11. 故障排查

| 现象 | 处理 |
|:--|:--|
| 页面 401 | 设置了 `AUTH_PASS`，用配置的账号密码登录 |
| `/api/health` 失败 | `docker compose logs -f contentstudio`，确认 `/data` 可写 |
| 封面 404 | 检查 `app/data/media/<文章id>/` 是否随数据卷挂载 |
| 导入后数量翻倍 | 不要手动改标题；重跑导入按 `title_norm` 去重，若已重复用备份恢复后重导 |
| 搜索无结果 | 运营页搜索按标题 / 类型过滤，清空输入即可 |
