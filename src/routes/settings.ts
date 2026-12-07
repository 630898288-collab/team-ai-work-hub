import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { db } from '../db.js';
import { config, llmEnabled, llmEndpoint } from '../config.js';
import { requireAdmin, setUserDisabled, setUserRole } from '../auth.js';
import { settingsForAdmin, saveSettings, deleteSetting } from '../settings.js';

export async function settingsRoutes(app: FastifyInstance) {
  /** 当前生效的配置（敏感字段只回传"是否已配置"） */
  app.get('/api/admin/settings', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const { values, configured } = settingsForAdmin();
    const fs = config.auth.feishu;
    return {
      values,
      configured,
      // 脱敏后的状态快照，方便界面直接显示"当前生效值"
      effective: {
        llm: { provider: config.llm.provider, model: config.llm.model, baseUrl: config.llm.baseUrl, enabled: llmEnabled() },
        feishu: {
          appId: fs.appId ? mask(fs.appId) : '',
          redirectUri: fs.redirectUri,
          ready: Boolean(fs.appId && fs.appSecret),
          adminUsers: config.auth.adminUsers,
        },
        auth: { provider: config.auth.provider, adminUsername: config.auth.adminUsername },
        share: { code: config.share.code },
        rules: { ...config.rules },
        skill: { ...config.skill },
      },
    };
  });

  /** 保存：空字符串视为显式清空；敏感字段不回传原文，改由 configured 标记 */
  app.post('/api/admin/settings', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    const changed = saveSettings(b);
    return { ok: true, changed, ...settingsForAdmin() };
  });

  /** 删除某项的数据库覆盖，回到"沿用 .env / 默认值" */
  app.post('/api/admin/settings/reset', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const b = (req.body ?? {}) as { key?: string };
    if (!b.key) return reply.code(400).send({ error: '缺少 key' });
    deleteSetting(b.key);
    return { ok: true, key: b.key, ...settingsForAdmin() };
  });

  /** 大模型连通性自检：用当前已保存的配置发一个最小请求 */
  app.post('/api/admin/settings/test-llm', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    if (!llmEnabled()) {
      return { ok: false, error: '大模型未启用：请选择服务商，并填写 Key 与模型名后保存' };
    }
    const { baseUrl, model, apiKey } = llmEndpoint();
    const url = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
    const started = Date.now();
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: 16,
          messages: [{ role: 'user', content: 'ping' }],
        }),
      });
      const ms = Date.now() - started;
      if (!res.ok) {
        const text = (await res.text()).slice(0, 300);
        return { ok: false, ms, error: `HTTP ${res.status}：${text}` };
      }
      const d = (await res.json()) as any;
      return {
        ok: true,
        ms,
        model: String(d?.model ?? model),
        reply: String(d?.choices?.[0]?.message?.content ?? '').slice(0, 80),
      };
    } catch (e: any) {
      return { ok: false, ms: Date.now() - started, error: String(e?.message ?? e) };
    }
  });

  /** 登录用户列表：按最近访问时间倒序，每页最多 20 条 */
  app.get('/api/admin/users', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const q = (req.query ?? {}) as { page?: string | number };
    const pageSize = 20;
    const parsed = Number.parseInt(String(q.page ?? '1'), 10);
    const page = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
    const total = (db.prepare('SELECT COUNT(*) AS n FROM users').get() as any)?.n ?? 0;
    const stats = db
      .prepare(
        "SELECT SUM(CASE WHEN disabled = 0 THEN 1 ELSE 0 END) AS active, SUM(CASE WHEN disabled = 1 THEN 1 ELSE 0 END) AS stopped FROM users",
      )
      .get() as any;
    const rows = db
      .prepare(
        `SELECT id, name, avatar, email, provider, role, disabled, disabled_at, last_login_at,
                visit_count, last_seen_at
         FROM users
         ORDER BY COALESCE(NULLIF(last_seen_at, ''), last_login_at, '') DESC, id
         LIMIT ? OFFSET ?`,
      )
      .all(pageSize, (page - 1) * pageSize) as Array<Record<string, any>>;
    return {
      items: rows.map((r) => ({
        ...r,
        disabled: Boolean(r.disabled),
        // 管理员本地账号显示为可识别的名字
        name: r.provider === 'admin' ? '管理员（本地账号）' : r.name,
      })),
      total,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
      active: stats?.active ?? 0,
      stopped: stats?.stopped ?? 0,
    };
  });

  /** 停用 / 启用。停用时清退其会话，即时生效 */
  app.post('/api/admin/users/:id/disabled', async (req: FastifyRequest, reply: FastifyReply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return;
    const { id } = req.params as { id: string };
    const b = (req.body ?? {}) as { disabled?: boolean };
    const target = db.prepare('SELECT id, provider FROM users WHERE id = ?').get(id) as any;
    if (!target) return reply.code(404).send({ error: '用户不存在' });
    if (target.id === admin.id) {
      return reply.code(400).send({ error: '不能停用当前登录的账号，避免把自己锁在门外' });
    }
    if (target.provider === 'admin') {
      return reply.code(400).send({ error: '管理员本地账号不可停用；如需限制，请修改管理员密码' });
    }
    setUserDisabled(id, Boolean(b.disabled));
    return { ok: true, id, disabled: Boolean(b.disabled) };
  });

  /** 提升 / 取消管理员 */
  app.post('/api/admin/users/:id/role', async (req: FastifyRequest, reply: FastifyReply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return;
    const { id } = req.params as { id: string };
    const b = (req.body ?? {}) as { role?: string };
    const role = b.role === 'admin' ? 'admin' : 'member';
    const target = db.prepare('SELECT id FROM users WHERE id = ?').get(id) as any;
    if (!target) return reply.code(404).send({ error: '用户不存在' });
    if (target.id === admin.id && role !== 'admin') {
      return reply.code(400).send({ error: '不能取消自己的管理员权限' });
    }
    setUserRole(id, role);
    return { ok: true, id, role };
  });
}

/** 只保留首尾各几位，便于界面确认"当前用的是哪个应用" */
function mask(s: string) {
  if (s.length <= 8) return '•'.repeat(s.length);
  return `${s.slice(0, 4)}••••${s.slice(-4)}`;
}
