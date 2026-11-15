# ContentStudio 0.3.0 测试报告

日期：2026-11-15 · 环境：Windows 11 / Docker Desktop / `contentstudio:0.3.0` / Node 22.22 · 访问 `http://127.0.0.1:8787`

## 1. 结论

一键成稿链路（写正文 → 生成封面 → 推公众号草稿箱 → 拉取运营数据）已在运行容器内真实跑通到平台允许的最大范围：**写作与封面全部成功并落库**；公众号草稿箱与数据拉取的代码路径已跑通，被微信平台侧 IP 白名单（`40164`）挡住，错误如实返回且附带需要放行的 IP，不写假数据、不静默跳过。

## 2. 冒烟

`node scripts/smoke.mjs`：**24 项全部通过**（原 17 项 + 新增 7 项）。新增覆盖：文章详情含封面/草稿记录、连接总览四段、流水线四步下发、ChatGPT 代理启用、封面历史、草稿箱接口降级、同步记录与流水线任务记录。

前端静态资源 `/`、`/app.js`、`/agentui.js`、`/views/create.js`、`/views/ops.js`、`/app.css`、`/styles.css` 全部 200；所有 JS 通过 `node --check`。

## 3. 真实链路用例

| # | 用例 | 结果 |
|:--|:--|:--|
| 1 | `POST /api/connections/test` | 模型 `ok`（智谱 glm-4-flash 真实响应）、封面 `ok`、公众号 `ok=false` 且提示含 `115.193.188.224` |
| 2 | 容器内代理链路 | `api.openai.com` 经 `host.docker.internal:7892` 返回 401（链路通，只差 key）；智谱直连 401（链路通）；图片 CDN 经代理兜底解析成功 |
| 3 | 单步生成封面 | 成功：`cogview-3-flash` → `47KB` jpg，落 `data/media/80/`，写回 `articles.cover_path` |
| 4 | 一键流水线（4 步） | `draft` 1143 字 ✅ / `cover` 45KB ✅ / `push` 40164 ❌ / `metrics` 40164 ❌，总状态 `done`，逐步错误可查 |
| 5 | Agent `deliver` 自主调用工具 | `get_article` ✅ → `generate_cover` ✅（产物 `cover`）→ `list_wechat_drafts` ❌ → `fetch_wechat_metrics` ❌，四步都被白名单拦的两步如实汇报 |
| 6 | 模型不调用工具时的兜底 | 任务明确要求「不调用工具」，执行器自动把回复正文写回原稿，`save_draft:ok`，正文 1461 字，`artifacts: draft` |
| 7 | 工具白名单 | 沿用 0.2.0 机制；`topic` / `draft` 仍拿不到封面与公众号工具 |
| 8 | 数据完整性 | 原有 78 篇历史文章、22036 阅读、43 篇指标、7 行阅读来源、4 行关注来源均未变化 |

## 4. 过程中发现并修复的问题

| 问题 | 处理 |
|:--|:--|
| 全局 `FormData` 传进 `undici.fetch` 被当成字符串，微信素材上传会坏 | 改用 `undici` 自带 `FormData` + `node:buffer` 的 `File`，本地 mock 服务验证 multipart 字段名与文件名正确 |
| 容器 DNS 对图片 CDN 与偶发 `api.weixin.qq.com` 报 `EAI_AGAIN` | `lib/net.js` 增加「直连 DNS 失败自动经 7892 代理重试一次」，compose 增加公共 DNS；修复后微信返回明确的 40164 而非 `fetch failed` |
| 小模型有时忽略 `save_draft`、直接把成稿贴在回复里，流水线第一步中断 | `agent.js` 增加统一兜底：回复正文 ≥200 字且任务带 `article_id` 时，走 `tools.js` 的 `saveDraft` 写回；用例 6 已真实触发 |
| 切换封面通道时可能拿 `cogview-3-flash` 去请求 OpenAI | `imageConfig()` 校验模型名与通道匹配，不匹配则回退该通道默认模型 |
| `ops.js` 用了 `toast` 却没导入 | 顺手收敛 |
| 宿主机与容器同时写同一 SQLite 导致一次实测数据未落盘 | 之后的端到端验证全部只在容器内执行；真实历史数据未受影响 |

## 5. 已知阻塞与边界

- **公众号 IP 白名单（用户侧唯一必做）**：后台「设置与开发 → 基本配置 → IP 白名单」加入 `115.193.188.224`（以实际报错为准）。放行后「推送草稿箱」「拉取数据」无需改代码即可工作；`draft/update` 会复用已推过的 media_id，不会重复建草稿。
- **ChatGPT 通道可选用**：本机 `.env` 的 `OPENAI_API_KEY` 为空，当前默认走智谱免费模型 `glm-4-flash` + `cogview-3-flash`。填入 OpenAI Key 后，写作与封面会自动切到 ChatGPT，调用经 7892 代理（代理链路已验证，未做带 key 的真实生成，因本机无该 key）。
- 智谱付费模型 `glm-4.6` 实测 `429 余额不足`，因此默认选用免费档；正文质量属可用但偏模板化，后续可换更强模型，无需改代码。
- 公众号接口不提供单篇关注数，`follows` 保持导入值不填 0；站外平台、视频、Twitter 仍属 Later。
- `node:sqlite` 在 Node 22 仍标 experimental；升级前先跑冒烟与备份。
