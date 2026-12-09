# 视频动效拆解（motion-teardown）

把 16 条头部 UP 主的口播、科普、评测视频拆成带时间戳的文字卡，再提炼成可复刻的动效配方库，供 ContentStudio 的素材库和视频生成使用。**只沉淀文字，不保存任何原片画面。**

## 从哪读起

| 你想 | 看 |
|:--|:--|
| 看结论和建议 | [00-口播与科普视频动效拆解-汇总报告.md](00-口播与科普视频动效拆解-汇总报告.md) |
| 找一个具体手法怎么用、有哪些实例 | [recipes/motion-recipes.md](recipes/motion-recipes.md)（数据版 `motion-recipes.json`） |
| 看某一条片是怎么做的 | [recipes/cards-index.md](recipes/cards-index.md) 找到片子，再进 [cards/](cards/) |
| 了解头部团队的工作流和工具链 | [research/口播与科普动效-制作方法与工具链.md](research/口播与科普动效-制作方法与工具链.md) |
| 确认某个素材或模板能不能用 | [research/动效市场与平台规则.md](research/动效市场与平台规则.md) |
| 自己再拆几条片 | [pipeline/README.md](pipeline/README.md) 和 [pipeline/PLAYBOOK.md](pipeline/PLAYBOOK.md) |

## 目录

```
motion-teardown/
├─ 00-口播与科普视频动效拆解-汇总报告.md   结论、做法、市场结论、16 条片总表、落地方案、待确认清单
├─ schema/
│  └─ video-teardown-card.schema.json     拆解卡的 JSON Schema（contentstudio.video-teardown/v1）
├─ research/                              两份网络调研（制作方法与工具链 / 动效市场与平台规则）
├─ cards/                                 16 张拆解卡，每张一个 JSON 和一个同名 Markdown
├─ recipes/
│  ├─ motion-recipe-defs.json             配方库的定义（人工维护）：手法、别名、钩子类型、结构骨架、节奏分档
│  ├─ motion-recipes.json / .md           生成的配方库：定义 + 自动收集的实例
│  ├─ cards-index.json / .md              生成的卡片索引
│  └─ pacing-benchmark.json / .md         生成的节奏基准
└─ pipeline/                              抽帧、校验、生成脚本与拆解手册（不含任何下载工具）
```

## 这一版的数字

| 项 | 数量 |
|:--|--:|
| 拆解卡 | 16（横屏 13，竖屏 3；B 站 14，YouTube 2） |
| 手法 | 71，分 7 类 |
| 带时间戳的实例 | 243（纯动效可复刻 178，需要实拍 51，需要三维或专门素材 14） |
| 开头钩子类型 | 11 |
| 整片结构骨架 | 8 |
| 节奏分档 | 3 |

## 重新生成

所有生成物都可以由脚本重算，命令见 [pipeline/README.md](pipeline/README.md)。校验两条都要过：`schema-check.mjs`（对 Schema）和 `validate.mjs`（一致性）。改配方库的内容要改 `motion-recipe-defs.json`，不要直接改生成物。

## 约束

- **不保存、不复制原片的画面和声音。** 视频与抽帧图片在分析后就删掉了，不进仓库，也不会进素材库。
- **卡片引用原片只引钩子处的第一句**，不成段转载。
- **卡片里标注的风险要跟着资产走**：广告段、出镜人肖像、梗图版权、地图规范、史实未核验。
- **不把「从平台下载视频来拆」做成产品能力**，只接受用户自己提供或已授权的文件。
- 本目录是研究产出，没有改动产品代码。怎么接入素材库见汇总报告第 5 节，未定的事项见第 7 节。
