import { config, llmEnabled, llmEndpoint } from '../config.js';

export type GeneratedMeta = {
  title: string;
  one_liner: string;
  description: string;
  use_cases: string[];
  audience: string[];
  tags: string[];
  topics: string[];
  search_terms: string[];
  freshness: string;
};

const SYSTEM = `你是企业内部知识资产的分类员。你会拿到一份工作成果（网页/报告）的文本内容，需要产出标准化的元信息，供同事在内部导航站里搜索和浏览。

要求：
1. 只描述"这是什么、解决什么问题、对谁有用、什么时候该看"，不要复述正文细节。
2. one_liner 控制在 20 字以内，是卡片上最显眼的一句话，要能让人一眼判断跟自己有没有关。
3. search_terms 是重点：列出同事"可能怎么搜"的说法——口语、简称、同义词、英文缩写、相关业务词、可能的错别字。6-12 个。
4. topics 用 1-3 个业务主题/大类，粒度要粗（例如"竞品分析""电商内容""AI 工作流"），不要过细。
5. tags 3-6 个细粒度关键词。
6. freshness 判断这份成果的有效期：evergreen / 6个月 / 一次性 / 需定期更新。
7. 只输出 JSON，不要任何解释、不要 markdown 代码块标记。`;

function buildUser(input: { fileName: string; assetType: string; rawText: string }) {
  return `文件名：${input.fileName}
类型：${input.assetType}
正文摘要（可能已截断）：
"""
${input.rawText.slice(0, 12000) || '（无正文，仅凭文件名判断）'}
"""

输出 JSON，字段：title, one_liner, description, use_cases[], audience[], tags[], topics[], search_terms[], freshness`;
}

export async function generateMetadata(input: {
  fileName: string;
  assetType: string;
  rawText: string;
}): Promise<{ meta: GeneratedMeta; model: string } | null> {
  if (!llmEnabled()) return null;
  const { baseUrl, model, apiKey } = llmEndpoint();
  const url = `${baseUrl.replace(/\/$/, '')}/chat/completions`;

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: [
        { role: 'system', content: SYSTEM },
        { role: 'user', content: buildUser(input) },
      ],
    }),
  });
  if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = (await res.json()) as any;
  const content: string = data?.choices?.[0]?.message?.content ?? '';
  const meta = parseJson(content);
  if (!meta) throw new Error('LLM 返回无法解析为 JSON');
  return { meta: normalize(meta, input.fileName), model };
}

function parseJson(text: string): any | null {
  const cleaned = text
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try {
      return JSON.parse(m[0]);
    } catch {
      return null;
    }
  }
}

function arr(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean).slice(0, 12);
  if (typeof v === 'string') return v.split(/[,，、;；]/).map((s) => s.trim()).filter(Boolean).slice(0, 12);
  return [];
}

function normalize(raw: any, fileName: string): GeneratedMeta {
  return {
    title: String(raw.title ?? fileName).slice(0, 80),
    one_liner: String(raw.one_liner ?? '').slice(0, 60),
    description: String(raw.description ?? '').slice(0, 800),
    use_cases: arr(raw.use_cases),
    audience: arr(raw.audience),
    tags: arr(raw.tags),
    topics: arr(raw.topics),
    search_terms: arr(raw.search_terms),
    freshness: String(raw.freshness ?? ''),
  };
}

export function llmStatus() {
  return { enabled: llmEnabled(), provider: config.llm.provider, model: llmEndpoint().model };
}
