# ContentStudio 0.3.2 测试报告

日期：2026-11-15 · 环境：Windows 11 / Docker Desktop / `contentstudio:0.3.2` / Node 22.22 · 访问 `http://127.0.0.1:8787`

本轮解决三个问题：① 平台数据偏少、是否取自 Excel；② 补齐「拉发布记录 / 拉单篇详情」能力；③ 明确存储形态。

## 1. 数据源核查：没有 Excel，是后台导出 CSV 漏了三类

对 `自媒体运营/wx公众号/运营/数据/` 全盘扫描（含子目录与 `~/Downloads`）：

- **没有任何 `.xlsx` / `.xls` / `.et` 文件**。目录里有一条发布记录标题叫「中小企业上AI，从一张Excel开始」，那是文章标题，不是数据文件。
- 数据来自公众号后台导出的 **CSV**，以及 0.1.0 导入的 Markdown 全文、封面图、`all_articles.json`。
- 最新一批导出在 `每日数据/`，主文件 mtime 均为 **2026-11-13**（`文章转化.csv` 停在 09-19、`文章评论.csv` 停在 10-17，这两类后台此后没有再导出）；11-15 当天没有更新的导出，也没有新下载文件。
- 0.3.1 只识别 **6 类**，漏了 `文章转化.csv`（29 篇单篇详情）、`文章评论.csv`（40 条）、`投流记录.csv`（当前空表）；`发表记录.csv` 虽被读取，但只用于补 `articles.msgid`，没有落成可查询的发布记录（`publications` 表当时 0 行）。

## 2. 权限边界实测（同一 AppID / 已放行白名单）

| 接口 | 结果 |
|:--|:--|
| `cgi-bin/token`、`draft/batchget`、`draft/get`、`material/*` | 正常（草稿箱 3 条、素材库 222 张图） |
| `datacube/*`（getarticlesummary / getarticletotal / getusersummary / getuserread / getusershare） | `48001 api unauthorized` |
| `freepublish/batchget`（发布记录） | `48001` |
| `freepublish/get`（单篇详情） | `48001` |
| `comment/list`（评论） | `48001` |

结论：账号缺「数据统计 / 发布 / 评论」类接口权限，与凭据、白名单、7892 代理无关。因此新能力做成**在线优先 + 后台导出兜底**。
> 2026-11-15 复核更正：`getaccountbasicinfo` 显示该号为订阅号 / 个人主体 / 未认证；微信官方规定这类接口「仅企业主体已认证账号可调用」，且 2025-07 起回收个人主体账号调用权限，而个人主体无法微信认证。原报告「认证后在线通道自动生效」的表述不成立——除非把账号主体变更为企业并完成认证。

## 3. 重新拉最新数据：九类全量导入

`cd app && node scripts/collect-csv.mjs` 复制 9 类最新导出到 `app/data/import/`，容器内 `POST /api/metrics/import` 先干跑再真写。

| 文件 | 行数 | 落库 |
|:--|--:|:--|
| 发表记录.csv | 56 | `wechat_publish_records`（54 条匹配本地文章，2 条如实标未匹配） |
| 文章累计.csv | 14 | `articles` 累计指标（只填空缺） |
| 文章明细.csv | 687 | `metrics_daily` |
| 每日总览.csv | 76 | `metrics_overview` |
| 阅读来源.csv | 189 | `read_sources` |
| 关注来源.csv | 93 | `follower_sources` |
| 文章转化.csv | 29 | `article_details`（27 篇关联到本地文章） |
| 文章评论.csv | 40 | `article_comments`（40 条全部关联） |
| 投流记录.csv | 0 | `promotion_records`（空表，保留能力） |

**导入前后对比**

| 指标 | 0.3.1 | 0.3.2 |
|:--|--:|--:|
| 有指标文章 | 47 篇 | **52 篇** |
| 指标覆盖率 | 60.5% | **68.4%**（52/76） |
| 累计阅读 | 24,291 | **24,439** |
| 发布记录 | 0 | **56 条** |
| 单篇详情 | 0 | **29 篇** |
| 读者评论 | 0 | **40 条** |

`文章转化.csv` 是 2026-09-12 的单篇快照，只用于填补 `articles.reads IS NULL` 的 **7 篇**，即使 `overwrite:true` 也不覆盖已有累计值；其他八类按唯一键 upsert，重复导入幂等。

## 4. 新增能力实测

| 能力 | 入口 | 实测结果 |
|:--|:--|:--|
| 拉发布记录 | 运营页「拉取发布记录」 / `POST /api/publications/pull` | 在线 48001 → 自动跑九类 CSV 导入，返回 `source='csv'` 与 `fallback_reason`；`total=56 / matched=54 / unmatched=2` |
| 拉单篇详情 | 详情弹层「重新拉取这一篇」 / `POST /api/articles/:id/detail/pull` | 在线 48001 → 刷新 CSV 后返回聚合详情，如实标注来源 |
| 查看单篇详情 | `GET /api/articles/:id/detail` | #4 聚合出阅读 1,423 / 单篇阅读人数 1,424 / 完读率 21.9% / 平均 87 秒 / 27 赞 / 28 在看 / 11 评论 / 14 天每日明细 / 7 条导出评论 / 发布记录 |
| 运营页导入 / 上传 | `POST /api/metrics/import` / `import/upload` | 9 类识别；上传上限放宽到 12 个文件 |
| 一键流水线第四步 | `POST /api/pipeline/run`（steps=metrics） | `status=done`，步骤详情写明「在线数据接口未授权，已改由后台导出 CSV 补入」，返回 `source=csv` |

## 5. 界面实测

用本机无头 Chrome + CDP 真实点击验证（内置浏览器截图通道本次返回超限，改用本机 Chrome）：

- 顶部 5 个按钮齐全，含新增「拉取发布记录」；提示「已发现 9 类后台导出」。
- 单篇表现表格 76 行均有「详情 / 查看」按钮；点击 #4 打开弹层：14 个指标格、14 天每日明细、6 条评论、底部「重新拉取这一篇」固定可见（`bottom=678 < vh=746`）、状态显示中文「已发布」。
- 「发布记录 · 单篇详情」卡片显示「56 条后台发表记录 · 已匹配 54 篇 · 单篇详情 29 篇 · 评论 40 条」，表格含标题 / 日期 / msgid / 关联 #id。
- 四项统计卡：2.4 万阅读、107 分享、142 关注、52/76 覆盖（68.4%）；近 7 天走势与数据结论卡正常。

## 6. 回归与交付

- `node scripts/smoke.mjs`：**33 项全过**（新增九类可见、发布/详情/评论计数、发布记录接口、单篇详情聚合接口）。
- 7 个前端静态资源全部 200；容器 `healthy`，`APP_VERSION=0.3.2`。
- 一键流水线仅跑 metrics 步骤：`done`，降级文案与 `source=csv` 正确。
- 文档：`docs/ops/deploy.md` §12.7、`docs/ops/release-map.md`、`docs/architecture/04-外部通道与一键流水线.md` §7。

## 7. 如实保留的缺口

1. 仍有 **24 篇已发布文章无指标**：后台「文章累计.csv」只导出 14 篇、「文章转化.csv」只导出 29 篇，其余文章后台没有给累计数据，不编造、不填 0。
2. **2 条发布记录未匹配**：后台用了短标题（「中小企业上AI，从一张Excel开始」→ 本地 #20；「一个外贸企业AI助手 三周上线」→ 本地 #19）。为避免前缀匹配错配，没有自动硬关联，卡片里标「未匹配」。
3. **3 篇无发表日期**（#69 / #76 等）不在后台发表记录覆盖范围，保持空白。
4. `投流记录.csv` 是空表；`文章转化.csv` / `文章评论.csv` 的导出时间早于主数据，界面已显示来源与时间，不伪装成实时。
5. 在线发布 / 单篇 / 评论 / 数据接口对个人主体订阅号不开放（个人主体无法微信认证）；当前全部走后台导出。若将来变更为企业主体并完成认证，在线通道无需改代码即可生效。

## 8. 存储形态（回答用户提问）

**结构化数据全部在 SQLite 数据库**，不是散落的本地文件：Node 22 内置 `node:sqlite`，运行文件 `/data/contentstudio.db`，经 `./app/data:/data` 卷持久化（宿主机 `app/data/contentstudio.db` 与容器内是同一份）；配置在 `settings` 表，凭据只在本机 `.env`（不入库、不进镜像）。

**本地文件只放非结构化资产**：封面与媒体 `app/data/media/`、后台导出原件 `app/data/import/`、导入报告 `app/data/import-report.json`、备份 `app/data/backups/`。备份走 `POST /api/admin/backup`（服务进程内在线备份），不要外部进程直接复制运行中的 SQLite。
