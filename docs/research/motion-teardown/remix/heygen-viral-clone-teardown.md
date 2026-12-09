# HeyGen「viral-clone」参考片拆解 + 开源积木库（2026-12-09）

来源：用户提供的公开参考片（HeyGen HyperFrames OSS 桌面端 viral-clone 示例，Grok Bot 片）。
拆解只记录**手法与参数**，不复制其画面素材。官方开源组件库（Apache-2.0，448 块）可合法复用。

## 一、参考片拆解（12.4 s · 1280×720 · 30fps）

**片型**：吉祥物动画广告（mascot bump片）。"高级感"的来源，按权重排：

1. **果冻物理**：角色是带眼睛高光的圆团子，入场为弹跳落地——每次落地挤压（scaleY ≈0.85）再回弹过冲（scale ≈1.12）后停住。弹簧阻尼读作 0.4–0.6（playful 档），位置可弹、颜色/透明度从不弹。
2. **一个动作一个声**：silencedetect 量出全片 ~10 个音效事件，间隔 0.5–0.7 s，每个事件对应一次"团子落下/弹起/盖章"。节奏不是铺底音乐，是**事件驱动**的拟音剪辑。
3. **一镜一物**：12.4 秒只有 4 个镜头（单体→双体→叠塔→logo 定格），每个镜头一个动作，绝不贪多。
4. **平涂大色块**：白底 + 黑/橙/青/蓝/棕高饱和团子，无描边无渐变无阴影；色块占比大（团子直径 ≈ 画面高 1/4–1/2）。
5. **收尾定格即 logo**：末帧 = 图标 + "Grok Bot" 字样，净空安静。

**复刻参数底稿**（可参数化）：弹簧阻尼 0.45–0.6；落地挤压 scaleY 0.82–0.88，1–2 帧后回弹过冲 1.10–1.15；事件间隔 0.5–0.7 s；同屏 ≤2 角色；眼球高光 2 个白点（右上）；叠塔歪斜 ±8° 由阻尼回正。

**我方差距**：无音效库（自带的 sfx 未核许可证），"一个动作一个声"暂缺——观感会打折，需选可商用拟音源后补。

## 二、开源积木库（registry，Apache-2.0，448 块）

已装 18 块到积木库工程（`hyperframes add <名称>`，联网按需装，可重复装到任何工程）：

| 片型/用途 | 积木 | 说明 |
| --- | --- | --- |
| 吉祥物/角色 | `lottie-character-walk` | 关节式平面角色走循环、指向、手势（Lottie） |
| 果冻/弹簧族 | `spring-pop`、`number-pop-in`、`badge-pop`、`sheet-spring-up`、`rubber-band-bumper`、`soft-blob-touch` | 过冲弹出、数字弹出、弹性徽章、真实弹簧底板、拉橡皮、软团子触控变形 |
| 手写/涂鸦 | `hw-title`、`hw-callout-circle`、`hw-arrow` | 手写标题、圈注、手绘箭头（可科普爆款风） |
| 图表/数字 | `data-chart`、`mk-progress-stat`、`apple-money-count`、`mk-callout-highlight` | NYT 风图表、大数字进度、苹果式计数、逐词高亮 |
| 流程/对话 | `flowchart` | 动画决策树（SVG 连线 + 便利贴节点 + 光标） |
| 品牌/收尾 | `logo-outro`、`yt-logo-intro` | 电影感 logo 收尾 / 图章式片头 |
| 字幕花字 | `caption-emoji-pop` | 描边字 + 水平挤压入场 |
| 附带 | `assets/sfx-production.wav` | 积木自带的音效文件——**商用前先核该文件许可证** |

未装但值得知道（按需 `add`）：转场 `beat-freeze-cut` / `mk-clone-wall-transition`；背景（官网可用）`aurora` / `blob` / `halftone-field` / `falling-lines`；3D 高级感 `glass-hero` / `chrome-orb` / `code-slice-hero`；地图 `nyc-paris-flight` / `north-korea-locked-down`；对话演示 `ai-chat-reveal` / `message-thread-reveal`；字幕风格 16 款（`catalog --tag caption-style`）。

**本片型缺口的官方替代**：参考片那种"团子挤压拉伸弹跳"没有单块成品，用 `soft-blob-touch`（软体材质）+ `spring-pop`（过冲弹出）+ 上述挤压参数自组，或 Lottie 角色替换走循环。

## 三、合规

- 积木：registry 随 HyperFrames（Apache-2.0）分发，**可商用、可进产品**；逐块文件无额外许可证声明。
- 参考片本身：仅拆解学习；画面素材（团子形象、配色组合、音频）不复制、不再分发。
