# ContentStudio 0.1.0 · 测试报告

日期：2026-11-15 · 环境：Windows 11 / Node 22.22 / Docker 29.6（Linux 容器）· 被测：`contentstudio:0.1.0`

## 1. 结论

**可上线（内网单用户）**。真实公众号数据已导入，五个视图可用，创建 → 编辑 → 预览 → 发布登记的写路径通过，容器健康检查与重启持久化通过。外网连接器与多用户不在本版范围。

## 2. 数据导入结果

| 项 | 数量 | 说明 |
|:--|:--|:--|
| 索引记录 | 78 | `已发文章索引.md`，含 1 篇已下架、1 篇草稿 |
| 周复盘日期 | 61 | 08-17 ~ 11-12；后期 17 篇从索引备注解析 |
| Markdown 文件 | 96 | 目录内全部 `.md`，含资料包与草稿 |
| 匹配全文 | 78/78 | 精确 + 分目录号 + 公共前缀兜底，内容缺口 0 |
| 累计指标 | 49 篇 | `all_articles.json`（2026-10-13 抓取） |
| 入库文章 | 78 | published 76 / draft 1 / archived 1 |
| 有指标文章 | 43 | 合并 JSON / 累计 CSV / 明细 CSV / 周复盘后 |
| 封面 | 76 | 复制到 `data/media/<id>/cover.*` |
| 媒体文件 | 280 | 封面 + 正文引用插图，186 MB |
| 阅读来源 | 7 行 | `阅读来源.csv`（09-02 ~ 10-01） |
| 关注来源 | 4 行 | `关注来源.csv` 聚合 |
| 累计阅读 | 22,036 | 43 篇有指标合计 |
| 累计分享 / 关注 | 107 / 142 | 同上 |

**缺口（如实保留，不猜测）**

- 无发布日期 3 篇：#62 UPS 电源、#69 一体化业务系统、#75 合规咨询。
- 无阅读指标 35 篇：导入报告 `app/data/import-report.json` 列全。
- 指标覆盖 42/76（55.3%）；一篇 archived 有指标但不计入已发。

## 3. 接口冒烟（14 项，ALL PASS）

`app/scripts/smoke.mjs`：

```
OK health — v0.1.0 articles=78
OK overview 有数据 — 76 published / 22036 reads
OK overview 指标覆盖 — 55.3%
OK articles 列表 — 78 篇
OK 文章详情含正文与 HTML — 1984 字符
OK 正文不重复 H1
OK topics — 6 条
OK sources 20 个 — 导入 78 篇 · 指标 43 篇
OK 闸门 10 + 3 已下发
OK insights — 4 条
OK metrics 来源与关注 — 来源 7 行 · 关注 4 行
OK render 去 H1 并保留加粗
OK 封面可访问 — image/png /media/71/cover.png
ALL PASS
```

## 4. 写路径手工测试

| 用例 | 步骤 | 期望 | 实际 |
|:--|:--|:--|:--|
| 新建草稿 | `POST /api/articles` 标题 + 正文 | 201，状态 draft | 通过（id 79） |
| Markdown 渲染 | `POST /api/render` | 去 H1、保留加粗 | 通过 |
| 闸门守卫 | `POST /publish` 不带 gate | 400 | 通过 |
| 正常发布 | gate=PASS + manual_confirm=true | 200，status published，写 publications | 通过 |
| 清理测试稿 | 删除 publications + article | 回到 78 篇 | 通过 |
| 选题拍板 | `PATCH /topics/:id` | 状态 adopted | 通过（UI 实测 4→3 待拍板） |
| 结论采纳 | `POST /insights/:id/adopt` | 状态 adopted | 通过 |
| 导入幂等 | 连续两次 `import-wechat` | 仍 78 篇、无重复 title_norm | 通过 |

## 5. 部署验证

| 项 | 结果 |
|:--|:--|
| `docker build -t contentstudio:0.1.0 .` | 成功 |
| `docker compose up -d` | 容器 Up，端口 8787 |
| `/api/health` | `{ok:true, version:"0.1.0", articles:78}` |
| Docker healthcheck | `healthy` |
| 容器内存 | 20 MiB（空闲） |
| 重启持久化 | `compose restart` 后仍 78 篇，media 280 文件 |
| 在线备份 | `/api/admin/backup` 成功；备份 184.9 MB（DB + media），保留 1 份 |
| 端口绑定 | 默认 `127.0.0.1:8787`，仅本机 |
| 封面静态服务 | 200 image/png，缓存 7 天 |

## 6. 视觉走查

- 总览：hero、4 张数字卡、四步闭环、最近发布、结论卡；真实封面与指标正常。
- 选题：6 张复盘候选、A–F 分区、数据源 20 行、对标账号空态。
- 创作：78 篇列表、草稿编辑、Markdown 预览、真实封面与插图、发布登记弹层（10+3 项）。
- 素材：75 张真实封面网格；站外信源只显示状态，不展示虚构内容。
- 运营：单篇表、阅读来源、关注来源、类型表现、结论采纳。
- 窄屏未做真机回归【待补】；CSS 断点已设 1200/980/860。

## 7. 未覆盖 / 风险

- 未做多用户、并发写、权限与 CSRF 测试（单用户内网）。
- 未做备份恢复演练（备份脚本已跑通，恢复步骤见 deploy.md）。
- 未接真实 X / Reddit / Discord，无法测配额与审批失败路径。
- 未做 Safari / 移动端真机。
- Basic Auth 默认关闭，公网暴露前必须开启。

## 8. 复跑命令

```bash
cd app
node scripts/import-wechat.mjs
node scripts/smoke.mjs
node scripts/backup.mjs
docker compose ps
```
