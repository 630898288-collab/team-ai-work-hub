import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, fmtDate, type Asset, type Meta, type PublishToken, type ViewsSummary } from '../api';
import { withShare, shareUrl, copyText, buildShareText } from '../share';
import Settings from './admin/Settings';
import Users from './admin/Users';
import PasswordActionDialog, {
  type PasswordAction, type PasswordActionResult, type PasswordActionTarget,
} from '../components/PasswordActionDialog';

/** 后台浏览量统计：累计 / 今日 / 近 N 天访客（含匿名）/ 今日最热成果 */
function ViewsPanel() {
  const [data, setData] = useState<ViewsSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const load = () => {
    setLoading(true);
    api.viewsSummary().then(setData).catch(() => null).finally(() => setLoading(false));
  };
  useEffect(load, []);

  return (
    <div className="panel">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0 }}>浏览量统计</h3>
        <div className="spacer" />
        <button className="ghost-btn" disabled={loading} onClick={load}>{loading ? '刷新中…' : '刷新'}</button>
      </div>
      <div className="sub">
        登录与未登录访问都计入；详情页、新窗口打开、外链跳转各算一次，详情页里的 iframe 预加载不重复计。
        同一访客 2 秒内同来源的重复请求会被合并。
      </div>
      <div className="view-stats">
        <div className="view-stat"><b>{data?.totalViews ?? '—'}</b><span>累计浏览</span></div>
        <div className="view-stat"><b>{data?.todayViews ?? '—'}</b><span>今日浏览</span></div>
        <div className="view-stat"><b>{data?.recentVisitors ?? '—'}</b><span>近 {data?.recentDays ?? 7} 天访客</span></div>
        <div className="view-stat"><b>{data?.anonymousVisitors ?? '—'}</b><span>其中未登录访客</span></div>
      </div>
      {!!data?.top.length && (
        <div className="view-top">
          <div className="small faint" style={{ marginBottom: 6 }}>今日最热成果（{data.assetCount} 条在架）</div>
          {data.top.map((t) => (
            <div className="view-top-row" key={t.id}>
              <span className="view-top-title">{t.title}</span>
              <span className="small faint">今日 {t.today_views} 次</span>
              <span className="small faint">近 {data.recentDays} 天 {t.recent_visitors} 人</span>
              <span className="small faint">累计 {t.view_count}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function Admin({ meta }: { meta: Meta }) {
  const [items, setItems] = useState<Asset[]>([]);
  const [author, setAuthor] = useState('');
  const [autoMeta, setAutoMeta] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  /** 密码操作走应用内弹窗，避免原生 confirm 被宿主拦截或顶部提示看不见 */
  const [pwTarget, setPwTarget] = useState<PasswordActionTarget | null>(null);
  const [editing, setEditing] = useState<Asset | null>(null);
  const [over, setOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<string | null>(null);
  const [tokens, setTokens] = useState<PublishToken[]>([]);
  const [tokenName, setTokenName] = useState('');
  /** 只看被前台软删除的成果，便于离职交接时集中核查与恢复 */
  const [onlyDeleted, setOnlyDeleted] = useState(false);
  /** 只看管理员隐藏的成果，便于集中核查与取消隐藏 */
  const [onlyHidden, setOnlyHidden] = useState(false);
  const navigate = useNavigate();

  const reload = () => api.adminAssets().then((r) => setItems(r.items)).catch(() => null);
  const reloadTokens = () => api.tokens().then((r) => setTokens(r.items)).catch(() => null);
  useEffect(() => {
    reload();
    reloadTokens();
  }, []);

  /** 置顶 / 加精 / 恢复后把服务端返回的对象就地写回表格，按钮状态立即变化 */
  const patchItem = (id: string, updated: Asset) =>
    setItems((prev) => prev.map((x) => (x.id === id ? { ...x, ...updated } : x)));

  const deletedCount = items.filter((a) => a.deleted_at).length;
  const hiddenCount = items.filter((a) => a.hidden).length;
  const visibleItems = onlyDeleted
    ? items.filter((a) => a.deleted_at)
    : onlyHidden
      ? items.filter((a) => a.hidden)
      : items;

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setMsg('');
    const errors: string[] = [];
    for (const file of Array.from(files)) {
      const form = new FormData();
      form.append('file', file);
      form.append('author', author || '匿名');
      form.append('autoMeta', autoMeta ? '1' : '0');
      // 后台是批量拖拽上传，没有逐条表单：ZIP 自动按「Skill共享」入库并预填技能目录名
      if (/\.zip$/i.test(file.name)) {
        form.append('type', 'skill');
        form.append('skill_dir', file.name.replace(/\.zip$/i, ''));
      }
      try {
        const r = await api.upload(form);
        if (r.aiError) errors.push(`${file.name}：${r.aiError}`);
      } catch (e: any) {
        errors.push(`${file.name}：${e.message}`);
      }
    }
    setBusy(false);
    setMsg(errors.length ? `部分失败：${errors.join(' | ')}` : '上传完成，AI 已生成卡片信息，可点「编辑」修正。');
    reload();
  }

  return (
    <div className="admin">
      {!meta.llm.enabled && (
        <div className="banner">
          未配置大模型：上传后只会用文件名当标题，描述/标签需手动填。可在下方「系统设置」中填写服务商与 Key，保存后立即生效。
        </div>
      )}
      {msg && <div className="banner info">{msg}</div>}

      <ViewsPanel />

      <div className="panel">
        <h3>上传成果</h3>
        <div className="sub">支持 HTML / PDF / Markdown / 图片 / Skill 安装包 ZIP（ZIP 自动归为「Skill共享」）。上传后自动生成标题、一句话价值、适用场景、标签与检索词。</div>
        <div
          className={`dropzone ${over ? 'over' : ''}`}
          onClick={() => fileRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            upload(e.dataTransfer.files);
          }}
        >
          {busy ? '上传并生成中…' : '点击选择文件，或把文件拖到这里（可多选）'}
        </div>
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            upload(e.target.files);
            e.target.value = '';
          }}
        />
        <div className="row">
          <input className="text-input" placeholder="作者 / 负责人" value={author} onChange={(e) => setAuthor(e.target.value)} />
          <label className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input type="checkbox" checked={autoMeta} onChange={(e) => setAutoMeta(e.target.checked)} style={{ width: 'auto' }} />
            AI 自动生成元信息
          </label>
        </div>
      </div>

      <LinkForm
        busy={busy}
        defaultAuthor={author}
        onDone={(text) => {
          setMsg(text);
          reload();
        }}
      />

      <Settings />
      <Users />

      <div className="panel">
        <h3>发布令牌（给 Agent / Skill 用）</h3>
        <div className="sub">
          两类令牌：前台用户点「安装成果发布 Skill」会<b>自动生成一条绑定其账号的专属令牌</b>（来源：用户自助）；也可以在这里手工建通用令牌。
          令牌等同发布写权限，<b>停用或删除后用它推送的 Agent 会立刻 403</b>；用户被停用后其专属令牌同样失效。相同 slug 会自动升级版本。
        </div>
        <div className="row">
          <input
            className="text-input"
            placeholder="通用令牌名称，例如：周报整理"
            value={tokenName}
            onChange={(e) => setTokenName(e.target.value)}
          />
          <button
            className="primary-btn"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await api.createToken(tokenName || '未命名');
                navigator.clipboard?.writeText(r.token);
                setMsg(`已生成并复制令牌：${r.token}`);
                setTokenName('');
                reloadTokens();
              } catch (e: any) {
                setMsg(`失败：${e.message}`);
              }
              setBusy(false);
            }}
          >
            手工生成并复制
          </button>
        </div>
        <table className="table" style={{ marginTop: 14 }}>
          <thead>
            <tr>
              <th>名称</th>
              <th>绑定账号 / 来源</th>
              <th>令牌</th>
              <th>创建</th>
              <th>最近使用</th>
              <th>状态</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {tokens.map((t) => (
              <tr key={t.token} className={t.enabled ? '' : 'token-row-off'}>
                <td>{t.name}</td>
                <td className="small">
                  {t.source === 'user' ? (
                    <>
                      <b>{t.owner_name || '未知用户'}</b>
                      <div className="faint">前台安装 Skill 自动签发</div>
                    </>
                  ) : (
                    <span className={`token-source ${t.source === 'admin' ? 'admin' : ''}`}>
                      {t.source === 'env' ? '环境变量' : '管理员手工'}
                    </span>
                  )}
                </td>
                <td className="mono small">{t.token.slice(0, 12)}…</td>
                <td className="small">{fmtDate(t.created_at)}</td>
                <td className="small">{t.last_used_at ? fmtDate(t.last_used_at) : '从未使用'}</td>
                <td className="small">
                  {t.enabled ? '启用' : <span className="token-state-off">已停用</span>}
                </td>
                <td>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button className="ghost-btn" onClick={() => navigator.clipboard?.writeText(t.token)}>复制</button>
                    <button
                      className="ghost-btn"
                      onClick={async () => {
                        if (t.enabled && !confirm(`停用「${t.name}」？该令牌下一次发布会立刻被拒绝，之后可再启用。`)) return;
                        await api.setTokenEnabled(t.token, !t.enabled);
                        reloadTokens();
                      }}
                    >
                      {t.enabled ? '停用' : '启用'}
                    </button>
                    <button
                      className="ghost-btn"
                      onClick={async () => {
                        if (!confirm('删除该令牌？不可恢复，用它推送的 Agent 会立刻失去权限；对应用户需重新点「安装成果发布 Skill」领取新令牌。')) return;
                        await api.deleteToken(t.token);
                        reloadTokens();
                      }}
                    >
                      删除
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {!tokens.length && (
              <tr>
                <td colSpan={7} className="faint">还没有令牌</td>
              </tr>
            )}
          </tbody>
        </table>
        <div
          className="mono small"
          style={{ marginTop: 12, background: '#f9fafb', padding: 12, borderRadius: 8, whiteSpace: 'pre-wrap', color: '#475569' }}
        >
{`curl -X POST ${window.location.origin}/api/publish \\
  -H "Authorization: Bearer <令牌>" \\
  -F "file=@成果.html" \\
  -F "slug=my-report" \\
  -F "note=v2 补了价格带"`}
        </div>
      </div>

      <input
        ref={replaceRef}
        type="file"
        hidden
        onChange={async (e) => {
          const id = replaceTarget.current;
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!id || !file) return;
          setBusy(true);
          try {
            const form = new FormData();
            form.append('file', file);
            form.append('note', '手动换新版本');
            await api.replace(id, form);
            setMsg('已发布新版本，旧版本可在详情页一键回滚。');
            reload();
          } catch (err: any) {
            setMsg(`失败：${err.message}`);
          }
          setBusy(false);
        }}
      />

      <div className="panel">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <h3 style={{ margin: 0 }}>全部成果（{items.length}）</h3>
          {deletedCount > 0 && <span className="deleted-count">已删除 {deletedCount} 条</span>}
          {hiddenCount > 0 && <span className="hidden-count">已隐藏 {hiddenCount} 条</span>}
          <div className="spacer" />
          <button
            className={`ghost-btn${onlyDeleted ? ' filter-on' : ''}`}
            onClick={() => { setOnlyDeleted((v) => !v); setOnlyHidden(false); }}
          >
            {onlyDeleted ? '显示全部' : '只看已删除'}
          </button>
          <button
            className={`ghost-btn${onlyHidden ? ' filter-on' : ''}`}
            onClick={() => { setOnlyHidden((v) => !v); setOnlyDeleted(false); }}
          >
            {onlyHidden ? '显示全部' : '只看已隐藏'}
          </button>
        </div>
        <div className="sub">
          点「编辑」修正 AI 生成的信息；修正后会自动标记为已核对。「置顶」让成果在前台列表固定排最前；
          「隐藏」让成果<b>立刻从前台消失</b>，但内容、文件、版本与浏览收藏记录全部保留，随时可「取消隐藏」恢复。
          员工在前台删除的成果也不会真的消失：这里仍可看到内容、删除人和时间，点「恢复」即可重新显示。
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>标题</th>
              <th>类型</th>
              <th>状态</th>
              <th>作者</th>
              <th>浏览</th>
              <th>更新</th>
              <th>版本</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {visibleItems.map((a) => (
              <tr key={a.id} className={a.deleted_at ? 'asset-row-deleted' : a.hidden ? 'asset-row-hidden' : ''}>
                <td>
                  <div style={{ fontWeight: 600 }}>
                    {a.pinned ? <span className="pinned-flag" title="前台置顶中">📌 </span> : null}
                    {a.title}
                  </div>
                  <div className="faint small">{a.summary || '（无描述）'}</div>
                </td>
                <td>{a.type}</td>
                <td>
                  {a.status}
                  {a.human_verified ? ' ✓' : ''}
                  {a.deleted_at && (
                    <div className="deleted-flag">
                      已删除 · {a.deleted_by || '未知用户'} · {fmtDate(a.deleted_at)}
                    </div>
                  )}
                  {!!a.hidden && (
                    <div className="hidden-flag">
                      已隐藏 · {a.hidden_by || '管理员'}{a.hidden_at ? ` · ${fmtDate(a.hidden_at)}` : ''}
                    </div>
                  )}
                  {!!a.password_protected && (
                    <div className="pw-flag">🔒 密码访问{a.password_at ? ` · ${fmtDate(a.password_at)}` : ''}</div>
                  )}
                </td>
                <td>{a.author}</td>
                <td className="small">
                  <div>{a.view_count} 次</div>
                  <div className="faint">今日 {a.today_views ?? 0}</div>
                </td>
                <td className="small">{fmtDate(a.updated_at)}</td>
                <td className="small">v{a.version ?? 1}</td>
                <td>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <button className="ghost-btn" onClick={() => navigate(withShare(`/a/${a.id}`))}>查看</button>
                    <button
                      className="ghost-btn"
                      title={a.password_protected
                        ? '复制含链接与访问密码的完整文案，一次发给同事'
                        : '复制带分享码的完整链接'}
                      onClick={async () => {
                        const link = shareUrl(`/a/${a.id}`);
                        let text = link;
                        let withPw = false;
                        if (a.password_protected) {
                          try {
                            // 服务端按 owner_id/admin 校验；拿不到密码时降级为纯链接
                            const r = await api.getSharePassword(a.id);
                            text = buildShareText(a.title, link, r.password, r.legacy);
                            withPw = true;
                          } catch {
                            /* 降级为纯链接 */
                          }
                        }
                        const ok = await copyText(text);
                        setMsg(ok
                          ? (withPw ? `已复制「${a.title}」含密码的分享文案。` : `已复制「${a.title}」的分享链接。`)
                          : '复制失败，请检查浏览器剪贴板权限。');
                      }}
                    >
                      复制分享链接
                    </button>
                    <button
                      className={`ghost-btn${a.password_protected ? ' pw-on' : ''}`}
                      disabled={busy}
                      title={a.password_protected
                        ? '重新生成密码，旧密码与所有已解锁浏览器立即失效'
                        : '生成随机密码；详情页、新窗口直链与下载都会要求输入'}
                      onClick={() => setPwTarget({
                        id: a.id, title: a.title, action: 'regenerate', passwordProtected: !!a.password_protected,
                      })}
                    >
                      {a.password_protected ? '重置密码' : '设置密码'}
                    </button>
                    {!!a.password_protected && (
                      <button
                        className="ghost-btn"
                        disabled={busy}
                        title="取消后任何人都能直接打开内容与直链"
                        onClick={() => setPwTarget({
                          id: a.id, title: a.title, action: 'clear', passwordProtected: true,
                        })}
                      >
                        取消密码
                      </button>
                    )}
                    {a.deleted_at && (
                      <button
                        className="primary-btn"
                        disabled={busy}
                        title="恢复后前台重新可见，内容与历史版本原样保留"
                        onClick={async () => {
                          setBusy(true);
                          setMsg('');
                          try {
                            const r = await api.restore(a.id);
                            patchItem(a.id, r.asset);
                            setMsg(`已恢复「${a.title}」，前台重新可见。`);
                          } catch (e: any) {
                            setMsg(`恢复失败：${e?.message ?? e}`);
                          }
                          setBusy(false);
                        }}
                      >
                        恢复
                      </button>
                    )}
                    <button
                      className={`ghost-btn${a.hidden ? ' hide-on' : ''}`}
                      disabled={busy}
                      title={a.hidden ? '取消隐藏后前台重新可见' : '隐藏后前台列表、详情、直链与下载都不再显示，后台仍可恢复'}
                      onClick={async () => {
                        const action = a.hidden ? '取消隐藏' : '隐藏';
                        const tip = a.hidden
                          ? '取消后前台立即重新显示。'
                          : '隐藏后前台列表、详情、直链与下载都不再显示；内容、文件、版本与浏览收藏记录全部保留，后台随时可恢复。';
                        if (!confirm(`${action}「${a.title}」？\n${tip}`)) return;
                        setBusy(true);
                        setMsg('');
                        try {
                          const r = await api.setHidden(a.id, !a.hidden);
                          patchItem(a.id, r.asset);
                          setMsg(r.asset.hidden
                            ? `已隐藏「${a.title}」，前台不再显示。`
                            : `已取消隐藏「${a.title}」，前台重新可见。`);
                        } catch (e: any) {
                          setMsg(`隐藏操作失败：${e?.message ?? e}`);
                        }
                        setBusy(false);
                      }}
                    >
                      {a.hidden ? '取消隐藏' : '隐藏'}
                    </button>
                    <button
                      className={`ghost-btn${a.pinned ? ' pin-on' : ''}`}
                      disabled={busy}
                      title={a.pinned ? '取消置顶，恢复按更新时间排序' : '置顶后前台列表固定排在最前'}
                      onClick={async () => {
                        setBusy(true);
                        setMsg('');
                        try {
                          const r = await api.setPinned(a.id, !a.pinned);
                          patchItem(a.id, r.asset);
                          setMsg(r.asset.pinned ? `已将「${a.title}」置顶` : `已取消「${a.title}」的置顶`);
                        } catch (e: any) {
                          setMsg(`置顶失败：${e?.message ?? e}`);
                        }
                        setBusy(false);
                      }}
                    >
                      {a.pinned ? '📌 取消置顶' : '置顶'}
                    </button>
                    <button
                      className={`ghost-btn${a.featured ? ' featured-on' : ''}`}
                      disabled={busy}
                      title={a.featured ? '取消精华标志' : '加精后前台显示精华标志，可在首页快捷筛选中找到'}
                      onClick={async () => {
                        setBusy(true);
                        setMsg('');
                        try {
                          const r = await api.setFeatured(a.id, !a.featured);
                          // 就地更新，按钮状态立即变化，不等整表重拉
                          setItems((prev) => prev.map((x) => (x.id === a.id ? { ...x, ...r.asset } : x)));
                          setMsg(r.asset.featured ? `已将「${a.title}」设为精华` : `已取消「${a.title}」的精华`);
                        } catch (e: any) {
                          setMsg(`加精失败：${e?.message ?? e}`);
                        }
                        setBusy(false);
                      }}
                    >
                      {a.featured ? '★ 取消精华' : '☆ 设为精华'}
                    </button>
                    <button
                      className="ghost-btn"
                      onClick={() => {
                        replaceTarget.current = a.id;
                        replaceRef.current?.click();
                      }}
                    >
                      换新版本
                    </button>
                    <button className="ghost-btn" onClick={() => setEditing(a)}>编辑</button>
                    <button
                      className="ghost-btn"
                      onClick={async () => {
                        setBusy(true);
                        try {
                          setEditing((await api.regenerate(a.id)).asset);
                          setMsg('已重新生成，确认后保存。');
                          reload();
                        } catch (e: any) {
                          setMsg(`重新生成失败：${e.message}`);
                        }
                        setBusy(false);
                      }}
                    >
                      重新生成
                    </button>
                    <button
                      className="ghost-btn"
                      onClick={async () => {
                        if (!confirm(`删除「${a.title}」？此操作不可撤销。`)) return;
                        await api.remove(a.id);
                        reload();
                      }}
                    >
                      删除
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {!visibleItems.length && (
              <tr>
                <td colSpan={8} className="faint">
                  {onlyDeleted
                    ? '没有被删除的成果。员工在前台删除后会集中出现在这里，可逐条恢复。'
                    : onlyHidden
                      ? '没有被隐藏的成果。管理员在成果行点「隐藏」后，会集中出现在这里，可随时取消隐藏。'
                      : '还没有内容。可以在这里上传，也可以让 Agent 通过发布接口直接推送。'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {editing && <EditModal asset={editing} onClose={() => setEditing(null)} onSaved={reload} />}
      <PasswordActionDialog
        fixedLang="zh"
        target={pwTarget}
        runAction={(id, action) => api.setAssetPassword(id, action)}
        onDone={(r: PasswordActionResult) => {
          patchItem(r.asset.id, r.asset);
          setMsg(r.accessPassword ? '新访问密码已生成，请在弹窗内复制保存。' : '已取消访问密码。');
        }}
        onClose={() => setPwTarget(null)}
      />
    </div>
  );
}

const EMPTY_LINK: LinkFormState = {
  url: '',
  title: '',
  summary: '',
  description: '',
  use_cases: '',
  audience: '',
  topics: '',
  tags: '',
  search_terms: '',
  freshness: '',
  author: '',
  status: 'published',
  embed_url: '',
  embed_mode: 'auto',
  type: '',
  skill_dir: '',
  skill_download_url: '',
  skill_repo_url: '',
  skill_requires_env: 'false',
};

type LinkFormState = Record<
  'url' | 'title' | 'summary' | 'description' | 'use_cases' | 'audience' | 'topics' | 'tags' | 'search_terms' | 'freshness' | 'author' | 'status' | 'embed_url' | 'embed_mode'
  | 'type' | 'skill_dir' | 'skill_download_url' | 'skill_repo_url' | 'skill_requires_env',
  string
>;

/**
 * 登记外部链接。
 * 只填 URL 也能存，但卡片会变成"只有一个链接和标题"——所以这里把元信息摊开让人填，
 * 填了「一句话价值 + 作用与价值 + 检索词」三项的会直接标记为已核对，不必再回列表点一次。
 */
function LinkForm({
  busy,
  defaultAuthor,
  onDone,
}: {
  busy: boolean;
  defaultAuthor: string;
  onDone: (msg: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<LinkFormState>(EMPTY_LINK);
  const [autoMeta, setAutoMeta] = useState(true);

  const set = (k: keyof LinkFormState) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  const filled = (v: string) => v.trim().length > 0;
  const coreFilled = filled(form.summary) && filled(form.description) && filled(form.search_terms);

  async function submit() {
    if (!filled(form.url)) {
      onDone('失败：请先填写链接地址');
      return;
    }
    if (!filled(form.title)) {
      onDone('失败：请填写标题，否则列表里只有一串网址');
      return;
    }
    if (form.type === 'skill' && !filled(form.skill_download_url)) {
      onDone('失败：Skill共享必须填安装包下载直链，否则同事点下载只会打开仓库主页');
      return;
    }
    try {
      await api.addLink({
        ...form,
        author: form.author || defaultAuthor || '匿名',
        autoMeta,
      });
      setForm(EMPTY_LINK);
      setOpen(false);
      onDone(
        coreFilled
          ? '已登记，信息完整，已标记为已核对'
          : autoMeta
            ? '已登记，未填的字段交给 AI 补了；建议回列表点「编辑」确认后再分享给同事'
            : '已登记，但描述/检索词是空的，同事搜不到也看不懂，建议补上',
      );
    } catch (e: any) {
      onDone(`失败：${e.message}`);
    }
  }

  return (
    <div className="panel">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ flex: 1 }}>
          <h3 style={{ margin: 0 }}>登记外部链接</h3>
          <div className="sub" style={{ marginBottom: 0 }}>
            已经发布成应用、或托管在别处的成果，直接登记 URL，不上传文件。
          </div>
        </div>
        <button className={open ? 'ghost-btn' : 'primary-btn'} onClick={() => setOpen((v) => !v)}>
          {open ? '收起' : '+ 登记一条'}
        </button>
      </div>

      {open && (
        <div className="link-form">
          <div className="field">
            <label>
              链接地址 <span className="req">*</span>
            </label>
            <input className="text-input" placeholder="https://..." value={form.url} onChange={set('url')} />
          </div>

          <div className="field">
            <label>资料类型</label>
            <select className="text-input" value={form.type} onChange={set('type')}>
              <option value="">外部链接（普通成果）</option>
              <option value="skill">Skill共享（发布在 GitHub 上的 Skill）</option>
            </select>
          </div>

          {form.type === 'skill' && (
            <div className="skill-form">
              <div className="skill-form-title">Skill 安装信息</div>
              <div className="field-grid">
                <div className="field">
                  <label>技能目录名</label>
                  <input className="text-input" value={form.skill_dir} onChange={set('skill_dir')} placeholder="如 publish-html-hub" />
                </div>
                <div className="field">
                  <label>是否需要 .env 配置</label>
                  <select className="text-input" value={form.skill_requires_env} onChange={set('skill_requires_env')}>
                    <option value="false">不需要</option>
                    <option value="true">需要</option>
                  </select>
                </div>
              </div>
              <div className="field">
                <label>安装包下载直链 <span className="req">*</span></label>
                <input className="text-input" value={form.skill_download_url} onChange={set('skill_download_url')} placeholder="https://github.com/.../archive/refs/heads/main.zip" />
              </div>
              <div className="field">
                <label>仓库地址（可选）</label>
                <input className="text-input" value={form.skill_repo_url} onChange={set('skill_repo_url')} placeholder="https://github.com/..." />
              </div>
            </div>
          )}

          <div className="field-grid">
            <div className="field">
              <label>内嵌预览地址（可选）</label>
              <input
                className="text-input"
                placeholder="留空 = 直接用原链接内嵌；飞书云文档组件等填这里"
                value={form.embed_url}
                onChange={set('embed_url')}
              />
            </div>
            <div className="field">
              <label>内嵌方式</label>
              <select className="text-input" value={form.embed_mode} onChange={set('embed_mode')}>
                <option value="auto">自动判断（推荐）</option>
                <option value="always">始终内嵌</option>
                <option value="never">不内嵌，只给打开按钮</option>
              </select>
            </div>
          </div>
          <div className="hint embed-form-hint">
            前台详情页会把这个网页直接嵌在页面里预览。系统自动检测对方是否允许内嵌；被拒绝会说明原因并保留「新窗口打开」。
            若飞书等平台提供官方嵌入地址，填到上面即可强制使用。
          </div>
          {/feishu\.cn|larksuite\.com/i.test(form.url) && (
            <div className="banner info" style={{ marginBottom: 12 }}>
              飞书云文档：请把分享权限设为「互联网上获得链接的人可阅读」；内部文档需要登录，浏览器常拦截 iframe 的第三方 Cookie，
              预览空白时请点「新窗口打开」。
            </div>
          )}

          <div className="field-grid">
            <div className="field">
              <label>
                标题 <span className="req">*</span>
              </label>
              <input className="text-input" placeholder="这份成果叫什么" value={form.title} onChange={set('title')} />
            </div>
            <div className="field">
              <label>作者 / 负责人</label>
              <input
                className="text-input"
                placeholder={defaultAuthor || '匿名'}
                value={form.author}
                onChange={set('author')}
              />
            </div>
          </div>

          <div className="field">
            <label>一句话价值（卡片上最显眼的那句，20 字以内）</label>
            <input
              className="text-input"
              placeholder="例：一眼看清各渠道的价格带与折扣力度"
              value={form.summary}
              onChange={set('summary')}
            />
          </div>

          <div className="field">
            <label>作用与价值（同事点进来之前，先靠这段判断要不要看）</label>
            <textarea
              className="text-input"
              rows={3}
              placeholder="它解决什么问题、里面有什么、看过之后能做什么决定"
              value={form.description}
              onChange={set('description')}
            />
          </div>

          <div className="field-grid">
            <div className="field">
              <label>什么时候该看（顿号分隔）</label>
              <input
                className="text-input"
                placeholder="定上市价、做竞品对标"
                value={form.use_cases}
                onChange={set('use_cases')}
              />
            </div>
            <div className="field">
              <label>适合谁（顿号分隔）</label>
              <input className="text-input" placeholder="市场部、电商团队" value={form.audience} onChange={set('audience')} />
            </div>
          </div>

          <div className="field-grid">
            <div className="field">
              <label>主题（粗粒度，用于归类）</label>
              <input className="text-input" placeholder="用户研究" value={form.topics} onChange={set('topics')} />
            </div>
            <div className="field">
              <label>标签（细粒度，顿号分隔）</label>
              <input className="text-input" placeholder="定价、竞品、京东" value={form.tags} onChange={set('tags')} />
            </div>
          </div>

          <div className="field">
            <label>检索词（同事可能怎么搜，决定能不能被搜到）</label>
            <textarea
              className="text-input"
              rows={2}
              placeholder="用户访谈、竞品对比、复盘、渠道折扣"
              value={form.search_terms}
              onChange={set('search_terms')}
            />
          </div>

          <div className="field-grid">
            <div className="field">
              <label>时效</label>
              <select className="text-input" value={form.freshness} onChange={set('freshness')}>
                <option value="">未标注</option>
                <option value="evergreen">长期有效</option>
                <option value="6个月">6 个月</option>
                <option value="需定期更新">需定期更新</option>
                <option value="一次性">一次性</option>
              </select>
            </div>
            <div className="field">
              <label>状态</label>
              <select className="text-input" value={form.status} onChange={set('status')}>
                <option value="published">已发布</option>
                <option value="draft">草稿</option>
              </select>
            </div>
          </div>

          <div className="link-form-foot">
            <label className="small muted" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                checked={autoMeta}
                onChange={(e) => setAutoMeta(e.target.checked)}
                style={{ width: 'auto' }}
              />
              我没填的字段交给 AI 补
            </label>
            <div className="spacer" />
            <button className="ghost-btn" onClick={() => setForm(EMPTY_LINK)}>
              清空
            </button>
            <button className="primary-btn" disabled={busy} onClick={submit}>
              {busy ? '登记中…' : '登记'}
            </button>
          </div>

          {!coreFilled && (
            <div className="hint" style={{ marginTop: 8 }}>
              提示：「一句话价值 + 作用与价值 + 检索词」都填上，卡片才算说清楚了，也会自动标记为已核对。
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function EditModal({ asset, onClose, onSaved }: { asset: Asset; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState({
    title: asset.title,
    summary: asset.summary,
    description: asset.description,
    use_cases: asset.use_cases.join('、'),
    audience: asset.audience.join('、'),
    tags: asset.tags.join('、'),
    topics: asset.topics.join('、'),
    search_terms: asset.search_terms.join('、'),
    freshness: asset.freshness,
    author: asset.author,
    status: asset.status,
    embed_url: asset.embed_url ?? '',
    embed_mode: asset.embed_mode ?? 'auto',
  });
  const [saving, setSaving] = useState(false);

  const set = (k: keyof typeof form) => (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm({ ...form, [k]: e.target.value });

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>编辑元信息</h3>
        <div className="field">
          <label>标题</label>
          <input value={form.title} onChange={set('title')} />
        </div>
        <div className="field">
          <label>一句话价值（卡片上最显眼的那句，20 字以内）</label>
          <input value={form.summary} onChange={set('summary')} />
        </div>
        <div className="field">
          <label>作用与价值</label>
          <textarea value={form.description} onChange={set('description')} />
        </div>
        <div className="field">
          <label>什么时候该看（顿号分隔）</label>
          <input value={form.use_cases} onChange={set('use_cases')} />
        </div>
        <div className="field">
          <label>适合谁（顿号分隔）</label>
          <input value={form.audience} onChange={set('audience')} />
        </div>
        <div className="field">
          <label>主题（粗粒度，顿号分隔）</label>
          <input value={form.topics} onChange={set('topics')} />
        </div>
        <div className="field">
          <label>标签（细粒度，顿号分隔）</label>
          <input value={form.tags} onChange={set('tags')} />
        </div>
        <div className="field">
          <label>检索词（同事可能怎么搜，决定能不能被搜到，顿号分隔）</label>
          <textarea value={form.search_terms} onChange={set('search_terms')} />
        </div>
        <div className="field">
          <label>时效</label>
          <select value={form.freshness} onChange={set('freshness')}>
            <option value="">未标注</option>
            <option value="evergreen">长期有效</option>
            <option value="6个月">6 个月</option>
            <option value="一次性">一次性</option>
            <option value="需定期更新">需定期更新</option>
          </select>
        </div>
        {asset.type === 'link' && (
          <>
            <div className="field">
              <label>内嵌预览地址（可选，留空则用原链接）</label>
              <input
                value={form.embed_url}
                onChange={set('embed_url')}
                placeholder="https://… 飞书云文档组件等平台提供的官方嵌入链接"
              />
            </div>
            <div className="field">
              <label>内嵌方式</label>
              <select value={form.embed_mode} onChange={set('embed_mode')}>
                <option value="auto">自动判断（推荐）</option>
                <option value="always">始终内嵌</option>
                <option value="never">不内嵌，只给打开按钮</option>
              </select>
            </div>
            <div className="hint embed-form-hint">
              已登记的外链也能在这里补嵌入地址：保存后前台详情页会重新检测并直接内嵌预览。
            </div>
          </>
        )}
        <div className="field">
          <label>作者</label>
          <input value={form.author} onChange={set('author')} />
        </div>
        <div className="field">
          <label>状态</label>
          <select value={form.status} onChange={set('status')}>
            <option value="published">已发布</option>
            <option value="draft">草稿</option>
            <option value="archived">归档</option>
          </select>
        </div>
        <div className="modal-actions">
          <button className="ghost-btn" onClick={onClose}>取消</button>
          <button
            className="primary-btn"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              await api.update(asset.id, form);
              await api.verify(asset.id);
              setSaving(false);
              onSaved();
              onClose();
            }}
          >
            保存并标记已核对
          </button>
        </div>
      </div>
    </div>
  );
}
