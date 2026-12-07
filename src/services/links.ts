import crypto from 'node:crypto';
import { db, toAsset, UNBOUND_OWNER, type Asset } from '../db.js';
import { reindex } from './search.js';
import { generateMetadata } from './llm.js';
import { buildFallbackMeta } from './fallback.js';
import { insertVersion, mergeMeta, metaFromRow, normalizeExplicit, slugify } from './ingest.js';
import { mergeSkillMeta, type SkillMeta } from './skill.js';

/**
 * 登记外部链接的单一实现：后台「登记外部链接」与前台用户自助发布共用，
 * 避免两处逻辑漂移（元数据优先级、slug 覆盖语义、版本归档口径必须一致）。
 */
export type LinkInput = {
  url: string;
  title?: unknown;
  summary?: unknown;
  description?: unknown;
  freshness?: unknown;
  use_cases?: unknown;
  audience?: unknown;
  tags?: unknown;
  topics?: unknown;
  search_terms?: unknown;
  searchTerms?: unknown;
  slug?: unknown;
  author?: unknown;
  note?: unknown;
  status?: unknown;
  /** 可选：平台官方提供的专用嵌入地址（飞书云文档组件等），优先于原链接用于 iframe */
  embed_url?: unknown;
  /** auto = 按探测结果；always = 强制内嵌；never = 只在新窗口打开 */
  embed_mode?: unknown;
  /** 资料类型：'skill'=Skill共享，'tip'=干货，其它值一律按外部链接处理 */
  type?: unknown;
  /** type='skill' 时的专属元信息（下载直链、技能目录名、是否需要 .env 等） */
  skill?: SkillMeta;
  /** 缺字段时是否允许 LLM 补全；前台表单已强制填全，传 false 省一次调用 */
  autoMeta?: boolean;
  /** 版本归档里记录的来源，如 admin / user:张三 */
  createdBy?: string;
  /** 归属账号 id：决定前台谁能删除。覆盖升级时不改归属 */
  ownerId?: string;
};

function str(v: unknown): string {
  return v == null ? '' : String(v).trim();
}

function parseList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean);
  return [];
}

function nowISO() {
  return new Date().toISOString();
}

/** slug 被占用时追加 -2、-3… 直到不冲突，避免登记同名成果时直接报错 */
function uniqueSlug(base: string) {
  const head = base.slice(0, 76);
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${head}-${i}`;
    if (!db.prepare('SELECT 1 FROM assets WHERE slug = ?').get(candidate)) return candidate;
  }
  return `${head}-${Date.now()}`;
}

function getAsset(id: string): Asset | null {
  const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
  return row ? toAsset(row) : null;
}

/** 本机 / 回环 / 私网主机名：同事打不开，登记进来只会得到一张死卡片 */
function isLocalOrPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (h === '::1' || h === '::' || h === '0.0.0.0') return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h)) return true;
  const m = h.match(/^172\.(\d+)\./);
  if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return true;
  // 运营商级 NAT 段，同样不是公网可访问地址
  const cgnat = h.match(/^100\.(\d+)\./);
  if (cgnat && Number(cgnat[1]) >= 64 && Number(cgnat[1]) <= 127) return true;
  if (/^::ffff:(127\.|10\.|192\.168\.|172\.)/.test(h)) return true;
  // 单标签主机名（http://myserver/）基本都是本机或内网别名
  if (!h.includes('.')) return true;
  return false;
}

/**
 * 只接受公网网页地址。三层考虑：
 *  - javascript:/data:/file: 不能写进 <a href> 或 iframe src
 *  - localhost / 127.0.0.1 / 192.168.x / 10.x 等本机与私网地址，同事从公网打不开
 *  - 用户把自己电脑上的 Demo 起个本地服务就分享出来，是这套系统最常见的误用
 */
function assertWebUrl(url: string) {
  if (!/^https?:\/\//i.test(url)) throw new Error('链接地址必须以 http:// 或 https:// 开头');
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('链接地址格式不正确');
  }
  const host = parsed.hostname.toLowerCase();
  if (isLocalOrPrivateHost(host)) {
    throw new Error(
      `这是本机/内网地址（${host}），同事在公网打不开，不能登记到成果台。` +
        '请改发本地的 HTML Demo 文件；若已经部署上线，请换成公网地址再登记。',
    );
  }
}

function normalizeEmbed(input: LinkInput, existing?: any) {
  const raw = input.embed_url === undefined ? undefined : str(input.embed_url);
  if (raw) assertWebUrl(raw);
  // 覆盖升级时没传就保留原值，避免只改个 URL 把已经配好的嵌入地址清空
  const url = raw ?? str(existing?.embed_url);
  const modeRaw = input.embed_mode === undefined ? undefined : str(input.embed_mode);
  const mode = modeRaw === 'always' || modeRaw === 'never' || modeRaw === 'auto'
    ? modeRaw
    : (modeRaw === '' ? 'auto' : str(existing?.embed_mode) || 'auto');
  return { url, mode };
}

export async function registerLink(
  input: LinkInput,
): Promise<{ asset: Asset; updated: boolean; aiError: string }> {
  const url = str(input.url);
  assertWebUrl(url);
  const embed = normalizeEmbed(input);
  // 三种类型共用「外部链接」存储形态（external_url + embed 配置），但资料类型必须分开：
  // 否则前台按类型筛选时，「Skill共享」和「干货」都混在「外部链接」里找不到。
  const requestedType = str(input.type);
  const assetType = requestedType === 'skill' || requestedType === 'tip' ? requestedType : 'link';

  const id = crypto.randomUUID().slice(0, 12);
  const ts = nowISO();
  const author = str(input.author) || '匿名';
  const note = str(input.note);
  const createdBy = input.createdBy || 'admin';
  const explicit = normalizeExplicit({
    title: str(input.title),
    summary: str(input.summary),
    description: str(input.description),
    freshness: str(input.freshness),
    use_cases: parseList(input.use_cases),
    audience: parseList(input.audience),
    tags: parseList(input.tags),
    topics: parseList(input.topics),
    search_terms: parseList(input.search_terms ?? input.searchTerms),
  });

  const explicitSlug = str(input.slug);
  const baseSlug = (explicitSlug || slugify(explicit.title || url)).slice(0, 80);
  // slug 唯一：显式给的就更新那一条（与 Agent 发布同语义），自动生成的则加后缀避免唯一约束报错
  const existing = db.prepare('SELECT * FROM assets WHERE slug = ?').get(baseSlug) as any;
  if (existing && explicitSlug) {
    const meta = mergeMeta(
      explicit,
      metaFromRow(existing),
      null,
      buildFallbackMeta({
        fileName: explicit.title || url,
        rawText: `${explicit.summary ?? ''} ${explicit.description ?? ''}`,
        htmlTitle: explicit.title ?? '',
        slug: baseSlug,
        assetType: 'link',
      }),
      false,
    );
    insertVersion(existing, createdBy, note || '更新地址');
    const embedUpdate = normalizeEmbed(input, existing);
    db.prepare(
      // 形态可能从「上传的 HTML Demo」升级成「线上链接」，必须把类型与文件指针一起切过去，
      // 否则详情页还按 html 类型去 iframe 旧文件，看不到新登记的线上地址。
      // 旧文件仍在磁盘上且已由 insertVersion 归档，清空指针不影响版本回滚。
      `UPDATE assets SET external_url=?, embed_url=?, embed_mode=?, author=?, status=?, version=version+1, change_note=?, updated_at=?,
       type=?, source_kind='url', file_path=NULL, file_size=0,
       title=?, summary=?, description=?, use_cases=?, audience=?, tags=?, topics=?, search_terms=?, freshness=?,
       verified_at=?, human_verified=?, metadata=? WHERE id=?`,
    ).run(
      url, embedUpdate.url, embedUpdate.mode, author, str(input.status) || existing.status, note, ts,
      assetType,
      meta.title, meta.summary, meta.description, JSON.stringify(meta.use_cases),
      JSON.stringify(meta.audience), JSON.stringify(meta.tags), JSON.stringify(meta.topics),
      JSON.stringify(meta.search_terms), meta.freshness, ts, 1,
      JSON.stringify(mergeSkillMeta(existing.metadata, input.skill)), existing.id,
    );
    // 覆盖升级保留原归属；空值一律钉成「不归属个人」，防止改 author 后抢删除权
    db.prepare("UPDATE assets SET owner_id = ? WHERE id = ? AND (owner_id IS NULL OR owner_id = '')")
      .run(UNBOUND_OWNER, existing.id);
    const asset = getAsset(existing.id)!;
    reindex(asset);
    return { asset, updated: true, aiError: '' };
  }
  const slug = existing ? uniqueSlug(baseSlug) : baseSlug;

  // 手填的字段已足够说明「这是个啥」时就不浪费一次 LLM 调用
  const handFilled = Boolean(explicit.summary && explicit.description && explicit.search_terms?.length);
  let llm = null;
  let aiError = '';
  if (input.autoMeta !== false && !handFilled) {
    try {
      const out = await generateMetadata({
        fileName: explicit.title || url,
        assetType: 'link',
        rawText: `页面地址：${url}\n${explicit.summary ?? ''}\n${explicit.description ?? ''}`,
      });
      llm = out?.meta ?? null;
    } catch (e: any) {
      aiError = String(e?.message ?? e);
    }
  }

  const fb = buildFallbackMeta({
    fileName: explicit.title || url,
    rawText: `${explicit.summary ?? ''} ${explicit.description ?? ''}`,
    htmlTitle: explicit.title ?? '',
    slug,
    assetType: 'link',
  });
  const meta = mergeMeta(explicit, null, llm, fb, false);
  // 关键信息是人手填的 → 直接标记为已核对，不必再回后台点一次
  const humanVerified = handFilled ? 1 : 0;

  db.prepare(
    `INSERT INTO assets (id, slug, title, type, source_kind, file_path, external_url, embed_url, embed_mode,
      file_size, version, status, author, summary, description, use_cases, audience, tags, topics,
      search_terms, freshness, verified_at, ai_generated, human_verified, metadata, raw_text,
      change_note, view_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'url', NULL, ?, ?, ?, 0, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, 0, ?, ?)`,
  ).run(
    id, slug, meta.title, assetType, url, embed.url, embed.mode, str(input.status) || 'published', author,
    meta.summary, meta.description, JSON.stringify(meta.use_cases), JSON.stringify(meta.audience),
    JSON.stringify(meta.tags), JSON.stringify(meta.topics), JSON.stringify(meta.search_terms),
    meta.freshness, humanVerified ? ts : null,
    llm ? 1 : 0, humanVerified,
    JSON.stringify({
      ...mergeSkillMeta(null, input.skill),
      metaSource: llm ? 'llm' : handFilled ? 'manual' : 'fallback',
    }),
    note, ts, ts,
  );
  // 归属在创建时一次定死，绝不留空：个人登记写账号 id，后台/通用令牌写固定哨兵
  db.prepare('UPDATE assets SET owner_id = ? WHERE id = ?').run(input.ownerId || UNBOUND_OWNER, id);

  const asset = getAsset(id)!;
  reindex(asset);
  return { asset, updated: false, aiError };
}
