# Agent 执行器设计（0.2.0）

## 一、为什么是「薄执行器」，不是自研 Agent 引擎

千智启源的资产是 **skill 方法论**（`SKILL.md`，10 个包约 140KB），不是引擎。这套 skill 一直挂在外部 harness 上跑：ZCode、Claude Code、Codex CLI、WorkBuddy。它们的职责是同一件事——把 `SKILL.md` 读进上下文、给模型一组工具、循环调用直到完成。

所以本项目的选择是：

- **不重写 harness**：上下文压缩、子 agent、权限沙箱这些别人已经做得更好，重写只会更差。
- **不自建一套 skill 格式**：继续用 `SKILL.md`，同一份文件既能在 ZCode 里跑，也能在工作台里跑。
- **只补上缺的那一层**：把 skill 接到本产品真实的数据与接口上，并在界面上给出按钮。

执行器代码量约 300 行（`lib/llm.js` + `lib/agent.js` + `lib/tools.js` + `lib/skills.js`），镜像体积增加不到 1MB。

## 二、外部引擎对比（决策依据）

| | 开源 | 形态 | skill 支持 | 塞进本容器的代价 |
|:--|:--|:--|:--|:--|
| ZCode（智谱） | Apache-2.0，2026-09 开源 | 桌面 / Web / CLI 三端一核，HTTP 3030 | 插件贡献 `SKILL.md`、7 个 lifecycle hooks、TypeScript 编排子 agent | Node 24 + pnpm monorepo，镜像 +400MB 以上 |
| Codex CLI（OpenAI） | Apache-2.0，Rust | 单一 CLI，`codex exec` 非交互 | `AGENTS.md` + skills | 需要 Rust 二进制与 OS 级沙箱 |
| Claude Code | 闭源 | CLI + Agent SDK | 原生 skills / hooks | 只能走 SDK，依赖登录态 |
| WorkBuddy | 闭源 | 桌面端 | 原生 | 不可嵌入 |

结论：**这四家的 harness 都比自研成熟**，但它们为「改代码」设计，工具集是 read/edit/write/bash/grep。内容生产需要的是读历史文章、算指标、抓热搜、存草稿——域不同，硬塞成本高于收益。

ZCode 是其中唯一把整套产品开源的，若将来需要多 agent 编排、长任务压缩、可审计沙箱，它是首选迁移目标。本设计的 `LLM` 层走 OpenAI 兼容协议，换执行器时不用改工具与数据层。

## 三、架构

```
浏览器                      Node 服务                         模型
┌──────────────┐   ┌──────────────────────────────┐   ┌──────────────┐
│ 生成选题 /   │──▶│ POST /api/agent/run          │──▶│ /chat/       │
│ 写初稿       │   │   ├─ agent.js 循环（≤8 轮）  │◀──│ completions  │
│ 进度弹层     │◀──│   ├─ tools.js 白名单工具     │   │ (兼容任意家) │
└──────────────┘   │   ├─ skills.js 注入 SKILL.md │   └──────────────┘
                   │   └─ agent_runs 表记录每步   │
                   └──────────────┬───────────────┘
                                  ▼
                          SQLite（文章 / 指标 / 选题 / 草稿）
```

- **异步执行**：`POST /api/agent/run` 立即返回 `run_id`（202），前端每 1.5s 轮询 `/api/agent/runs/:id`，弹层实时显示每一步。
- **并发上限 2**：超出返回 429，避免模型费用失控与写库争用。
- **最大 8 轮**：防止模型陷入工具循环。

## 四、工具（白名单机制）

每个 skill 在 `config/agents.json` 里声明允许的工具，`agent.js` 在执行前校验；模型调用未授权工具会收到错误并被拒绝。

| 工具 | 作用 | 读/写 |
|:--|:--|:--|
| `list_recent_articles` | 已发布文章（标题/日期/阅读/类型） | 只读 |
| `get_performance_summary` | 总量、Top、类型表现、阅读与关注来源 | 只读 |
| `list_topics` | 选题库现有卡片 | 只读 |
| `search_hot_topics` | 六平台热搜（60s 开源 API，免 key） | 只读 |
| `save_topic` | 写选题卡（`status=undecided`，带 `origin=agent`） | 写 |
| `save_draft` | 写草稿；传 `article_id` 则写回原稿，不新建 | 写 |

守卫规则：

- `save_draft` 只能写 `draft` / `scheduled` 稿件，已发布稿件直接拒绝。
- 标题冲突时保留原标题、只更新正文，不覆盖别人。
- 工具返回超过 6000 字符会截断，避免上下文爆炸。

## 五、skill 注入策略

`SKILL.md` 按 `##` 小节切分，只注入本次需要的小节，控制 token：

| 场景 | skill | 注入范围 |
|:--|:--|:--|
| 生成选题 | `wx-topic-scout` | 全文（约 10KB） |
| 写初稿 | `wx-article-pipeline` | 阶段 2 / 2b / 3（初稿、去 AI 味、标题摘要） |

`wx-content-rules`（平台红线）与 `humanizer-zh`（去 AI 味）已随应用打包在 `config/skills/`，供后续扩场景时按需注入，不默认塞进上下文。

## 六、配置

优先级：**设置面板 > 环境变量 > `config/agents.json` 默认值**。

内置五家预设：DeepSeek、智谱 GLM、OpenAI、Kimi、自定义兼容接口。切换只需改 Base URL + 模型名 + Key，不需要改代码。

密钥存在本机 SQLite（`settings.agent.api_key`），接口只回显尾 4 位，不回传明文。

## 七、边界

- 不做工具调用的并行；一轮内的多个调用顺序执行。
- 不做上下文压缩；靠限制轮次与工具返回长度控制规模。长文一次性生成超出模型上下文时，需要拆成多次任务。
- 生成结果仍需人工复核：选题要拍板，初稿要过 D-1 闸门才能登记发布。
- 站外平台（X / Reddit 等）尚未接真实 API，因此没有对应的采集工具。
