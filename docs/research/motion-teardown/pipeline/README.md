# 拆解流水线（pipeline）

把一条有授权的视频文件变成一张拆解卡，再把一批卡提炼成配方库。脚本只依赖 Node 18+ 和 ffmpeg，不需要安装任何包。

## 不包含什么

- **下载工具不在这里。** 取视频依赖各平台的接口和登录态，属于一次性研究工具，不进仓库，也不应该做进产品。产品侧只接受用户自己提供或已授权的文件。
- **视频和抽帧图片不进仓库。** 它们是原作者的素材，分析完即删；仓库里只留文字卡。
- **音频没有分析。** 所有卡的 `sound` 段都如实写「未做音频分析」。

## 单条视频

```bash
# 1. 抽帧 + 镜头切点统计（竖屏加 --th=480 --cols=8 --rows=2）
node analyze.mjs "<视频.mp4>" "<frames/<id>>"
# 取一张全尺寸单帧，用来核对字幕和数字
node analyze.mjs "<视频.mp4>" "<frames/<id>>" --frame=123.4

# 2. 按 PLAYBOOK.md 看图写卡 -> cards/<id>.json

# 3. 校验（两条都要过）
node schema-check.mjs ../schema/video-teardown-card.schema.json cards/<id>.json
node validate.mjs cards recipes/pacing-benchmark.json

# 4. 生成可读版
node card2md.mjs cards cards
```

## 一批视频之后

在 `docs/research/motion-teardown` 目录下运行：

```bash
# 节奏基准（需要抽帧产物 metrics.json，抽帧目录删掉之后就不必再跑，结果已存盘）
node pipeline/bench.mjs <frames 目录> recipes/pacing-benchmark.json cards

# 校验 + 生成
node pipeline/schema-check.mjs schema/video-teardown-card.schema.json cards
node pipeline/validate.mjs cards recipes/pacing-benchmark.json
node pipeline/card2md.mjs cards cards
node pipeline/build-index.mjs cards recipes/motion-recipe-defs.json recipes ../cards/
```

## 脚本一览

| 脚本 | 作用 |
|:--|:--|
| `analyze.mjs` | 抽帧拼图（hook / all / mid / shots）、全尺寸单帧、镜头切点统计，输出 `metrics.json` |
| `schema-check.mjs` | 用 JSON Schema 校验卡片（自带一个够用的小校验器，不依赖第三方包） |
| `validate.mjs` | Schema 表达不了的一致性检查：ID 派生、画面占比合计、节奏数字与实测一致、手法时间不越界、没有泄漏本机路径 |
| `card2md.mjs` | 卡片 JSON 生成同名 Markdown |
| `bench.mjs` | 汇总各片的节奏指标，生成 `pacing-benchmark.json/.md` |
| `build-index.mjs` | 生成 `cards-index` 与 `motion-recipes`（手法定义 + 自动收集的实例 + 钩子类型 + 结构骨架 + 节奏分档） |
| `merge-defs.mjs` | 把增补的手法定义合并进 `motion-recipe-defs.json`（按 key 覆盖，alias 去重） |
| `variants.mjs` | 给已有手法挂「变体」说明，避免为一个小差别新造手法 |
| `keys.mjs` | 列出卡片里用到的所有 `recipe_key`，标出还没归并的 |
| `review.mjs` | 紧凑打印卡片内容，人工校对用 |

## 新增一批卡之后要做的事

1. 跑 `keys.mjs` 看有没有新造的 key；有的话判断是「归到已有手法」（在定义文件的 `aliases` 里登记）还是「确实是新手法」（在定义文件里新增一条，写全定义、触发条件、参数、复刻方法、可移植性、注意事项）。
2. 重新运行 `build-index.mjs`，要求输出「未定义 0 个、已定义但未观察到 0 个」。
3. 钩子类型和结构骨架是人工归纳的，写在定义文件的 `hook_patterns` / `structure_patterns` / `rhythm_tiers` 里；新片子如果落在已有类型之外，再补一条。

## 已知局限

- 分析副本通常只有 480p，小字读不清。**凡是写进卡里的字幕引文和数字，都要用全尺寸单帧核对。**
- 镜头切点检测是估计值：连续动画和 CG 融合的片子会被读成很慢甚至漏切。
- 两个采样帧之间的入场、退场过程没有逐帧确认，卡里已标「（过程为推断）」。
- 画面构成占比是人工归类，误差约 ±5 个百分点。
