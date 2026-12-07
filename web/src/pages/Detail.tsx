import { useEffect, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import {
  api, clearAssetCaches, fmtDate, PasswordRequiredError,
  type Asset, type Meta, type Conversation, type PasswordGateInfo,
} from '../api';
import { withShare, shareUrl, copyText } from '../share';
import { LabelBadges } from '../components/AssetCard';
import EmbedPreview from '../components/EmbedPreview';
import SkillPanel from '../components/SkillPanel';
import ConversationView from '../components/ConversationView';
import PasswordGate from '../components/PasswordGate';

/** 结构由服务端校验过；这里只做防御性兜底，脏数据也不至于让详情页白屏 */
function readConversation(metadata: unknown): Conversation | null {
  const raw = (metadata as Record<string, unknown> | undefined)?.conversation;
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Conversation;
  if (!c.headline || !Array.isArray(c.sparks?.nodes) || !Array.isArray(c.outcome?.conclusions)) return null;
  return {
    schema: 1,
    headline: c.headline,
    meta: c.meta ?? { author: '', date: '', model: '', domain: '', turns: 0 },
    why: c.why ?? { background: '', question: '', initialAssumption: '' },
    sparks: {
      nodes: c.sparks.nodes,
      disagreements: c.sparks.disagreements ?? [],
      overturned: c.sparks.overturned ?? [],
      insights: c.sparks.insights ?? [],
      iterations: c.sparks.iterations ?? [],
    },
    outcome: {
      strategy: c.outcome.strategy ?? '',
      conclusions: c.outcome.conclusions,
      decisions: c.outcome.decisions ?? [],
      openQuestions: c.outcome.openQuestions ?? [],
    },
    takeaways: c.takeaways ?? { quotes: [], frameworks: [], prompts: [] },
    excerpts: c.excerpts ?? [],
  };
}

export default function Detail({ meta }: { meta: Meta }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [asset, setAsset] = useState<Asset | null>(null);
  const [err, setErr] = useState('');
  const [copied, setCopied] = useState(false);
  const [favBusy, setFavBusy] = useState(false);
  const [delBusy, setDelBusy] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [hideBusy, setHideBusy] = useState(false);
  const [notice, setNotice] = useState('');
  /** 服务端判定需要密码时的锁定态；gate 只含标题等最小信息，不含正文 */
  const [locked, setLocked] = useState<PasswordGateInfo | null>(null);
  /** 管理员重置密码后一次性展示的新密码 */
  const [issuedPassword, setIssuedPassword] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  // 左侧信息栏是否展开；记住偏好，切换成果时保持一致
  const [sideOpen, setSideOpen] = useState(() => {
    try {
      return window.localStorage.getItem('hub:detailSideOpen') !== '0';
    } catch {
      return true;
    }
  });

  const toggleSide = () => {
    setSideOpen((v) => {
      const next = !v;
      try {
        window.localStorage.setItem('hub:detailSideOpen', next ? '1' : '0');
      } catch {
        /* 隐私模式等场景下忽略持久化失败 */
      }
      return next;
    });
  };

  /** 加载成功或解锁成功后走同一条路径：写回成果、解除锁定、记一次浏览 */
  const applyAsset = (a: Asset) => {
    setAsset(a);
    setLocked(null);
    setErr('');
    // 记一次浏览，并把服务端返回的最新计数就地写回，不用整页重拉
    api.view(a.id).then((r) => {
      if (!r) return;
      setAsset((prev) =>
        prev && prev.id === a.id
          ? { ...prev, view_count: r.view_count, today_views: r.today_views, recent_views: r.recent_views }
          : prev,
      );
    });
  };

  useEffect(() => {
    if (!id) return;
    setLocked(null);
    setIssuedPassword('');
    api
      .asset(id)
      .then(applyAsset)
      .catch((e: Error) => {
        if (e instanceof PasswordRequiredError) {
          setLocked(e.gate ?? { id, title: '', type: '', author: '', passwordAt: null });
          return;
        }
        setErr(e.message);
      });
  }, [id]);

  if (locked && id) {
    return (
      <PasswordGate
        assetId={id}
        gate={locked}
        onUnlocked={applyAsset}
        onBack={() => navigate(withShare('/'))}
      />
    );
  }
  if (err) return <div className="empty"><h3>加载失败</h3><p>{err}</p><Link to={withShare('/')}>返回</Link></div>;
  if (!asset) return <div className="empty"><p>加载中…</p></div>;

  const def = meta.renderers.find((r) => r.type === asset.type);
  const url = asset.preview_url ?? '';
  // 站内 /raw 直链也带上分享码，避免「新窗口打开」时因会话未建立被网关拦下；
  // 外部链接是绝对地址，不能拼分享码。
  const previewUrl = url.startsWith('/') ? withShare(url) : url;
  const isExternal = asset.source_kind === 'url';
  const isSkill = asset.type === 'skill';
  const isChat = asset.type === 'chat';
  const conversation = isChat ? readConversation(asset.metadata) : null;
  // 外链经 /go/:id 中转：服务端先记一次浏览再 302 到原地址，没登录的人也能统计到；
  // 站内成果的 /raw 直链由服务端在顶层页面请求时直接计数，两者都不依赖前端 JS。
  const openUrl = isExternal ? withShare(`/go/${asset.id}`) : previewUrl;
  // Skill 不可内嵌预览，顶部按钮改成「查看来源」；下载与安装指令都在主区
  const skillRepo = (() => {
    const s = (asset.metadata as Record<string, unknown> | undefined)?.skill as
      | { repoUrl?: string }
      | undefined;
    return s?.repoUrl || (isExternal ? String(asset.preview_url ?? '') : '');
  })();

  /** 软删除：只让归属账号/管理员操作，二次确认后清缓存并返回首页 */
  const doDelete = async () => {
    if (delBusy) return;
    if (!confirm(`删除「${asset.title}」？\n\n前台将不再显示；成果内容、历史版本与记录仍保留在后台，管理员可随时恢复。`)) return;
    setDelBusy(true);
    try {
      await api.deleteMine(asset.id);
      clearAssetCaches();
      navigate(withShare('/'));
    } catch (e: any) {
      setNotice(`删除失败：${e?.message ?? e}`);
    } finally {
      setDelBusy(false);
    }
  };

  /** 管理员在详情页也能直接取消隐藏，不必回后台表格 */
  const doUnhide = async () => {
    if (hideBusy) return;
    setHideBusy(true);
    try {
      const r = await api.setHidden(asset.id, false);
      setAsset(r.asset);
      clearAssetCaches();
      setNotice('已取消隐藏，前台重新可见。');
    } catch (e: any) {
      setNotice(`取消隐藏失败：${e?.message ?? e}`);
    } finally {
      setHideBusy(false);
    }
  };

  /** 管理员生成 / 重置访问密码；旧密码与所有已解锁浏览器立即失效 */
  const doPassword = async (action: 'regenerate' | 'clear') => {
    if (pwBusy) return;
    const on = !!asset.password_protected;
    const tip = action === 'clear'
      ? `取消「${asset.title}」的访问密码？\n取消后任何人都能直接打开内容、下载与新窗口直链。`
      : on
        ? `重新生成「${asset.title}」的访问密码？\n旧密码和已经在同事浏览器里解锁的状态会立即失效，需要把新密码重新发出去。`
        : `为「${asset.title}」设置访问密码？\n发布后详情页、新窗口直链与下载都会要求输入密码。`;
    if (!confirm(tip)) return;
    setPwBusy(true);
    try {
      const r = await api.setOwnAssetPassword(asset.id, action);
      setAsset(r.asset);
      setIssuedPassword(r.accessPassword ?? '');
      clearAssetCaches();
      setNotice(action === 'clear' ? '已取消访问密码。' : '访问密码已生成，请立即复制保存。');
    } catch (e: any) {
      setNotice(`密码操作失败：${e?.message ?? e}`);
    } finally {
      setPwBusy(false);
    }
  };

  /** 管理员在详情页也能一键恢复，不必回后台表格 */
  const doRestore = async () => {
    if (restoreBusy) return;
    setRestoreBusy(true);
    try {
      const r = await api.restore(asset.id);
      setAsset(r.asset);
      clearAssetCaches();
      setNotice('已恢复，前台重新可见。');
    } catch (e: any) {
      setNotice(`恢复失败：${e?.message ?? e}`);
    } finally {
      setRestoreBusy(false);
    }
  };

  return (
    <div className="detail">
      {asset.deleted_at && (
        <div className="banner danger">
          该成果已被 <b>{asset.deleted_by || '未知用户'}</b> 于 {fmtDate(asset.deleted_at)} 删除，前台不可见；内容与记录仍完整保留。
          {meta.auth.isAdmin && (
            <button className="ghost-btn" style={{ marginLeft: 10 }} disabled={restoreBusy} onClick={doRestore}>
              恢复
            </button>
          )}
        </div>
      )}
      {/* hidden 是数据库里的 0/1 数字，必须先转布尔：否则 0 会被 React 当成文本渲染到页面顶部 */}
      {!!asset.hidden && (
        <div className="banner hidden-banner">
          该成果已被管理员隐藏（{asset.hidden_by || '管理员'}{asset.hidden_at ? ` · ${fmtDate(asset.hidden_at)}` : ''}），
          <b>前台不显示</b>；内容、文件、版本与浏览收藏记录完整保留。
          {meta.auth.isAdmin && (
            <button className="ghost-btn" style={{ marginLeft: 10 }} disabled={hideBusy} onClick={doUnhide}>
              取消隐藏
            </button>
          )}
        </div>
      )}
      {notice && <div className="banner info">{notice}</div>}
      {issuedPassword && (
        <div className="banner info pw-issued-banner">
          新访问密码：<code className="pw-inline-code">{issuedPassword}</code>
          <button
            className="ghost-btn"
            onClick={async () => {
              const ok = await copyText(issuedPassword);
              if (!ok) window.prompt('自动复制失败，请手动复制：', issuedPassword);
            }}
          >
            复制
          </button>
          <span>仅本次显示；旧密码与已解锁的浏览器立即失效，请把新密码发给需要访问的同事。</span>
        </div>
      )}
      <div className="detail-bar">
        <button className="ghost-btn" onClick={() => navigate(withShare('/'))}>← 返回</button>
        <button
          className="ghost-btn side-toggle"
          onClick={toggleSide}
          title={sideOpen ? '收起左侧信息栏，给预览让出宽度' : '展开左侧信息栏'}
          aria-expanded={sideOpen}
        >
          <SidebarIcon collapsed={!sideOpen} />
          {sideOpen ? '收起信息栏' : '展开信息栏'}
        </button>
        <span className="detail-title">{asset.title}</span>
        <LabelBadges labels={asset.labels} pinned={asset.pinned} />
        <span
          className="view-pill"
          title={`今日 ${asset.today_views ?? 0} 次 · 近 ${meta.rules?.hotDays ?? 7} 天 ${asset.recent_views ?? 0} 人看过（含未登录访问）`}
        >
          👁 {asset.view_count} 次浏览
        </span>
        <span className="type-badge" style={{ background: def?.color ?? '#64748b' }}>{def?.label ?? asset.type}</span>
        {!!asset.password_protected && (
          <span className="lock-badge" title="详情页、新窗口直链与下载都需要输入访问密码">🔒 密码访问</span>
        )}
        <div className="spacer" />
        <button
          className={`ghost-btn fav-detail-btn${asset.favorited ? ' on' : ''}`}
          disabled={favBusy}
          title={`${asset.favorite_count ?? 0} 人收藏`}
          onClick={async () => {
            if (favBusy) return;
            setFavBusy(true);
            try {
              const r = await api.toggleFavorite(asset.id);
              setAsset(r.asset);
            } catch {
              console.warn('收藏失败，请确认登录状态');
            } finally {
              setFavBusy(false);
            }
          }}
        >
          {asset.favorited ? '★ 已收藏' : '☆ 收藏'}
        </button>
        {isSkill ? (
          skillRepo && (
            <a className="ghost-btn" href={skillRepo} target="_blank" rel="noreferrer">查看来源 ↗</a>
          )
        ) : isChat ? null : (
          // 精选对话的完整内容就在本页，没有外部原件，不提供「新窗口打开」以免跳去看原始 JSON
          <a className="ghost-btn" href={openUrl} target="_blank" rel="noreferrer">新窗口打开</a>
        )}
        <button
          className="ghost-btn"
          title="复制带分享码的完整链接，可直接发给同事"
          onClick={async () => {
            // 只复制成果台详情页地址，绝不复制 iframe 的 /raw 直链：
            // raw 地址不带分享码，同事首次打开会看到网关的「链接不完整」403 页。
            const link = shareUrl(`/a/${asset.id}`);
            const ok = await copyText(link);
            if (!ok) {
              window.prompt('自动复制失败，请手动复制下面的完整链接：', link);
              return;
            }
            setCopied(true);
            window.setTimeout(() => setCopied(false), 2000);
          }}
        >
          {copied ? '✓ 已复制' : '复制分享链接'}
        </button>
        {meta.auth.isAdmin && <button className="ghost-btn" onClick={() => navigate(withShare('/admin'))}>编辑</button>}
        {(meta.auth.isAdmin || asset.can_delete) && (
          <>
            <button className="ghost-btn" disabled={pwBusy} onClick={() => void doPassword('regenerate')}>
              {asset.password_protected ? '重置密码' : '设置密码'}
            </button>
            {!!asset.password_protected && (
              <button className="ghost-btn" disabled={pwBusy} onClick={() => void doPassword('clear')}>取消密码</button>
            )}
          </>
        )}
        {asset.can_delete && !asset.deleted_at && (
          <button
            className="ghost-btn danger-btn"
            disabled={delBusy}
            title="删除自己发布的成果；后台仍保留内容与记录，管理员可恢复"
            onClick={doDelete}
          >
            删除成果
          </button>
        )}
      </div>

      <div className={`detail-body${sideOpen ? '' : ' side-collapsed'}`}>
        <aside className="detail-side" aria-hidden={!sideOpen}>
          {!isChat && asset.summary && (
            <div className="meta-row">
              <div className="meta-label">一句话价值</div>
              <div className="meta-value" style={{ fontWeight: 600 }}>{asset.summary}</div>
            </div>
          )}
          {asset.description && (
            <div className="meta-row">
              <div className="meta-label">作用与价值</div>
              <div className="meta-value">{asset.description}</div>
            </div>
          )}
          {asset.use_cases.length > 0 && (
            <div className="meta-row">
              <div className="meta-label">什么时候该看</div>
              <div className="meta-value">
                {asset.use_cases.map((u) => (
                  <div key={u}>· {u}</div>
                ))}
              </div>
            </div>
          )}
          {asset.audience.length > 0 && (
            <div className="meta-row">
              <div className="meta-label">适合谁</div>
              <div className="meta-value">{asset.audience.join('、')}</div>
            </div>
          )}
          <div className="meta-row">
            <div className="meta-label">主题 / 标签</div>
            <div className="card-tags">
              {[...new Set([...asset.topics, ...asset.tags])].map((t) => (
                <span key={t} className="tag">{t}</span>
              ))}
              {!asset.topics.length && !asset.tags.length && <span className="faint small">未标注</span>}
            </div>
          </div>
          <div className="meta-row">
            <div className="meta-label">版本</div>
            <div className="meta-value">
              v{asset.version ?? 1}
              {asset.change_note ? ` · ${asset.change_note}` : ''}
            </div>
          </div>
          <div className="meta-row">
            <div className="meta-label">作者 / 更新</div>
            <div className="meta-value">{asset.author || '匿名'} · {fmtDate(asset.updated_at)}</div>
          </div>
          <div className="meta-row">
            <div className="meta-label">时效</div>
            <div className="meta-value">
              {asset.freshness || '未标注'}
              {asset.human_verified
                ? asset.verified_at
                  ? ` · 已核对于 ${fmtDate(asset.verified_at)}`
                  : ' · 已核对'
                : ' · 未核对'}
            </div>
          </div>
          <div className="meta-row">
            <div className="meta-label">浏览量</div>
            <div className="meta-value">
              <div>累计 <b>{asset.view_count}</b> 次 · 今日 <b>{asset.today_views ?? 0}</b> 次</div>
              <div>
                近 {meta.rules?.hotDays ?? 7} 天 <b>{asset.recent_views ?? 0}</b> 人看过
                {asset.last_view_at ? ` · 最近 ${fmtDate(asset.last_view_at)}` : ''}
              </div>
              <div className="faint small" style={{ marginTop: 5, lineHeight: 1.6 }}>
                含未登录访问；详情页、新窗口打开、外链跳转都会计数，iframe 预加载不重复计。
              </div>
            </div>
          </div>
          <div className="meta-row">
            <div className="meta-label">收藏 / 标志</div>
            <div className="meta-value">
              <div>{asset.favorite_count ?? 0} 人收藏</div>
              <div style={{ marginTop: 6 }}><LabelBadges labels={asset.labels} /></div>
              {!asset.labels?.length && <span className="faint small">暂无系统标签</span>}
            </div>
          </div>
          {meta.auth.isAdmin && asset.search_terms.length > 0 && (
            <div className="meta-row">
              <div className="meta-label">AI 检索词（仅管理员可见）</div>
              <div className="meta-value faint small">{asset.search_terms.join('、')}</div>
            </div>
          )}
          {meta.auth.isAdmin && <VersionPanel assetId={asset.id} onRolledBack={() => api.asset(asset.id).then(setAsset)} />}
        </aside>
        {!sideOpen && (
          <button className="side-handle" onClick={toggleSide} title="展开信息栏" aria-label="展开信息栏">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d="M6 3l5 5-5 5" />
            </svg>
          </button>
        )}

        <main className="detail-main">
          {isChat && (
            <ConversationView
              data={conversation}
              title={asset.title}
              author={asset.author}
              updatedAt={fmtDate(asset.updated_at)}
            />
          )}
          {isSkill && <SkillPanel asset={asset} />}
          {asset.type === 'html' && url && (
            <iframe src={previewUrl} title={asset.title} sandbox="allow-scripts allow-popups allow-modals allow-forms" />
          )}
          {asset.type === 'pdf' && url && <embed src={previewUrl} type="application/pdf" />}
          {asset.type === 'image' && url && (
            <div style={{ padding: 24, overflow: 'auto', height: '100%' }}>
              <img src={previewUrl} alt={asset.title} style={{ maxWidth: '100%' }} />
            </div>
          )}
          {asset.type === 'md' && url && <iframe src={previewUrl} title={asset.title} sandbox="allow-scripts" />}
          {(asset.type === 'link' || asset.type === 'tip') && (
            <EmbedPreview asset={asset} isAdmin={meta.auth.isAdmin} />
          )}
          {isExternal && asset.type !== 'link' && asset.type !== 'tip' && !isSkill && (
            <div className="preview-note"><p className="muted">该成果托管在外部地址，请点击右上角「新窗口打开」。</p></div>
          )}
        </main>
      </div>
    </div>
  );
}

function SidebarIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg
      width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.3" aria-hidden="true"
      style={{ verticalAlign: '-2px', marginRight: 6 }}
    >
      <rect x="1.75" y="2.25" width="12.5" height="11.5" rx="2" />
      <path d="M6.25 2.5v11" />
      {collapsed && <path d="M9 8h3.25M10.75 6.25 12.5 8l-1.75 1.75" />}
    </svg>
  );
}

function VersionPanel({ assetId, onRolledBack }: { assetId: string; onRolledBack: () => void }) {
  const [items, setItems] = useState<Array<{ id: string; version: number; note: string; created_at: string }>>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    api.versions(assetId).then((r) => setItems(r.items)).catch(() => null);
  }, [open, assetId]);

  return (
    <div className="meta-row">
      <div className="meta-label">版本历史</div>
      <button className="ghost-btn" style={{ width: '100%' }} onClick={() => setOpen(!open)}>
        {open ? '收起' : `查看历史（${items.length}）`}
      </button>
      {open && (
        <div style={{ marginTop: 8 }}>
          {!items.length && <div className="faint small">还没有历史版本。替换一次内容后，旧版本会自动存到这里。</div>}
          {items.map((v) => (
            <div key={v.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
              <span className="small">v{v.version}</span>
              <span className="small faint" style={{ flex: 1 }}>
                {fmtDate(v.created_at)}
                {v.note ? ` · ${v.note}` : ''}
              </span>
              <button
                className="ghost-btn"
                disabled={busy}
                onClick={async () => {
                  if (!confirm(`回滚到 v${v.version}？当前状态会先存为新版本，可再滚回来。`)) return;
                  setBusy(true);
                  try {
                    await api.rollback(assetId, v.version);
                    onRolledBack();
                    setOpen(false);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                回滚
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
