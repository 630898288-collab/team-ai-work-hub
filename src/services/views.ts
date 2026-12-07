import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { db } from '../db.js';
import { sessionUser } from '../auth.js';
import { config } from '../config.js';
import { sinceISO } from './labels.js';
import { appendSetCookie } from './cookies.js';

/**
 * 浏览量统计。
 *
 * 三个计数入口，登录与否都算：
 *  - detail   : 详情页加载后前端 POST /api/assets/:id/view
 *  - raw      : /raw/:id 被当作顶层页面打开（新窗口、别人转发的直链、没有登录的人）
 *  - outbound : /go/:id 外链跳转（点击「新窗口打开」外部链接）
 *
 * 详情页里的 iframe/embed/img 预加载 /raw 时 **不** 计：那是同一次浏览的第二次请求，
 * 用 Fetch Metadata 的 Sec-Fetch-Dest 判定；老浏览器没有该头时用 Referer 兜底。
 * 由此「详情页 1 次 + 再点新窗口 1 次」各自成立，又不会把一次打开算成两次。
 *
 * 访客身份：登录用户用 user.id；未登录用浏览器 hub_vid cookie，
 * 沙箱文档/隐私模式拿不到 cookie 时退回 IP+UA 指纹，保证匿名访客也被区分，
 * 「近 N 天浏览人数」不会像以前那样把所有匿名访问压成 1 个人（'anon'）。
 */

export type ViewSource = 'detail' | 'raw' | 'outbound' | 'skill-download';

export const VID_COOKIE = 'hub_vid';
const VID_MAX_AGE = 365 * 24 * 3600;
/** 同一访客、同一来源、同一成果在 2 秒内的重复请求只记一次（防浏览器重复发请求） */
const DEDUP_MS = 2000;
const VID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readCookie(req: FastifyRequest, name: string): string {
  const raw = req.headers.cookie ?? '';
  const hit = raw.split(';').map((s) => s.trim()).find((s) => s.startsWith(`${name}=`));
  if (!hit) return '';
  try {
    return decodeURIComponent(hit.slice(name.length + 1));
  } catch {
    return '';
  }
}

/** 每个浏览器发一个稳定的匿名访客号；任何请求都会补发，SPA 首屏 /api/meta 就拿到了 */
export function ensureVisitor(req: FastifyRequest, reply: FastifyReply): string {
  const existing = readCookie(req, VID_COOKIE);
  if (VID_RE.test(existing)) return existing;
  const vid = crypto.randomUUID();
  appendSetCookie(reply, `${VID_COOKIE}=${vid}; Path=/; SameSite=Lax; Max-Age=${VID_MAX_AGE}`);
  return vid;
}

/** 统计口径里的「一个人」：登录账号 id，或匿名访客号 */
export function visitorKey(req: FastifyRequest, reply: FastifyReply): string {
  const s = sessionUser(req);
  // provider=none 时 sessionUser 返回哨兵 id 'anon'，不能拿它当真实账号
  if (s && s.user.id !== 'anon') return s.user.id;
  const vid = readCookie(req, VID_COOKIE);
  if (VID_RE.test(vid)) return `v:${vid}`;
  const ip = String(req.headers['x-forwarded-for'] ?? req.ip ?? '').split(',')[0].trim();
  const fp = crypto
    .createHash('sha256')
    .update(`${ip}|${String(req.headers['user-agent'] ?? '')}`)
    .digest('hex')
    .slice(0, 24);
  ensureVisitor(req, reply);
  return `v:fp:${fp}`;
}

/** 顶层页面打开才算一次浏览；iframe/embed/img 是详情页自己的预加载 */
export function isTopLevelView(req: FastifyRequest): boolean {
  const dest = String(req.headers['sec-fetch-dest'] ?? '').toLowerCase();
  if (dest === 'iframe' || dest === 'embed' || dest === 'image' || dest === 'object') return false;
  if (dest) return true; // document / empty / 其他顶层导航
  // 老浏览器没有 Fetch Metadata：来自详情页地址的请求按 iframe 处理
  const ref = String(req.headers.referer ?? '');
  return !/\/a\/[^/?]+/.test(ref);
}

function todayStartISO(): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

export function todayViews(assetId: string): number {
  const r = db
    .prepare('SELECT COUNT(*) AS n FROM asset_views WHERE asset_id = ? AND viewed_at >= ?')
    .get(assetId, todayStartISO()) as { n: number } | undefined;
  return r?.n ?? 0;
}

export function recentVisitors(assetId: string): number {
  const r = db
    .prepare('SELECT COUNT(DISTINCT user_id) AS n FROM asset_views WHERE asset_id = ? AND viewed_at >= ?')
    .get(assetId, sinceISO()) as { n: number } | undefined;
  return r?.n ?? 0;
}

export type ViewResult = {
  ok: true;
  /** false = 命中 2 秒去重，本次未重复计数 */
  counted: boolean;
  view_count: number;
  today_views: number;
  recent_views: number;
  source: ViewSource;
};

/**
 * 记一次浏览。返回 null 表示成果不存在或已被软删除（调用方转 404）。
 * 写 view_count + asset_views 明细放在同一事务里，避免半写状态。
 */
export function recordView(
  req: FastifyRequest,
  reply: FastifyReply,
  id: string,
  source: ViewSource,
): ViewResult | null {
  const row = db
    .prepare('SELECT id, deleted_at, hidden, view_count FROM assets WHERE id = ?')
    .get(id) as { id: string; deleted_at: string | null; hidden: number; view_count: number } | undefined;
  if (!row) return null;
  // 软删除 / 管理员隐藏后，旧直链不能再被普通用户刷出浏览量；管理员仍可核查
  if ((row.deleted_at || row.hidden) && sessionUser(req)?.user.role !== 'admin') return null;

  const key = visitorKey(req, reply);
  const now = new Date();
  const dedupSince = new Date(now.getTime() - DEDUP_MS).toISOString();
  const dup = db
    .prepare(
      'SELECT 1 FROM asset_views WHERE asset_id = ? AND user_id = ? AND source = ? AND viewed_at >= ? LIMIT 1',
    )
    .get(id, key, source, dedupSince);
  if (dup) {
    return {
      ok: true,
      counted: false,
      view_count: row.view_count,
      today_views: todayViews(id),
      recent_views: recentVisitors(id),
      source,
    };
  }

  const at = now.toISOString();
  db.transaction(() => {
    db.prepare('UPDATE assets SET view_count = view_count + 1, last_view_at = ? WHERE id = ?').run(at, id);
    db.prepare(
      'INSERT INTO asset_views (asset_id, user_id, viewed_at, source) VALUES (?, ?, ?, ?)',
    ).run(id, key, at, source);
  })();

  return {
    ok: true,
    counted: true,
    view_count: row.view_count + 1,
    today_views: todayViews(id),
    recent_views: recentVisitors(id),
    source,
  };
}

/** 后台「浏览量统计」面板：全站累计、今日、近 N 天访客数、今日最热 */
export function viewsSummary() {
  const assets = db
    .prepare('SELECT id, title, view_count, deleted_at, hidden FROM assets')
    .all() as Array<{ id: string; title: string; view_count: number; deleted_at: string | null; hidden: number }>;
  const today = todayStartISO();
  const since = sinceISO();

  const total = assets.reduce((n, a) => n + (a.view_count ?? 0), 0);
  const todayCount = (
    db.prepare('SELECT COUNT(*) AS n FROM asset_views WHERE viewed_at >= ?').get(today) as { n: number }
  ).n;
  const visitors = (
    db
      .prepare('SELECT COUNT(DISTINCT user_id) AS n FROM asset_views WHERE viewed_at >= ?')
      .get(since) as { n: number }
  ).n;
  const anon = (
    db
      .prepare("SELECT COUNT(DISTINCT user_id) AS n FROM asset_views WHERE viewed_at >= ? AND user_id LIKE 'v:%'")
      .get(since) as { n: number }
  ).n;

  const top = db
    .prepare(
      `SELECT a.id, a.title, a.view_count,
              (SELECT COUNT(*) FROM asset_views v WHERE v.asset_id = a.id AND v.viewed_at >= ?) AS today_views,
              (SELECT COUNT(DISTINCT v.user_id) FROM asset_views v WHERE v.asset_id = a.id AND v.viewed_at >= ?) AS recent_visitors
       FROM assets a WHERE a.deleted_at IS NULL AND a.hidden = 0
       ORDER BY today_views DESC, a.view_count DESC LIMIT 8`,
    )
    .all(today, since) as Array<{
    id: string;
    title: string;
    view_count: number;
    today_views: number;
    recent_visitors: number;
  }>;

  return {
    totalViews: total,
    todayViews: todayCount,
    recentDays: config.rules.hotDays,
    recentVisitors: visitors,
    anonymousVisitors: anon,
    assetCount: assets.filter((a) => !a.deleted_at && !a.hidden).length,
    top,
  };
}
