import { useState, type MouseEvent } from 'react';
import { api, clearAssetCaches, fmtDate, type Asset, type Meta } from '../api';
import { useLang, useT, typeLabel } from '../i18n';

/** 系统标签的展示配置，与后端 labels.ts 的 key 一一对应；text 是中文原文 key，由 T() 翻译 */
export const LABEL_META: Record<string, { text: string; cls: string }> = {
  featured: { text: '精华', cls: 'label-featured' },
  hot: { text: '近期热门', cls: 'label-hot' },
  many_favorites: { text: '多人收藏', cls: 'label-many' },
};

export function LabelBadges({ labels, pinned }: { labels?: string[]; pinned?: number }) {
  const T = useT();
  if (!pinned && !labels?.length) return null;
  return (
    <div className="label-badges">
      {pinned ? <span className="label-badge label-pinned">📌 {T('置顶')}</span> : null}
      {labels?.map((k) => {
        const m = LABEL_META[k];
        return m ? (
          <span key={k} className={`label-badge ${m.cls}`}>{T(m.text)}</span>
        ) : null;
      })}
    </div>
  );
}

type Props = {
  a: Asset;
  meta: Meta;
  onOpen: () => void;
  /** 收藏成功后把刷新过的成果对象交回父组件就地更新，避免整页重拉 */
  onFavoriteChanged: (asset: Asset) => void;
  /** 软删除成功后把卡片从列表移除 */
  onDeleted?: (id: string) => void;
};

export default function AssetCard({ a, meta, onOpen, onFavoriteChanged, onDeleted }: Props) {
  const T = useT();
  const { lang } = useLang();
  const [busy, setBusy] = useState(false);
  const [delBusy, setDelBusy] = useState(false);
  const color = meta.renderers.find((r) => r.type === a.type)?.color ?? '#64748b';
  const label = typeLabel(a.type, lang, meta.renderers.find((r) => r.type === a.type)?.label ?? a.type);
  const stale =
    a.freshness && a.freshness !== 'evergreen' && a.verified_at === null &&
    Date.now() - new Date(a.updated_at).getTime() > 180 * 86400000;

  const toggleFavorite = async (e: MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    setBusy(true);
    try {
      const r = await api.toggleFavorite(a.id);
      onFavoriteChanged(r.asset);
    } catch {
      // 登录失效时应用会自动跳登录页；这里不做打扰式弹窗
      console.warn('收藏失败，请确认登录状态');
    } finally {
      setBusy(false);
    }
  };

  /** 危险操作必须二次确认；删除是软删除，后台保留记录，管理员可恢复 */
  const remove = async (e: MouseEvent) => {
    e.stopPropagation();
    if (delBusy) return;
    if (!confirm(T('删除「{title}」？\n\n前台将不再显示；成果内容、历史版本与记录仍保留在后台，管理员可随时恢复。', { title: a.title }))) return;
    setDelBusy(true);
    try {
      await api.deleteMine(a.id);
      clearAssetCaches();
      onDeleted?.(a.id);
    } catch (err: any) {
      alert(T('删除失败：{msg}', { msg: err?.message ?? err }));
    } finally {
      setDelBusy(false);
    }
  };

  return (
    <div className="card" onClick={onOpen}>
      <div className="card-top">
        <span className="type-badge" style={{ background: color }}>{label}</span>
        {!!a.password_protected && (
          <span className="lock-badge" title={T('打开内容、新窗口直链或下载时需要输入访问密码')}>🔒 {T('需密码')}</span>
        )}
        {(a.version ?? 1) > 1 && <span className="small faint">v{a.version}</span>}
        {a.human_verified ? <span className="small verified">✓ {T('已核对')}</span> : null}
        {stale ? <span className="small stale">· {T('待复核')}</span> : null}
        <div className="spacer" />
        {a.status === 'draft' && <span className="small faint">{T('草稿')}</span>}
        {a.can_delete && (
          <button
            className="card-del-btn"
            onClick={remove}
            disabled={delBusy}
            title={T('删除自己发布的成果（后台保留记录，管理员可恢复）')}
            aria-label={T('删除成果')}
          >
            {delBusy ? '…' : '✕'}
          </button>
        )}
        <button
          className={`fav-btn${a.favorited ? ' on' : ''}`}
          onClick={toggleFavorite}
          disabled={busy}
          title={a.favorited ? T('取消收藏') : T('收藏这份成果')}
          aria-label={a.favorited ? T('取消收藏') : T('收藏')}
        >
          {a.favorited ? '★' : '☆'}
        </button>
      </div>
      <LabelBadges labels={a.labels} pinned={a.pinned} />
      <h3 className="card-title">{a.title}</h3>
      <p className="card-summary">{a.summary || a.description.slice(0, 60) || T('（暂无描述）')}</p>
      {a.tags.length > 0 && (
        <div className="card-tags">
          {a.tags.slice(0, 4).map((t) => (
            <span key={t} className="tag">{t}</span>
          ))}
        </div>
      )}
      <div className="card-foot">
        <span>{a.author || T('匿名')}</span>
        <span className="dot" />
        <span>{fmtDate(a.updated_at)}</span>
        <div className="spacer" />
        <span>{T('{n} 次查看', { n: a.view_count })}</span>
        {(a.favorite_count ?? 0) > 0 && <span>· {T('{n} 人收藏', { n: a.favorite_count ?? 0 })}</span>}
      </div>
    </div>
  );
}
