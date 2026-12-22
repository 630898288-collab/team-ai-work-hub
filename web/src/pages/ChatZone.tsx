import { useEffect, useMemo, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { api, fmtDate, type Asset, type Conversation } from '../api';
import { withShare } from '../share';
import { useT } from '../i18n';

/** 卡片只需要 headline 和脉络节点；结构由服务端校验过，这里做最小防御 */
function convOf(a: Asset): Conversation | null {
  const c = (a.metadata as Record<string, unknown> | undefined)?.conversation as Conversation | undefined;
  return c && Array.isArray(c.sparks?.nodes) ? c : null;
}

/**
 * 「精选对话」独立分区：只收 type='chat' 的成果。
 * 与首页瀑布流分开，是为了让这类内容有明确的入口，而不是混在文档/链接里被刷掉。
 */
export default function ChatZone() {
  const T = useT();
  const navigate = useNavigate();
  const [items, setItems] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');

  useEffect(() => {
    api.assets({ type: 'chat', sort: 'recent', limit: '60' })
      .then((r) => setItems(r.items))
      .catch((e: Error) => setErr(e.message))
      .finally(() => setLoading(false));
  }, []);

  const filtered = useMemo(() => {
    const k = q.trim().toLowerCase();
    if (!k) return items;
    return items.filter((a) => {
      const c = convOf(a);
      return [a.title, a.summary, a.author, c?.headline ?? '', c?.meta?.domain ?? '']
        .join(' ')
        .toLowerCase()
        .includes(k);
    });
  }, [items, q]);

  return (
    <>
      <div className="zone-hero">
        <div className="zone-hero-inner">
          <h1>{T('精选对话')}</h1>
          <p>
            {T('人和 AI 聊出高质量结论的过程，比结论本身更值得留下来。这里只收按统一模板整理过的对话记录：背景与目的、过程中的分歧与推翻、最终策略与决策，以及一张能看清思考路径的脉络导图。')}
          </p>
          <div className="zone-count">
            {loading ? T('加载中…') : T('共 {n} 篇精选对话', { n: items.length })}
            {' · '}{T('由发布 Skill 一键总结当前对话后上传，结构固定')}
          </div>
          <div className="searchbar" style={{ marginTop: 18, maxWidth: 520 }}>
            <span className="search-icon">⌕</span>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={T('在这批对话里找主题、结论、领域')} />
          </div>
        </div>
      </div>

      <div className="content">
        <div className="section-head">
          <h2>{q ? T('搜索结果') : T('全部精选对话')}</h2>
          <span className="hint">{T('{n} 篇', { n: filtered.length })}</span>
          <div className="spacer" />
          <Link className="ghost-btn" to={withShare('/')}>{T('返回首页')}</Link>
        </div>

        {err && <div className="empty"><h3>{T('加载失败')}</h3><p>{err}</p></div>}
        {!loading && !err && filtered.length === 0 && (
          <div className="empty">
            <h3>{q ? T('没找到') : T('还没有精选对话')}</h3>
            <p>
              {q
                ? T('换个关键词，或清空搜索看全部。')
                : T('在装有「成果发布 Skill」的 Agent 里说一句「把这次对话总结后发到成果台」，就会按标准模板出现在这里。')}
            </p>
          </div>
        )}

        {filtered.map((a) => {
          const c = convOf(a);
          const nodes = c?.sparks?.nodes ?? [];
          return (
            <div key={a.id} className="zone-card" onClick={() => navigate(withShare(`/a/${a.id}`))} role="link" tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter') navigate(withShare(`/a/${a.id}`)); }}>
              <div className="zone-card-head">
                <h3>{a.title}</h3>
                {!!a.password_protected && (
                  <span className="lock-badge" title={T('打开这篇精选对话需要输入访问密码')}>🔒 {T('需密码')}</span>
                )}
                <span className="zone-card-meta">{a.author || T('匿名')} · {fmtDate(a.updated_at)}</span>
              </div>
              <div className="zone-card-headline">{c?.headline || a.summary}</div>
              {nodes.length > 0 && (
                <div className="zone-flow">
                  {nodes.slice(0, 5).map((n, i) => (
                    <span key={i} style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      {i > 0 && <span className="zone-flow-arrow">→</span>}
                      <span className="zone-flow-step">{n.stage}</span>
                    </span>
                  ))}
                  {nodes.length > 5 && <span className="zone-card-meta">{T('…共 {n} 个节点', { n: nodes.length })}</span>}
                </div>
              )}
              <div className="zone-card-foot" style={{ marginTop: 12 }}>
                {c?.meta?.domain && <span>{T('领域：')}{c.meta.domain}</span>}
                {c?.meta?.model && <span>{T('模型：')}{c.meta.model}</span>}
                {c?.meta?.turns ? <span>{T('{n} 轮对话', { n: c.meta.turns })}</span> : null}
                <span>{T('{n} 次浏览', { n: a.view_count })}</span>
                <span>{T('{n} 人收藏', { n: a.favorite_count ?? 0 })}</span>
                {a.labels?.includes('featured') && <span>{T('精华')}</span>}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
