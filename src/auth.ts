import crypto from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { db } from './db.js';
import { config } from './config.js';
import { appendSetCookie } from './services/cookies.js';

export type SessionUser = {
  id: string;
  name: string;
  avatar: string;
  role: 'admin' | 'member';
  provider: string;
};

const COOKIE = 'hub_token';
const TTL_MS = 30 * 24 * 3600 * 1000;

export function createSession(userId: string, level: 'access' | 'admin') {
  const token = crypto.randomBytes(24).toString('hex');
  const now = new Date();
  db.prepare(
    'INSERT INTO sessions (token, user_id, level, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
  ).run(token, userId, level, now.toISOString(), new Date(now.getTime() + TTL_MS).toISOString());
  return token;
}

export function upsertUser(u: { id: string; name: string; avatar?: string; provider: string; providerUid?: string; email?: string; role?: 'admin' | 'member' }) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO users (id, name, avatar, provider, provider_uid, email, role, last_login_at, visit_count, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, avatar=excluded.avatar, email=excluded.email, last_login_at=excluded.last_login_at`,
  ).run(u.id, u.name, u.avatar ?? '', u.provider, u.providerUid ?? '', u.email ?? '', u.role ?? 'member', now, now);
}

/**
 * 访问统计：同一用户 30 分钟内的连续操作只算 1 次访问。
 * 若按每次 API 请求累加，后台一次翻页/刷新就会刷高几十次，数字失去意义。
 * 只在超过窗口时写库，sessionUser 每次调用都要过，避免高频写入。
 */
const VISIT_WINDOW_MS = 30 * 60 * 1000;
function noteVisit(row: { id: string; last_seen_at: string | null }) {
  const now = Date.now();
  const last = row.last_seen_at ? new Date(row.last_seen_at).getTime() : 0;
  if (Number.isFinite(last) && now - last < VISIT_WINDOW_MS) return;
  const nowIso = new Date(now).toISOString();
  db.prepare('UPDATE users SET visit_count = visit_count + 1, last_seen_at = ? WHERE id = ?').run(nowIso, row.id);
  row.last_seen_at = nowIso;
}

/**
 * 决定飞书用户首次登录时的角色。
 * 注意：upsertUser 的 ON CONFLICT 不更新 role，
 * 所以管理员在后台改过的角色不会被重新登录覆盖。
 */
export function resolveAdminRole(identity: string, email: string): 'admin' | 'member' {
  const list = config.auth.adminUsers;
  if (list.length) return list.includes(identity) || list.includes(email) ? 'admin' : 'member';
  // 未配管理员名单时，只有系统里还没有管理员，才让首位登录者成为管理员。
  // 不能默认全员管理员——那等于把后台开放给所有同事。
  const row = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get() as any;
  return row?.n ? 'member' : 'admin';
}

export function readCookie(req: FastifyRequest): string | null {
  const cookie = req.headers.cookie ?? '';
  const hit = cookie.split(';').map((s) => s.trim()).find((s) => s.startsWith(`${COOKIE}=`));
  return hit ? decodeURIComponent(hit.slice(COOKIE.length + 1)) : null;
}

export function setSessionCookie(reply: FastifyReply, token: string) {
  appendSetCookie(reply, `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TTL_MS / 1000}`);
}

export function clearSessionCookie(reply: FastifyReply) {
  appendSetCookie(reply, `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

export function sessionUser(req: FastifyRequest): { user: SessionUser; level: 'access' | 'admin' } | null {
  if (config.auth.provider === 'none') {
    return { user: { id: 'anon', name: '访客', avatar: '', role: 'admin', provider: 'none' }, level: 'admin' };
  }
  const token = readCookie(req);
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT s.level, s.expires_at, u.id, u.name, u.avatar, u.role, u.provider, u.disabled, u.last_seen_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`,
    )
    .get(token) as any;
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  // 停用即时生效：已有会话一并作废，不等待自然过期
  if (row.disabled) return null;
  // 有效会话按 30 分钟窗口记一次访问（本地免登录模式在上面已提前返回，不写库）
  noteVisit(row);
  return {
    user: { id: row.id, name: row.name, avatar: row.avatar, role: row.role, provider: row.provider },
    level: row.level,
  };
}

export function isUserDisabled(userId: string): boolean {
  const row = db.prepare('SELECT disabled FROM users WHERE id = ?').get(userId) as any;
  return Boolean(row?.disabled);
}

/** 停用/启用用户。停用时同时清退其全部会话，避免旧 Cookie 继续生效 */
export function setUserDisabled(userId: string, disabled: boolean) {
  db.prepare('UPDATE users SET disabled = ?, disabled_at = ? WHERE id = ?').run(
    disabled ? 1 : 0,
    disabled ? new Date().toISOString() : null,
    userId,
  );
  if (disabled) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

export function setUserRole(userId: string, role: 'admin' | 'member') {
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
}

export function requireAccess(req: FastifyRequest, reply: FastifyReply): SessionUser | null {
  const s = sessionUser(req);
  if (!s) {
    reply.code(401).send({ error: '未登录' });
    return null;
  }
  return s.user;
}

export function requireAdmin(req: FastifyRequest, reply: FastifyReply): SessionUser | null {
  const s = sessionUser(req);
  if (!s) {
    reply.code(401).send({ error: '未登录' });
    return null;
  }
  if (s.user.role !== 'admin') {
    reply.code(403).send({ error: '无管理权限' });
    return null;
  }
  return s.user;
}
