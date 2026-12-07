import { tokenize } from '../lib/tokenize.js';
import type { GeneratedMeta } from './llm.js';

const ENTITIES: Record<string, string> = {
  '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'",
  '&hellip;': '…', '&mdash;': '—', '&ldquo;': '“', '&rdquo;': '”', '&middot;': '·',
};

function decode(s: string) {
  return s.replace(/&[a-z#0-9]+;/gi, (m) => ENTITIES[m.toLowerCase()] ?? m).replace(/\s+/g, ' ').trim();
}

function stripTags(s: string) {
  return s.replace(/<[^>]+>/g, ' ');
}

/** 从 HTML 源码头部取 <title>，退而取第一个 <h1>。不解析整篇，够用且便宜。 */
export function pickHtmlTitle(buffer: Buffer): string {
  if (!buffer?.length) return '';
  const head = buffer.subarray(0, 200_000).toString('utf8');
  const t = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (t) return decode(stripTags(t[1])).slice(0, 80);
  const h1 = head.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) return decode(stripTags(h1[1])).slice(0, 80);
  return '';
}

/**
 * 从正文里挑几句像"人话"的句子，作为 description 的兜底。
 * HTML 前几行常是导航/标题重复，用"中文字符够多"过滤掉。
 */
function pickSentences(rawText: string, n: number): string {
  if (!rawText) return '';
  const parts = rawText
    .split(/(?<=[。！？；\n])|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 14 && s.length <= 120)
    .filter((s) => (s.match(/[\u4e00-\u9fa5]/g)?.length ?? 0) >= 8);
  return parts.slice(0, n).join('').slice(0, 500);
}

function cut(s: string, n: number) {
  return s.length <= n ? s : `${s.slice(0, n - 1)}…`;
}

/**
 * 没有 LLM 时的规则兜底。目标不是"生成好描述"，而是保证卡片不会只剩一个链接：
 * 至少要有标题、一句能看懂的话、以及能被搜到的检索词。
 * 检索词来自标题+文件名+正文高频词，配合 bigram 索引，中文两字词也能命中。
 */
export function buildFallbackMeta(input: {
  fileName: string;
  rawText: string;
  htmlTitle?: string;
  slug?: string;
  assetType?: string;
}): GeneratedMeta {
  const base = input.fileName.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
  const title = (input.htmlTitle || base || input.slug || '未命名成果').slice(0, 80);

  const sentence = pickSentences(input.rawText, 1);
  const description = pickSentences(input.rawText, 3);
  const oneLiner = cut(sentence || `关于「${title}」的一份${typeLabel(input.assetType)}`, 30);

  // 检索词：标题/文件名/首句里的词 + slug 分词，去重后取前 12 个
  const source = `${title} ${base} ${input.slug ?? ''} ${sentence}`;
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const raw of source.split(/[\s,，、;；|/·\-_()（）【】]+/)) {
    const w = raw.trim();
    if (w.length < 2 || w.length > 12) continue;
    if (seen.has(w)) continue;
    seen.add(w);
    terms.push(w);
  }
  // 正文高频词补 4 个，避免只靠标题导致长尾搜不到
  const freq = new Map<string, number>();
  for (const tk of tokenize(input.rawText.slice(0, 6000))) {
    if (tk.length < 2) continue;
    freq.set(tk, (freq.get(tk) ?? 0) + 1);
  }
  const top = [...freq.entries()]
    .filter(([k]) => !seen.has(k))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([k]) => k);
  terms.push(...top);

  return {
    title,
    one_liner: oneLiner,
    description,
    use_cases: [],
    audience: [],
    tags: terms.slice(0, 6),
    topics: [],
    search_terms: [...terms, ...top].slice(0, 12),
    freshness: '',
  };
}

function typeLabel(t?: string) {
  if (t === 'pdf') return '报告';
  if (t === 'link') return '在线页面';
  if (t === 'md' || t === 'txt') return '文档';
  return '页面';
}
