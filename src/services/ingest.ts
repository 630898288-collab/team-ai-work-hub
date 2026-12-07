import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { db, toAsset, UNBOUND_OWNER, type Asset } from '../db.js';
import { config } from '../config.js';
import { reindex } from './search.js';
import { extractText, guessType } from './extract.js';
import { generateMetadata, type GeneratedMeta } from './llm.js';
import { buildFallbackMeta, pickHtmlTitle } from './fallback.js';
import { mergeSkillMeta, type SkillMeta } from './skill.js';
import { conversationSearchText, mergeConversationMeta, type Conversation } from './conversation.js';

export function safeFileName(name: string) {
  return path.basename(name).replace(/[^\w.\-\u4e00-\u9fa5]+/g, '_').slice(0, 120);
}

export function slugify(input: string) {
  return (
    input
      .trim()
      .toLowerCase()
      .replace(/\.[^.]+$/, '')
      .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || crypto.randomUUID().slice(0, 8)
  );
}

export type IngestInput = {
  buffer: Buffer;
  fileName: string;
  type?: string;
  slug?: string;
  author?: string;
  note?: string;
  status?: string;
  autoMeta?: boolean;
  refreshMeta?: boolean;
  createdBy?: string;
  /** 归属账号 id：决定前台谁能删除。覆盖升级时不改，避免用同名 slug 抢走他人成果的归属 */
  ownerId?: string;
  /** type='skill' 时的专属元信息（下载直链、技能目录名、是否需要 .env 等） */
  skill?: SkillMeta;
  /** type='chat' 时的结构化精选对话；已由服务端校验过形状，这里只负责入库 */
  conversation?: Conversation;
  explicit?: Partial<{
    title: string;
    summary: string;
    description: string;
    tags: string[];
    topics: string[];
    use_cases: string[];
    audience: string[];
    search_terms: string[];
    freshness: string;
  }>;
};

export type MetaFields = {
  title: string;
  summary: string;
  description: string;
  use_cases: string[];
  audience: string[];
  tags: string[];
  topics: string[];
  search_terms: string[];
  freshness: string;
};

const META_KEYS = ['title', 'summary', 'description', 'use_cases', 'audience', 'tags', 'topics', 'search_terms', 'freshness'] as const;

function hasValue(v: unknown): boolean {
  return Array.isArray(v) ? v.length > 0 : Boolean(String(v ?? '').trim());
}

function parseList(s: unknown): string[] {
  try {
    const v = JSON.parse(String(s ?? '[]'));
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

export function metaFromRow(row: any): MetaFields {
  return {
    title: String(row?.title ?? ''),
    summary: String(row?.summary ?? ''),
    description: String(row?.description ?? ''),
    use_cases: parseList(row?.use_cases),
    audience: parseList(row?.audience),
    tags: parseList(row?.tags),
    topics: parseList(row?.topics),
    search_terms: parseList(row?.search_terms),
    freshness: String(row?.freshness ?? ''),
  };
}

function fromGenerated(g: GeneratedMeta): MetaFields {
  return {
    title: g.title,
    summary: g.one_liner,
    description: g.description,
    use_cases: g.use_cases ?? [],
    audience: g.audience ?? [],
    tags: g.tags ?? [],
    topics: g.topics ?? [],
    search_terms: g.search_terms ?? [],
    freshness: g.freshness ?? '',
  };
}

export function normalizeExplicit(e: IngestInput['explicit']): Partial<MetaFields> {
  const s = (v: unknown) => String(v ?? '').trim() || undefined;
  const l = (v: unknown) => {
    const arr = Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];
    return arr.length ? arr : undefined;
  };
  return {
    title: s(e?.title),
    summary: s(e?.summary),
    description: s(e?.description),
    freshness: s(e?.freshness),
    use_cases: l(e?.use_cases),
    audience: l(e?.audience),
    tags: l(e?.tags),
    topics: l(e?.topics),
    search_terms: l(e?.search_terms),
  };
}

/**
 * 元数据四级优先级：调用方显式指定 > 已有卡片（覆盖时保留人工修正）> LLM 生成 > 规则兜底。
 * 兜底层保证卡片不会退化成"只有一个链接"——至少要有标题、一句人话、能被搜到的词。
 */
export function mergeMeta(
  explicit: Partial<MetaFields>,
  current: MetaFields | null,
  llm: GeneratedMeta | null,
  fallback: GeneratedMeta,
  refresh: boolean,
): MetaFields {
  const machine = fromGenerated(llm ?? fallback);
  const out = {} as Record<string, unknown>;
  for (const k of META_KEYS) {
    const ev = (explicit as any)[k];
    if (hasValue(ev)) {
      out[k] = ev;
      continue;
    }
    if (current && !refresh && hasValue((current as any)[k])) {
      out[k] = (current as any)[k];
      continue;
    }
    out[k] = (machine as any)[k];
  }
  return out as unknown as MetaFields;
}

export async function ingestUpload(input: IngestInput): Promise<{ asset: Asset; created: boolean; aiError: string }> {
  const type = input.type || guessType(input.fileName);
  const fileName = safeFileName(input.fileName);
  const slug = (input.slug || slugify(fileName)).slice(0, 80);
  const fileId = crypto.randomUUID().slice(0, 12);
  const storedName = `${fileId}-${fileName}`;
  const filePath = path.join(config.filesDir, storedName);
  await fs.writeFile(filePath, input.buffer);
  // 精选对话不靠文件内容做检索：结构化数据已校验过，直接拼成可搜索纯文本，
  // 这样搜索能命中结论、洞见和被推翻的假设，而不是命中一堆 JSON 键名。
  const rawText = input.conversation
    ? conversationSearchText(input.conversation)
    : await extractText(type, filePath);

  const existing = db.prepare('SELECT * FROM assets WHERE slug = ?').get(slug) as any;
  const now = new Date().toISOString();
  let created = false;
  let aiError = '';
  let id: string;

  const htmlTitle = type === 'html' ? pickHtmlTitle(input.buffer) : '';
  const current = existing ? metaFromRow(existing) : null;
  const explicit = normalizeExplicit(input.explicit);

  // 关键信息全部手填 → 不浪费一次 LLM 调用，并直接标记为「已核对」
  // 与后台「登记外部链接」同一口径：summary + description + search_terms 三件齐
  const handFilled = Boolean(explicit.summary && explicit.description && explicit.search_terms?.length);
  // 新建不再是「无条件调一次 LLM」的触发条件：手填齐全就跳过，手填不全才补
  const lacksCore = !explicit.summary || !explicit.search_terms?.length || !explicit.tags?.length;
  const wantLlm = Boolean(input.autoMeta) && !handFilled && (Boolean(input.refreshMeta) || lacksCore);
  let llm: GeneratedMeta | null = null;
  if (wantLlm) {
    try {
      const out = await generateMetadata({ fileName, assetType: type, rawText });
      llm = out?.meta ?? null;
    } catch (err: any) {
      aiError = String(err?.message ?? err);
    }
  }

  const fallback = buildFallbackMeta({ fileName, rawText, htmlTitle, slug, assetType: type });
  const meta = mergeMeta(explicit, current, llm, fallback, Boolean(input.refreshMeta));
  const aiGenerated = llm ? 1 : 0;
  const humanVerified = handFilled ? 1 : 0;
  const verifiedAt = handFilled ? now : null;
  const metaSource = llm ? 'llm' : handFilled ? 'manual' : 'fallback';

  if (existing) {
    id = existing.id;
    // 旧版本归档：每次覆盖都留痕，可回滚
    insertVersion(existing, input.createdBy ?? 'system');

    db.prepare(
      `UPDATE assets SET title=?, summary=?, description=?, use_cases=?, audience=?, tags=?, topics=?,
       search_terms=?, freshness=?, ai_generated=?, metadata=? WHERE id=?`,
    ).run(
      meta.title, meta.summary, meta.description, JSON.stringify(meta.use_cases),
      JSON.stringify(meta.audience), JSON.stringify(meta.tags), JSON.stringify(meta.topics),
      JSON.stringify(meta.search_terms), meta.freshness, aiGenerated,
      JSON.stringify({ ...mergeConversationMeta(mergeSkillMeta(existing.metadata, input.skill), input.conversation), metaSource }), id,
    );

    // 旧文件必须保留在磁盘上，否则历史版本只剩一条记录、无法回滚。
    // 形态可能从「外部链接」改回「上传文件」：同步切回 source_kind 并清掉外链字段，
    // 否则 /raw/:id 会因为 source_kind='url' 继续 302 跳到旧地址，新上传的文件永远看不到。
    db.prepare(
      `UPDATE assets SET file_path=?, file_size=?, type=?, source_kind='upload', external_url=NULL,
       embed_url='', embed_mode='auto', version=version+1, change_note=?, raw_text=?,
       updated_at=?, status=COALESCE(?, status) WHERE id=?`,
    ).run(filePath, input.buffer.length, type, input.note ?? '', rawText.slice(0, 20000), now, input.status ?? null, id);
    // 覆盖升级保留原归属；万一旧行归属仍为空（历史脏数据），直接标记为不归属个人，
    // 避免同名 slug 覆盖后按新 author 被回填抢走删除权。
    db.prepare("UPDATE assets SET owner_id = ? WHERE id = ? AND (owner_id IS NULL OR owner_id = '')")
      .run(UNBOUND_OWNER, id);
  } else {
    id = crypto.randomUUID().slice(0, 12);
    created = true;
    db.prepare(
      `INSERT INTO assets (id, slug, title, type, source_kind, file_path, external_url, file_size, version, status, author,
        summary, description, use_cases, audience, tags, topics, search_terms, freshness, verified_at,
        ai_generated, human_verified, metadata, raw_text, change_note, view_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'upload', ?, NULL, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    ).run(
      id, slug, meta.title, type, filePath, input.buffer.length, input.status ?? 'published',
      input.author ?? 'AI 生成',
      meta.summary, meta.description, JSON.stringify(meta.use_cases), JSON.stringify(meta.audience),
      JSON.stringify(meta.tags), JSON.stringify(meta.topics), JSON.stringify(meta.search_terms),
      meta.freshness, verifiedAt, aiGenerated, humanVerified,
      JSON.stringify({ ...mergeConversationMeta(mergeSkillMeta(null, input.skill), input.conversation), metaSource }),
      rawText.slice(0, 20000), input.note ?? '', now, now,
    );
    // 归属在创建时一次定死：个人发布写账号 id，后台/通用令牌写固定哨兵。
    // 绝不留空，否则启动时的老数据回填会按 author 重新判定，给冒名留下口子。
    db.prepare('UPDATE assets SET owner_id = ? WHERE id = ?').run(input.ownerId || UNBOUND_OWNER, id);
  }

  const asset = toAsset(db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any);
  reindex(asset);
  return { asset, created, aiError };
}

/** 把资产当前状态存为一条历史版本（覆盖/回滚前调用） */
export function insertVersion(row: any, createdBy: string, note?: string) {
  db.prepare(
    `INSERT INTO asset_versions (id, asset_id, version, file_path, external_url, file_size, note, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    crypto.randomUUID().slice(0, 12),
    row.id,
    row.version,
    row.file_path,
    row.external_url,
    row.file_size ?? 0,
    note ?? row.change_note ?? '',
    createdBy,
    new Date().toISOString(),
  );
}

export async function unlinkQuiet(p: string) {
  try {
    await fs.unlink(p);
  } catch {
    /* 文件已不存在时忽略 */
  }
}
