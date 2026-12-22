import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { db } from '../db.js';
import { search, facets, type SearchParams } from '../services/search.js';
import { RENDERERS } from '../services/renderers.js';
import { sessionUser, requireAccess, type SessionUser } from '../auth.js';
import { llmStatus } from '../services/llm.js';
import { config } from '../config.js';
import { collectStats, enrichAsset } from '../services/labels.js';
import { recordView } from '../services/views.js';
import {
  canPassGate, grantUnlock, lockedPayload, redactLocked, stripPasswordSecret,
  verifyPassword, tooManyFailures, noteUnlockFailure, clearUnlockFailures,
  manageAssetPassword, decryptPassword,
} from '../services/password.js';

const VIEW_FIELDS = `id, title, type, source_kind, status, author, summary, description, use_cases, audience,
  tags, topics, search_terms, freshness, verified_at, ai_generated, human_verified, metadata,
  view_count, last_view_at, created_at, updated_at, file_size, version`;

/**
 * 前台删除权限：只认创建时钉死的 owner_id，不看 author 文本。
 * author 可由 Skill 的 --author 自定义、也能被后台编辑，用它判定等于开放冒名删除；
 * 老数据的姓名匹配只在服务启动时做一次回填，运行时不再兜底。
 * 管理员始终可删，且所有删除都是软删除，后台都能恢复。
 */
function canDelete(row: any, user?: SessionUser | null): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  return Boolean(row.owner_id) && row.owner_id === user.id;
}

/**
 * 前台不可见 = 前台软删除 或 管理员隐藏。两者都只是标记，数据、文件与版本完好。
 * 管理员仍能在后台核查并从详情页预览（后台「查看」按钮依赖这一点）；
 * 但列表/搜索/分类统计对所有人都排除隐藏成果，避免「下架了却还在首页」。
 */
function isHiddenFrom(row: any, user?: SessionUser | null): boolean {
  if (!row) return true;
  if (user?.role === 'admin') return false;
  return Boolean(row.deleted_at) || Boolean(row.hidden);
}

export async function assetRoutes(app: FastifyInstance) {
  app.get('/api/assets', async (req: FastifyRequest) => {
    const p = (req.query ?? {}) as SearchParams & Record<string, string>;
    const user = sessionUser(req);
    const isAdmin = user?.user.role === 'admin';
    const res = search({
      q: p.q,
      type: p.type,
      topic: p.topic,
      tag: p.tag,
      author: p.author,
      status: isAdmin ? p.status : undefined,
      sort: (p.sort as SearchParams['sort']) ?? 'recent',
      label: p.label,
      userId: user?.user.id,
      limit: Number(p.limit ?? 60),
      offset: Number(p.offset ?? 0),
    });
    return {
      items: res.items.map((a) => {
        // 密码成果在列表里照常露出卡片（带锁标记），但正文、原件地址、结构化对话一律不外泄。
        // 只拦详情页没用：列表接口若把 preview_url / metadata.conversation 返回去，等于绕过密码。
        if (a.password_protected && !canPassGate(req, a, user?.user)) {
          return { ...redactLocked(a), raw_text: undefined, can_delete: canDelete(a, user?.user) };
        }
        return {
          ...a,
          raw_text: undefined,
          preview_url: a.source_kind === 'upload' ? `/raw/${a.id}` : a.external_url,
          can_delete: canDelete(a, user?.user),
        };
      }),
      total: res.total,
    };
  });

  app.get('/api/assets/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const user = sessionUser(req);
    const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    if (!row || isHiddenFrom(row, user?.user)) return reply.code(404).send({ error: '不存在' });
    // 密码是给被分享者用的：创建者本人与管理员免输，其他访客仍需密码。
    // 隐藏/软删除仍由上面的 isHiddenFrom 独立判定，管理员免密不等于绕过下架。
    if (!canPassGate(req, row, user?.user)) return reply.code(401).send(lockedPayload(row));
    return {
      ...enrichAsset(shape(row), collectStats(user?.user.id)),
      can_delete: canDelete(row, user?.user),
    };
  });

  /**
   * 校验访问密码。成功签发按成果粒度的签名 Cookie，并把完整成果对象一起返回，
   * 详情页不用再发一次请求；新窗口直链的密码页只关心 2xx，随后自己跳回原地址。
   */
  app.post('/api/assets/:id/unlock', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const user = sessionUser(req);
    const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    if (!row || isHiddenFrom(row, user?.user)) return reply.code(404).send({ error: '不存在' });
    if (!row.password_protected) return reply.code(409).send({ error: '这条成果没有设置访问密码' });
    if (tooManyFailures(req, id)) {
      return reply.code(429).send({ error: '尝试次数过多，请 1 分钟后再试' });
    }
    const password = String((req.body as { password?: unknown } | undefined)?.password ?? '');
    if (!verifyPassword(password, row.password_hash)) {
      noteUnlockFailure(req, id);
      return reply.code(401).send({ error: '密码不正确，请重试' });
    }
    clearUnlockFailures(req, id);
    grantUnlock(req, reply, row);
    return {
      ok: true,
      asset: {
        ...enrichAsset(shape(row), collectStats(user?.user.id)),
        can_delete: canDelete(row, user?.user),
      },
    };
  });

  /**
   * 详情页记一次浏览。刻意不做登录校验：没登录的人若是打开了可直连的成果页面，
   * 服务端 /raw 与 /go 也会各自计数，这里保持口径一致，统一由 recordView 判定访客身份。
   */
  app.post('/api/assets/:id/view', async (req: FastifyRequest, reply: FastifyReply) => {
    const { id } = req.params as { id: string };
    const row = db.prepare('SELECT id, owner_id, password_protected, password_hash, password_at FROM assets WHERE id = ?').get(id) as any;
    // 没解锁就不计浏览：连内容都没看到，不该把「看过」算进去
    if (!row) return reply.code(404).send({ error: '不存在' });
    if (!canPassGate(req, row, sessionUser(req)?.user)) return reply.code(401).send(lockedPayload(row));
    const out = recordView(req, reply, id, 'detail');
    if (!out) return reply.code(404).send({ error: '不存在' });
    return out;
  });

  /** 收藏 / 取消收藏（toggle），返回该成果刷新后的完整对象供前端就地更新 */
  app.post('/api/assets/:id/favorite', async (req: FastifyRequest, reply: FastifyReply) => {
    const user = requireAccess(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    if (!row || isHiddenFrom(row, user)) return reply.code(404).send({ error: '不存在' });
    // 收藏接口会回带完整对象，不设闸门就等于从收藏按钮拿到正文
    if (!canPassGate(req, row, user)) return reply.code(401).send(lockedPayload(row));
    const hit = db.prepare('SELECT 1 FROM favorites WHERE user_id = ? AND asset_id = ?').get(user.id, id);
    if (hit) {
      db.prepare('DELETE FROM favorites WHERE user_id = ? AND asset_id = ?').run(user.id, id);
    } else {
      db.prepare(
        'INSERT INTO favorites (user_id, asset_id, created_at) VALUES (?, ?, ?) ON CONFLICT(user_id, asset_id) DO NOTHING',
      ).run(user.id, id, new Date().toISOString());
    }
    return { asset: { ...enrichAsset(shape(row), collectStats(user.id)), can_delete: canDelete(row, user) } };
  });

  /** 我的收藏：底部导航栏入口，按当前用户过滤 */
  app.get('/api/favorites', async (req: FastifyRequest, reply: FastifyReply) => {
    const user = requireAccess(req, reply);
    if (!user) return;
    const p = (req.query ?? {}) as Record<string, string>;
    const res = search({
      label: 'favorites',
      userId: user.id,
      sort: (p.sort as SearchParams['sort']) ?? 'recent',
      limit: Number(p.limit ?? 60),
      offset: Number(p.offset ?? 0),
    });
    return {
      items: res.items.map((a) => {
        if (a.password_protected && !canPassGate(req, a, user)) {
          return { ...redactLocked(a), can_delete: canDelete(a, user) };
        }
        return {
          ...a,
          raw_text: undefined,
          preview_url: a.source_kind === 'upload' ? `/raw/${a.id}` : a.external_url,
          can_delete: canDelete(a, user),
        };
      }),
      total: res.total,
    };
  });

  /**
   * 前台用户删除自己发布的成果（软删除）。
   * 只打标记：文件、历史版本、浏览/收藏记录全部保留，后台仍能看到，管理员点「恢复」即可还原。
   * 权限按 owner_id 判定；通用令牌发布的成果没有归属，普通用户不能删。
   */
  app.delete('/api/assets/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    const user = requireAccess(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    // 隐藏中的成果对用户已不可见，不能再被绕过界面直接删除
    if (!row || isHiddenFrom(row, user)) return reply.code(404).send({ error: '不存在' });
    if (!canDelete(row, user)) {
      return reply.code(403).send({ error: '只能删除自己发布的成果；如需处理他人成果，请联系管理员' });
    }
    if (row.deleted_at) {
      return reply.code(409).send({ error: '该成果已被删除，请联系管理员在后台恢复' });
    }
    const now = new Date().toISOString();
    db.prepare('UPDATE assets SET deleted_at = ?, deleted_by = ?, deleted_by_id = ? WHERE id = ?')
      .run(now, user.name, user.id, id);
    return { ok: true, deleted_at: now, deleted_by: user.name };
  });

  /**
   * 归属用户管理自己成果的访问密码（设置 / 重置 / 清除）。
   * 与删除共用 canDelete：只认创建时钉死的 owner_id，管理员也可操作。
   * 通用令牌发布的成果没有归属，普通用户无权改密码，避免冒名给他人成果加锁或解锁。
   */
  app.post('/api/assets/:id/password', async (req: FastifyRequest, reply: FastifyReply) => {
    const user = requireAccess(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    if (!row || isHiddenFrom(row, user)) return reply.code(404).send({ error: '不存在' });
    if (!canDelete(row, user)) {
      return reply.code(403).send({ error: '只能管理自己发布的成果；如需处理他人成果，请联系管理员' });
    }
    if (row.deleted_at) {
      return reply.code(409).send({ error: '该成果已被删除，请联系管理员在后台恢复' });
    }
    const b = (req.body ?? {}) as { action?: string; password?: string };
    const result = manageAssetPassword(id, String(b.action ?? 'regenerate'), b.password);
    if (!result.ok) return reply.code(400).send({ error: result.error });
    const fresh = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    return {
      ok: true,
      action: String(b.action ?? 'regenerate'),
      accessPassword: result.accessPassword,
      passwordProtected: result.passwordProtected,
      asset: { ...enrichAsset(shape(fresh), collectStats(user.id)), can_delete: canDelete(fresh, user) },
    };
  });

  /**
   * 取回访问密码明文，仅用于「复制分享链接」时拼出带密码文案。
   * 权限与管理密码一致：只认 owner_id 或管理员，普通访客即使已解锁也不能取；
   * 旧成果没有密文时返回 legacy=true，让前端降级为纯链接并提示重置一次密码。
   */
  app.get('/api/assets/:id/password', async (req: FastifyRequest, reply: FastifyReply) => {
    const user = requireAccess(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    if (!row || isHiddenFrom(row, user) || row.deleted_at) return reply.code(404).send({ error: '不存在' });
    if (!canDelete(row, user)) {
      return reply.code(403).send({ error: '只能获取自己发布成果的分享密码' });
    }
    if (!row.password_protected) return { password: null, legacy: false };
    const password = decryptPassword(row.password_cipher);
    return { password, legacy: password === null };
  });

  app.get('/api/facets', async () => facets());

  app.get('/api/meta', async (req: FastifyRequest) => {
    const s = sessionUser(req);
    return {
      site: {
        name: config.site.name,
        shortName: config.site.shortName,
        subtitle: config.site.subtitle,
        nameEn: config.site.nameEn,
        subtitleEn: config.site.subtitleEn,
        // 前端生成分享链接时用；裸域名访问也能拿到，不必依赖首访地址栏带码
        shareCode: config.share.code,
      },
      auth: {
        provider: config.auth.provider,
        loggedIn: Boolean(s),
        user: s?.user ?? null,
        isAdmin: Boolean(s?.user.role === 'admin'),
        feishuReady: Boolean(config.auth.feishu.appId && config.auth.feishu.appSecret),
      },
      renderers: RENDERERS,
      llm: llmStatus(),
      // 前台据此显示/隐藏「近期热门」「多人收藏」快捷筛选与规则说明
      rules: {
        enabled: config.rules.enabled,
        hotDays: config.rules.hotDays,
        hotViews: config.rules.hotViews,
        favoriteCount: config.rules.favoriteCount,
      },
      // 前台「安装成果发布 Skill」弹窗用：仓库地址、ZIP 直链、技能目录名
      skill: { ...config.skill, shareCode: config.share.code },
      // 仅管理员可见：确认数据落在项目目录之外（放项目内会被重新部署覆盖）
      storage: s?.user.role === 'admin' ? { dataDir: config.dataDir } : undefined,
    };
  });

  app.get('/api/collections', async () => {
    const cols = db.prepare('SELECT * FROM collections ORDER BY updated_at DESC').all() as any[];
    const items = db.prepare('SELECT * FROM collection_items').all() as any[];
    return cols.map((c) => ({
      ...c,
      assetIds: items.filter((i) => i.collection_id === c.id).sort((a, b) => a.sort_order - b.sort_order).map((i) => i.asset_id),
    }));
  });
}

export function shape(row: any) {
  return {
    ...stripPasswordSecret(row),
    use_cases: safe(row.use_cases, []),
    audience: safe(row.audience, []),
    tags: safe(row.tags, []),
    topics: safe(row.topics, []),
    search_terms: safe(row.search_terms, []),
    metadata: safe(row.metadata, {}),
    raw_text: undefined,
    preview_url: row.source_kind === 'upload' ? `/raw/${row.id}` : row.external_url,
  };
}

/**
 * 列表/对象字段可能是两种形态：数据库里是 JSON 字符串，toAsset() 之后已经是数组或对象。
 * 后者不能再 JSON.parse 一次（数组会被拼成 "a,b" 再解析失败，静默变成空数组），所以先放行。
 */
function safe<T>(v: unknown, fb: T): T {
  if (v === null || v === undefined || v === '') return fb;
  if (typeof v !== 'string') return v as T;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fb;
  }
}
