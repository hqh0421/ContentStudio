# 发布版本映射

> 规则见 `omc/references/release-versioning.md`；本项目只登记自己的映射，不复述规则。
> 发布动作：先登记本表 → 确认 `VERSION` → `docker build -t contentstudio:<版本>` → compose up → 健康检查。

| 需求 / 产品版本 | 应用版本 | 镜像标签 | 日期 | 主要变更 | 验收 |
|:--|:--|:--|:--|:--|:--|
| v1.4 工作台（真实落地） | 0.1.0 | `contentstudio:0.1.0` | 2026-11-15 | 公众号 78 篇真实导入、五视图、草稿编辑与双端预览、发布登记、数据结论、Docker 单容器 | `node scripts/smoke.mjs` + `/api/health` + 容器健康 |
| Agent 执行器 + 指标补齐 | 0.2.0 | `contentstudio:0.2.0` | 2026-11-15 | OpenAI 兼容执行器（多轮循环 / 工具白名单 / SKILL.md 按节注入）、选题页「生成选题」、创作页「写初稿」、模型设置面板、`fetch-wechat-metrics.mjs` | 17 项冒烟 + Agent 10 个用例（见 `docs/qa/test-report-0.2.0.md`） |
| 外部通道全链路 | 0.3.0 | `contentstudio:0.3.0` | 2026-11-15 | 代理 7892（仅境外域名）、ChatGPT/智谱双封面通道、公众号素材上传与草稿箱新增/更新、datacube 文章+用户数据回写、一键成稿流水线（写稿→封面→草稿箱→数据）、连接设置与检测、Agent 工具扩展 | 24 项冒烟 + 真实生成 1143 / 1461 字正文与 3 张封面 + 流水线四步与 Agent 工具链实测（见 `docs/qa/test-report-0.3.0.md`） |
| 公众号数据闭环修补 | 0.3.1 | `contentstudio:0.3.1` | 2026-11-15 | 白名单放行后草稿箱实测（新增/幂等更新/撤回）；datacube 48001 未授权降级到后台导出 CSV；`metrics-csv.js` 唯一解析源、`metrics_overview` 日趋势、运营页导入/上传与走势卡；流水线第四步自动降级 | 真实推送草稿箱并核对 media_id、幂等更新不增条数、导入 6 类导出（687 行明细 / 76 天总览 / 189 行阅读来源）、指标覆盖 43→46 篇、四步流水线全绿（见 `docs/qa/test-report-0.3.1.md`） |
| 发布记录 + 单篇详情 + 九类导出 | 0.3.2 | `contentstudio:0.3.2` | 2026-11-15 | 数据源由 6 类扩到 9 类（新增文章转化 / 文章评论 / 投流记录）；新建 `wechat_publish_records`、`article_details`、`article_comments`、`promotion_records`；在线 `freepublish` 优先、48001 自动降级 CSV；运营页发布记录卡片、单篇详情弹层（完读率 / 评论 / 每日明细）、「拉取发布记录」与「重新拉取这一篇」 | 九类最新导出重新导入、发布记录 56 条 / 单篇详情 29 篇 / 评论 40 条落库、指标覆盖提升、33 项冒烟、浏览器实测（见 `docs/qa/test-report-0.3.2.md`） |

| 后台会话通道 + 网盘/平台双写 | 0.4.0 | `contentstudio:0.4.0` | 2026-11-15 | 复用网盘 `wx-data-daily` 三个现成脚本经 opencli 会话取数；新增宿主机桥 `mp-bridge.mjs`（扫码二维码 / 登录态检测 / 双写）、平台侧 `mp-bridge.js` 与三个路由、运营页「从后台刷新数据」；补齐「文章转化」从后台单篇详情 `articleData` 取 50 篇；CSV 解析器收敛到 `csv-sources.js` | 桥 health/status/refresh 实测、容器→宿主机连通、九类 CSV 表头核对、发表记录 92 篇 / 单篇详情 79 篇 / 评论 46 条落库、33 项冒烟、浏览器实测 |

| 运营页取数链路统一 | 0.4.1 | `contentstudio:0.4.1` | 2026-11-16 | 桥 `POST /refresh` 支持 `scope=all|pub|web`；运营页四个拉取按钮统一走 opencli 会话 / 扫码 / skill 脚本 / 双写入库，删除前端 48001 旧 API 分支；web 通道固定约 30 天窗口并如实提示 | scope=pub 与 scope=web 经容器→桥→opencli 端到端成功并双写入库（发表记录 94 / 单篇转化 81 / 每日明细 717 / 总览 79 天），35 项冒烟 ALL PASS |

## 拒绝版本倒退

部署脚本/手动发布时先读 `VERSION`，若镜像 tag 已存在且小于当前版本，停止发布。当前 `0.4.1`，保留 `0.4.0` / `0.3.2` / `0.3.1` / `0.3.0` / `0.2.0` / `0.1.0` 镜像可回滚。

## 回滚

1. `docker compose down`
2. 将 `VERSION` 改回上一版并 `docker compose up -d`（使用上一版镜像标签）。
3. 数据卷不随镜像回滚；如需回滚数据，用 `app/data/backups/<时间戳>` 覆盖 `contentstudio.db` 与 `media/`。
4. 0.2.0 → 0.1.0 回滚时，`agent_runs` 表与 `topics.origin/run_id` 列会保留但不再被使用，不影响旧版读取；`settings` 里的模型密钥可手动删除。
