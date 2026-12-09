# 视频动效拆解手册（给执行拆解的代理）

你要拆 **一条** 参考视频，产出 **一份 JSON 拆解卡**。卡片的用途：沉淀成 ContentStudio 素材库里的「视频拆解资产」，让后面的口播 / 科普视频能照着复刻结构与动效手法。读者是内容团队与写渲染代码的工程师，所以要**具体、带时间戳、能照着做**。

**前提：只拆用户提供的、或已取得授权用于分析的视频文件。** 卡里只写文字配方，不保存、不复制任何画面素材。

## 输入

- 拼图目录（每格左上角烧录了该帧的时间戳）：
  - `hook_XX.jpg`：开头 15 秒，每 0.5 秒一帧 —— 拆钩子用
  - `all_XX.jpg`：全片均匀采 96 帧 —— 拆结构、数画面构成用
  - `mid_XX.jpg` / `mid2_XX.jpg` / `mid3_XX.jpg`：全片 30% / 55% / 80% 处起各 30 秒，每 1 秒一帧 —— 看中段口播与动效怎么交替（短视频如果只有 `mid_*` 就看那一个）
  - `shots_XX.jpg`：开头 90 秒内每个硬切点之后的第一帧 —— 看镜头切换密度
  - `metrics.json`：镜头切点统计；`shot_times.json`：开头 90 秒切点时刻
  - `single/`：全尺寸单帧放这里（初始为空）
- 元数据 `meta.json`（标题、作者、发布时间、播放等）。`pubdate` 是 Unix 秒，要换算成 `YYYY-MM-DD`。
- 样板卡：`../cards/BV1JDMQzUEwy.json`（相对本手册）—— **先读它**，字段、粒度、措辞都以它为准。

取单帧（看不清文字、要看转场细节时用，一条视频不超过 6 张）：

```bash
node pipeline/analyze.mjs "<视频 mp4 路径>" "<拼图目录>" --frame=123.4
```

命令会打印新图片路径，再用 Read 工具打开那张图的绝对路径。

## 步骤

1. 读样板卡、`meta.json`、`metrics.json`。
2. 看拼图（**每一轮并行读 4–6 张，不要一张一轮**，省时间也省额度）。必看：`hook_*` → `all_*` → `mid_*`；应看：`shots_*`（超过 3 张只看前 3 张）；选看：`mid2_*`、`mid3_*`（`all` 不足 4 张的短视频必看，长视频时间够再看）。看的时候逐格记「时间戳 + 画面类型 + 画面里有什么」。
3. 数画面构成：把 96 张 `all` 帧逐张归入下面类别并**记录张数**，百分比由张数算（四舍五入，合计 100）：
   `talking_head`（真人出镜说话）/ `broll`（实拍空镜、产品特写、现场画面）/ `motion_graphics`（二维图形动画、图表、示意图、纯文字卡）/ `screen_or_ui`（屏幕录制、手机界面）/ `product_or_studio`（置景棚拍、产品美图）/ `sponsor`（广告段）/ `title_and_credits`（片头片尾包装）/ `other`。类别名可按本片实际情况增删（竖屏片请单列 `text_overlay_on_footage`——实拍画面上叠大段文字的帧），但要在 `basis` 里写明各类张数。
4. **凡是写进卡里的字幕引文、数字、人名，先用全尺寸单帧核对。拼图是把画面缩到 480 像素宽拼出来的，小图上读到的字不作数。** 本批 16 条里有 4 条的钩子引文最初在拼图上读错（「哈哈」实为「哈喽 朋友们」、「果然」实为「既然」、频率与核心数读错），都是靠单帧改回来的。
5. 按样板卡的字段写 JSON，写到任务指定的路径。
6. 自检：`node -e "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'))" "<你的 json>"` 必须通过；再对照下面的红线逐条检查。

## 写卡红线

- **只写你亲眼在帧里看到的**。每个手法都要带时间戳（`t_sec`）。两个采样帧之间的过程（例如元素是怎么飞进来的）如果没看到，就在 `what` 或 `rebuild` 里写「（过程为推断）」。
- 字幕引文照抄你能读清的字；读不清的字用〔?〕占位，不要猜。
- 声音一律写「未做音频分析」，不要编 BGM、音效、语速。
- 百分比、色板、字号这类估计值，要在相邻字段注明「目测估计」。
- `recipe_key` 用 snake_case 英文；**优先复用下面「已知 recipe_key」里的标准 key**，对不上再新造，但要望文生义。新造的 key 事后由维护者归并（在 `../recipes/motion-recipe-defs.json` 的 `aliases` 里登记），不要自己改定义文件。
- `rebuild` 要落到能动手的做法：布局、层级、入场 / 出场方式、缓动与时长量级、用 HTML/CSS/SVG 怎么表达。实拍才有的手法直接写「实拍素材才有，纯动效片可用……替代」。
- `risk` 写与复刻相关的风险：原创者的识别度符号、广告段、出镜人肖像、音乐版权、事实核查、平台合规（广告法极限词、AI 标识、专业资质）。不确定的写「未核验」。
- 不要把任何图片复制到别处，不要引用或转载原视频的台词成段原文（钩子处引用第一句即可）。
- 全文用简体中文，句子短、信息密，不写空话。YouTube 英文片的引文保留原文并加中文括注。
- 卡里不要出现本机路径、用户名、临时目录名。

## 分析副本的完整性

抽帧前先确认文件是完整的：**文件体积 ÷ 时长** 得到的容器码率，应当略高于各路声明码率之和（比值约 1.0–1.05）。比值明显偏低（本批遇到过 0.40）说明文件被截断，后面的内容根本没下下来，中段抽帧会报错，节奏统计也会错。此时应重新取得完整文件，而不是在残缺文件上继续分析。

## 已知 recipe_key（优先复用，共 71 个）

- **A 文字层**：`subtitle_burned_in` 常驻字幕 · `keyword_pop` 关键词花字 · `question_text_card` 提问文字卡 · `section_title_card` 章节标题卡 · `neon_title_card` 霓虹标题卡 · `progress_chip` 章节角标与进度提示 · `in_frame_annotation` 画面内标注 · `source_attribution_badge` 素材来源角标 · `vertical_text_banner` 竖排强调大字条 · `statement_text_card` 观点与警示大字 · `end_card` 片尾卡 · `lyric_subtitle_over_montage` 歌词字幕电影化蒙太奇 · `hand_drawn_writeon` 手写描边显形 · `brand_intro_sting` 品牌片头与转场卡
- **B 数据与图示**：`big_number_emphasis` 大数字强调 · `counter_overlay` 实时计数叠层 · `dark_stat_card` 深色数据卡 · `chart_grow` 图表生长 · `compare_split` 分屏与并排对比 · `schematic_diagram` 示意图与结构图 · `process_list_card` 清单与步骤卡 · `timeline_animation` 时间轴与年表动画 · `spec_badge_overlay` 规格贴片卡 · `quantity_visualization` 数量具象化 · `evidence_document_insert` 证据文件插屏 · `chat_bubble_pop` 聊天气泡 · `mindmap_branch_pop` 思维导图展开 · `concept_metaphor_animation` 概念比喻动画 · `formula_stepwise` 公式分步生长 · `map_animation` 地图动画 · `rank_countdown` 排行倒计时卡 · `wide_pan_infographic` 宽幅信息图横移
- **C 插屏与布局**：`pip_insert` 画中画 · `device_mockup_screen` 设备样机套屏 · `meme_flash` 梗图快闪 · `archive_footage` 资料画面 · `screenshot_insert` 截图引用 · `stylized_3d_concept` 三维概念动效 · `sketch_wall_collage` 拼贴墙 · `card_fan` 扇形展开多卡 · `ui_mockup_card` 仿真界面卡 · `avatar_host_card` 虚拟形象主持卡 · `cutout_sticker_overlay` 抠图贴纸叠层 · `gag_prop_insert` 乱入道具梗
- **D 运动与转场**：`jump_cut` 跳剪 · `single_take_opener` 一镜到底开场 · `subsecond_montage` 亚秒连切蒙太奇 · `flash_transition` 闪白闪黑转场 · `whip_pan_transition` 甩镜转场 · `foreground_wipe` 前景遮挡揭示 · `freeze_frame_desaturate` 定格去色 · `dissolve_montage` 溶接静物长段 · `slowmo_macro_insert` 慢动作微距插入 · `chapter_transition_break` 章节报幕转场 · `impact_zoom` 冲击缩放定格 · `page_roll_transition` 卷页/翻页转场 · `cover_reveal` 主题遮罩揭示 · `silhouette_tone_shift` 剪影转调段落
- **E 实拍手法**：`talking_head_two_shot` 同框与外景开场 · `product_beauty_macro` 产品美图与微距 · `staged_demo` 置景演示 · `prop_gag` 道具喜剧 · `cv_detection_overlay` 检测框与轨迹线 · `deadpan_reaction_cut` 面无表情反应特写 · `light_line_set` 灯线与立体字置景 · `broll_insert` 实拍空镜插入
- **F 广告与合规包装**：`sponsor_block_parity` 广告段视觉同构 · `sponsor_disclosure` 广告标识与合规条
- **G 短剪叙事技法**：`misdirect_then_reveal` 误导再反转 · `consequence_chain_cuts` 连锁因果快剪 · `hard_out_on_action` 动作帧硬收

## 最后的回复（≤200 字）

卡片路径 + 这条片最值得复刻的 3 个手法 + 你没把握的地方。不要在回复里复述整张卡。
