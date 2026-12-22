import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type Asset, type Meta } from '../api';
import { withShare } from '../share';
import { useT } from '../i18n';
import AssetCard from '../components/AssetCard';

/** 与首页保持一致的瀑布流列数 */
function columnCount() {
  if (typeof window === 'undefined') return 3;
  const w = window.innerWidth;
  return w >= 1000 ? 3 : w >= 680 ? 2 : 1;
}

/** 底部导航「我的收藏」落地页：只看当前用户自己收藏的成果 */
export default function Favorites({ meta }: { meta: Meta }) {
  const T = useT();
  const navigate = useNavigate();
  const [items, setItems] = useState<Asset[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [cols, setCols] = useState(columnCount);

  const load = useCallback(() => {
    setLoading(true);
    api.favorites({ limit: '120' })
      .then((r) => {
        setItems(r.items);
        setErr('');
      })
      .catch((e: Error) => setErr(e.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const onResize = () => setCols(columnCount());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  /** 在收藏页取消收藏 = 直接移出列表；其余情况就地更新徽章与收藏人数 */
  const onFavoriteChanged = (updated: Asset) => {
    setItems((prev) =>
      updated.favorited
        ? prev.map((x) => (x.id === updated.id ? updated : x))
        : prev.filter((x) => x.id !== updated.id),
    );
  };

  const buckets: Asset[][] = Array.from({ length: cols }, () => []);
  items.forEach((a, i) => buckets[i % cols].push(a));

  return (
    <div className="content">
      <div className="section-head">
        <h2>{T('我的收藏')}</h2>
        <span className="hint">{T('{n} 条 · 只有你自己能看到', { n: items.length })}</span>
        <div className="spacer" />
        <button className="ghost-btn" onClick={load} disabled={loading}>
          {loading ? T('加载中…') : T('刷新')}
        </button>
        <button className="ghost-btn" onClick={() => navigate(withShare('/'))}>{T('返回首页')}</button>
      </div>

      {err && <div className="alert">{err}</div>}
      {loading && items.length === 0 && <p className="muted">{T('加载中…')}</p>}
      {!loading && items.length === 0 && (
        <div className="empty">
          <h3>{T('还没有收藏')}</h3>
          <p>{T('在首页或详情页点卡片右上角的 ☆，就能把成果收进来；再点一次 ★ 可取消。')}</p>
          <p><Link to={withShare('/')}>{T('返回首页看看 →')}</Link></p>
        </div>
      )}

      {items.length > 0 && (
        <div className="wf">
          {buckets.map((col, i) => (
            <div className="wf-col" key={i}>
              {col.map((a) => (
                <AssetCard
                  key={a.id}
                  a={a}
                  meta={meta}
                  onOpen={() => navigate(withShare(`/a/${a.id}`))}
                  onFavoriteChanged={onFavoriteChanged}
                  onDeleted={(id) => setItems((prev) => prev.filter((x) => x.id !== id))}
                />
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
