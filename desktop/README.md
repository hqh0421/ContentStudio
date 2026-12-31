# ContentStudio Windows 桌面端与官网安装包（`ContentStudio-Setup.exe`）

纯原生 Rust 轻量桌面壳 + Inno Setup 单文件安装向导，发到官网给空白 Windows 10/11 电脑**下载 → 双击安装 → 直接开用**（免装 Node、免装 Python、免装 CLI）。

## 安装包里内置了什么（零外部依赖，整包仅 ~38 MB）
1. **`ContentStudio.exe`**（原生 Rust 壳，零黑框 CMD）：双击自动同时拉起 `mp-bridge.mjs`（19826）+ `server.js`（8787）并打开无地址栏桌面 App 窗口，关窗自动回收子进程；
2. **`runtime/node.exe`**：内置便携 Node 运行时；
3. **`runtime/python/`**：内置 Windows 嵌入式 Python 3.12 + 预装好的 `qianzhi-harness` SDK（用户只需填自己的大模型 API Key 即可跑完整 Agent 工具链）；
4. **`runtime/opencli/`**：内置 `@jackwener/opencli` 多平台采集 CLI；
5. **`app/`**：纯净生产代码（构建脚本强制剔除个人 `app/data/`）。

## 后续版本覆盖升级（数据绝对不丢）
- 安装目录：`%LOCALAPPDATA%\Programs\ContentStudio\`（免管理员 UAC 弹窗）；
- 用户数据目录：`%LOCALAPPDATA%\ContentStudio\data\`（SQLite、设置、API Key、CSV 全部独立存放）；
- 用户视频资产库：用户首次引导自选的专属文件夹（如 `C:\Users\<你>\ContentStudioVault`）。
- 官网发布新版 `ContentStudio-Setup-0.4.46.exe` 后，用户直接下载覆盖安装，会自动关闭旧进程、仅更新程序文件，**原有数据库与素材 100% 保留**。

## 每次发版只需一条命令

```powershell
powershell -ExecutionPolicy Bypass -File desktop/build-installer.ps1 -Version 0.4.46
```

产物输出至 `desktop/dist/`（不提交 Git，直接上传官网下载页/对象存储）：
- `desktop/dist/ContentStudio-Setup-0.4.46.exe`
- `desktop/dist/latest.json`（含版本号、文件大小、SHA256 校验值）

> 商用授权提示：官网商业分发建议使用 **Inno Setup 6.x**（免费商用授权，避免 Inno Setup 7.x 的非商用限制）。

