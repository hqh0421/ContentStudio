# ContentStudio · 组件清单与状态

v1.4 · 2026-11-14 · 与 `ContentOS-Shared/prototype-base.css` 一一对应

> 组件全部在共享层定义，产品 HTML 只组合 class。下表只列本产品在用的状态，避免文档跑在实现前面。

## 1. 骨架类

| 组件 | class | 本产品用法 | 状态 / 变体 |
|:--|:--|:--|:--|
| 侧栏 | `.sidebar` `.brand` `.nav-item` | 5 个模块导航，编号 01–05 | hover / active（渐变底 + 1px 内描边） |
| 顶栏 | `.topbar` `.context-pill` | 视图标题 + 当前平台 / 待拍板 / 稿件数 | 半透明暖纸 + blur；pill 前置 6px 主色圆点 |
| 内容区 | `.content` `.grid` `.g31` `.g2` | 稿件预览 1:2.4；闸门与交付 1:1 | ≤1200px 收单列 |

## 2. 数据展示

| 组件 | class | 用法 | 状态 |
|:--|:--|:--|:--|
| 首屏 hero | `.hero` `.hero-eyebrow` `.hero-title` `.hero-stats` | 总览「本周焦点」 | 渐变底 + 两处柔光；统计区半透明白卡 |
| 数字卡 | `.stat` `.t-peach/mint/lilac/sky` | 阅读 / 分享 / 关注 / 素材 | 左侧 3px 色条；涨跌 pill；底部 7 根 spark |
| 来源标识 | `.src-tile` `.src-tile.lg` | 数据源、素材、选题依据 | 22px / 34px；颜色走内联 `--c` |
| 平台徽标 | `.plat-badge.wx/.xhs/.x/.ss` | 公众号 / 小红书 / X / Substack | 只表达平台，不表达状态 |
| 徽标 | `.badge.b-green/.b-amber/.b-rose/.b-primary/.b-neutral` | 通过、待审、未决定、已采纳 | 文案统一走 `contract.json → status_labels` |

## 3. 选题

| 组件 | class | 用法 | 状态 |
|:--|:--|:--|:--|
| 选题卡 | `.topic-card` | 2 列网格；标题 + 依据来源 + 五维 + 风险 | hover 上移 2px；`.done` 已拍板淡绿底 |
| 分区字母 | `.topic-letter` | A–F | 渐变淡橙底 |
| 五维 | `.dims` | 5 根 16×5 小条，透明度按分值 | 低分更淡，不隐藏 |
| 筛选胶囊 | `.chip` `.chip.active` | 数据源分类、素材来源、热词 | 选中为墨色底白字，带计数 |
| 账号卡 | `.acct` `.acct-av` | 对标账号 2 列 | 头像为品牌色方形 + 2 字缩写 |

## 4. 创作与预览

| 组件 | class | 用法 | 状态 |
|:--|:--|:--|:--|
| 稿件行 | `.draft` | 稿件列表，可选中 | hover 浅底；`.active` 左 3px 橙条 + 浅橙底 |
| 分段控件 | `.seg` | 公众号 / 小红书切换 | 选中墨底白字 |
| 手机预览 | `.phone` `.phone-screen` `.phone-bar` | 公众号成稿 | 7px 墨色边框；内容区可滚动，隐藏滚动条 |
| 文章排版 | `.pv-title` `.pv-meta` `.pv-cover` `.pv-body` `.pv-quote` `.pv-foot` | 标题 / 作者行 / 封面 / 正文 / 引用 / 底栏 | 封面 4 种渐变：默认 / `.mint` / `.lilac` / `.sky` |
| 小红书预览 | `.xhs-card` `.xhs-cover` `.xhs-badge` `.xhs-text` `.xhs-tags` | 3:4 封面 + 笔记正文 + 标签 + 互动 | 标题衬线；标签蓝色 |
| 交付清单 | `.deliv` `.deliv-ico` | 正文 HTML / 封面 / 标题 / 摘要 / 清单 | 已生成绿色图标底；待确认灰底 |

## 5. 素材与结论

| 组件 | class | 用法 | 状态 |
|:--|:--|:--|:--|
| 素材行 | `.media-item` | 左侧列表，含来源、标题、摘要、指标 | hover 浅底；`.active` 浅橙底 + 橙边 |
| 指标行 | `.media-meta` | 作者 · 时间 · 赞/评/转/看 | 「热」为橙底小旗；已收藏为灰字 |
| 拆解块 | `.dc-block` `.dc-label` `.dc-quote` `.dc-step` | 钩子 / 结构 / 依据 / 借壳 / 风险 | 钩子用衬线引文块；结构带序号 |
| 结论卡 | `.insight` | 结论 + 依据 + 去向 + 采纳 | 左侧 3px 色条：待定 amber / 采纳 green / 不采纳 rose |
| 交接区 | `.file-drop` `.check` `.btn` | down / up / reflex 三单 | 校验失败 rose toast；导出前必须 PASS + 3 项人工确认 |

## 6. 交互状态总表

| 场景 | 反馈 |
|:--|:--|
| 抓取并生成选题 | 首次 +2 张卡，摘要计数同步；再次运行提示「暂无新选题」 |
| 拍板选题 | 卡片转 `.done`，badge 变已采纳，待办计数减少 |
| 切换平台 | 稿件列表、预览、本篇数据、顶栏上下文一起切换 |
| 跑闸门 FAIL | 结论 rose，写明打回项；导出 up 仍被拦截 |
| 人工确认不足 3 项 | 点击发布登记给 rose toast，不写状态 |
| 素材转选题 | 生成 B 区卡，带来源引用与风险；重复点击拦截 |
| 收藏 / 取消收藏 | 素材行状态即时更新，收藏页计数同步 |
| 重置 | 所有状态回到演示种子初始值 |
