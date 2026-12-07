import { db, type Asset } from '../db.js';
import { tokenize } from '../lib/tokenize.js';
import { config } from '../config.js';
import { collectStats, enrichAsset, sinceISO } from './labels.js';

// 与 labels.ts 的派生口径保持一致：近 N 天去重浏览人数 / 累计收藏人数。
// 用关联子查询表达，便于直接放进 WHERE / ORDER BY，不必把整张表拉到 JS 侧再分页。
const RECENT_VIEWS_SQL =
  '(SELECT COUNT(DISTINCT v.user_id) FROM asset_views v WHERE v.asset_id = assets.id AND v.viewed_at >= ?)';
const FAV_COUNT_SQL = '(SELECT COUNT(*) FROM favorites f WHERE f.asset_id = assets.id)';

const FIELD_WEIGHTS = {
  title: 4,
  topics: 2.6,
  tags: 2.6,
  search_terms: 2.6,
  summary: 1.6,
  author: 1.2,
  description: 1,
  use_cases: 1.2,
  audience: 1,
  raw_text: 0.5,
} as const;

const delIndex = db.prepare('DELETE FROM search_index WHERE asset_id = ?');
const insIndex = db.prepare(
  'INSERT INTO search_index (token, asset_id, weight) VALUES (?, ?, ?) ' +
    'ON CONFLICT(token, asset_id) DO UPDATE SET weight = MAX(search_index.weight, excluded.weight)',
);

export function reindex(asset: Asset) {
  delIndex.run(asset.id);
  const fields: Array<[keyof typeof FIELD_WEIGHTS, string]> = [
    ['title', asset.title],
    ['topics', asset.topics.join(' ')],
    ['tags', asset.tags.join(' ')],
    ['search_terms', asset.search_terms.join(' ')],
    ['summary', asset.summary],
    ['author', asset.author],
    ['description', asset.description],
    ['use_cases', asset.use_cases.join(' ')],
    ['audience', asset.audience.join(' ')],
    ['raw_text', (asset.raw_text ?? '').slice(0, 6000)],
  ];
  const tx = db.transaction(() => {
    for (const [field, text] of fields) {
      const w = FIELD_WEIGHTS[field];
      for (const token of tokenize(text)) insIndex.run(token, asset.id, w);
    }
  });
  tx();
}

export function removeIndex(assetId: string) {
  delIndex.run(assetId);
}

export type SearchParams = {
  q?: string;
  type?: string;
  topic?: string;
  tag?: string;
  author?: string;
  status?: string;
  sort?: 'relevance' | 'recent' | 'hot';
  /** 系统标签筛选：featured | hot | many_favorites | favorites（我的收藏，需配合 userId） */
  label?: string;
  /** 当前登录用户 id，用于计算「是否已收藏」与「我的收藏」 */
  userId?: string;
  /** 仅后台使用：为 true 时把前台软删除的成果也查出来，供管理员恢复 */
  includeDeleted?: boolean;
  /** 仅后台使用：为 true 时连管理员隐藏的成果一起查；前台一律排除 */
  includeHidden?: boolean;
  limit?: number;
  offset?: number;
};

export function search(params: SearchParams): { items: Asset[]; total: number; scores: Record<string, number> } {
  const limit = params.limit ?? 60;
  const offset = params.offset ?? 0;
  const q = (params.q ?? '').trim();
  const tokens = tokenize(q);
  const scores: Record<string, number> = {};
  let ids: string[] | null = null;

  if (tokens.length) {
    const placeholders = tokens.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT asset_id, SUM(weight) AS s, COUNT(DISTINCT token) AS c
         FROM search_index WHERE token IN (${placeholders})
         GROUP BY asset_id ORDER BY s DESC LIMIT 500`,
      )
      .all(...tokens) as Array<{ asset_id: string; s: number; c: number }>;

    const coverageDenom = tokens.length;
    for (const r of rows) {
      const coverage = r.c / coverageDenom;
      // 覆盖率权重高：命中全部查询片段的文档明显优于只命中一部分
      scores[r.asset_id] = r.s * (0.35 + 0.65 * coverage);
    }
    ids = rows.map((r) => r.asset_id);
    if (!ids.length) return { items: [], total: 0, scores };
  }

  const where: string[] = [];
  const args: unknown[] = [];
  if (ids) {
    where.push(`id IN (${ids.map(() => '?').join(',')})`);
    args.push(...ids);
  }
  if (params.status) {
    where.push('status = ?');
    args.push(params.status);
  } else {
    where.push("status <> 'archived'");
  }
  // 前台「删除」是软删除：只打标记，数据仍在库里。默认列表一律排除，
  // 只有后台明确 includeDeleted 才可见，管理员才能恢复。
  if (!params.includeDeleted) where.push('deleted_at IS NULL');
  // 管理员隐藏的成果从前台列表、搜索、分类统计里彻底消失；管理员核查走后台接口。
  // 覆盖升级不解除隐藏，所以这里必须对「已发布但被下架」的成果同样生效。
  if (!params.includeHidden) where.push('hidden = 0');
  if (params.type) {
    where.push('type = ?');
    args.push(params.type);
  }
  if (params.author) {
    where.push('author = ?');
    args.push(params.author);
  }
  // 分类多选：topic / tag 允许逗号分隔多个值，命中任一即入选（OR）。
  // 这两列在库里是 JSON 数组字符串（["竞品分析","定价"]），元素被双引号包裹，
  // 故用 %"值"% 做包含匹配；比 json_each 更耐受历史脏数据（空串/非法 JSON 不会报错）。
  const multi = (v?: string) => (v ?? '').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  const topics = multi(params.topic);
  if (topics.length) {
    where.push(`(${topics.map(() => 'topics LIKE ?').join(' OR ')})`);
    args.push(...topics.map((t) => `%"${t}"%`));
  }
  const tags = multi(params.tag);
  if (tags.length) {
    where.push(`(${tags.map(() => 'tags LIKE ?').join(' OR ')})`);
    args.push(...tags.map((t) => `%"${t}"%`));
  }

  // 系统标签筛选。规则关闭时 hot / many_favorites 明确返回空，避免误导用户以为没有该标签。
  const rules = config.rules;
  if (params.label === 'featured') {
    where.push('featured = 1');
  } else if (params.label === 'hot') {
    if (rules.enabled) {
      where.push(`${RECENT_VIEWS_SQL} > ?`);
      args.push(sinceISO(), rules.hotViews);
    } else where.push('1 = 0');
  } else if (params.label === 'many_favorites') {
    if (rules.enabled) {
      where.push(`${FAV_COUNT_SQL} > ?`);
      args.push(rules.favoriteCount);
    } else where.push('1 = 0');
  } else if (params.label === 'favorites' && params.userId) {
    where.push('id IN (SELECT asset_id FROM favorites WHERE user_id = ?)');
    args.push(params.userId);
  }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const totalRow = db.prepare(`SELECT COUNT(*) AS n FROM assets ${clause}`).get(...args) as { n: number };

  const orderArgs: unknown[] = [];
  let orderBy = 'updated_at DESC';
  if (params.sort === 'hot') orderBy = 'view_count DESC, last_view_at DESC';
  else if (params.sort === 'recent') orderBy = 'updated_at DESC';
  // 近期热门在首页默认列表里自动置顶；有搜索词时保持相关性优先，不干扰检索意图。
  if (rules.enabled && !q) {
    orderBy = `CASE WHEN ${RECENT_VIEWS_SQL} > ? THEN 0 ELSE 1 END, ${orderBy}`;
    orderArgs.push(sinceISO(), rules.hotViews);
  }
  // 管理员置顶优先级最高：无论默认列表、热门规则还是排序方式，置顶成果都排在前面。
  orderBy = `pinned DESC, ${orderBy}`;

  let rows: any[];
  if (q && tokens.length) {
    // 先取候选，再按分数排序（分数在 JS 侧计算，SQL 不便表达覆盖率加权）
    const all = db.prepare(`SELECT * FROM assets ${clause}`).all(...args) as any[];
    const now = Date.now();
    all.sort((a, b) => {
      // 有搜索词时也先让置顶成果浮到最前，再按相关性排
      const pin = Number(b.pinned ?? 0) - Number(a.pinned ?? 0);
      if (pin) return pin;
      const sa = scoreWithBoost(a, scores, now);
      const sb = scoreWithBoost(b, scores, now);
      return sb - sa;
    });
    rows = all.slice(offset, offset + limit);
  } else {
    rows = db
      .prepare(`SELECT * FROM assets ${clause} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
      .all(...args, ...orderArgs, limit, offset) as any[];
  }

  const stats = collectStats(params.userId);
  return { items: rows.map((r) => enrichAsset(toAssetShape(r), stats)), total: totalRow.n, scores };
}

function scoreWithBoost(row: any, scores: Record<string, number>, now: number) {
  const base = scores[row.id] ?? 0;
  const ageDays = (now - new Date(row.updated_at).getTime()) / 86400000;
  const recency = ageDays < 7 ? 0.2 : ageDays < 30 ? 0.12 : ageDays < 90 ? 0.05 : 0;
  const popularity = Math.min(0.15, (row.view_count ?? 0) / 200);
  return base * (1 + recency + popularity);
}

function toAssetShape(row: any): Asset {
  return {
    ...row,
    // 密码哈希绝不能随列表对象进到任何 API 响应
    password_hash: undefined,
    use_cases: safe(row.use_cases, []),
    audience: safe(row.audience, []),
    tags: safe(row.tags, []),
    topics: safe(row.topics, []),
    search_terms: safe(row.search_terms, []),
    metadata: safe(row.metadata, {}),
  } as Asset;
}

function safe<T>(v: string | null, fb: T): T {
  if (!v) return fb;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fb;
  }
}

export function facets() {
  const rows = db
    .prepare("SELECT tags, topics, type, author FROM assets WHERE status <> 'archived' AND deleted_at IS NULL AND hidden = 0")
    .all() as any[];
  const tagCount = new Map<string, number>();
  const topicCount = new Map<string, number>();
  const typeCount = new Map<string, number>();
  const authorSet = new Set<string>();
  for (const r of rows) {
    for (const t of safe<string[]>(r.tags, [])) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
    for (const t of safe<string[]>(r.topics, [])) topicCount.set(t, (topicCount.get(t) ?? 0) + 1);
    typeCount.set(r.type, (typeCount.get(r.type) ?? 0) + 1);
    if (r.author) authorSet.add(r.author);
  }
  const sortMap = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1]);
  return {
    tags: sortMap(tagCount),
    topics: sortMap(topicCount),
    types: sortMap(typeCount),
    authors: [...authorSet].sort(),
  };
}
