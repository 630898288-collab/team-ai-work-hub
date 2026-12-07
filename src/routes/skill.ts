import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { db } from '../db.js';
import { config } from '../config.js';
import { requireAccess } from '../auth.js';

/**
 * 前台「安装成果发布 Skill」：给当前登录用户签发一条绑定账号的专属发布令牌。
 *
 * 设计要点：
 *  - 一个账号只保留一条自助令牌（唯一索引），重复打开安装弹窗复用同一枚，
 *    否则每点一次都换令牌会让同事已经装好的 Skill 立刻 403。
 *  - 令牌被管理员停用后不自动重签，弹窗明确提示去找管理员启用，停用才真正生效。
 *  - 需要换令牌（例如泄露）走 /reset，作废旧令牌并签发新令牌。
 *  - GitHub 仓库里的 .env.example 是空模板，令牌必须由用户自己写进 .env。
 */

const nowISO = () => new Date().toISOString();

function findUserToken(userId: string): any | undefined {
  return db
    .prepare("SELECT * FROM publish_tokens WHERE owner_id = ? AND source = 'user' LIMIT 1")
    .get(userId) as any;
}

function tokenLabel(name: string) {
  return `${name} · 成果发布 Skill`;
}

function installContext(name: string) {
  return {
    ...config.skill,
    shareCode: config.share.code,
    author: name,
    // .env 里的 HUB_URL 必须是裸域名，分享码由脚本用 HUB_SHARECODE 自动拼接
    hubUrlNote: '不要带 ?sharecode，分享码单独填 HUB_SHARECODE',
  };
}

function shape(row: any, created: boolean, name: string) {
  return {
    token: row.token,
    created,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    enabled: Boolean(row.enabled),
    ownerName: name,
    install: installContext(name),
  };
}

/** 签发（首次）或轮换（重置）：先删旧的行，再写新的，避免唯一索引冲突 */
function issue(userId: string, name: string): any {
  const token = `hpk_${crypto.randomBytes(18).toString('hex')}`;
  const rotate = db.transaction(() => {
    db.prepare("DELETE FROM publish_tokens WHERE owner_id = ? AND source = 'user'").run(userId);
    db.prepare(
      `INSERT INTO publish_tokens
       (token, name, creator, created_at, enabled, owner_id, owner_name, source)
       VALUES (?, ?, ?, ?, 1, ?, ?, 'user')`,
    ).run(token, tokenLabel(name), name, nowISO(), userId, name);
  });
  rotate();
  return findUserToken(userId);
}

export async function skillRoutes(app: FastifyInstance) {
  /** 打开安装弹窗时调用：确保当前用户有一条可用的专属令牌 */
  app.post('/api/skill/token', async (req: FastifyRequest, reply: FastifyReply) => {
    const user = requireAccess(req, reply);
    if (!user) return;

    const existing = findUserToken(user.id);
    if (existing && !existing.enabled) {
      return reply.code(403).send({
        error: '你的发布令牌已被管理员停用，请联系管理员在「管理后台 → 发布令牌」重新启用后再安装',
        disabled: true,
      });
    }
    if (existing) {
      // 用户改名后同步显示，令牌本身不变
      if (existing.owner_name !== user.name) {
        db.prepare('UPDATE publish_tokens SET owner_name = ?, name = ? WHERE token = ?').run(
          user.name,
          tokenLabel(user.name),
          existing.token,
        );
      }
      return shape(existing, false, user.name);
    }
    return shape(issue(user.id, user.name), true, user.name);
  });

  /** 令牌泄露 / 想换一枚：作废旧令牌，立即签发新令牌 */
  app.post('/api/skill/token/reset', async (req: FastifyRequest, reply: FastifyReply) => {
    const user = requireAccess(req, reply);
    if (!user) return;
    return shape(issue(user.id, user.name), true, user.name);
  });
}
