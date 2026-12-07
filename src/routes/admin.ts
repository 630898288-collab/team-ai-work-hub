import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { db, toAsset, type Asset } from '../db.js';
import { reindex, removeIndex } from '../services/search.js';
import { generateMetadata } from '../services/llm.js';
import { ingestUpload, insertVersion, slugify } from '../services/ingest.js';
import { registerLink } from '../services/links.js';
import { readMultipart } from '../lib/multipart.js';
import { requireAdmin } from '../auth.js';
import { shape } from './assets.js';
import { collectStats, enrichAsset } from '../services/labels.js';
import { viewsSummary } from '../services/views.js';
import { collectSkillMeta, skillMetaFromObject } from '../services/skill.js';
import { applyPublishPassword, validatePasswordFields, manageAssetPassword } from '../services/password.js';

function parseList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean);
  return [];
}

function nowISO() {
  return new Date().toISOString();
}

function getAsset(id: string): Asset | null {
  const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
  return row ? toAsset(row) : null;
}

export async function adminRoutes(app: FastifyInstance) {
  /** 后台「浏览量统计」面板：全站累计 / 今日 / 近 N 天访客 / 今日最热成果 */
  app.get('/api/admin/views/summary', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    return viewsSummary();
  });

  // 上传：走统一 ingest 通道（与 Agent 发布接口共用；带 slug 即覆盖升级版本）
  app.post('/api/admin/assets', async (req: FastifyRequest, reply: FastifyReply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return;
    const { fields, file } = await readMultipart(req);
    if (!file) return reply.code(400).send({ error: '缺少文件' });
    const pwErr = validatePasswordFields(fields);
    if (pwErr) return reply.code(400).send({ error: pwErr });
    const out = await ingestUpload({
      buffer: file.buffer,
      fileName: file.filename || 'upload.html',
      type: fields.type || undefined,
      slug: fields.slug || undefined,
      author: fields.author || '匿名',
      note: fields.note || '',
      autoMeta: fields.autoMeta !== '0',
      refreshMeta: fields.refreshMeta === '1',
      createdBy: 'admin',
      ownerId: admin.id,
      skill: collectSkillMeta((k) => fields[k]),
    });
    const pw = applyPublishPassword(out.asset.id, fields);
    const fresh = db.prepare('SELECT * FROM assets WHERE id = ?').get(out.asset.id) as any;
    return {
      asset: shape(fresh ?? out.asset),
      created: out.created,
      aiError: out.aiError,
      accessPassword: pw.accessPassword ?? null,
      passwordProtected: pw.passwordProtected,
    };
  });

  // 替换已有卡片的内容 = 发新版本
  app.post('/api/admin/assets/:id/replace', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const { id } = req.params as { id: string };
    const current = getAsset(id);
    if (!current) return reply.code(404).send({ error: '不存在' });
    const { fields, file } = await readMultipart(req);
    if (!file) return reply.code(400).send({ error: '缺少文件' });
    const out = await ingestUpload({
      buffer: file.buffer,
      fileName: file.filename || `${current.title}.html`,
      type: current.type,
      slug: current.slug || slugify(current.title),
      author: current.author,
      note: fields.note || '手动替换',
      status: current.status,
      autoMeta: fields.autoMeta === '1',
      refreshMeta: fields.refreshMeta === '1',
      createdBy: 'admin',
    });
    return { asset: shape(out.asset), created: out.created, aiError: out.aiError };
  });

  // 外链模式：登记已发布的应用/页面 URL，不落文件。
  // 与前台 /api/links 共用 registerLink：手填优先，缺的交给 LLM，再不行用规则兜底。
  app.post('/api/admin/assets/link', async (req: FastifyRequest, reply: FastifyReply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return;
    const body = (req.body ?? {}) as any;
    const pwErr = validatePasswordFields(body);
    if (pwErr) return reply.code(400).send({ error: pwErr });
    try {
      const out = await registerLink({
        ...body,
        createdBy: 'admin',
        ownerId: admin.id,
        skill: skillMetaFromObject(body),
      });
      const pw = applyPublishPassword(out.asset.id, body);
      const fresh = db.prepare('SELECT * FROM assets WHERE id = ?').get(out.asset.id) as any;
      return {
        asset: shape(fresh ?? out.asset),
        updated: out.updated,
        aiError: out.aiError,
        accessPassword: pw.accessPassword ?? null,
        passwordProtected: pw.passwordProtected,
      };
    } catch (e: any) {
      return reply.code(400).send({ error: String(e?.message ?? e) });
    }
  });

  /**
   * 管理员管理某条成果的访问密码：重新生成 / 指定 / 清除。
   * 重新生成会写入新的 password_at，所有已经发出的解锁 Cookie 立即失效，
   * 这是发布者忘记密码、或密码已经扩散时唯一的处置入口。
   */
  app.post('/api/admin/assets/:id/password', async (req: FastifyRequest, reply: FastifyReply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return;
    const { id } = req.params as { id: string };
    const b = (req.body ?? {}) as { action?: string; password?: string };
    const action = String(b.action ?? 'regenerate');
    const result = manageAssetPassword(id, action, b.password);
    if (!result.ok) {
      return reply.code(result.error === '不存在' ? 404 : 400).send({ error: result.error });
    }
    const updated = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    return {
      ok: true,
      action,
      accessPassword: result.accessPassword,
      passwordProtected: result.passwordProtected,
      asset: enrichAsset(shape(updated), collectStats(admin.id)),
    };
  });

  app.get('/api/admin/assets', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    // 软删除的成果仍在这里，且保留 deleted_by / deleted_at 供管理员核查与恢复
    const rows = db.prepare('SELECT * FROM assets ORDER BY pinned DESC, updated_at DESC LIMIT 200').all() as any[];
    const stats = collectStats();
    return { items: rows.map((r) => enrichAsset(shape(r), stats)) };
  });

  /** 管理员加精 / 取消加精 */
  app.post('/api/admin/assets/:id/feature', async (req: FastifyRequest, reply: FastifyReply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return;
    const { id } = req.params as { id: string };
    const { featured } = (req.body ?? {}) as { featured?: boolean };
    const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    if (!row) return reply.code(404).send({ error: '不存在' });
    const on = Boolean(featured);
    db.prepare('UPDATE assets SET featured = ?, featured_at = ?, featured_by = ? WHERE id = ?').run(
      on ? 1 : 0,
      on ? nowISO() : null,
      on ? admin.name : '',
      id,
    );
    const updated = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    return { ok: true, asset: enrichAsset(shape(updated), collectStats(admin.id)) };
  });

  /** 管理员置顶 / 取消置顶：前台列表与搜索结果都会把置顶成果排在最前 */
  app.post('/api/admin/assets/:id/pin', async (req: FastifyRequest, reply: FastifyReply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return;
    const { id } = req.params as { id: string };
    const { pinned } = (req.body ?? {}) as { pinned?: boolean };
    const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    if (!row) return reply.code(404).send({ error: '不存在' });
    const on = Boolean(pinned);
    db.prepare('UPDATE assets SET pinned = ?, pinned_at = ?, pinned_by = ? WHERE id = ?').run(
      on ? 1 : 0,
      on ? nowISO() : null,
      on ? admin.name : '',
      id,
    );
    const updated = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    return { ok: true, asset: enrichAsset(shape(updated), collectStats(admin.id)) };
  });

  /**
   * 管理员隐藏 / 取消隐藏一条已发布的成果。
   * 只切一个标记：内容、文件、版本、浏览与收藏记录全部保留，前台立刻不可见，随时可恢复。
   * 刻意不动 status / deleted_at，避免和下架、离职软删除两套语义混在一起。
   * 覆盖升级也不会自动解除隐藏，管理员的意图必须由管理员显式撤销。
   */
  app.post('/api/admin/assets/:id/hide', async (req: FastifyRequest, reply: FastifyReply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return;
    const { id } = req.params as { id: string };
    const { hidden } = (req.body ?? {}) as { hidden?: boolean };
    const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    if (!row) return reply.code(404).send({ error: '不存在' });
    const on = Boolean(hidden);
    db.prepare('UPDATE assets SET hidden = ?, hidden_at = ?, hidden_by = ? WHERE id = ?').run(
      on ? 1 : 0,
      on ? nowISO() : null,
      on ? admin.name : '',
      id,
    );
    const updated = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    return { ok: true, asset: enrichAsset(shape(updated), collectStats(admin.id)) };
  });

  /**
   * 恢复被前台用户软删除的成果：只清标记，文件、版本、浏览与收藏记录全部原样保留。
   * 这是员工离职前批量删除的兜底入口，仅管理员可调用。
   */
  app.post('/api/admin/assets/:id/restore', async (req: FastifyRequest, reply: FastifyReply) => {
    const admin = requireAdmin(req, reply);
    if (!admin) return;
    const { id } = req.params as { id: string };
    const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    if (!row) return reply.code(404).send({ error: '不存在' });
    if (!row.deleted_at) return reply.code(409).send({ error: '该成果未被删除，无需恢复' });
    db.prepare('UPDATE assets SET deleted_at = NULL, deleted_by = ?, deleted_by_id = ? WHERE id = ?')
      .run('', '', id);
    const updated = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    return { ok: true, asset: enrichAsset(shape(updated), collectStats(admin.id)) };
  });

  app.get('/api/admin/assets/:id/versions', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const { id } = req.params as { id: string };
    const rows = db.prepare('SELECT * FROM asset_versions WHERE asset_id = ? ORDER BY version DESC').all(id) as any[];
    return { items: rows };
  });

  app.post('/api/admin/assets/:id/rollback', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const { id } = req.params as { id: string };
    const { version } = (req.body ?? {}) as { version?: number };
    const current = getAsset(id);
    if (!current) return reply.code(404).send({ error: '不存在' });
    const target = db.prepare('SELECT * FROM asset_versions WHERE asset_id = ? AND version = ?').get(id, version) as any;
    if (!target?.file_path) return reply.code(404).send({ error: '该版本无文件' });

    // 当前版本先归档（保留它自己的说明），再切回目标版本：回滚本身也留痕，可再滚回来
    insertVersion(current, 'admin');

    const ext = path.extname(current.file_path ?? '') || '.html';
    const dir = path.dirname(current.file_path ?? '');
    const newPath = path.join(dir, `${crypto.randomUUID().slice(0, 12)}-rollback-v${version}${ext}`);
    await fs.copyFile(target.file_path, newPath);
    db.prepare('UPDATE assets SET file_path=?, version=version+1, change_note=?, updated_at=? WHERE id=?')
      .run(newPath, `回滚到 v${version}`, nowISO(), id);
    const asset = getAsset(id)!;
    reindex(asset);
    return { asset: shape(asset) };
  });

  app.patch('/api/admin/assets/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const { id } = req.params as { id: string };
    const b = (req.body ?? {}) as any;
    const current = getAsset(id);
    if (!current) return reply.code(404).send({ error: '不存在' });

    // 外链内嵌预览：留空表示「用原链接」，填了就必须是网页地址
    const embedUrl = b.embed_url === undefined ? (current.embed_url ?? '') : String(b.embed_url).trim();
    if (embedUrl && !/^https?:\/\//i.test(embedUrl)) {
      return reply.code(400).send({ error: '内嵌预览地址必须以 http:// 或 https:// 开头' });
    }
    const embedModeRaw = b.embed_mode === undefined ? (current.embed_mode ?? 'auto') : String(b.embed_mode).trim();
    const embedMode = embedModeRaw === 'always' || embedModeRaw === 'never' ? embedModeRaw : 'auto';

    const next: Asset = {
      ...current,
      embed_url: embedUrl,
      embed_mode: embedMode,
      title: b.title ?? current.title,
      type: b.type ?? current.type,
      status: b.status ?? current.status,
      author: b.author ?? current.author,
      summary: b.summary ?? current.summary,
      description: b.description ?? current.description,
      use_cases: b.use_cases ? parseList(b.use_cases) : current.use_cases,
      audience: b.audience ? parseList(b.audience) : current.audience,
      tags: b.tags ? parseList(b.tags) : current.tags,
      topics: b.topics ? parseList(b.topics) : current.topics,
      search_terms: b.search_terms ? parseList(b.search_terms) : current.search_terms,
      freshness: b.freshness ?? current.freshness,
      human_verified: 1,
      updated_at: nowISO(),
    };

    db.prepare(
      `UPDATE assets SET title=?, type=?, status=?, author=?, summary=?, description=?, use_cases=?, audience=?,
       tags=?, topics=?, search_terms=?, freshness=?, embed_url=?, embed_mode=?, human_verified=?, updated_at=? WHERE id=?`,
    ).run(
      next.title, next.type, next.status, next.author, next.summary, next.description,
      JSON.stringify(next.use_cases), JSON.stringify(next.audience), JSON.stringify(next.tags),
      JSON.stringify(next.topics), JSON.stringify(next.search_terms), next.freshness,
      next.embed_url, next.embed_mode, next.human_verified, next.updated_at, id,
    );

    const asset = getAsset(id)!;
    reindex(asset);
    return { asset: shape(asset) };
  });

  app.post('/api/admin/assets/:id/regenerate', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const { id } = req.params as { id: string };
    const current = getAsset(id);
    if (!current) return reply.code(404).send({ error: '不存在' });
    try {
      const out = await generateMetadata({
        fileName: current.file_path ? current.file_path.split('/').pop()!.replace(/^[a-f0-9-]+-/, '') : current.title,
        assetType: current.type,
        rawText: current.raw_text,
      });
      if (!out) return reply.code(400).send({ error: '未配置 LLM' });
      const m = out.meta;
      db.prepare(
        `UPDATE assets SET title=?, summary=?, description=?, use_cases=?, audience=?, tags=?, topics=?,
         search_terms=?, freshness=?, ai_generated=1, updated_at=? WHERE id=?`,
      ).run(
        m.title || current.title, m.one_liner, m.description, JSON.stringify(m.use_cases),
        JSON.stringify(m.audience), JSON.stringify(m.tags), JSON.stringify(m.topics),
        JSON.stringify(m.search_terms), m.freshness, nowISO(), id,
      );
      const asset = getAsset(id)!;
      reindex(asset);
      return { asset: shape(asset) };
    } catch (e: any) {
      return reply.code(500).send({ error: String(e?.message ?? e) });
    }
  });

  app.post('/api/admin/assets/:id/verify', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const { id } = req.params as { id: string };
    db.prepare('UPDATE assets SET verified_at=?, human_verified=1, updated_at=? WHERE id=?').run(nowISO(), nowISO(), id);
    return { ok: true };
  });

  app.delete('/api/admin/assets/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const { id } = req.params as { id: string };
    const row = db.prepare('SELECT file_path FROM assets WHERE id = ?').get(id) as any;
    const versions = db.prepare('SELECT file_path FROM asset_versions WHERE asset_id = ?').all(id) as any[];
    removeIndex(id);
    db.prepare('DELETE FROM asset_versions WHERE asset_id = ?').run(id);
    db.prepare('DELETE FROM assets WHERE id = ?').run(id);
    for (const v of [...versions, row]) {
      if (v?.file_path) {
        try {
          await fs.unlink(v.file_path);
        } catch {
          /* 文件已不存在时忽略 */
        }
      }
    }
    return { ok: true };
  });

  // 发布令牌：供 Agent / Skill 调用发布接口。
  // 两类来源：后台手工创建（admin），以及前台用户点「安装成果发布 Skill」自动签发（user，绑定账号）。
  app.get('/api/admin/tokens', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const rows = db
      .prepare(
        `SELECT token, name, creator, created_at, last_used_at, enabled,
                owner_id, owner_name, source
         FROM publish_tokens ORDER BY created_at DESC`,
      )
      .all() as Array<Record<string, any>>;
    return { items: rows.map((r) => ({ ...r, enabled: Boolean(r.enabled) })) };
  });

  app.post('/api/admin/tokens', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const b = (req.body ?? {}) as any;
    const token = `hpk_${crypto.randomBytes(18).toString('hex')}`;
    db.prepare(
      `INSERT INTO publish_tokens (token, name, creator, created_at, enabled, source)
       VALUES (?,?,?,?,1,'admin')`,
    ).run(token, b.name ?? '未命名', b.creator ?? 'admin', nowISO());
    return { token };
  });

  /** 停用 / 启用：停用后该令牌的下一次发布立即 403，用户自助安装弹窗也会拒绝重签 */
  app.post('/api/admin/tokens/:token/enabled', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const { token } = req.params as { token: string };
    const b = (req.body ?? {}) as { enabled?: boolean };
    const res = db.prepare('UPDATE publish_tokens SET enabled = ? WHERE token = ?').run(b.enabled ? 1 : 0, token);
    if (!res.changes) return reply.code(404).send({ error: '令牌不存在' });
    const row = db.prepare('SELECT enabled FROM publish_tokens WHERE token = ?').get(token) as any;
    return { ok: true, enabled: Boolean(row?.enabled) };
  });

  // 兼容旧调用
  app.post('/api/admin/tokens/:token/disable', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const { token } = req.params as { token: string };
    db.prepare('UPDATE publish_tokens SET enabled = 0 WHERE token = ?').run(token);
    return { ok: true };
  });

  app.delete('/api/admin/tokens/:token', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const { token } = req.params as { token: string };
    db.prepare('DELETE FROM publish_tokens WHERE token = ?').run(token);
    return { ok: true };
  });

  app.post('/api/admin/reindex', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const rows = db.prepare('SELECT * FROM assets').all() as any[];
    for (const r of rows) reindex(toAsset(r));
    return { ok: true, count: rows.length };
  });

  // 专题包
  app.post('/api/admin/collections', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const b = (req.body ?? {}) as any;
    const id = crypto.randomUUID().slice(0, 12);
    const ts = nowISO();
    db.prepare('INSERT INTO collections (id, title, description, author, created_at, updated_at) VALUES (?,?,?,?,?,?)')
      .run(id, b.title, b.description ?? '', b.author ?? '匿名', ts, ts);
    setItems(id, b.assetIds ?? []);
    return { id };
  });

  app.post('/api/admin/collections/:id/items', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!requireAdmin(req, reply)) return;
    const { id } = req.params as { id: string };
    const b = (req.body ?? {}) as any;
    setItems(id, b.assetIds ?? []);
    db.prepare('UPDATE collections SET updated_at=? WHERE id=?').run(nowISO(), id);
    return { ok: true };
  });
}

function setItems(collectionId: string, assetIds: unknown[]) {
  db.prepare('DELETE FROM collection_items WHERE collection_id = ?').run(collectionId);
  const stmt = db.prepare('INSERT INTO collection_items (collection_id, asset_id, sort_order) VALUES (?,?,?)');
  (assetIds as string[]).forEach((a, i) => stmt.run(collectionId, a, i));
}
