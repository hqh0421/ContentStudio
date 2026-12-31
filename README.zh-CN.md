<p align="center">
  <img src="app/public/brand/logo.svg" width="84" height="84" alt="ContentStudio Logo">
</p>

<h1 align="center">ContentStudio · AI 全链路内容创作与多端运营工作台</h1>

<p align="center">
  <strong>本地优先 · 零外部数据库 · 内嵌 <a href="https://github.com/hqh0421/qianzhi-harness">Qianzhi-Harness</a> SDK（自带 API）· Windows 独立安装包</strong>
</p>

<p align="center">
  <a href="README.md">English</a> | <strong>简体中文</strong> | <a href="https://github.com/hqh0421/ContentStudio">GitHub</a> | <a href="https://gitee.com/xiaohuanghexiaofu/ContentStudio">Gitee</a> | <a href="https://github.com/hqh0421/ContentStudio/releases">下载 Windows 安装包</a>
</p>

---

## 核心特性

1. **全网 7 端只读运营指挥台**：统一汇聚 **微信公众号 / 抖音 / 微信视频号 / 小红书 / B 站 / YouTube / X (Twitter)**，按各平台真实口径标注（阅读 / 播放 / 观看 / 曝光），支持单篇深度体检、同题多端实测对照、以及 7 端统一扫码登录等待闭环。**不存 Cookie、不存密码、严守不自动发布红线。**
2. **双模 AI 执行大脑（零 CLI 也能用）**：
   - **内嵌 [Qianzhi-Harness](https://github.com/hqh0421/qianzhi-harness) SDK（自带大模型 API）**：没装 AGY / Codex CLI 的普通用户，只需在设置填自己的大模型 API Key（DeepSeek / 智谱 / OpenAI / Ollama 均可），直接在进程内跑 5 层确定性 Harness + 工作区路径护栏 + SQLite 断点续跑。
   - **本机强脑 CLI 模式**：已装 Antigravity (`agy`) 或 OpenAI `codex` CLI 的用户，一键直连吃满最强算力。
3. **视频与数字资产金库**：新用户首次打开 1 步指定专属文件夹即可自动初始化标准目录，统一管理 **视频工程（16:9/9:16 播放 + 三规格封面 + SRT + 5 端发布包 + 实时关联 6 端数据）**、**创始人声纹库（在线试听 + 多音字预检 + Colab 任务单）**、**形象底片库** 与 **Demo/动效/音效素材库**。
4. **Antigravity 极简对话台**：100vh 固定视口、底部锚定输入卡、默认收起的侧滑历史与任务抽屉，支持粘贴截图与附件。
5. **纯本地 SQLite 持久化**：所有结构化数据保存在单文件 `contentstudio.db`（WAL 模式），大媒体留本地工作区，数据完全归你自己所有。

---

## 快速开始

### 方式一：下载 Windows 独立安装包（推荐，零环境配置）

从 **[GitHub Releases](https://github.com/hqh0421/ContentStudio/releases)** 或官网下载 `ContentStudio-Setup-x.y.z.exe`（约 38 MB）：
- 内置便携 **Node.js + 嵌入式 Python 3.12（含 `qianzhi-harness` SDK）+ `opencli`**，空白 Windows 10/11 电脑双击安装即可直接用；
- 安装态自动将用户数据存在 `%LOCALAPPDATA%\ContentStudio\data\`，后续官网发新版直接覆盖安装，**数据 100% 保留**；
- 双击桌面快捷方式自动静默同时拉起主服务与多平台桥，打开无地址栏原生桌面窗口。

### 方式二：源码运行（Windows / macOS / Linux）

需 **Node.js 22+**（使用内置 `node:sqlite`）：

```bash
git clone https://gitee.com/xiaohuanghexiaofu/ContentStudio.git
cd ContentStudio/app
npm install
npm start
# 浏览器打开 http://127.0.0.1:8787
```

启动宿主机多平台只读采集桥（可选，需 Chrome + OpenCLI 扩展）：

```bash
cd ContentStudio/app
node scripts/mp-bridge.mjs
```

### 一键构建 Windows 独立安装包

```powershell
powershell -ExecutionPolicy Bypass -File desktop/build-installer.ps1
```

---

## 商业模式与开源边界

- **个人单机版**：永久开源免费（Apache-2.0），完整包含本地创作、7 端看板、声纹/形象管理、内嵌 Qianzhi-Harness SDK（自带 API Key）。
- **企业团队版 / 定制落地**：如需多人协作审批流（RBAC）、多矩阵号云端托管、企业知识库合规引擎或私有化部署，对接 [Qianzhi AgentOS](https://github.com/hqh0421/qianzhi) 或联系团队定制。

## 开源协议

本项目基于 [Apache License 2.0](LICENSE) 开源。
