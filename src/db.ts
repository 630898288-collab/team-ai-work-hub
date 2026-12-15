import Database from 'better-sqlite3';
import { dbPath } from './paths.js';

// 注意：这里刻意不 import config —— 否则 config → settings → db → config 会形成环，
// ESM 下 db.ts 顶层读 config.* 会落进暂时性死区直接崩溃。
/**
 * 不属于任何个人的成果（后台上传、通用令牌发布、老数据匹配不到账号）。
 * 用固定哨兵而不是空串：空串会被启动时的老数据回填按 author 重新判定，
 * 而 Skill 的 --author 可自定义，留空等于留下冒名抢删除权的口子。
 */
export const UNBOUND_OWNER = '__unbound__';

export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'html',
  source_kind TEXT NOT NULL DEFAULT 'upload',
  file_path TEXT,
  external_url TEXT,
  -- 外链内嵌预览：可指定平台官方的嵌入地址；embed_mode = auto | always | never
  embed_url TEXT DEFAULT '',
  embed_mode TEXT DEFAULT 'auto',
  file_size INTEGER DEFAULT 0,
  version INTEGER DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'published',
  author TEXT DEFAULT '',
  summary TEXT DEFAULT '',
  description TEXT DEFAULT '',
  use_cases TEXT DEFAULT '[]',
  audience TEXT DEFAULT '[]',
  tags TEXT DEFAULT '[]',
  topics TEXT DEFAULT '[]',
  search_terms TEXT DEFAULT '[]',
  freshness TEXT DEFAULT '',
  verified_at TEXT,
  ai_generated INTEGER DEFAULT 0,
  human_verified INTEGER DEFAULT 0,
  metadata TEXT DEFAULT '{}',
  raw_text TEXT DEFAULT '',
  view_count INTEGER DEFAULT 0,
  last_view_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_assets_status ON assets(status);
CREATE INDEX IF NOT EXISTS idx_assets_type ON assets(type);
CREATE INDEX IF NOT EXISTS idx_assets_updated ON assets(updated_at DESC);

CREATE TABLE IF NOT EXISTS search_index (
  token TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 1,
  PRIMARY KEY (token, asset_id)
);
CREATE INDEX IF NOT EXISTS idx_search_token ON search_index(token);
CREATE INDEX IF NOT EXISTS idx_search_asset ON search_index(asset_id);

CREATE TABLE IF NOT EXISTS asset_versions (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  file_path TEXT,
  external_url TEXT,
  file_size INTEGER DEFAULT 0,
  note TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_versions_asset ON asset_versions(asset_id, version DESC);

CREATE TABLE IF NOT EXISTS publish_tokens (
  token TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  creator TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  -- 用户自助安装 Skill 时签发的令牌：绑定账号，管理员可按人停用 / 删除
  owner_id TEXT,
  owner_name TEXT DEFAULT '',
  -- user = 前台安装弹窗自动签发；admin = 后台手工创建；env = 环境变量注入
  source TEXT NOT NULL DEFAULT 'admin'
);

CREATE TABLE IF NOT EXISTS collections (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  author TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS collection_items (
  collection_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  sort_order INTEGER DEFAULT 0,
  PRIMARY KEY (collection_id, asset_id)
);

-- 用户收藏：一人一条，重复点即取消；收藏人数用于「多人收藏」自动标签
CREATE TABLE IF NOT EXISTS favorites (
  user_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, asset_id)
);
CREATE INDEX IF NOT EXISTS idx_favorites_asset ON favorites(asset_id);

-- 浏览明细：按时间窗口统计「近 N 天有多少人看过」，用于「近期热门」自动标签
-- user_id 也可以是匿名访客号（v:xxx），source 标记计数入口（detail / raw / outbound）
CREATE TABLE IF NOT EXISTS asset_views (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  viewed_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_views_asset_time ON asset_views(asset_id, viewed_at);
-- 依赖 source 列的去重索引统一放到下面的「补列迁移」之后建；
-- 老库的 asset_views 没有这一列，放在这里会直接报 no such column: source 并让服务起不来。

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  avatar TEXT DEFAULT '',
  provider TEXT NOT NULL,
  provider_uid TEXT DEFAULT '',
  email TEXT DEFAULT '',
  role TEXT NOT NULL DEFAULT 'member',
  last_login_at TEXT,
  visit_count INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'access',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

-- 外链内嵌可性探测结果缓存（按 URL，24 小时有效；对方改了响应头会自动重查）
CREATE TABLE IF NOT EXISTS embed_checks (
  url TEXT PRIMARY KEY,
  allowed INTEGER NOT NULL,
  kind TEXT NOT NULL,
  reason TEXT NOT NULL,
  status INTEGER,
  checked_at TEXT NOT NULL
);

-- 管理员在后台改动的可变配置；留空表示沿用 .env / 默认值
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`);

// 轻量迁移：给已有库补列（CREATE TABLE IF NOT EXISTS 不会改结构）
function addColumnIfMissing(table: string, column: string, ddl: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}
addColumnIfMissing('assets', 'slug', 'slug TEXT');
addColumnIfMissing('assets', 'change_note', "change_note TEXT DEFAULT ''");
// 管理员加精：前台显示精华标志，并支持按精华筛选
addColumnIfMissing('assets', 'featured', 'featured INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('assets', 'featured_at', 'featured_at TEXT');
addColumnIfMissing('assets', 'featured_by', "featured_by TEXT DEFAULT ''");
// 外链框架式内嵌预览（旧库补列；新库 CREATE TABLE 已带）
addColumnIfMissing('assets', 'embed_url', "embed_url TEXT DEFAULT ''");
addColumnIfMissing('assets', 'embed_mode', "embed_mode TEXT DEFAULT 'auto'");
// 浏览来源：旧库补列；新库 CREATE TABLE 已带。用于同来源 2 秒去重与后台统计
addColumnIfMissing('asset_views', 'source', "source TEXT NOT NULL DEFAULT ''");
db.exec('CREATE INDEX IF NOT EXISTS idx_views_dedup ON asset_views(asset_id, user_id, source, viewed_at)');
addColumnIfMissing('users', 'disabled', 'disabled INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('users', 'disabled_at', 'disabled_at TEXT');
// 用户访问统计（旧库补列）：visit_count 按 30 分钟活跃窗口累加，last_seen_at 兼作窗口判断与排序依据
addColumnIfMissing('users', 'visit_count', 'visit_count INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('users', 'last_seen_at', 'last_seen_at TEXT');
// 用户专属发布令牌（旧库补列；新库 CREATE TABLE 已带）
addColumnIfMissing('publish_tokens', 'owner_id', 'owner_id TEXT');
addColumnIfMissing('publish_tokens', 'owner_name', "owner_name TEXT DEFAULT ''");
addColumnIfMissing('publish_tokens', 'source', "source TEXT NOT NULL DEFAULT 'admin'");

// 管理员置顶：前台列表固定排在最前，不改动发布时间与版本
addColumnIfMissing('assets', 'pinned', 'pinned INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('assets', 'pinned_at', 'pinned_at TEXT');
addColumnIfMissing('assets', 'pinned_by', "pinned_by TEXT DEFAULT ''");

// 归属账号：前台上传 / 登记外链 / 个人专属令牌发布时写入，决定谁能在前台删除。
// 通用令牌与后台上传不绑定个人，普通用户无权删除，避免冒名清理他人成果。
addColumnIfMissing('assets', 'owner_id', "owner_id TEXT DEFAULT ''");

// 软删除：前台「删除」只打标记，文件、历史版本、浏览/收藏记录全部保留，管理员可一键恢复。
// 这是员工离职前批量删除的主要兜底：数据不物理删除，后台始终可见。
addColumnIfMissing('assets', 'deleted_at', 'deleted_at TEXT');
addColumnIfMissing('assets', 'deleted_by', "deleted_by TEXT DEFAULT ''");
addColumnIfMissing('assets', 'deleted_by_id', "deleted_by_id TEXT DEFAULT ''");

// 管理员隐藏：与软删除是两件事。隐藏是管理员主动下架（内容/文件/版本全部保留），
// 前台列表、详情、直链、下载、统计一律屏蔽，后台随时可以「取消隐藏」恢复。
// 覆盖升级不会自动解除隐藏：管理员的意图必须显式撤销。
addColumnIfMissing('assets', 'hidden', 'hidden INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('assets', 'hidden_at', 'hidden_at TEXT');
addColumnIfMissing('assets', 'hidden_by', "hidden_by TEXT DEFAULT ''");

// 成果级访问密码：明文不入库，只存 scrypt 哈希。password_at 既是设置时间，
// 也是解锁凭证的版本号 —— 管理员重置后旧解锁 Cookie 立刻失效。
addColumnIfMissing('assets', 'password_protected', 'password_protected INTEGER NOT NULL DEFAULT 0');
addColumnIfMissing('assets', 'password_hash', 'password_hash TEXT');
addColumnIfMissing('assets', 'password_at', 'password_at TEXT');
// 分享文案要带密码，需能取回明文：单独用服务端密钥做 AES-GCM 加密保存，
// 与 password_hash 并行维护。校验仍只认哈希；旧成果没有密文时无法生成带密码文案。
addColumnIfMissing('assets', 'password_cipher', 'password_cipher TEXT');

db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_assets_slug ON assets(slug) WHERE slug IS NOT NULL');
// 一个账号最多一条自助令牌；管理员令牌 / env 令牌 owner_id 为空，不受此约束
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_tokens_owner ON publish_tokens(owner_id) WHERE source = 'user' AND owner_id IS NOT NULL");

// 老库没有归属字段：只在服务启动时按发布者姓名精确匹配已有账号补写一次。
// 匹配不到（如「匿名」「AI 发布」「AI 生成」）统一标记为「不归属个人」，仅管理员可处理。
// 关键是绝不留空：留空会退化成运行时按 author 判定，而 author 可由 Skill 的 --author 自定义，
// 那样就能靠冒名取得他人成果的删除权。每次启动只处理空值行，幂等且不覆盖已定归属。
(function backfillOwner() {
  const legacy = db
    .prepare("SELECT id, author FROM assets WHERE owner_id IS NULL OR owner_id = ''")
    .all() as Array<{ id: string; author: string }>;
  if (!legacy.length) return;
  const findUser = db.prepare('SELECT id FROM users WHERE name = ? LIMIT 1');
  const setOwner = db.prepare('UPDATE assets SET owner_id = ? WHERE id = ?');
  const tx = db.transaction(() => {
    for (const row of legacy) {
      const u = row.author ? (findUser.get(row.author) as { id: string } | undefined) : undefined;
      setOwner.run(u?.id ?? UNBOUND_OWNER, row.id);
    }
  });
  tx();
})();

if (process.env.PUBLISH_TOKEN) {
  db.prepare(
    `INSERT INTO publish_tokens (token, name, creator, created_at, enabled, source)
     VALUES (?, 'env', 'system', ?, 1, 'env')
     ON CONFLICT(token) DO NOTHING`,
  ).run(process.env.PUBLISH_TOKEN, new Date().toISOString());
}

export type AssetRow = {
  id: string;
  slug: string | null;
  title: string;
  type: string;
  version: number;
  change_note: string;
  source_kind: string;
  file_path: string | null;
  external_url: string | null;
  embed_url: string | null;
  embed_mode: string | null;
  file_size: number;
  status: string;
  author: string;
  summary: string;
  description: string;
  use_cases: string;
  audience: string;
  tags: string;
  topics: string;
  search_terms: string;
  freshness: string;
  verified_at: string | null;
  ai_generated: number;
  human_verified: number;
  metadata: string;
  raw_text: string;
  view_count: number;
  last_view_at: string | null;
  featured: number;
  featured_at: string | null;
  featured_by: string;
  pinned: number;
  pinned_at: string | null;
  pinned_by: string;
  owner_id: string;
  deleted_at: string | null;
  deleted_by: string;
  deleted_by_id: string;
  /** 管理员隐藏：前台不可见，后台可查可恢复 */
  hidden: number;
  hidden_at: string | null;
  hidden_by: string;
  /** 访问密码：只在库里存哈希，password_at 同时作为解锁凭证版本号 */
  password_protected: number;
  password_hash: string | null;
  password_at: string | null;
  created_at: string;
  updated_at: string;
};

export function jsonParse<T>(v: string | null | undefined, fallback: T): T {
  if (!v) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

export type Asset = Omit<AssetRow, 'use_cases' | 'audience' | 'tags' | 'topics' | 'search_terms' | 'metadata'> & {
  use_cases: string[];
  audience: string[];
  tags: string[];
  topics: string[];
  search_terms: string[];
  metadata: Record<string, unknown>;
};

export function toAsset(row: AssetRow): Asset {
  return {
    ...row,
    use_cases: jsonParse<string[]>(row.use_cases, []),
    audience: jsonParse<string[]>(row.audience, []),
    tags: jsonParse<string[]>(row.tags, []),
    topics: jsonParse<string[]>(row.topics, []),
    search_terms: jsonParse<string[]>(row.search_terms, []),
    metadata: jsonParse<Record<string, unknown>>(row.metadata, {}),
  };
}
