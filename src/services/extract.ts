import fs from 'node:fs/promises';
import path from 'node:path';

/** 从 HTML 抽取可读正文，供 LLM 生成元数据用。只抽取，不做结构化。 */
export async function extractFromHtmlFile(filePath: string): Promise<string> {
  const raw = await fs.readFile(filePath, 'utf8');
  let text = raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  text = text.replace(/\s+/g, ' ').trim();
  return text.slice(0, 15000);
}

export async function extractText(assetType: string, filePath: string | null): Promise<string> {
  if (!filePath) return '';
  try {
    if (assetType === 'html') return await extractFromHtmlFile(filePath);
    if (assetType === 'md' || assetType === 'txt') {
      const raw = await fs.readFile(filePath, 'utf8');
      return raw.replace(/\s+/g, ' ').trim().slice(0, 15000);
    }
    // pdf 正文抽取需要额外依赖，先留空：元数据靠人工或 LLM 读取文件名/描述补全
    return '';
  } catch {
    return '';
  }
}

export function guessType(fileName: string): string {
  if (fileName.toLowerCase().endsWith('.chat.json')) return 'chat';
  const ext = path.extname(fileName).toLowerCase();
  if (['.html', '.htm'].includes(ext)) return 'html';
  if (ext === '.pdf') return 'pdf';
  if (['.md', '.markdown'].includes(ext)) return 'md';
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'].includes(ext)) return 'image';
  if (ext === '.zip') return 'skill';
  return 'html';
}
