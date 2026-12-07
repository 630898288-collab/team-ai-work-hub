import { db } from '../db.js';
import { config } from '../config.js';

/**
 * 信息自动处理规则。
 *
 * 系统标签是**动态派生**的，不写进 assets.tags：
 * - 人工填写的 tags 保持干净，不会被系统改写；
 * - 浏览窗口会随时间衰减、收藏可取消，动态计算不会出现「标签过期还挂着」的情况；
 * - 筛选、排序、展示共用同一套判定，口径一致。
 */
export type LabelKey = 'featured' | 'hot' | 'many_favorites';

export const LABEL_LABELS: Record<LabelKey, string> = {
  featured: '精华',
  hot: '近期热门',
  many_favorites: '多人收藏',
};

export type AssetStats = {
  /** 近 N 天的去重浏览人数 */
  recentViews: Map<string, number>;
  /** 今日浏览次数（含未登录访问） */
  todayViews: Map<string, number>;
  /** 累计收藏人数 */
  favorites: Map<string, number>;
  /** 当前用户已收藏的资产 id */
  myFavorites: Set<string>;
};

export function sinceISO(): string {
  return new Date(Date.now() - config.rules.hotDays * 86400000).toISOString();
}

/** 服务器本地时间的当天 00:00 */
export function todayStartISO(): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/** 一次性聚合，避免列表里逐条查库（N+1） */
export function collectStats(userId?: string): AssetStats {
  const recentViews = new Map<string, number>();
  const todayViews = new Map<string, number>();
  const favorites = new Map<string, number>();
  const myFavorites = new Set<string>();

  const rows = db
    .prepare(
      `SELECT asset_id, COUNT(DISTINCT user_id) AS n
       FROM asset_views WHERE viewed_at >= ? GROUP BY asset_id`,
    )
    .all(sinceISO()) as Array<{ asset_id: string; n: number }>;
  for (const r of rows) recentViews.set(r.asset_id, r.n);

  const todayRows = db
    .prepare('SELECT asset_id, COUNT(*) AS n FROM asset_views WHERE viewed_at >= ? GROUP BY asset_id')
    .all(todayStartISO()) as Array<{ asset_id: string; n: number }>;
  for (const r of todayRows) todayViews.set(r.asset_id, r.n);

  const favRows = db
    .prepare('SELECT asset_id, COUNT(*) AS n FROM favorites GROUP BY asset_id')
    .all() as Array<{ asset_id: string; n: number }>;
  for (const r of favRows) favorites.set(r.asset_id, r.n);

  if (userId) {
    const mine = db
      .prepare('SELECT asset_id FROM favorites WHERE user_id = ?')
      .all(userId) as Array<{ asset_id: string }>;
    for (const r of mine) myFavorites.add(r.asset_id);
  }
  return { recentViews, todayViews, favorites, myFavorites };
}

export function deriveLabels(row: any, stats: AssetStats): LabelKey[] {
  const labels: LabelKey[] = [];
  if (Number(row.featured ?? 0) === 1) labels.push('featured');
  if (config.rules.enabled) {
    if ((stats.recentViews.get(row.id) ?? 0) > config.rules.hotViews) labels.push('hot');
    if ((stats.favorites.get(row.id) ?? 0) > config.rules.favoriteCount) labels.push('many_favorites');
  }
  return labels;
}

/** 给资产对象附加规则派生字段，列表与详情共用 */
export function enrichAsset<T extends Record<string, any>>(asset: T, stats: AssetStats) {
  return {
    ...asset,
    recent_views: stats.recentViews.get(asset.id) ?? 0,
    today_views: stats.todayViews.get(asset.id) ?? 0,
    favorite_count: stats.favorites.get(asset.id) ?? 0,
    favorited: stats.myFavorites.has(asset.id),
    labels: deriveLabels(asset, stats),
  };
}

export function favoriteCount(assetId: string): number {
  const r = db.prepare('SELECT COUNT(*) AS n FROM favorites WHERE asset_id = ?').get(assetId) as { n: number };
  return r?.n ?? 0;
}
