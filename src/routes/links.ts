import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { requireAccess } from '../auth.js';
import { registerLink } from '../services/links.js';
import { shape } from './assets.js';
import { skillMetaFromObject } from '../services/skill.js';
import { db } from '../db.js';
import { applyPublishPassword, validatePasswordFields } from '../services/password.js';

/** 与前台手动上传同一口径：不能只登记一个网址和标题 */
const REQUIRED: Array<[string, string]> = [
  ['url', '链接地址'],
  ['title', '标题'],
  ['summary', '一句话价值'],
  ['description', '作用与价值'],
  ['tags', '标签'],
  ['search_terms', '检索词'],
  ['freshness', '时效'],
];

/**
 * 前台自助登记外部链接：不用 Agent、也不用进后台，登录用户填完表单即可发布。
 * 与 /api/admin/assets/link 的区别：这里用浏览器会话鉴权，强制发布者 = 当前登录用户，
 * 且要求字段填全（后台允许先登记再补），避免冒名或产出「光秃秃一个链接」的卡片。
 */
export async function linkRoutes(app: FastifyInstance) {
  app.post('/api/links', async (req: FastifyRequest, reply: FastifyReply) => {
    const user = requireAccess(req, reply);
    if (!user) return;

    const b = (req.body ?? {}) as any;
    const pwErr = validatePasswordFields(b);
    if (pwErr) return reply.code(400).send({ error: pwErr });
    const missing = REQUIRED.filter(([k]) => {
      const v = b[k] ?? (k === 'search_terms' ? b.searchTerms : undefined);
      return Array.isArray(v) ? v.length === 0 : !String(v ?? '').trim();
    }).map(([, label]) => label);
    if (missing.length) {
      return reply.code(400).send({ error: `请填写完整信息：${missing.join('、')}`, missing });
    }

    try {
      const out = await registerLink({
        ...b,
        author: user.name,
        status: 'published',
        autoMeta: false, // 表单已填全，不再白调一次 LLM
        createdBy: `user:${user.name}`,
        ownerId: user.id,
        skill: skillMetaFromObject(b),
      });
      const pw = applyPublishPassword(out.asset.id, b);
      const fresh = db.prepare('SELECT * FROM assets WHERE id = ?').get(out.asset.id) as any;
      return {
        asset: shape(fresh ?? out.asset),
        created: !out.updated,
        url: `/a/${out.asset.id}`,
        incomplete: [],
        accessPassword: pw.accessPassword ?? null,
        passwordProtected: pw.passwordProtected,
        passwordGenerated: pw.generated,
        passwordKept: pw.kept,
      };
    } catch (e: any) {
      return reply.code(400).send({ error: String(e?.message ?? e) });
    }
  });
}
