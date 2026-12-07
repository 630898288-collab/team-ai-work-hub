import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { config } from '../config.js';
import {
  createSession,
  upsertUser,
  sessionUser,
  setSessionCookie,
  clearSessionCookie,
  resolveAdminRole,
  isUserDisabled,
} from '../auth.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function authRoutes(app: FastifyInstance) {
  app.get('/api/auth/me', async (req: FastifyRequest) => {
    const s = sessionUser(req);
    return {
      provider: config.auth.provider,
      loggedIn: Boolean(s),
      user: s?.user ?? null,
      isAdmin: Boolean(s?.user.role === 'admin'),
      feishuReady: Boolean(config.auth.feishu.appId && config.auth.feishu.appSecret),
    };
  });

  app.post('/api/auth/logout', async (_req: FastifyRequest, reply: FastifyReply) => {
    clearSessionCookie(reply);
    return { ok: true };
  });

  /**
   * 管理员独立入口（/admin/login）。
   * 刻意与前台登录方式解耦：飞书凭证没配好时，管理员仍能进来配置，不会把自己锁在门外。
   */
  app.post('/api/admin/login', async (req: FastifyRequest, reply: FastifyReply) => {
    const b = (req.body ?? {}) as any;
    const { adminUsername, adminPassword } = config.auth;
    if (String(b.username ?? '') !== adminUsername || String(b.password ?? '') !== adminPassword) {
      // 轻微延迟，抬高暴力破解成本
      await sleep(300);
      return reply.code(401).send({ error: '账号或密码不正确' });
    }
    const id = 'admin:local';
    upsertUser({ id, name: '管理员', provider: 'admin', role: 'admin' });
    const token = createSession(id, 'admin');
    setSessionCookie(reply, token);
    return { ok: true, user: { id, name: '管理员', role: 'admin' } };
  });

  // 飞书 OAuth：需要自建应用凭证（后台「系统设置」或 .env 配置）
  app.get('/api/auth/feishu/start', async (_req: FastifyRequest, reply: FastifyReply) => {
    const { appId, redirectUri } = config.auth.feishu;
    if (!appId || !config.auth.feishu.appSecret) {
      return reply.code(400).send({ error: '飞书凭证未配置，请让管理员在后台「系统设置」中填写 App ID 与 App Secret' });
    }
    const state = crypto.randomBytes(8).toString('hex');
    const url =
      `https://open.feishu.cn/open-apis/authen/v1/authorize?app_id=${encodeURIComponent(appId)}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`;
    reply.redirect(url, 302);
  });

  app.get('/api/auth/feishu/callback', async (req: FastifyRequest, reply: FastifyReply) => {
    const { code } = (req.query ?? {}) as { code?: string };
    if (!code) return reply.code(400).send({ error: '缺少 code' });
    const { appId, appSecret, redirectUri } = config.auth.feishu;
    try {
      const tokenRes = await fetch('https://open.feishu.cn/open-apis/authen/v2/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          client_id: appId,
          client_secret: appSecret,
          code,
          redirect_uri: redirectUri,
        }),
      });
      const tokenJson = (await tokenRes.json()) as any;
      if (tokenJson?.code !== 0 || !tokenJson?.access_token) {
        return reply.code(401).send({ error: `飞书换取 token 失败: ${JSON.stringify(tokenJson).slice(0, 200)}` });
      }
      const infoRes = await fetch('https://open.feishu.cn/open-apis/authen/v1/user_info', {
        headers: { authorization: `Bearer ${tokenJson.access_token}` },
      });
      const info = (await infoRes.json()) as any;
      const d = info?.data ?? info ?? {};
      const openId = String(d.open_id ?? d.user_id ?? tokenJson.open_id ?? '');
      if (!openId) return reply.code(401).send({ error: '未能获取飞书用户标识' });
      const uid = `fs:${openId}`;

      // 停用的账号不能再登录；会话在停用那一刻已清退，这里是再兜一道
      if (isUserDisabled(uid)) {
        return reply.redirect('/?disabled=1', 302);
      }

      const email = String(d.email ?? '');
      const name = String(d.name ?? d.en_name ?? email ?? '飞书用户');
      const role = resolveAdminRole(openId, email);

      upsertUser({
        id: uid,
        name,
        avatar: String(d.avatar_url ?? ''),
        provider: 'feishu',
        providerUid: openId,
        email,
        role,
      });
      const token = createSession(uid, role === 'admin' ? 'admin' : 'access');
      setSessionCookie(reply, token);
      reply.redirect('/', 302);
    } catch (e: any) {
      reply.code(500).send({ error: String(e?.message ?? e) });
    }
  });
}
