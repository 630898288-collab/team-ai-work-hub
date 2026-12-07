import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { db } from '../db.js';
import { config } from '../config.js';
import { ingestUpload, slugify, type MetaFields } from '../services/ingest.js';
import { registerLink } from '../services/links.js';
import { readMultipart } from '../lib/multipart.js';
import { resolveBaseUrl } from '../lib/baseurl.js';
import { collectSkillMeta, skillMetaFromObject } from '../services/skill.js';
import { normalizeConversation, type Conversation } from '../services/conversation.js';
import { applyPublishPassword, validatePasswordFields } from '../services/password.js';
import { shape } from './assets.js';

/**
 * Agent / Skill 发布接口：用 Bearer 令牌鉴权，不依赖浏览器会话。
 * 支持四种提交方式：
 *   1) multipart/form-data：file=<HTML/PDF 文件>&slug=&title=&note=
 *   2) application/json：{ html: "<!doctype html>…", filename, slug, title, note }
 *   3) application/json：{ url: "https://已上线的平台地址", slug, title, … } → 登记为外部链接
 *   4) application/json / multipart：{ conversation: {…} } → 精选对话（结构化模板）
 * 传相同 slug 即视为同一成果的新版本：自动升级版本号并归档旧版本。
 */

type ChatContext = { author: string; createdBy: string; ownerId: string };
type ChatResult =
  | { ok: false; error: string; missing: string[] }
  | { ok: true; asset: any; created: boolean; aiError: string };

/**
 * 精选对话发布：结构在此校验并重写成标准形状，缺必填字段直接拒收。
 * 这是「每个人进去看到的模板都一样」的服务端保证 —— 不依赖 Agent 自觉。
 * 结构化 JSON 同时作为文件内容落盘，版本归档 / 回滚 / 覆盖升级都能复用现有链路。
 */
async function publishConversation(
  raw: unknown,
  get: (k: string) => any,
  ctx: ChatContext,
): Promise<ChatResult> {
  const parsed = normalizeConversation(raw);
  if (!parsed.ok) {
    return {
      ok: false,
      error: `精选对话结构不完整，请补齐：${parsed.errors.join('、')}`,
      missing: parsed.errors,
    };
  }
  const c: Conversation = parsed.data;
  const explicit = collectExplicit(get);
  const rawTitle = String(get('title') ?? '').trim();
  const rawSlug = String(get('slug') ?? '').trim();
  const effectiveSlug = (rawSlug || slugify(rawTitle || c.headline.slice(0, 40))).slice(0, 80);
  const existing = db.prepare('SELECT title FROM assets WHERE slug = ?').get(effectiveSlug) as
    | { title?: string }
    | undefined;
  const title = rawTitle || existing?.title || c.headline.slice(0, 40);

  // 新建：卡片元信息从结构化内容里带出来，Agent 少填几个字段也不会得到半空卡片。
  // 覆盖升级：只更新本次显式传入的字段，其余沿用旧卡片的人工修正，
  // 尤其不能让新 headline 把已经定好的标题和描述顶掉。
  if (!existing) {
    if (!explicit.summary) explicit.summary = c.headline;
    if (!explicit.description) {
      explicit.description = [c.why.question, c.outcome.strategy || c.outcome.conclusions[0]]
        .filter(Boolean).join('；');
    }
    if (!explicit.freshness) explicit.freshness = 'evergreen';
    if (!explicit.tags?.length && c.meta.domain) explicit.tags = [c.meta.domain];
    if (!explicit.search_terms?.length) {
      explicit.search_terms = [c.meta.domain, ...c.outcome.conclusions.slice(0, 3), ...c.sparks.insights.slice(0, 2)]
        .map((s) => String(s).trim()).filter(Boolean).slice(0, 8);
    }
  }
  const out = await ingestUpload({
    buffer: Buffer.from(JSON.stringify(c, null, 2), 'utf8'),
    fileName: `${effectiveSlug}.chat.json`,
    type: 'chat',
    slug: effectiveSlug,
    author: ctx.author,
    note: String(get('note') ?? '').trim() || '精选对话总结',
    status: String(get('status') ?? '').trim() || 'published',
    autoMeta: false, // 结构化内容自带元信息，不浪费一次 LLM 调用
    createdBy: ctx.createdBy,
    ownerId: ctx.ownerId,
    conversation: c,
    explicit: { ...explicit, title },
  });
  return { ok: true, asset: out.asset, created: out.created, aiError: out.aiError };
}
export async function publishRoutes(app: FastifyInstance) {
  app.post('/api/publish', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!config.publish.enabled) return reply.code(403).send({ error: '发布接口已关闭' });

    const token = extractToken(req);
    if (!token) return reply.code(401).send({ error: '缺少令牌：Authorization: Bearer hpk_xxx' });
    const row = db.prepare('SELECT * FROM publish_tokens WHERE token = ? AND enabled = 1').get(token) as any;
    if (!row) return reply.code(403).send({ error: '令牌无效或已停用', hint: authHint(req) });
    // 用户专属令牌随账号走：管理员停用该飞书账号后，已经装好的 Skill 也立刻失效。
    // users 表查不到记录时不拦截（本地免登录模式的 anon 不在表里）。
    if (row.source === 'user' && row.owner_id) {
      const owner = db.prepare('SELECT disabled FROM users WHERE id = ?').get(row.owner_id) as any;
      if (owner?.disabled) {
        return reply.code(403).send({ error: '发布者账号已被停用', hint: authHint(req) });
      }
    }
    db.prepare('UPDATE publish_tokens SET last_used_at = ? WHERE token = ?').run(new Date().toISOString(), token);
    // 个人专属令牌发布的成果归属该账号，前台可自行删除；通用令牌成果不绑定个人，只有管理员能处理。
    const ownerId = row.source === 'user' ? String(row.owner_id ?? '') : '';

    const ct = String(req.headers['content-type'] ?? '');
    // 密码字段与内容形态无关：四种提交方式用同一份字段对象，统一在入库后应用
    let publishFields: Record<string, any> = {};
    const checkPassword = () => {
      const e = validatePasswordFields(publishFields);
      return e ? reply.code(400).send({ error: e }) : null;
    };
    try {
      if (ct.includes('multipart/form-data')) {
        const { fields, file } = await readMultipart(req);
        publishFields = fields;
        if (checkPassword()) return;
        const f = (k: string) => fields[k] ?? '';
        // 精选对话不需要 file：结构化内容由 Agent 直接放在 conversation 字段里
        if (f('conversation')) {
          const r = await publishConversation(f('conversation'), f, {
            author: f('author') || row.name || 'AI 发布',
            createdBy: `token:${row.name || token.slice(0, 10)}`,
            ownerId,
          });
          if (!r.ok) return reply.code(400).send({ error: r.error, missing: r.missing });
          return ok(req, r.asset, r.created, r.aiError, publishFields);
        }
        if (!file) return reply.code(400).send({ error: '缺少 file 字段' });
        const out = await ingestUpload({
          buffer: file.buffer,
          fileName: file.filename || 'publish.html',
          type: f('type') || undefined,
          slug: f('slug') || undefined,
          author: f('author') || row.name || 'AI 发布',
          note: f('note') || '',
          status: f('status') || 'published',
          autoMeta: f('autoMeta') !== '0',
          refreshMeta: f('refreshMeta') === '1',
          createdBy: `token:${row.name || token.slice(0, 10)}`,
          ownerId,
          skill: collectSkillMeta(f),
          explicit: collectExplicit(f),
        });
        return ok(req, out.asset, out.created, out.aiError, publishFields);
      }

      const body = (req.body ?? {}) as any;
      publishFields = body;
      if (checkPassword()) return;
      if (body.conversation) {
        const r = await publishConversation(body.conversation, (k) => body[k], {
          author: body.author || row.name || 'AI 发布',
          createdBy: `token:${row.name || token.slice(0, 10)}`,
          ownerId,
        });
        if (!r.ok) return reply.code(400).send({ error: r.error, missing: r.missing });
        return ok(req, r.asset, r.created, r.aiError, publishFields);
      }
      if (body.html) {
        const fileName = String(body.filename || `${slugify(String(body.slug || body.title || 'publish'))}.html`);
        const out = await ingestUpload({
          buffer: Buffer.from(String(body.html), 'utf8'),
          fileName,
          type: body.type || undefined,
          slug: body.slug || undefined,
          author: body.author || row.name || 'AI 发布',
          note: body.note || '',
          status: body.status || 'published',
          autoMeta: body.autoMeta !== false,
          refreshMeta: body.refreshMeta === true,
          createdBy: `token:${row.name || token.slice(0, 10)}`,
          ownerId,
          explicit: collectExplicit((k) => body[k]),
        });
        return ok(req, out.asset, out.created, out.aiError, publishFields);
      }

      if (body.url) {
        // 与前台 /api/links、后台登记共用同一条链路：统一元数据口径、slug 覆盖语义、
        // 内嵌预览字段，并拦掉 localhost / 私网这类同事打不开的地址。
        // 作者取令牌绑定的署名（脚本会用 HUB_AUTHOR 覆盖），而不是登录会话。
        try {
          const out = await registerLink({
            ...body,
            author: String(body.author || row.name || 'AI 发布'),
            createdBy: `token:${row.name || 'publish'}`,
            ownerId,
            skill: skillMetaFromObject(body),
          });
          return ok(req, out.asset, !out.updated, out.aiError, publishFields);
        } catch (e: any) {
          // 地址不合法是调用方的问题，给 400 + 可读原因，别被外层 catch 变成 500
          return reply.code(400).send({
            error: String(e?.message ?? e),
            reason: 'invalid-link',
          });
        }
      }

      return reply.code(400).send({ error: '缺少内容：需要 file、html、url 或 conversation' });
    } catch (e: any) {
      return reply.code(500).send({ error: String(e?.message ?? e) });
    }
  });
}

/**
 * 收集调用方显式传入的元数据字段。
 * 数组字段兼容三种写法：真正的数组、JSON 数组字符串、"竞品分析、用户研究、定价" 这种分隔串。
 */
export function collectExplicit(get: (k: string) => any): Partial<MetaFields> {
  const txt = (k: string) => {
    const v = get(k);
    return v == null ? '' : String(v).trim();
  };
  const list = (k: string): string[] | undefined => {
    const v = get(k);
    if (v == null || v === '') return undefined;
    if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean);
    const s = String(v).trim();
    if (!s) return undefined;
    if (s.startsWith('[')) {
      try {
        const p = JSON.parse(s);
        if (Array.isArray(p)) return p.map(String).map((x) => x.trim()).filter(Boolean);
      } catch {
        /* 不是合法 JSON 数组时按分隔串处理 */
      }
    }
    const arr = s.split(/[,，、;；|]+/).map((x) => x.trim()).filter(Boolean);
    return arr.length ? arr : undefined;
  };
  return {
    title: txt('title') || undefined,
    summary: txt('summary') || undefined,
    description: txt('description') || undefined,
    freshness: txt('freshness') || undefined,
    use_cases: list('use_cases') ?? list('useCases'),
    audience: list('audience'),
    tags: list('tags'),
    topics: list('topics'),
    search_terms: list('search_terms') ?? list('searchTerms'),
  };
}

function ok(req: FastifyRequest, asset: any, created: boolean, aiError: string, fields: Record<string, any> = {}) {
  const base = resolveBaseUrl(req);
  // 随机密码由服务端生成，只在这一次响应里回给发布者；库里只有哈希。
  // 覆盖升级不带密码字段时保留原密码，已发出去的分享密码不会被静默换掉。
  const pw = applyPublishPassword(asset.id, fields);
  // ingest 返回的对象是写密码之前取的，重新读一次，回包里的 password_protected 才是真实的
  const fresh = db.prepare('SELECT * FROM assets WHERE id = ?').get(asset.id) as any;
  // 覆盖升级不会自动解除管理员隐藏。回传状态，让 Agent 明确告诉用户「发了但前台不显示」，
  // 否则用户会以为上传失败，或误以为同事已经能看到。
  const state = db.prepare('SELECT hidden FROM assets WHERE id = ?').get(asset.id) as { hidden?: number } | undefined;
  // 发布后回传"还缺什么"，让调用方（Agent）能立刻补齐，而不是留一张半空的卡片
  const incomplete: string[] = (['summary', 'description', 'freshness'] as const).filter(
    (k) => !String(asset[k] ?? '').trim(),
  );
  // 精选对话的适用场景 / 受众 / 检索词已由结构化内容承载并由服务端兜底，
  // 不再把它们算成「卡片不完整」，否则 Agent 会被误导去补一堆重复字段。
  const chatOptional = asset.type === 'chat';
  for (const k of ['use_cases', 'audience', 'tags', 'topics', 'search_terms'] as const) {
    if (asset[k]?.length) continue;
    if (chatOptional && ['use_cases', 'audience', 'topics'].includes(k)) continue;
    incomplete.push(k);
  }
  return {
    id: asset.id,
    slug: asset.slug,
    title: asset.title,
    version: asset.version,
    created,
    hidden: Boolean(state?.hidden),
    url: `${base}/a/${asset.id}`,
    previewUrl: `${base}/raw/${asset.id}`,
    aiGenerated: Boolean(asset.ai_generated),
    incomplete,
    aiError: aiError || undefined,
    // 明文密码仅此一次；Agent 必须把它转达给用户并提醒保存
    accessPassword: pw.accessPassword ?? null,
    passwordProtected: pw.passwordProtected,
    passwordGenerated: pw.generated,
    passwordKept: pw.kept,
    asset: shape(fresh ?? asset),
  };
}

/**
 * 令牌提取。自定义头优先：部署在带网关的平台后面时，`authorization` 常被网关占用
 * （注入它自己的凭证），此时 Bearer 令牌会被覆盖，只能用专用头传。
 */
function extractToken(req: FastifyRequest): string | null {
  for (const k of ['x-hub-token', 'x-publish-token']) {
    const v = req.headers[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  const auth = String(req.headers.authorization ?? '');
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim();
  return null;
}

/** 令牌无效时回传"收到了哪些认证头"，便于远程定位（不含值，无敏感信息） */
function authHint(req: FastifyRequest): string {
  const seen = ['x-hub-token', 'x-publish-token', 'authorization'].filter((k) => req.headers[k] !== undefined);
  return seen.length ? `收到认证头: ${seen.join(', ')}` : '未收到任何认证头';
}

