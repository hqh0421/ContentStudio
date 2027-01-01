<p align="center">
  <img src="app/public/brand/logo.svg" width="84" height="84" alt="ContentStudio Logo">
</p>

<h1 align="center">ContentStudio</h1>

<p align="center">
  <strong>本地优先的 AI 图文 × 视频全链路创作与全网 7 端运营工作台</strong><br>
  零外部数据库（单文件 SQLite）· 内嵌 <a href="https://github.com/hqh0421/qianzhi-harness">Qianzhi-Harness</a> SDK（自带大模型 API）· 43 MB 免配置 Windows 安装包
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong> · <a href="https://github.com/hqh0421/ContentStudio">GitHub 主仓</a> · <a href="https://gitee.com/xiaohuanghexiaofu/ContentStudio">Gitee 仓库</a> · <a href="https://github.com/hqh0421/ContentStudio/releases">下载 Windows 安装包</a>
</p>

---

## 为什么做 ContentStudio？

个人 IP 创始人、一人公司和内容团队每天都在同时折腾：**公众号长文、横竖屏视频、三规格封面、个人声纹克隆、口播多音字质检、发布前红线核验、以及全网 7 个平台的数据复盘**——资产往往散落在十几个文件夹、网盘和 Excel 表里。

**ContentStudio** 把整条创作与运营闭环装进一个 **本地优先、开箱即用的桌面工作台**：

- **数据 100% 归你自己（Local-First）**：所有结构化数据保存在单文件 **SQLite（WAL 模式）**，音视频/声纹/封面大文件留在你自选的专属本地文件夹；**绝不导出、绝不存储任何平台 Cookie 或密码**。
- **双模 AI 执行大脑（没装 CLI 也能开箱跑）**：
  - **内嵌 [Qianzhi-Harness](https://github.com/hqh0421/qianzhi-harness) SDK（零 CLI · 自带 API）**：电脑没装 AGY / Codex CLI 的普通用户，只需在设置填一个自己的大模型 API Key（DeepSeek / 智谱 GLM / OpenAI / Ollama 本地模型均可），即可进程内直跑 5 层确定性 Harness + 路径安全护栏 + SQLite 断点续跑。
  - **本机强脑 CLI 模式**：已装 Antigravity (`agy`) 或 OpenAI `codex` CLI 的极客创作者，一键直连调用全套本地 Skills。
- **全网 7 端只读运营指挥台**：统一汇总 **微信公众号、抖音、微信视频号、小红书、B 站、YouTube、X (Twitter)** 实时表现，按各端真实原生口径标注（阅读 / 播放 / 观看 / 曝光），支持单篇深度体检、同题多端实测对照、以及 7 端统一扫码登录自动轮询。
- **视频与数字资产金库**：新用户首次打开 **1 步指定专属文件夹** 自动初始化标准目录，统一管理视频工程（16:9 / 9:16 在线播放 + 16:9/4:3/3:4 三规格封面 + SRT + 5 端发布包 + 实时关联 6 端播放数据）、**声纹母带库**（206 流式试听 + 中文多音字/年份预检 + Colab 任务单生成）、**形象底片库** 及 Demo / 动效 / 音效库。
- **Antigravity 级极简对话台**：100vh 固定视口、底部锚定输入卡、默认收起的侧滑历史与任务抽屉，支持粘贴截图与拖入附件。

---

## 全网 7 端支持一览（严守只读与零自动发布红线）

| 平台 | 口径标注 | 账号与作品采集能力 | 登录方式 |
| :--- | :--- | :--- | :--- |
| **微信公众号** | 阅读 / 文章 | 9 类官方导出 + 单篇完读/时长/分享回流 + 评论 + 结论回流 | Chrome 扫码弹窗自动轮询 |
| **抖音** | 播放 / 视频 | 公开作品播放 + 26 项深度留存（5s 完播 / 2s 跳出 / 封面 CTR） | Chrome 扫码弹窗自动轮询 |
| **微信视频号** | 播放 / 视频 | 首页关注者 + 视频播放 / 小红心推荐 / 大拇指赞 / 评论 / 转发 | Chrome 扫码弹窗自动轮询 |
| **小红书** | 观看 / 笔记 | 真实粉丝数 + 笔记观看 / 曝光 / 封面 CTR / 均看时长 / 涨粉 | Chrome 扫码弹窗自动轮询 |
| **B 站** | 播放 / 视频 | 公开投稿播放 / 点赞 / 评论 / 收藏 / 分享 | Chrome 扫码弹窗自动轮询 |
| **YouTube** | 播放 / 视频 | 频道句柄 + 公开视频播放 / 封面 / 时长 | Chrome 登录态复用 |
| **X (Twitter)** | 曝光 / 推文 | 推文曝光量（Impressions）/ 点赞 / 转发 / 回复 | Chrome 登录态复用 |

> **安全铁律**：所有平台登录态仅保留在你本机 Chrome 加密 Profile 中，ContentStudio 不导出、不保存任何凭证，也**绝不自动点击对外发布**。

---

## 快速开始

### 方式一：下载 Windows 独立安装包（推荐，空白电脑双击即用）

前往 **[GitHub Releases](https://github.com/hqh0421/ContentStudio/releases)** 下载最新 `ContentStudio-Setup-x.y.z.exe`（约 **43 MB**）：

- **零依赖开箱即用**：内置便携 **Node.js + 嵌入式 Python 3.14.11（预装 `qianzhi-harness` SDK）+ `opencli`**，无需手动装环境、无需管理员 UAC 弹窗；
- **双击即启主服务 + 多平台桥**：零黑框 CMD，自动打开无地址栏原生桌面窗口，关窗自动回收子进程；
- **后续版本覆盖升级不丢数据**：程序装在 `%LOCALAPPDATA%\Programs\ContentStudio`，用户数据库与配置独立保存在 `%LOCALAPPDATA%\ContentStudio\data`，新版本覆盖安装 100% 保留原有数据。

### 方式二：从源码运行（Windows / macOS / Linux）

需安装 **Node.js 22+**（使用原生 `node:sqlite`）：

```bash
# 国内推荐 Gitee 克隆
git clone https://gitee.com/xiaohuanghexiaofu/ContentStudio.git
# 或 GitHub 克隆
# git clone https://github.com/hqh0421/ContentStudio.git

cd ContentStudio/app
npm install
npm start
# 浏览器访问 http://127.0.0.1:8787
```

如需启用 7 端只读运营采集桥（依赖本机 Chrome + `@jackwener/opencli` 浏览器桥扩展）：

```bash
cd ContentStudio/app
node scripts/mp-bridge.mjs
```

### 自行构建 Windows 独立安装包

需本机安装 Rust（`cargo`）、`uv` 与 Inno Setup：

```powershell
powershell -ExecutionPolicy Bypass -File desktop/build-installer.ps1
```

构建产物输出至 `desktop/dist/ContentStudio-Setup-<version>.exe` 与 `desktop/dist/latest.json`（含 SHA256 校验值）。

---

## 目录结构

```text
ContentStudio/
├── app/
│   ├── server.js                      # Express 5 + SQLite (WAL) 主服务
│   ├── lib/
│   │   ├── db.js                      # 本地 SQLite 全量表结构（图文/7端运营/视频资产金库）
│   │   ├── runner.js                  # 双模执行引擎（本机 AGY/Codex CLI + 内嵌 Qianzhi-Harness SDK）
│   │   ├── multi-platform.js          # 全网 7 端数据聚合与原生口径规范
│   │   ├── video-assets.js            # 视频工程/声纹/形象/素材扫描、多音字预检、工作区初始化
│   │   └── llm.js                     # OpenAI 兼容自带大模型 API 适配层
│   ├── scripts/
│   │   ├── mp-bridge.mjs              # 宿主机多平台只读浏览器桥（opencli v2.2+）
│   │   └── qianzhi_harness_runner.py  # 进程内嵌 Qianzhi-Harness SDK 执行器（含路径护栏）
│   └── public/                        # 零构建原生 ES Module 单页前端
└── desktop/
    ├── src/main.rs                    # 原生 Rust 桌面启动壳（静默起服务+桥，无地址栏窗口）
    ├── installer.iss                  # Windows 单文件安装向导脚本
    └── build-installer.ps1            # 一键全量发版打包脚本
```

---

## 开源与商业边界

- **个人单机版（本仓库 · Apache-2.0 永久免费开源）**：完整开放本地图文与视频工作台、7 端数据看板、声纹/形象库、内嵌 Qianzhi-Harness SDK（自带 API Key）及 Windows 独立安装包构建脚本。
- **企业团队版 / 定制落地**：如需多人协作审批流（RBAC）、多矩阵号云端托管、企业品牌知识库与合规引擎、或私有化企业 AI 工作台定制，欢迎了解 **[Qianzhi AgentOS](https://github.com/hqh0421/qianzhi)** 或访问官网 **[qianzhi.top](https://qianzhi.top)**。

## 开源协议

本项目基于 [Apache License 2.0](LICENSE) 协议开源。
