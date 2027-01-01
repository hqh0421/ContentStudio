<p align="center">
  <img src="app/public/brand/logo.svg" width="84" height="84" alt="ContentStudio Logo">
</p>

<h1 align="center">ContentStudio</h1>

<p align="center">
  <strong>Local-First AI Content Creation &amp; 7-Platform Operations Studio</strong><br>
  本地优先的 AI 图文 × 视频全链路创作与全网 7 端运营工作台 · 内嵌 <a href="https://github.com/hqh0421/qianzhi-harness">Qianzhi-Harness</a> SDK（自带 API）· Windows 一键安装包
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md"><strong>📖 简体中文文档（推荐国内/Gitee 用户阅读）</strong></a> · <a href="https://github.com/hqh0421/ContentStudio/releases">Windows Installer (v0.4.46)</a> · <a href="https://gitee.com/xiaohuanghexiaofu/ContentStudio">Gitee</a>
</p>

---

## Why ContentStudio?

Creators and founder-led teams juggle **articles, videos, covers, voice profiles, scripts, pre-publish QA gates, and analytics across 7 platforms** — usually scattered across 20 folders and spreadsheets.

**ContentStudio** puts the entire creation & operations loop into one clean, **local-first desktop workbench**:

- **Local-First & Zero Lock-In**: All structured data lives in a single WAL-mode **SQLite** database (`contentstudio.db`), and large media/voice/video assets live in your own chosen local workspace folder. **Zero cookies or passwords are ever exported or stored by ContentStudio.**
- **Dual-Mode AI Execution Engine**:
  - **Embedded [Qianzhi-Harness](https://github.com/hqh0421/qianzhi-harness) SDK (Zero CLI, BYOK)**: Works out of the box with any OpenAI-compatible API Key (DeepSeek, GLM, OpenAI, Ollama, etc.) — featuring 5-layer deterministic harness, workspace path guardrails, and SQLite checkpoints.
  - **Local CLI Power Mode**: Optionally delegates heavy multi-step production jobs directly to local `agy` (Antigravity) or `codex` (OpenAI Codex) CLIs.
- **7-Platform Read-Only Operations Hub**: Unified dashboard & post-level analytics across **WeChat Official Account, Douyin, WeChat Channels, Xiaohongshu, Bilibili, YouTube, and X (Twitter)** with native metric definitions (Reads / Plays / Views / Impressions), QR login polling, and strict **zero auto-publish** guardrails.
- **Video & Digital Asset Vault**: Manage video episodes (16:9 / 9:16 playback, 3-aspect covers, SRT, 5-platform publish packs, pre-publish gate), founder **Voice Bank** (206 HTTP audio streaming + Chinese TTS polyphone pre-check + Colab job generator), **Avatar Cutouts**, and reusable Demo / Motion / SFX libraries.
- **Antigravity-Style Minimal Chat**: Fixed viewport bottom composer, collapsible History & Tasks drawer, file/image paste support.

---

## Quick Start

### Option 1: Standalone Windows Installer (Recommended — Zero Setup)

Download the latest `ContentStudio-Setup-x.y.z.exe` (~43 MB) from **[GitHub Releases](https://github.com/hqh0421/ContentStudio/releases)**:

- Bundles **Node.js**, **Embeddable Python 3.14.11 + Qianzhi-Harness SDK**, and **OpenCLI** — no terminal or runtime installation required.
- Installs per-user (zero UAC admin prompt) into `%LOCALAPPDATA%\Programs\ContentStudio`.
- Stores user data separately in `%LOCALAPPDATA%\ContentStudio\data` so future version upgrades preserve 100% of your database and settings.
- Automatically launches both the main server (`8787`) and host multi-platform bridge (`19826`) in a clean native desktop app window.

### Option 2: Run from Source (Windows / macOS / Linux)

Requires **Node.js 22+** (uses native `node:sqlite`).

```bash
git clone https://github.com/hqh0421/ContentStudio.git
cd ContentStudio/app
npm install
npm start
# Open http://127.0.0.1:8787
```

Optional host bridge for multi-platform read-only analytics (requires Chrome + [OpenCLI](https://www.npmjs.com/package/@jackwener/opencli)):

```bash
cd ContentStudio/app
node scripts/mp-bridge.mjs
```

### Build the Standalone Windows Installer Yourself

Requires Rust (`cargo`), `uv`, and Inno Setup:

```powershell
powershell -ExecutionPolicy Bypass -File desktop/build-installer.ps1
```

Outputs `desktop/dist/ContentStudio-Setup-<version>.exe` and `desktop/dist/latest.json` (with SHA256).

---

## Architecture Overview

```text
ContentStudio/
├── app/
│   ├── server.js                      # Express 5 + SQLite (WAL) API server
│   ├── lib/
│   │   ├── db.js                      # Local SQLite schema (articles, multi-platform, video vault)
│   │   ├── runner.js                  # Dual-mode engine: Local CLI (AGY/Codex) + Embedded Qianzhi-Harness SDK
│   │   ├── multi-platform.js          # 7-platform overview & normalized metrics aggregator
│   │   ├── video-assets.js            # Workspace vault scanner, TTS guard, Colab job builder, folder picker
│   │   └── llm.js                     # OpenAI-compatible BYOK model adapter
│   ├── scripts/
│   │   ├── mp-bridge.mjs              # Local read-only browser bridge (opencli v2.2+ multi-profile)
│   │   └── qianzhi_harness_runner.py  # In-process Qianzhi-Harness SDK worker with workspace guardrails
│   └── public/                        # Zero-build native ES Module SPA
└── desktop/
    ├── src/main.rs                    # ~245 KB native Rust launcher (hidden server+bridge, app window)
    ├── installer.iss                  # Inno Setup standalone installer specification
    └── build-installer.ps1            # One-command Windows release builder
```

---

## Safety & Privacy Boundaries

1. **No Auto-Publish**: ContentStudio prepares drafts, covers, scripts, QA gate reports, and publish packs, but **never clicks final Publish** on any platform.
2. **Zero Credential Storage**: Platform login sessions remain strictly inside your own local Chrome profile; ContentStudio never exports or stores cookies or passwords.
3. **Workspace Sandboxing**: Embedded `qianzhi-harness` file tools are constrained by `GuardrailMiddleware` strictly inside your selected workspace folder.

---

## Related Projects & License

- **[Qianzhi-Harness](https://github.com/hqh0421/qianzhi-harness)**: Embeddable Python agent runtime & 5-layer harness SDK (Apache-2.0).
- **[Qianzhi AgentOS](https://github.com/hqh0421/qianzhi)**: Self-hosted multi-tenant enterprise AgentOS platform.

Licensed under the [Apache License 2.0](LICENSE).
