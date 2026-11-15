# ContentStudio 0.2.0 测试报告

- 版本：0.2.0（新增 Agent 执行器 + 指标补齐脚本）
- 日期：2026-11-15
- 环境：Windows 11 / Node 22.22.2 / Docker 29 / 镜像 `contentstudio:0.2.0`
- 数据：千智启源公众号真实数据（78 篇记录 / 76 篇已发布 / 43 篇有指标 / 280 个媒体文件）

## 一、自动化冒烟

`node scripts/smoke.mjs`，17 项全部通过：

| 检查 | 结果 |
|:--|:--|
| health | OK v0.2.0 articles=78 |
| overview 有数据 / 指标覆盖 | OK 76 published / 22036 reads，覆盖率 57% |
| articles 列表 / 已发布稿 | OK 78 篇，详情正文与 HTML 均非空 |
| 正文不重复 H1 | OK |
| topics | OK 9 条 |
| sources 20 个 / 闸门 10+3 | OK |
| insights / metrics | OK 4 条结论，来源 7 行、关注 4 行 |
| render 去 H1 保留加粗 | OK |
| 封面可访问 | OK image/png |
| **agent 配置接口** | OK 5 个服务商预设 |
| **skill 已装载** | OK 4 个（topic-scout / content-rules / article-pipeline / humanizer-zh） |
| **agent 任务记录可读** | OK |

## 二、Agent 执行器验证

本机没有可用的模型 API Key，因此用本地假 OpenAI 兼容接口（`scripts/_mock-llm.mjs`）验证机制，不消耗真实额度。真实模型下的输出质量未验证。

| 用例 | 方法 | 结果 |
|:--|:--|:--|
| 多轮循环 | 假接口返回 2 次 tool_call + 1 次文本 | OK 3 轮结束，steps 完整记录 say 与 tool |
| 工具真实读数据 | `list_recent_articles` 打真实库 | OK 返回真实标题与日期 |
| 产物收集 | `save_topic` 落库后进 artifacts | OK `[{kind:'topic',id,section,title}]` |
| 选题落库 | 查 `/api/topics` | OK `origin=agent`，状态 `undecided` |
| **工具白名单** | draft skill 调用 `save_topic` | OK 被拒，提示「该任务未授权此工具」 |
| 草稿写回 | `save_draft` 传 `article_id` | OK `updated:true`，未新建第二篇 |
| 草稿状态守卫 | 对已发布稿件写回 | OK 拒绝，提示只能写草稿或待发布 |
| 轮次与用量记录 | 查 `agent_runs` | OK prompt/completion tokens 落库 |
| 前端进度弹层 | 浏览器实跑 | OK 步骤实时刷新，完成时标题转「已完成」并隐藏「后台运行」 |
| 未配置模型 | 清空配置后点生成 | OK 引导到设置弹层，不空跑 |

## 三、指标补齐脚本

| 项 | 结果 |
|:--|:--|
| 待补指标 | 31 篇（有发布日期但无阅读数） |
| 凭据读取 | OK 读到 AppID(18) / AppSecret(32) |
| access_token | **失败 40164：IP 不在白名单** |
| 错误提示 | 已明确给出「到后台 IP 白名单加入当前出口 IP」的处理路径 |
| dry-run 模式 | OK 可运行，不写库 |

**结论：脚本就绪，等 IP 白名单放行即可补齐。** 出口 IP：`115.193.188.224`。

注意：公众号 datacube 接口不返回「单篇带来的关注数」，因此 `follows` 不会被这个脚本改动。

## 四、测试中发现并修复的缺陷

| 缺陷 | 影响 | 修复 |
|:--|:--|:--|
| 工具返回值被序列化成字符串后又展开，artifacts 变成字符数组 | 产物结构错误，前端拿不到 id | `runTool` 拆成 `raw`（对象）与 `text`（喂模型），产物取 raw |
| 工具调用没有白名单校验 | 模型可越权调用未授权工具（如 draft 场景写选题卡） | 执行前校验 skill 的 tools 列表，未授权直接拒绝 |
| 完成时弹层标题仍是「正在跑」，且「后台运行」按钮仍在 | 状态误导 | 完成后改为「已完成」/「执行失败」并隐藏该按钮 |
| 完成摘要与最后一条模型发言重复 | 信息冗余 | status 行改为「完成 · 产出 N 项」 |

## 五、未覆盖 / 已知限制

- **真实模型未测**：需要在设置面板填入 Key 后才能验证选题质量、初稿质量、工具调用准确率。
- **长文生成**：单次任务无上下文压缩，超长初稿可能被截断，需要拆任务。
- **并行工具调用**：同轮多工具顺序执行，未做并发。
- **站外平台**：X / Reddit / Discord / YouTube 均未接真实 API，因此没有采集工具，素材页仍只显示接入状态。
- **成本未计量**：只记录 token 数，未折算金额。

## 六、回归范围

0.1.0 的 14 项检查全部保留并通过；新增 2 项（agent 配置、skill 装载）与 1 项任务记录检查。原有写路径（创建→闸门守卫→发布登记→清理）未改动。
