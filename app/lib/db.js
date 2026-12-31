import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'contentstudio.db');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(path.join(DATA_DIR, 'media'), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  no INTEGER,
  title TEXT NOT NULL,
  title_norm TEXT NOT NULL UNIQUE,
  slug TEXT,
  platform TEXT NOT NULL DEFAULT 'wechat',
  status TEXT NOT NULL DEFAULT 'draft',
  published_at TEXT,
  type TEXT,
  topic TEXT,
  industry TEXT,
  summary TEXT,
  content_md TEXT,
  cover_path TEXT,
  media_dir TEXT,
  reads INTEGER,
  shares INTEGER,
  follows INTEGER,
  favorites INTEGER,
  msgid TEXT,
  source TEXT DEFAULT 'manual',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_articles_status ON articles(status, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_articles_platform ON articles(platform, status);
CREATE INDEX IF NOT EXISTS idx_articles_reads ON articles(reads DESC);

CREATE TABLE IF NOT EXISTS metrics_daily (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT,
  msgid TEXT,
  title TEXT,
  reads_people INTEGER,
  reads INTEGER,
  shares_people INTEGER,
  shares INTEGER,
  favorites INTEGER,
  delivered INTEGER,
  UNIQUE(date, msgid)
);

CREATE TABLE IF NOT EXISTS read_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  period_start TEXT,
  period_end TEXT,
  scene TEXT,
  reads INTEGER,
  shares INTEGER,
  UNIQUE(period_start, period_end, scene)
);

CREATE TABLE IF NOT EXISTS follower_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT,
  code TEXT,
  source TEXT,
  follows INTEGER,
  unfollows INTEGER,
  UNIQUE(date, code)
);

CREATE TABLE IF NOT EXISTS metrics_overview (
  date TEXT PRIMARY KEY,
  follows INTEGER,
  unfollows INTEGER,
  net_follows INTEGER,
  cumulative_follows INTEGER,
  reads_people INTEGER,
  reads INTEGER,
  shares_people INTEGER,
  shares INTEGER
);

CREATE TABLE IF NOT EXISTS topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  section TEXT NOT NULL DEFAULT 'A',
  title TEXT NOT NULL,
  angle TEXT,
  status TEXT NOT NULL DEFAULT 'undecided',
  refs_json TEXT DEFAULT '[]',
  five_dim_json TEXT DEFAULT '[3,3,3,3,3]',
  risk TEXT,
  source_article_id INTEGER,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_topics_section ON topics(section, status);

CREATE TABLE IF NOT EXISTS publications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL,
  platform TEXT NOT NULL,
  url TEXT,
  published_at TEXT,
  gate_verdict TEXT,
  manual_publish TEXT DEFAULT 'confirmed_by_user',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  FOREIGN KEY(article_id) REFERENCES articles(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS insight_status (
  insight_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'undecided',
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL,
  task TEXT,
  params_json TEXT DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'running',
  model TEXT,
  steps_json TEXT DEFAULT '[]',
  result_json TEXT,
  error TEXT,
  prompt_tokens INTEGER DEFAULT 0,
  completion_tokens INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_created ON agent_runs(created_at DESC);

CREATE TABLE IF NOT EXISTS cover_generations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL,
  provider TEXT,
  model TEXT,
  prompt TEXT,
  file_path TEXT,
  url TEXT,
  bytes INTEGER,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_covers_article ON cover_generations(article_id, id DESC);

CREATE TABLE IF NOT EXISTS wechat_drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER NOT NULL,
  media_id TEXT NOT NULL,
  title TEXT,
  thumb_media_id TEXT,
  status TEXT NOT NULL DEFAULT 'pushed',
  response_json TEXT,
  pushed_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(article_id, media_id)
);
CREATE INDEX IF NOT EXISTS idx_wx_drafts_article ON wechat_drafts(article_id, id DESC);

CREATE TABLE IF NOT EXISTS wechat_sync_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  date_from TEXT,
  date_to TEXT,
  matched INTEGER DEFAULT 0,
  updated INTEGER DEFAULT 0,
  error TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS pipeline_runs (
  id TEXT PRIMARY KEY,
  article_id INTEGER,
  requested_json TEXT DEFAULT '[]',
  steps_json TEXT DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'running',
  current_step TEXT,
  result_json TEXT,
  error TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pipeline_created ON pipeline_runs(created_at DESC);

/* 后台发表记录：微信 freepublish/batchget 或「发表记录.csv」。
   与业务发布登记表 publications（闸门 + 人工确认）语义不同，不混用。 */
CREATE TABLE IF NOT EXISTS wechat_publish_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  msgid TEXT NOT NULL UNIQUE,
  title TEXT,
  published_at TEXT,
  publish_type TEXT,
  article_id INTEGER,
  url TEXT,
  source TEXT DEFAULT 'csv',
  pulled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_pub_records_date ON wechat_publish_records(published_at DESC);

/* 单篇详情：后台「文章转化.csv」的完读率 / 阅读时长 / 点赞在看 / 分享回流等。
   这些是 datacube 单篇接口的数据，账号未认证时以导出为准。 */
CREATE TABLE IF NOT EXISTS article_details (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  msgid TEXT NOT NULL UNIQUE,
  article_id INTEGER,
  title TEXT,
  published_at TEXT,
  captured_at TEXT,
  read_uv INTEGER,
  follow_after_read_uv INTEGER,
  share_uv INTEGER,
  collection_uv INTEGER,
  finished_read_ratio REAL,
  avg_read_time REAL,
  like_cnt INTEGER,
  zaikan_cnt INTEGER,
  comment_cnt INTEGER,
  listen_uv INTEGER,
  st_send_uv INTEGER,
  st_read_pv INTEGER,
  st_fans_share_pv INTEGER,
  st_all_share_pv INTEGER,
  st_read_in_share_scene_pv INTEGER,
  source TEXT DEFAULT 'csv'
);
CREATE INDEX IF NOT EXISTS idx_article_details_article ON article_details(article_id);

CREATE TABLE IF NOT EXISTS article_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_id INTEGER,
  comment_id TEXT NOT NULL UNIQUE,
  article_title TEXT,
  article_published_at TEXT,
  nickname TEXT,
  commented_at TEXT,
  content TEXT,
  likes INTEGER,
  featured TEXT,
  pinned TEXT,
  author_reaction TEXT,
  author_replied TEXT,
  reply TEXT,
  article_comment_total INTEGER,
  pulled_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_comments_article ON article_comments(article_id, commented_at DESC);

CREATE TABLE IF NOT EXISTS promotion_records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT,
  article_id INTEGER,
  title TEXT,
  beans REAL,
  cny REAL,
  observed_follows INTEGER,
  note TEXT,
  UNIQUE(date, title)
);

/* 对标账号：只登记名称与 fakeid（后台「查找文章」通道），不做任何授权。
   fakeid 允许为空——桥不可用时先登记名称，首次成功拉取时回填。 */
CREATE TABLE IF NOT EXISTS benchmark_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  fakeid TEXT,
  note TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_pull_at TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

/* 对标文章：来源两路——桥拉后台列表（标题/链接/时间，无正文）与手动粘贴链接（抓公开页含正文）。
   url 全局唯一做幂等键；正文按需抓取，列表不预取，控制对公开页的请求量。 */
CREATE TABLE IF NOT EXISTS benchmark_articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER,
  account_name TEXT,
  title TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  published_at TEXT,
  digest TEXT,
  cover TEXT,
  content_html TEXT,
  content_text TEXT,
  fetched_via TEXT NOT NULL DEFAULT 'bridge',
  content_fetched_at TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_bm_articles_pub ON benchmark_articles(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_bm_articles_account ON benchmark_articles(account_id);

/* 爆款样本（C1-② 0.4.29）：B 站链接平台代下（默认只取音频）或用户上传文件，
   经媒体桥（宿主机 media-bridge.mjs，端口 19827）落 app/data/media_samples/<jobId>/。
   account_id 按评审拍板从一开始就带（当前单账号恒 'main'，M-A1 数据层隔离时沿用）。 */
CREATE TABLE IF NOT EXISTS samples (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL DEFAULT 'main',
  platform TEXT NOT NULL DEFAULT 'bilibili',
  bvid TEXT,
  url TEXT NOT NULL,
  title TEXT,
  uploader TEXT,
  duration_sec REAL,
  source_mode TEXT NOT NULL DEFAULT 'bridge',
  bridge_job_id TEXT,
  media_dir TEXT,
  audio_path TEXT,
  status TEXT NOT NULL DEFAULT 'importing',
  error TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_samples_url ON samples(url);
CREATE INDEX IF NOT EXISTS idx_samples_status ON samples(status);

/* 转写稿：whisper 分段带时间戳；raw_text=原始输出，clean_text=平台内 GLM 纠错+繁转简后的可用稿 */
CREATE TABLE IF NOT EXISTS transcripts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sample_id INTEGER NOT NULL UNIQUE,
  engine TEXT NOT NULL DEFAULT 'whisper-small-q5_1',
  segments_json TEXT,
  raw_text TEXT,
  clean_text TEXT,
  cleaned_at TEXT,
  edited_by INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

/* 脚本拆解卡：钩子/结构骨架/金句句式/标题公式/借鉴与换壳；draft 确认后才能被「定」「写」引用 */
CREATE TABLE IF NOT EXISTS teardown_cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sample_id INTEGER NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'draft',
  card_json TEXT NOT NULL,
  model TEXT,
  confirmed_at TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

/* 媒体文件台账：路径、字节数、来源、保留期限（视频按需取，建议 30 天可配） */
/* 任务账（C1-③ 0.4.30）：大脑派活的唯一台账。大脑只能通过它派活，没有直接写业务数据的工具。
   状态：queued | running | done | error | interrupted（重启时由启动钩子标记） | cancelled */
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL DEFAULT 'main',
  agent TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT,
  input_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  steps_json TEXT NOT NULL DEFAULT '[]',
  progress TEXT,
  artifact_json TEXT,
  tokens_json TEXT,
  conversation_id INTEGER,
  error TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);

/* 对话与消息（C1-③）：大脑的记忆。C1 只开一条主线会话；读取端裁剪最近 20 条（module-plan §3.5）。
   kind：text | task（任务卡） | decision（确认卡）；payload_json 存卡片数据（task_id / sample_id）。 */
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL DEFAULT 'main',
  title TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text',
  content TEXT NOT NULL,
  payload_json TEXT,
  tokens_json TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);

CREATE TABLE IF NOT EXISTS media_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sample_id INTEGER,
  kind TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  bytes INTEGER,
  source TEXT NOT NULL DEFAULT 'bridge',
  retention_until TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

/* 对话附件（0.4.40）：用户在对话框粘贴 / 上传的文件，落 DATA_DIR/attachments/ */
CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER,
  message_id INTEGER,
  name TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  bytes INTEGER,
  mime TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

/* 发现爆款（C3 0.4.32）：公开榜单与订阅流的计数快照，按 URL 幂等，
   times_seen=持续在榜信号；score 为规则统计（互动率+新近度，透明公式在 discover.js） */
CREATE TABLE IF NOT EXISTS discover_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  source TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  author TEXT,
  metrics_json TEXT,
  score REAL,
  times_seen INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT DEFAULT (datetime('now','localtime')),
  last_seen_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_discover_score ON discover_items(score DESC);
`);

/** 幂等补列：老库升级时不用重建表 */
function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some(c => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  }
}
ensureColumn('topics', 'origin', "origin TEXT DEFAULT 'manual'");
ensureColumn('topics', 'run_id', 'run_id TEXT');
/* 日志追溯：把触发任务的请求 traceId 存进 run 记录，连接结构化日志行（0.4.25） */
ensureColumn('agent_runs', 'trace_id', 'trace_id TEXT');
ensureColumn('pipeline_runs', 'trace_id', 'trace_id TEXT');
/* 微信同步文章清单（0.4.6）需要存公开页链接，供正文按需拉取与「看原文」 */
ensureColumn('articles', 'url', "url TEXT DEFAULT ''");
/* 大脑任务账：agent_runs 能追到产生它的那次任务（0.4.30） */
ensureColumn('agent_runs', 'task_id', 'task_id TEXT');
/* 对话摘要压缩（C2-⑥ 0.4.31）：滚动纪要存会话行，消息行不删 */
ensureColumn('conversations', 'summary', 'summary TEXT');
/* 对标分组（C3 0.4.32）：赛道/优先级自定义标签，看板按组筛 */
ensureColumn('benchmark_accounts', 'group_name', "group_name TEXT DEFAULT ''");
/* 新内容追踪：每次拉取先把该账号旧标记清零，本次新入库的行标 is_new=1 */
ensureColumn('benchmark_articles', 'is_new', 'is_new INTEGER NOT NULL DEFAULT 0');
ensureColumn('benchmark_articles', 'first_seen_at', 'first_seen_at TEXT');
/* D-1 闸门服务端真跑（0.4.41）：登记发布时把逐项判定结果与人工确认清单存在发布记录上 */
ensureColumn('publications', 'gate_json', 'gate_json TEXT');
/* 赛道相关度（0.4.41）：发现爆款看板默认只看赛道内；matched 是命中的关键词（JSON 数组） */
ensureColumn('discover_items', 'relevant', 'relevant INTEGER NOT NULL DEFAULT 0');
ensureColumn('discover_items', 'matched', "matched TEXT NOT NULL DEFAULT '[]'");

/* 发现爆款表（C3 0.4.32）建在上方建表段内 */

/* 双模外部执行任务账：本地 CLI（agy / codex / claude）与商业化 qianzhi-harness 共用 */
db.exec(`
CREATE TABLE IF NOT EXISTS runner_jobs (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL DEFAULT 'local_cli',
  provider TEXT NOT NULL DEFAULT 'agy',
  skill TEXT DEFAULT '',
  title TEXT DEFAULT '',
  workspace TEXT DEFAULT '',
  prompt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running',
  exit_code INTEGER,
  log_text TEXT DEFAULT '',
  error TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_runner_jobs_created ON runner_jobs(created_at DESC);

/* 多平台运营总账（0.4.42）：抖音 / 视频号 / 小红书 / B站 / YouTube / X 统一落库，
   公众号继续以既有 articles + metrics_* 为唯一真源并在查询层聚合。 */
CREATE TABLE IF NOT EXISTS platform_accounts (
  platform TEXT PRIMARY KEY,
  handle TEXT DEFAULT '',
  display_name TEXT DEFAULT '',
  account_id TEXT DEFAULT '',
  profile_url TEXT DEFAULT '',
  followers INTEGER DEFAULT 0,
  following INTEGER DEFAULT 0,
  post_count INTEGER DEFAULT 0,
  total_views INTEGER DEFAULT 0,
  status TEXT DEFAULT 'idle',
  last_error TEXT DEFAULT '',
  raw_json TEXT DEFAULT '{}',
  synced_at TEXT
);

CREATE TABLE IF NOT EXISTS platform_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT DEFAULT '',
  cover_url TEXT DEFAULT '',
  published_at TEXT DEFAULT '',
  status TEXT DEFAULT 'published',
  duration_sec INTEGER,
  views INTEGER DEFAULT 0,
  likes INTEGER DEFAULT 0,
  comments INTEGER DEFAULT 0,
  favorites INTEGER DEFAULT 0,
  shares INTEGER DEFAULT 0,
  completion_5s REAL,
  bounce_2s REAL,
  ctr REAL,
  avg_view_sec REAL,
  raw_json TEXT DEFAULT '{}',
  synced_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(platform, external_id)
);
CREATE INDEX IF NOT EXISTS idx_platform_posts_plat ON platform_posts(platform, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_platform_posts_views ON platform_posts(views DESC);

/* 视频工程与本地资产金库（0.4.44）：把已发视频（如 EP001）、声纹库、形象底片、Demo/动效/音效
   统一持久化进 ContentStudio SQLite 索引（大文件留在 studio_root 唯一真源，不重复拷贝）。 */
CREATE TABLE IF NOT EXISTS video_projects (
  slug TEXT PRIMARY KEY,
  episode_id TEXT DEFAULT '',
  title TEXT NOT NULL,
  status TEXT DEFAULT 'draft',
  published_at TEXT DEFAULT '',
  duration_sec INTEGER,
  product_hook TEXT DEFAULT '',
  hook_line TEXT DEFAULT '',
  voice_ref TEXT DEFAULT '',
  video_16x9_rel TEXT DEFAULT '',
  video_9x16_rel TEXT DEFAULT '',
  srt_rel TEXT DEFAULT '',
  cover_16x9_rel TEXT DEFAULT '',
  cover_4x3_rel TEXT DEFAULT '',
  cover_3x4_rel TEXT DEFAULT '',
  gate_status TEXT DEFAULT 'UNCHECKED',
  has_jianying INTEGER DEFAULT 0,
  has_publish_pack INTEGER DEFAULT 0,
  published_platforms_json TEXT DEFAULT '[]',
  raw_json TEXT DEFAULT '{}',
  updated_at TEXT DEFAULT '',
  synced_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS voice_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  file_rel TEXT NOT NULL,
  duration_sec REAL,
  sample_rate INTEGER,
  snr_db REAL,
  style TEXT DEFAULT '',
  ref_text TEXT DEFAULT '',
  is_default INTEGER DEFAULT 0,
  drive_file_id TEXT DEFAULT '',
  bytes INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS avatar_assets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  file_rel TEXT NOT NULL,
  role TEXT DEFAULT 'avatar',
  tags_json TEXT DEFAULT '[]',
  note TEXT DEFAULT '',
  bytes INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS studio_media (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  file_rel TEXT NOT NULL,
  ext TEXT DEFAULT '',
  bytes INTEGER DEFAULT 0,
  meta_json TEXT DEFAULT '{}',
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_studio_media_cat ON studio_media(category, name);
`);

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

export function transaction(fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export { DATA_DIR, DB_PATH };
