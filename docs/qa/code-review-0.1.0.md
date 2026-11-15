# ContentStudio 0.1.0 · 代码审查记录

日期：2026-11-15 · 范围：`app/server.js`、`app/lib/db.js`、`app/scripts/import-wechat.mjs`、`app/public/**`、Dockerfile / compose

## 1. 结论

**可以合并并部署到内网单用户环境**。未发现阻断级问题（P0/P1）。有 4 项 P2 需要在对外暴露或多平台扩展前处理，已在下面列出。

## 2. 发现

| 级别 | 问题 | 位置 | 处理 |
|:--|:--|:--|:--|
| P2 | 默认无认证，端口监听 0.0.0.0 | compose / server | 保留可选 Basic Auth；部署文档强制公网开启；仅本机默认 |
| P2 | Markdown 只做正则清洗，不是完整 sanitizer | `server.js → safeHtml` | 当前只导入自有内容；若开放外部素材入库，需换 sanitizer（如 DOMPurify 服务端实现） |
| P2 | 写接口无 CSRF / Origin 校验 | 全部 POST/PATCH | 单用户 + Basic Auth 下风险低；公网前加 Origin 白名单或 CSRF token |
| P2 | `title_norm` 全局唯一，跨平台同名会冲突 | `articles` schema | 当前只有公众号；接小红书后改为 `UNIQUE(title_norm, platform)` |
| P3 | 导入时整目录重写媒体，运行中导入可能短暂锁库 | `copyMedia` | 文档要求先 stop 容器再导入；后续改为增量复制 |
| P3 | 结论基于累计指标，不是时间序列 | `insights` | 文案已标「累计」；后续接日粒度再做趋势 |
| P3 | 列表一次返回最多 500 篇，无分页 | `GET /articles` | 78 篇无压力；>1000 篇加分页 |
| P3 | `node:sqlite` 为 experimental | `lib/db.js` | 锁 Node 22；DB 层隔离，可迁移 |
| P3 | 外部进程无法在 Windows 数据卷上打开运行中的 SQLite | `backup.mjs` | 已改为服务进程内 `/api/admin/backup`；脚本离线兜底 |

## 3. 已修复（审查过程中）

1. 导入标题匹配：精确 → 目录号 → 公共前缀，内容缺口从 4 降到 0；修正 `「」` 与 `**10-31 发表**` 的归一化/日期解析。
2. 状态判定：无日期但有发表记录的文章不再误判为草稿；#67 草稿正确保留。
3. 首次重复导入产生 5 条重复（归一化规则变更），已清库重导并验证幂等。
4. Markdown 首行 H1 与服务端标题重复，渲染时剥离首个 `<h1>`。
5. 创作页标题输入被右侧工具栏挤压，补 `flex:1;min-width:0`。
6. 素材页封面数与接口返回不一致，统计改用实际资产数。
7. 运营页搜索框自动聚焦导致页面加载即出现焦点环，移除自动聚焦。

## 4. 复用检查

- 样式：`styles.css` 为共享层快照，应用增量只在 `app.css`；未复制颜色 token。
- 组件：卡片、数字卡、徽标、表格、标签全部复用共享 class。
- 配置：数据源 / 分区 / 闸门三项配置各一份，前端不硬编码。
- 状态：文章状态映射只在 `format.js`；服务端只存字符串，不复制显示文案。
- 结论：计算口径只在 `server.js → /api/insights`；前端只渲染。

## 5. 安全基线

- 依赖：仅 express / marked，`npm audit` 无高危（安装时 `--no-audit`，发布前需补跑）。
- 凭据：仓库无账号、token、cookie；源目录只读。
- 路径：`/media` 使用 `path.basename` + 目录前缀校验。
- SQL：全部参数化；动态 WHERE 列名固定。
- 错误：不返回堆栈；日志只在容器 stdout。
- 备份：DB 与 media 均落数据卷，不进镜像。

## 6. 合并门控

- [x] 冒烟 14 项全过
- [x] 写路径（创建 / 发布守卫 / 发布 / 清理）通过
- [x] 导入幂等
- [x] 容器健康与重启持久化
- [ ] 公网认证与 CSRF（暴露前必须）
- [ ] 移动端真机（下版）
