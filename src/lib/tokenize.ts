const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff]+/g;
const ASCII_RE = /[a-z0-9][a-z0-9+#._-]*/g;

/**
 * 中文按 bigram（二字组）切分，英文/数字按整词切分。
 * 不用 SQLite FTS5 的 unicode61（中文不分词）也不用 trigram（要求 ≥3 字符，中文两字词会漏）。
 */
export function tokenize(text: string): string[] {
  if (!text) return [];
  const lower = text.toLowerCase();
  const out = new Set<string>();

  for (const m of lower.matchAll(CJK_RE)) {
    const seg = m[0];
    if (seg.length === 1) {
      out.add(seg);
      continue;
    }
    for (let i = 0; i < seg.length - 1; i++) out.add(seg.slice(i, i + 2));
    if (seg.length === 2) out.add(seg[0]);
  }

  for (const m of lower.matchAll(ASCII_RE)) {
    const w = m[0];
    if (w.length >= 2) out.add(w);
    else if (/[0-9]/.test(w)) out.add(w);
  }

  return [...out];
}
