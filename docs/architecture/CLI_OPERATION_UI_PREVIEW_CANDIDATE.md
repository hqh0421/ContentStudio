# 独立桌面 CLI 单次操作合成预览

本候选不进入正式工作台、普通 HTTP 服务器、OpenCLI、账号、真实 CLI 或模型。只有独立 Windows launcher 模式 `--cli-operation-preview --port <非默认且未占用端口> [--background]`、同目录固定 Node runtime、显式空的 canonical `cs-operation-preview-*` 数据目录可启动。普通安装程序与 main 分支未改。实际部署前需独立可信制品验证，不能把源码候选当成生产入口。

独立页面展示合成 AGY 协议样本、固定 model/effort、完整输入、隔离 workspace、fixture Node 文件 SHA-256 和固定脚本 SHA-256。所有输入均由宿主固定，浏览器不能设置 CLI 路径、argv、env、模型或提示词。只允许固定页面资源及 state/prepare/confirm/revoke/cancel；拒绝普通工作台、账号、OpenCLI、设置和 dispatch API。loopback 同源和 CSRF-like 检查不是人类同意或 OS 隔离；一次性 challenge 只用来触发真实原生确认，默认 No，退出/撤回/超时不能派发。用户真实同意尚未验收，本次没有打开原生批准对话框。测试注入批准仅在 JS 测试宿主内部，不是 HTTP 或环境开关。

实际准备后使用现有 durable claim、已绑定公开事件 registry、合成 Node stdout 流和真实 SQLite 终态；UI复用公开事件组件、渲染纯文本及取消撤销，不显示 stderr、真实思维或秘密。人工同意和运行范围分开；原生确认撤销由 AbortSignal 关闭确切 helper。单次预览运行最多 120s，独立 HTTP 服务最多 5min。固定样本的工具、模型和用量都是合成标记，非真实执行或计费。

## Windows 环境实测发现

仅在 Node `spawn` 提供 SystemRoot/WINDIR 不够：本机 Windows libuv 会自动补齐遗漏的 PATH、USERPROFILE、TEMP、HOMEDRIVE、HOMEPATH、USERNAME、USERDOMAIN、SYSTEMDRIVE 等 parent 值。此问题让第一次实际合成子进程的严格环境断言失败，未误报通过。现在候选明确设置空 PATH、workspace 内 USERPROFILE/TEMP/TMP/HOME 驱动路径、合成 USERNAME/USERDOMAIN，并保留系统目录；子进程实际环境键和目录值均断言合格。原生 launcher 自身 env_clear，实测外来 NODE_OPTIONS tripwire、DB_PATH 与 helper 环境覆盖未生效。固定路径和最小环境不是低权限账户；用户文件、Windows credential store、DLL、同用户进程与网络隔离仍必须单独验证。不能据此开放真实厂商 CLI。

## 验收

- 实际 Chrome CDP 390px 无横向溢出，真实页面 fixed prepare/confirm（明确宿主测试批准）、公开中间态、终态、合成工具事件、停止/撤销、SQLite durable terminal，与私有 stderr 不外显。拒绝、伪 challenge、确认中撤销（Abort）、重放和其他 API 拒绝。零真实用户批准/厂商 CLI/模型/账号。
- 实际 Rust launcher 离线编译、4 测试通过；实际官方签名 Node 本地候选文件 SHA-256 核对；独立 EXE 默认端口拒绝、实际监听 127.0.0.1、真实页面/状态、旧 API/cross origin/stale challenge 拒绝、0 durable jobs、环境 tripwire 不触发；测试监听、temp DB/profile、临时 Node/EXE 及依赖链接已精确清理，正式 8787/19826 未动。
- Windows 首轮工具 Start-Process -Wait 等整个子进程树，人工停止确切 fixture 后准确清理；第二轮 PowerShell 中文 JSON 解码失败，准确清理；最终用 WaitForExit 等 launcher 本身与 UTF-8 读取全部通过。118 模块及旧 operation/controller/enrollment 测试通过。
- 下一道门是独立低权限进程、网络和文件边界实证（不得把当前工作目录、确认框或最小环境当沙箱）；真实厂商 CLI 仍不启用，真实人类确认由本人操作，真实账户/model entitlement 另验。
