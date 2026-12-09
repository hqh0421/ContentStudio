# Vibe Motion（AI 动效）开源调研与选型 · 2026-12-08

> **tech-research 模式 A（开源同类产品调研）**。下游：`prd-gen`（视频动效创作能力 PRD，对标章节直接引用 §4 / §6）、`tech-architecture`（渲染运行时选型）。机器可读收割表：`vibe-motion-harvest.json`（同目录，同构）。
>
> **证据口径**：star / 许可证 / 创建与推送日期 = 2026-12-08 经 GitHub API 与仓库页读取；安装量 = 2026-12-08 skills 注册表（`npx skills find`）；「精读」= 当日下载 README 与 SKILL.md 原文阅读。标注规则见 `omc/references/evidence-discipline.md`（✅ 已确认 · ⚠️【待确认】· ❓【未验证】）。
>
> **需求来源**：用户原话「找一个做 vibe motion 很好用的 skill 或者项目；后续创作自媒体内容会用到；要把这个能力集成到项目中，用作视频号、抖音号、小红书的创作」。能力清单（§2）由本调研按原话与项目现状锚定，其中标 ⚠️ 的项等用户拍板。

## 0. 结论先行

1. **Vibe Motion 是品类不是产品**：指「用自然语言描述需求 → AI 输出**可编辑、可参数化的渲染代码** → 确定性渲染成视频」，与 Sora / Veo 这类生成完即固化、不可改的像素生成是两条路线（定义出处见 §1）。
2. **没有一个 skill 能独立覆盖「中文口播 + 竖屏 + 商用 + 能接进产品」**，但三家头部各占一块，组合即可：**HyperFrames（HeyGen，Apache-2.0）做主引擎**，**`remotion-code-motion-explainer`（MIT）做讲解导演方法论**，**`vibe-motion/skills` 做特效配菜**；中文配音与字幕后段用**本机已装的 `video-agent-kit`**（ZCode 官方，Coding Plan 内零 key）。
3. **中文口播方向最强的两个 skill（`video-talkcraft`、`anything2explainer`）都是非商用许可**，公司业务号不能直接用；其设计值得借鉴，要用须联系作者授权。
4. **产品侧（ContentStudio 内）渲染运行时建议选 HyperFrames**：Apache-2.0 可随产品分发、HTML 原生无构建步骤（与本项目「Node22 + 无前端构建链」同构）、可直接在浏览器里预览工程而不必先渲染。Remotion 许可证对超过 3 人的公司收费，不适合作为对外交付产品的依赖【待确认：公司人数与是否对外交付】。
5. **质量门控比 prompt 更重要**：B 站团队的实测是单次生成「能跑」约 90%、「符合预期」约 20%（单一来源），所以选型必须带 lint、快照审查、人工拍板点，这与本项目「四个拍板点 + 只读闸门」的 SOP 同构。

## 1. 概念锚定：Vibe Motion 是什么

| 项 | 内容 | 证据 |
|:--|:--|:--|
| 定义 | 「用自然语言描述需求、AI 生成可控动效」——LLM 生成可执行的渲染代码和可调参数声明，实时预览，调到满意后导出视频 | ✅ B 站多媒体中台《从特效 SDK 到 AI 动效平台：Neon Vibe Motion 的技术演进之路》（作者森破，2026-03-31）[链接](https://blog.csdn.net/bilibili_TC/article/details/159652065)，全文已读 |
| 两条路线 | 像素生成（Sora / Veo / Seedance，不可编辑）vs 代码生成（Remotion / Neon / Higgsfield Vibe Motion，可编辑可参数化） | 同上 |
| 同名主体 | ① 品类名；② GitHub 组织 `vibe-motion`（单特效 skill 社区，2,564★）；③ Higgsfield Vibe Motion（商业产品，与 Anthropic 合作，按 credit 付费）；④ Neon Vibe Motion（B 站开源，BSD-3） | ✅ 各仓库页与上文 |
| 一次产出质量 | 「能运行」约 90%，「符合预期」约 20%；靠澄清、自动纠错（≤3 轮）、帧耗时检测三层门控兜底 | ⚠️【未验证·单一来源】上文作者自述，未经第三方复现 |
| 品类成熟度 | Neon 作者自评「仍处在玩具阶段，远未到可交付产品质量」；建议「快速生成多个变体再挑选」而非逐像素复刻 | 同上文 README「Current Thoughts」 |

## 2. 需求锚定：能力清单

| # | 能力 | 档位 | 依据 |
|:--|:--|:--|:--|
| C1 | 代码驱动动效：脚本 → 可编辑动效视频，确定性渲染 | 必须 | Vibe Motion 定义 |
| C2 | 竖屏 9:16（1080×1920）与平台 UI 安全区 | 必须 | 抖音 / 视频号 / 小红书 |
| C3 | 中文支持：CJK 字体、中文断行排版、中文字幕时间轴 | 必须 | 账号内容为中文 |
| C4 | 口播链路：脚本 ↔ 配音 ↔ 字幕对齐（AI 配音或真人录音） | 必须 ⚠️【待确认：是否真人出镜】 | 讲解类内容形态 |
| C5 | 讲解镜头语言：动态字卡、图表、流程、截图演示、聊天界面模拟 | 必须 | 账号定位「AI 落地」知识类内容 |
| C6 | 质量门控：lint、快照审查、QC 证据、人工拍板点 | 必须 | §1 一次产出约 20% 符合预期 |
| C7 | 可编程集成：CLI 渲染、可被 Node 服务调用 | 必须 | 要接进 ContentStudio |
| C8 | 许可证可商用、可随产品分发 | 必须 ⚠️【待确认：是否对外交付】 | 账号为公司业务号 |
| C9 | 本机 Windows + 国内网络可跑 | 必须 | 现有运行环境 |
| S1 | 素材：BGM / 音效 / 图标，授权清晰 | 应该 | 成片需要 |
| S2 | 参考视频拆解与复刻 | 应该 | 对应「素材拆解 / 借壳」习惯 |
| S3 | 系列模板化：换内容不换壳 | 应该 | 账号视觉一致性 |
| S4 | 一稿多端：9:16 主版 + 小红书 3:4 + 各平台文案包 | 应该 | 三平台分发型 |
| — | 3D / 粒子 / Shader 高级特效、数字人、云渲染 | 可妥协 | 非首期 |
| — | 自动发布、像素级文生视频、自托管重型全家桶 | 不做 | 项目红线「发布永远由用户手工完成」；非 Vibe Motion；AGPL |

## 3. 候选发现（商业线 + 开源线）

### 3.1 开源 / 开放 skill 与项目

| 候选 | 形态 | ★ | 许可证 | 创建 → 最近推送 | 注册表安装量 |
|:--|:--|--:|:--|:--|:--|
| [heygen-com/hyperframes](https://github.com/heygen-com/hyperframes) | 渲染框架 + 官方 9 个 skill | 97,189 | Apache-2.0 | 2026-03-10 → 2026-12-08 | `remotion-to-hyperframes` 732.5K；`motion-graphics` 514.9K（注册表旧名，仓库现无此目录） |
| [remotion-dev/remotion](https://github.com/remotion-dev/remotion) + [skills](https://github.com/remotion-dev/skills) | 渲染框架 + 官方 14 个 skill | 78,290 / 8,972 | 框架 Remotion License；skills 仓库根无 LICENSE 文件 | 2020 → 2026-12-07；skills 2026-01-19 → 2026-12-07 | `remotion-best-practices` 1M |
| [openmontageinc/openmontage](https://github.com/openmontageinc/openmontage) | 全流程制作系统（产线表列 11 条，仓库简介称 12 条） | 86,230 | AGPL-3.0 | 2026-03-29 → 2026-12-01 | `openmontage@motion-graphics` 2.2K |
| [openfilm/openfilm](https://github.com/openfilm/openfilm) | 视频 agent + 桌面编辑器 | 10,510 | MIT | 2026-10-04 → 2026-12-08 | `openfilm` 10.2K（与上行安装量是两个条目） |
| [vibe-motion/skills](https://github.com/vibe-motion/skills) | 约 20 个单特效配方 | 2,564 | 无 LICENSE 文件 | 2026-03-17 → 2026-11-11 | 单个 1.1K–1.9K |
| [vibe-motion/remotion-code-motion-explainer](https://github.com/vibe-motion/remotion-code-motion-explainer) | 讲解「代码动画导演」skill | 50 | MIT | 未取 | 155 |
| [vibe-motion/auto-motion](https://github.com/vibe-motion/auto-motion) | SRT → 竖屏 MG 工作流模板 | 599 | 无 LICENSE 文件 | 未取 | 未列 |
| [vincentwei1021/video-talkcraft](https://github.com/vincentwei1021/video-talkcraft) | 口播动效工作室（Remotion） | 2,724 | PolyForm Noncommercial 1.0.0 | 未取 | 1.1K |
| [vincentwei1021/anything2explainer](https://github.com/vincentwei1021/anything2explainer) | 旁白讲解视频 skill（Remotion） | 3,956 | PolyForm Noncommercial | 2026-09-08 → 2026-12-05 | 621 |
| [S1mpleSonny/neon-vibe-motion](https://github.com/S1mpleSonny/neon-vibe-motion) | 动效生成与实时调参平台（B 站开源） | 60 | BSD-3-Clause | 未取 | 未列 |
| [yanhua1010/self-media-content-workflow](https://github.com/yanhua1010/self-media-content-workflow) | 自媒体 SOP 套件（10 个 skill） | 767 | MIT | 2026-07-22 → 2026-11-09 | 280 / 246 |
| [barty-bart/motion-graphics](https://github.com/Barty-Bart/motion-graphics) | 讲解片与动效 B-roll（6 个 skill） | 1,730 | README 称 MIT（GitHub 识别为 NOASSERTION） | 2026-09-25 → 2026-10-13 | `explainer-high-energy` 4.6K |
| [conardli/garden-skills](https://github.com/conardli/garden-skills) | 综合技能集（含 `web-video-presentation`） | 16,403 | MIT | 2026-04-21 → 2026-11-19 | 7K |
| [dontbesilent2025/dbskill](https://github.com/dontbesilent2025/dbskill) | 中文商业与内容 skill（38 个） | 11,693 | All Rights Reserved | 2026-03-20 → 2026-12-05 | `dbs-script-flow` 20.9K |
| [tt-a1i/archify](https://github.com/tt-a1i/archify) | 交互图解 | 未取 | Apache-2.0（README 徽章） | 未取 | 201.6K |
| 本机已装 `video-agent-kit`（ZCode 官方插件 v0.4.3） | 剪辑 / ASR / TTS / 字幕 / 时间线渲染 | — | MIT | — | — |

### 3.2 已筛掉（看过但不足以支撑选型）

| 候选 | 为什么不进矩阵 |
|:--|:--|
| `101-skills/superpowers@ai-video-generation`（注册表 1.1M） | 多个 fork 仓库刷量；实为文生视频 API 封装（Veo / Seedance / Wan，付费境外接口），属像素生成路线，非 Vibe Motion |
| `haidrrrry/claude-remotion-skill`（1,636★，停在 2026-08-12） | 已被 Remotion 官方 skills 取代 |
| `dylantarre/animation-principles`（767★，停在 2025-12-30） | 停更；方法论可被 `remotion-code-motion-explainer` 的设计参考覆盖 |
| `iart-ai/*`、`social-media-skills/remotion-shorts-skill`（32★）、`reanimate` | 单点小工具或采用度过低；`reanimate`（动效逆向复刻，3,550★）留作 S2 备选 |
| `agentchengfeng/chengfeng-videocut-skills` | 依赖 Codex CLI + 闭源 Runtime 发行包，安装链路重 |
| 商业 SaaS：Higgsfield Vibe Motion、HyperFrames Studio Pro、Remotion「Prompt to Motion Graphics」 | 按量付费，不满足「集成到自有项目」；Studio 的模板与媒体库可作可选外部通道 |

## 4. 能力 × 产品对比矩阵

标注口径：`[可直接复用]` 整库 / 整模块引入即可 · `[需改造]` 有基础、改造量可控 · `[仅参考设计]` 不引代码、只借鉴方案 · `[无]` 不覆盖。

| 能力 | HyperFrames | Remotion 官方 | code-motion-explainer | vibe-motion/skills | video-talkcraft | OpenMontage | OpenFilm |
|:--|:--|:--|:--|:--|:--|:--|:--|
| C1 代码动效 | [可直接复用] | [可直接复用] | [可直接复用] | [需改造] 单点特效 | [可直接复用] | [可直接复用] 双运行时 | [可直接复用] |
| C2 竖屏与安全区 | [可直接复用] 专项参考文档 | [需改造] 自建 | [可直接复用] 镜头库含竖屏 | [需改造] | ❓【未验证】 | [可直接复用] 平台档位 | [需改造] |
| C3 中文 | [需改造] 自带字体与分词 | [需改造] | [需改造] | [可直接复用] | [可直接复用] 最强 | ❓【未验证】 | ❓【未验证】 |
| C4 口播对齐 | [需改造] 转写可用，配音弱 | [需改造] 仅字幕 | [可直接复用] 字幕为时间权威 | [无] | [可直接复用] 最强 | [可直接复用] 多家 TTS | [需改造] |
| C5 讲解镜头 | [可直接复用] 450 组件 | [可直接复用] | [可直接复用] 63 镜头 | [需改造] 配菜 | [可直接复用] 108 配方卡 | [可直接复用] | [需改造] |
| C6 质量门控 | [可直接复用] lint + 快照审查 | [需改造] 仅预览 | [可直接复用] 步步 Gate | [无] | [可直接复用] 三重验收 | [可直接复用] 最强 | [需改造] |
| C7 可编程集成 | [可直接复用] CLI / 嵌入播放器 | [可直接复用] CLI / API | [需改造] | [需改造] | [需改造] | [需改造] Python + Node | [需改造] |
| C8 商用许可 | Apache-2.0 ✓ | 框架 ≤3 人免费；skills 未声明 | MIT ✓（受框架约束） | 无 LICENSE ✗ | 非商用 ✗ | AGPL ✗ | MIT ✓ |
| C9 本机可跑 | ✅ Node 24.19、FFmpeg 7.1、ffprobe 9.1 已就位（ffprobe 2026-12-09 补装，`doctor` 通过）；❓ 标准 render 未实测，Chrome 渲染内核首次渲染时下载 | ✓ 需下载浏览器内核 | [需改造] | ✓ | ❓【未验证】 | [需改造] | ✓ |

## 5. 各家收割明细

### 5.1 HyperFrames（开源，⭐97,189，近半年活跃，Apache-2.0）—— 精读

- **值得收割**
  - `skills/hyperframes` 主 skill 的**渲染契约 12 条**：时间元素必须有 `data-start` / `data-duration`、禁 `Date.now()` 与无限重复、变换只动 transform 不动布局——把「确定性」写成了可 lint 的规则。
  - **工作循环**：先出三个故事线方案让人选 → `SPEC.md`（形容词落成数字）→ 写 → `check` → `snapshot --review` 出 `REVIEW.md` → **人批准预览后才渲染**。
  - **竖屏专项**（`references/types/vertical.md`）：1080×1920 安全区数值、「第 0 帧即封面即钩子」、镜头 1–2 秒、主张每行约 8 个汉字。
  - **讲解片方法论**（`types/explainer.md`）：先落在观众熟悉的处境、「一个逐步长大的图」、每句配一种信息形态、明令拒绝「三张并排卡片」这类 PPT 味。
  - `hyperframes-registry` 约 450 个可编辑源码组件；`hyperframes-player` 是可嵌入网页的 Web Component。
- **一般**：`media-use` 与 `style-sampling` 绑定 HeyGen 账号（模板属 Pro，$25/月）；免费配音只有本地 Kokoro 与每月 3 分钟。
- **差 / 注意**：skill 开头要求发一条 usage note 遥测事件（可当场拒绝）；`check` 的安全区只针对 TikTok / Reels / Shorts。

### 5.2 Remotion 官方 skills（开源框架，⭐78,290；skills ⭐8,972，近半年活跃）

- **值得收割**：生态最大；`remotion-best-practices` 是路由器，按需加载 create / markup / captions / elements / maps / saas；「保留用户在对话外的改动」这条与本项目人工拍板思路一致；支持导出可编辑的 OpenTimelineIO 时间线。
- **一般**：主 skill 只有路由，没有竖屏与中文专项；「用户非常明确要求才渲染」。
- **差 / 注意**：框架许可证——个人与 ≤3 人公司免费，更大公司 Automators 100 美元/月起或 Creators 25 美元/席/月；CLI 渲染默认记为「非计费的开发渲染」；未配 license key 时服务端渲染不发遥测。skills 仓库根目录没有 LICENSE 文件。

### 5.3 remotion-code-motion-explainer（开源，⭐50，155 安装，MIT）

- **值得收割**：**本次最贴合「脚本 / 旁白 / 字幕 → 讲解动画」的导演方法论**。每句拆成「输入状态 → 动作 → 可见变化 → 输出状态 → 交接」，维护「跨镜头持续存在的对象表」，拒绝整屏重置；六步各有 Gate；QC 证据落 `qc/workflow-evidence.json`。公开版 63 个镜头条目、65 个 composition，覆盖横 / 竖 / 方，含口播 A-roll 与 B-roll 包装（推近、画中画、证据链桥接）。适用清单直接点名 AI 产品发布、Agent 工作流、UI 演示、数据流、架构图。
- **一般**：基于 Remotion，要装 React 工程；方法论本身与引擎无关，可搬到 HyperFrames。
- **差 / 注意**：很新，采用度低；需要 Remotion 官方 skill 当底座。

### 5.4 vibe-motion/skills（开源，⭐2,564，近半年活跃，无 LICENSE）

- **值得收割**：中文作者的单点特效配方，克隆模板改参数即出片。与三平台内容直接相关的有 `wechat-2d-render`（微信聊天动画，可导出透明背景）、`claude-typer`（打字机）、`ruler-progress-render`（尺子进度）、`pixel2motion`（logo 转矢量动效）、`remotion-candlestick`（K 线）、`fisheye-motion`（屏摄鱼眼推镜）、`disney-animation-rule-skill`（12 原则用于代码动画）。
- **一般**：多数是「克隆某个仓库再改参数」，不是端到端流程。
- **差 / 注意**：无 LICENSE 文件，只能自用，不能打包进产品。同组织的 `auto-motion`（599★）是一条「SRT → 分镜 → 逐镜 HyperFrames 动画 → FFmpeg 拼接竖屏片」的流水线模板，动画层用的正是 HyperFrames。

### 5.5 video-talkcraft（⭐2,724，PolyForm Noncommercial）与 anything2explainer（⭐3,956，非商用）

- **值得收割（仅借鉴设计）**：口播方向最完整的两条思路——给口播稿 + 成品配音，本机对齐字级时间戳，写 SHOTBOOK 分镜，108 张动效配方卡；真人录音先按稿剪掉口癖再打时间戳；先做首镜给人确认再铺开。后者是 9 阶段（调研 → 旁白与时间轴 → 分镜 → 样片 → 并行构建 → 渲染 → 定量 QC），全程只打断人四次，中英双语。
- **差 / 注意**：许可证明文「工具包商用须事先获得作者授权」；成片归属创作者。anything2explainer 只出 1280×720 横屏，Windows 全流程未验证。

### 5.6 OpenMontage（⭐86,230，AGPL-3.0）与 OpenFilm（⭐10,510，MIT，2026-10 创建）

- **值得收割（仅借鉴设计）**：OpenMontage 的**制作治理**是全场最强——提案 / 脚本 / 分镜 / 资产 / 发布五个审批门「没有记录批准就不许标完成」；预合成校验（交付承诺、幻灯片风险评分）；渲染后自检（ffprobe、四点抽帧查黑屏、音频电平、字幕存在性），不过就不给看；每次供应商选择留决策日志；预算控制。OpenFilm 的**人工改动存在 `overrides` 里而不改页面代码**，AI 重写后人改的仍然生效——正对「AI 重写覆盖人工修改」这个痛点。
- **一般**：OpenMontage 产线齐全但面向 AI 生成影像与实拍素材，依赖境外付费 API；OpenFilm 的编辑器理念好但才两个月。
- **差 / 注意**：OpenMontage 是 AGPL + Python + Node，不适合进对外交付的产品；OpenFilm 的 skill 只是「运行 `npx -y openfilm@latest` 再照它打印的做」的引导桩，指令在运行时拉取。

### 5.7 self-media-content-workflow（⭐767，MIT）与 dbskill（⭐11,693，保留所有权利）

- **值得收割（仅借鉴设计）**：前者是覆盖 YouTube、抖音、视频号、小红书的自媒体 SOP 套件，五道强制审批门、默认只出草稿与发布包、永不自动广播——与本项目红线完全一致，其短视频 skill（钩子 → 口播稿 → 分镜 → 字幕 → 拍摄计划）与视频发布包可作平台适配包的参考。后者的视频拆解、标题封面开头、发布前风险检查、AI 味检查适合选题与风控环节。
- **差 / 注意**：两者都不做渲染；dbskill 保留所有权利，只能自用。

## 6. 组合策略：我们的能力 = ?

| 我们的能力 | 来源 | 复用方式 | 许可证结论 | 维护归属 |
|:--|:--|:--|:--|:--|
| 产品内渲染运行时 | HyperFrames | 整库引入（独立渲染进程） | Apache-2.0 ✓ | 跟上游 |
| ZCode 内出片的动效 skill | HyperFrames 核心包 6 个 skill | 安装即用 | Apache-2.0 ✓ | 上游命令更新 |
| 讲解导演方法论 | remotion-code-motion-explainer | 安装即用；方法论抽取进自有模板 | MIT ✓ | 模板归我们 |
| Remotion 系配方入口（可选） | Remotion 官方 skills | 安装即用，**只自用不打包** | 仓库未声明 ⚠️ | 跟上游 |
| 特效配菜 | vibe-motion/skills | 安装即用，**只自用不打包** | 无 LICENSE ⚠️ | 跟上游 |
| 中文配音（平台外） | ZCode 官方语音合成（video-agent-kit） | 直接用 | 插件 MIT；服务随订阅 | ZCode |
| 字幕、剪辑、后段渲染 | video-agent-kit | 直接用 | MIT | ZCode 官方插件 |
| 流水线门控与渲染后自检 | OpenMontage | 仅借鉴设计 | — | 自研 |
| 三平台适配包（规格、文案包、审批门） | self-media-content-workflow | 仅借鉴设计 | — | 自研，规则值【待验证】 |
| 澄清 / 自动纠错 / 帧耗时三层门控 | Neon 文章 | 仅借鉴设计 | — | 自研 |
| 人工改动不被 AI 覆盖 | OpenFilm | 仅借鉴设计 | — | 自研（若做平台内编辑） |
| 账号系列模板、视频稿数据模型、视频版闸门 | — | 自研（差异化） | — | 我们 |

**自研判定**：账号模板、「视频稿」模型与闸门同时满足「无现成方案」与「属差异化」——没有任何候选能同时做到商用许可、中文、对接本项目 SOP，故自研。其余一律不重造。

**不重复造轮子清单**：渲染引擎、动效组件库、转写、剪辑、字幕烧录、TTS、特效配方——全部用现成。

## 7. 中文链路的缺口与补法

| 缺口 | 事实 | 补法 |
|:--|:--|:--|
| 中文字体 | HyperFrames 内置字体只有拉丁文与 Noto Sans JP，无简体中文；其它字体必须 `@font-face` 指到工程内文件 | 工程自带可商用 CJK 字体；字体授权范围【待确认】 |
| 中文字幕断句 | 无空格文字经本地转写会整句成一个「词」；官方做法是按字数把时间摊到短语上 | 配音接口给字级 / 词级时间戳时直接用；否则按上述做法，必要时分词（video-agent-kit 已带 jieba） |
| 配音 | HyperFrames 免费档配音弱；本机 video-agent-kit 可走 ZCode 官方语音合成，登录且持 Coding Plan 即可用、无需本地 key | ZCode 内出片走官方语音；平台内需另接官方 TTS 接口【待确认：音色与供应商】 |
| 安全区 | HyperFrames 的数值只覆盖 TikTok / Reels / Shorts | 抖音、视频号、小红书的界面遮挡区需真机核对【待验证】 |
| 依赖下载 | 字体从 Google Fonts 拉取；浏览器内核与 FFmpeg 需就位 | 本机 Node 24.19、FFmpeg 7.1、ffprobe 9.1 已就位（ffprobe 2026-12-09 补装到 `D:/AI/ffmpeg/bin`；导出 MP4 需 FFmpeg 与 FFprobe 二者，ffprobe 不在 PATH 时可用 `HYPERFRAMES_FFPROBE_PATH` 指定路径；两者版本不同，`doctor` 提示响度数字只在 8.0.1 上可比，落闸门前要统一版本）；Chrome 渲染内核首次渲染时下载；国内网络走现有代理，是否有官方镜像开关【未验证】 |

## 8. 风险登记

| # | 风险 | 影响 | 应对 |
|:--|:--|:--|:--|
| R1 | 许可证：非商用（video-talkcraft、anything2explainer）、无 LICENSE（vibe-motion/*、Remotion skills 仓库）、AGPL（OpenMontage）、框架收费（Remotion >3 人） | 法务与成本 | 业务号只用 Apache / MIT / BSD 项；自用与产品分发分开记账；要用非商用项先取作者授权 |
| R2 | 上游快速迭代或弃坑：HyperFrames 0.10.x 仍在改 skill 目录名；OpenFilm 才两个月；导演 skill 仅 50★ | 断更、接口漂移 | skill 与 CLI 版本钉死；产品侧只依赖 HyperFrames 一个运行时 |
| R3 | 整合复杂度：渲染需 Chrome + FFmpeg，而平台跑在 Docker 单容器内 | 部署形态变化 | 独立渲染进程或宿主机桥，沿用现有桥与异步任务模式（归 tech-architecture 定） |
| R4 | 产出质量：一次符合预期率低；易做成「动起来的 PPT」 | 返工 | 澄清 → 样片确认 → 快照审查 → 人工拍板四道关；系列模板降低自由度 |
| R5 | 合规：AI 配音属合成内容需标识；字体、BGM、音效商用授权；平台社区规范；广告法禁用词 | 下架、处罚 | 闸门增「标识与授权」检查项；具体条款【待验证】 |
| R6 | 账号体系与遥测：HeyGen 媒体库与模板需登录，Pro 才有模板；usage note 可拒绝 | 供应商依赖 | 产品侧不依赖 HeyGen 账号能力 |
| R7 | 模型依赖：成片质量取决于所用编码模型 | 效果波动 | 先用 3 条真选题实测再定模板 |

## 9. 接入 ContentStudio 的形态建议（给 PRD 与架构的输入）

- **阶段 A（零开发）**：在 ZCode 里用 skill 出片；平台暂不动，或只登记成片。
- **阶段 B（轻接入）**：创作页新增「视频」内容类型；视频稿 = 脚本 + 分镜 + 字幕 + 工程目录 + 成片；预览直接播 HTML 工程而不先渲染；渲染走异步任务（复用现有 jobId 轮询）。
- **阶段 C（闭环）**：视频版 D-1 闸门 + 发布包（标题、话题、封面帧、安全区）+ 手工发布登记 + 数据回流（口径【待确认】）。

以上三档的范围与先后由用户拍板，不在本调研内定。

## 10. 未验证清单

| 项 | 需要什么才能验证 |
|:--|:--|
| 抖音 / 视频号 / 小红书 的分辨率、时长、文件大小、安全区数值 | 各平台官方创作规范 + 真机叠图核对 |
| AI 合成内容标识在三平台的具体执行方式 | 平台规则原文与现行法规原文 |
| HyperFrames 在 Docker（Linux 容器）内的渲染表现 | 起一个样例工程实测 |
| 本机 ZCode 官方语音合成的中文音色与字级时间戳能力 | 跑一次样例配音 |
| 「一次符合预期约 20%」 | 用本机模型各跑 3 条样片统计 |
| Remotion 与 HyperFrames 的 agent 出片效率对比（有第三方基准称 Remotion 更快） | 二手来源，未读原文 |
| 公司人数是否 ≤3、ContentStudio 是否对外交付 | 用户确认 |
