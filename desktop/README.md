# ContentStudio Windows 桌面端（`.exe`）

纯原生 Rust 轻量桌面壳（无黑框 CMD、约 200 KB），直接复用 `app/` 全部前后端与 SQLite 资产，零代码重写。

## 双击 `ContentStudio.exe` 自动做的 4 件事
1. 自动定位相邻的 `app/`（或 `runtime/node.exe` 便携运行时）；
2. 若端口 `19826` 空闲，静默拉起 `mp-bridge.mjs`（多平台浏览器桥）；
3. 若端口 `8787` 空闲，静默拉起 `server.js`（ContentStudio 主服务，支持 `--port`）；
4. 以原生 App 模式打开无地址栏桌面窗口（优先 Edge/Chrome App 模式，关闭窗口自动清理子进程）。

## 一键编译

```powershell
powershell -ExecutionPolicy Bypass -File desktop/build-exe.ps1
```

产物输出至：`desktop/dist/ContentStudio.exe`。

## 分发给新用户的便携目录结构
```text
ContentStudio-Portable/
├── ContentStudio.exe      # 双击启动
├── runtime/node.exe       # 可选：内置便携 Node 22/24，免用户装 Node
└── app/                   # ContentStudio 主程序（不含个人 app/data）
```
