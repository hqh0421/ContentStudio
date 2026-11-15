# ContentStudio 0.3.1 测试报告

日期：2026-11-15 · 环境：Windows 11 / Docker Desktop / `contentstudio:0.3.1` / Node 22.22 · 访问 `http://127.0.0.1:8787`

## 1. 触发条件

用户放开了公众号 IP 白名单，需要把 0.3.0 中被 `40164` 挡住的「推草稿箱 / 拉运营数据」两步真正跑通。

## 2. 微信通路实测（真实公众号，非 mock）

| 用例 | 结果 |
|:--|:--|
| `access_token` 宿主机直连 | `has_token=true`，`expires_in=7200` |
| 连接检测 `/api/connections/test` | model / image / wechat 三项 `ok=true`，草稿箱 3 条 |
| `get_materialcount` | `image_count=222`，素材权限正常 |
| 推送草稿箱 `POST /api/wechat/push-draft` | 200，返回 `media_id` + `thumb_media_id` + 微信域名封面 URL；后台草稿 3 → 4，标题核对一致 |
| 重复推送（`update_media_id`） | `updated=true`，`media_id` 不变，草稿总数仍为 4，无重复稿 |
| 撤回草稿 `POST /api/wechat/delete-draft` | `deleted=true`，后台草稿恢复为原有 3 条，本地记录标 `deleted` 且不参与后续幂等更新 |

推送全过程包含：本地封面上传永久素材（`add_material`）、正文 Markdown 渲染去首个 H1、正文本地图片转微信域名（`uploadimg`，本例 0 张）、`draft/add` / `draft/update`。

## 3. 权限边界（关键发现）

同凭据逐个探测 datacube 接口，全部返回 `48001 api unauthorized`：

| 接口 | 结果 |
|:--|:--|
| `getarticlesummary` / `getarticletotal` | 48001 |
| `getusersummary` / `getuserread` / `getusershare` | 48001 |
| `cgi-bin/material/get_materialcount`（对照） | 200，正常 |

结论：该 AppID 没有微信「数据统计」API 权限（通常需微信认证），与凭据、白名单、代理无关。代码路径完整，认证后自动生效；未认证时改走后台导出 CSV。

## 4. CSV 数据通道（0.3.1 新增）

宿主机 `运营/数据/` 下有 2026-11-13 的最新导出，旧版只导入了 10-02 的旧文件。修复后收集到 6 类：

| 文件 | 行数 |
|:--|--:|
| 发表记录 | 56 |
| 文章累计 | 14 |
| 文章明细（每日） | 687 |
| 每日总览 | 76 |
| 阅读来源 | 189 |
| 关注来源 | 93 |

干跑 → 真导入结果：

- 文章累计匹配 14 篇，**填补 4 篇指标、覆盖 0 篇**（保护历史口径）；发表记录补 51 个 `msgid`、0 个日期。
- 有指标文章 43 → 46 篇；累计阅读 22,036 → 24,291；指标覆盖 60.5%。
- `metrics_daily`、`metrics_overview`、`read_sources`、`follower_sources` 按唯一键 upsert，`/api/metrics` 返回近 14 天趋势与来源分布。
- `dry_run=true` 不写库；`/api/metrics/import/upload` 前端直传 CSV 文本通路（干跑）识别正常。
- 3 篇历史无日期文章（#62/#69/#76）不在 56 条发表记录覆盖范围内，如实保留空缺，不编造日期。

## 5. 一键流水线（最终镜像上重跑）

`POST /api/pipeline/run` 四步全选，最终 `status=done`：

| 步骤 | 状态 | 实测 |
|:--|:--|:--|
| 生成正文 | ok | 1353 字写回稿件 #80 |
| 生成封面 | ok | 智谱 CogView，31KB 落盘并更新封面 |
| 推送草稿箱 | ok | 复用同一 `media_id` 更新 |
| 拉取运营数据 | ok | 捕获 48001 → 自动降级 CSV，导入 687 行明细 / 76 天总览，步骤详情如实标注来源 |

`result.metrics.source = "csv"`，`fallback_reason` 保留原始错误，不伪装成实时同步成功。

## 6. 回归与静态检查

- `node scripts/smoke.mjs`：**29 项全过**（0.3.0 为 24 项，新增 CSV 数据源、趋势、连接总览 CSV 段、干跑、上传通道 5 项）。
- 前端静态资源 7 个全部 200；所有 JS / MJS `node --check` 通过。
- `docker compose ps`：容器 `healthy`，`APP_VERSION=0.3.1`。

## 7. 本轮修掉的缺陷

1. `csv-sources.js` 候选对象漏存 `mtimeMs`，第二次比较与 `undefined` 相比永远为 false → 一直选中 10-02 的旧导出。已补字段并重跑收集，6 类均为 11-13。
2. `pipeline.js` 写稿步骤用「必须比原文长 120 字」判定成功，已有长正文重跑时把正常写回误判为失败。改为「内容确实变化且 ≥300 字」。
3. `draftHistory()` 未过滤已撤回草稿，会导致后续推送去 `draft/update` 一条已不存在的 media_id。已过滤 `status='deleted'`。
4. `48001` 错误文案原先误指「素材/草稿箱权限」，改为准确说明「数据统计权限」并给出 CSV 替代路径。

## 8. 边界与待办

- **微信认证**：要让「拉取最近 7 天 / 补历史缺口」直接走实时接口，需在公众号后台完成微信认证；当前这两个按钮会自动降级到 CSV，不会卡住。
- **ChatGPT**：本机仍无 OpenAI `sk-` key，默认智谱 `glm-4-flash` 写作 + `cogview-3-flash` 出图；7892 代理链路已验证可达。
- 站外平台、视频、Twitter 仍属后续版本；发布仍需人工确认，D-1 闸门不变。
- 公众号不返回单篇关注数，`follows` 保持原值，不填 0。
