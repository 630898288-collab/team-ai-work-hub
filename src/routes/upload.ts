import path from 'node:path';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { ingestUpload, normalizeExplicit } from '../services/ingest.js';
import { readMultipart } from '../lib/multipart.js';
import { requireAccess } from '../auth.js';
import { db } from '../db.js';
import { shape } from './assets.js';
import { collectExplicit } from './publish.js';
import { collectSkillMeta } from '../services/skill.js';
import { applyPublishPassword, validatePasswordFields } from '../services/password.js';

/** 与渲染器注册表里 uploadable 的类型保持一致 */
const ALLOWED_EXT = new Set([
  '.html', '.htm', '.pdf', '.md', '.markdown', '.txt',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.zip',
]);
const MAX_SIZE = 50 * 1024 * 1024;

/** 与 Agent Skill 的必填口径一致：不能只发一个文件和标题 */
const REQUIRED: Array<[string, string]> = [
  ['title', '标题'],
  ['summary', '一句话价值'],
  ['description', '作用与价值'],
  ['tags', '标签'],
  ['search_terms', '检索词'],
  ['freshness', '时效'],
];

/**
 * 前台手动上传：不用 Agent / Skill，登录用户自己传文件、自己填元信息。
 * 与 /api/publish 的区别：这里用浏览器会话鉴权，且强制发布者 = 当前登录用户，
 * 避免多人共用时冒名或全部算到同一个人头上。
 */
export async function uploadRoutes(app: FastifyInstance) {
  app.post('/api/upload', async (req: FastifyRequest, reply: FastifyReply) => {
    const user = requireAccess(req, reply);
    if (!user) return;

    let parsed: Awaited<ReturnType<typeof readMultipart>>;
    try {
      parsed = await readMultipart(req);
    } catch {
      return reply.code(400).send({ error: '请求格式错误，需要 multipart/form-data' });
    }
    const { fields, file } = parsed;
    if (!file) return reply.code(400).send({ error: '缺少文件' });
    const pwErr = validatePasswordFields(fields);
    if (pwErr) return reply.code(400).send({ error: pwErr });

    const ext = path.extname(file.filename || '').toLowerCase();
    if (!ALLOWED_EXT.has(ext)) {
      return reply.code(400).send({
        error: `不支持的文件类型：${ext || '未知'}。支持 HTML / PDF / Markdown / 文本 / 图片 / Skill 安装包 ZIP`,
      });
    }
    if (!file.buffer.length) return reply.code(400).send({ error: '文件为空' });
    if (file.buffer.length > MAX_SIZE) {
      return reply.code(400).send({ error: '文件超过 50MB，请压缩后再上传' });
    }

    const explicit = normalizeExplicit(collectExplicit((k) => fields[k]));
    const raw = explicit as unknown as Record<string, unknown>;
    const missing = REQUIRED.filter(([k]) => {
      const v = raw[k];
      return Array.isArray(v) ? v.length === 0 : !String(v ?? '').trim();
    }).map(([, label]) => label);
    if (missing.length) {
      return reply.code(400).send({ error: `请填写完整信息：${missing.join('、')}`, missing });
    }

    const out = await ingestUpload({
      buffer: file.buffer,
      fileName: file.filename || 'upload.html',
      type: fields.type || undefined,
      slug: fields.slug || undefined,
      author: user.name,
      note: fields.note || '手动上传',
      status: 'published',
      autoMeta: false, // 表单已填全，不再白调一次 LLM
      createdBy: `user:${user.name}`,
      ownerId: user.id,
      skill: collectSkillMeta((k) => fields[k]),
      explicit,
    });

    const pw = applyPublishPassword(out.asset.id, fields);
    const fresh = db.prepare('SELECT * FROM assets WHERE id = ?').get(out.asset.id) as any;
    return {
      asset: shape(fresh ?? out.asset),
      created: out.created,
      url: `/a/${out.asset.id}`,
      incomplete: [],
      accessPassword: pw.accessPassword ?? null,
      passwordProtected: pw.passwordProtected,
      passwordGenerated: pw.generated,
      passwordKept: pw.kept,
    };
  });
}
