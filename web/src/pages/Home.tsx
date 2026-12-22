import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, clearAssetCaches, type Asset, type Meta } from '../api';
import { withShare } from '../share';
import { useLang, useT, typeLabel } from '../i18n';
import AssetCard from '../components/AssetCard';
import UploadModal from './UploadModal';

const labelTitle = (k: string, T: (s: string) => string) =>
  k === 'featured' ? T('精华成果') : k === 'hot' ? T('近期热门') : k === 'many_favorites' ? T('多人收藏') : k;

/** 供给子组件使用的类型标签：英文模式优先映射英文名 */
function useRendererLabel(meta: Meta) {
  const { lang } = useLang();
  return (type: string) => typeLabel(type, lang, meta.renderers.find((r) => r.type === type)?.label ?? type);
}

const PAGE_SIZE = 12;
const CACHE_TTL = 5 * 60 * 1000;
const CACHE_MAX_ITEMS = 60;
const LIST_PREFIX = 'hub:list:v2:';
const FACETS_KEY = 'hub:facets:v2';

type Facets = Awaited<ReturnType<typeof api.facets>>;
type CacheEntry = { items: Asset[]; total: number; ts: number };

/**
 * 主题标签筛选：默认只显示两行，超出的折叠，点「展开全部」再看。
 * 后面成果越来越多时，标签数量会跟着涨，不能让筛选区把首屏成果全挤下去。
 */
function TopicFilter({
  topics,
  selected,
  onToggle,
  onClear,
}: {
  topics: [string, number][];
  selected: string[];
  onToggle: (t: string) => void;
  onClear: () => void;
}) {
  const T = useT();
  const [expanded, setExpanded] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const chipsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = chipsRef.current;
    if (!el) return;
    const measure = () => {
      // 展开态不重算（此时 clientHeight == scrollHeight），保证「收起」按钮一直在
      if (!expanded) setHasMore(el.scrollHeight > el.clientHeight + 2);
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [expanded, topics]);

  // 折叠时把已选标签排到最前，保证「选了什么」始终看得见、也能直接点掉
  const ordered = useMemo(() => {
    if (!selected.length) return topics;
    const picked = topics.filter(([t]) => selected.includes(t));
    const rest = topics.filter(([t]) => !selected.includes(t));
    return [...picked, ...rest];
  }, [topics, selected]);

  if (!topics.length) return null;

  return (
    <div className="tag-filter">
      <div className="tag-filter-head">
        <span className="small faint">{T('按主题筛选')}</span>
        <span className="small faint">{T('· 可单选，也可多选（命中任一即显示）')}</span>
        {!expanded && hasMore && <span className="small faint">{T('· 默认只显示两行')}</span>}
        {selected.length > 0 && (
          <button className="ghost-btn" style={{ padding: '3px 10px' }} onClick={onClear}>
            {T('清除已选 {n} 个', { n: selected.length })}
          </button>
        )}
      </div>
      <div ref={chipsRef} className={`chips${expanded ? '' : ' clamp-2'}`}>
        <span className={`chip ${selected.length === 0 ? 'active' : ''}`} onClick={onClear}>
          {T('全部分类')}
        </span>
        {ordered.map(([t, n]) => (
          <span
            key={t}
            className={`chip ${selected.includes(t) ? 'active' : ''}`}
            onClick={() => onToggle(t)}
          >
            {t}
            <span className="chip-count">{n}</span>
          </span>
        ))}
      </div>
      {(hasMore || expanded) && (
        <button
          className="tag-toggle"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
        >
          {expanded ? T('收起标签 ▲') : T('展开全部 {n} 个标签 ▼', { n: topics.length })}
        </button>
      )}
    </div>
  );
}

function readCache<T>(key: string): T | null {
  try {
    const s = localStorage.getItem(key);
    if (!s) return null;
    const v = JSON.parse(s) as T & { ts: number };
    if (!v.ts || Date.now() - v.ts > CACHE_TTL) {
      localStorage.removeItem(key);
      return null;
    }
    return v;
  } catch {
    return null;
  }
}

function writeCache(key: string, data: object) {
  try {
    localStorage.setItem(key, JSON.stringify({ ...data, ts: Date.now() }));
  } catch {
    /* 隐私模式 / 配额满时静默降级，不影响功能 */
  }
}

function columnCount() {
  if (typeof window === 'undefined') return 3;
  const w = window.innerWidth;
  return w >= 1000 ? 3 : w >= 680 ? 2 : 1;
}

export default function Home({ meta, onInstall }: { meta: Meta; onInstall: () => void }) {
  const navigate = useNavigate();
  const T = useT();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [type, setType] = useState('');
  const [topics, setTopics] = useState<string[]>([]);
  const [author, setAuthor] = useState('');
  const [sort, setSort] = useState('recent');
  /** 系统标签快捷筛选：'' | featured | hot | many_favorites */
  const [label, setLabel] = useState('');
  const [facets, setFacets] = useState<Facets | null>(null);
  const [items, setItems] = useState<Asset[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [uploadOpen, setUploadOpen] = useState(false);
  const [cols, setCols] = useState(columnCount);
  const [nonce, setNonce] = useState(0);
  const sentinelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 220);
    return () => clearTimeout(t);
  }, [q]);

  // 分类数据：本地缓存秒出，后台刷新一次
  useEffect(() => {
    const c = readCache<Facets>(FACETS_KEY);
    if (c) setFacets(c);
    api.facets()
      .then((f) => {
        setFacets(f);
        writeCache(FACETS_KEY, f);
      })
      .catch(() => null);
  }, []);

  // 瀑布流列数随窗口宽度变化
  useEffect(() => {
    const onResize = () => setCols(columnCount());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const params = useMemo(() => {
    const p: Record<string, string> = { sort, limit: String(PAGE_SIZE) };
    if (debounced) p.q = debounced;
    if (type) p.type = type;
    if (topics.length) p.topic = topics.join(',');
    if (author) p.author = author;
    if (label) p.label = label;
    return p;
  }, [debounced, type, topics, author, sort, label]);

  const cacheKey = useMemo(() => LIST_PREFIX + JSON.stringify(params), [params]);

  // 首屏：缓存先渲染，再静默拉第一页覆盖（stale-while-revalidate）
  useEffect(() => {
    let cancelled = false;
    setLoadError('');
    const cached = readCache<CacheEntry>(cacheKey);
    if (cached?.items?.length) {
      setItems(cached.items);
      setTotal(cached.total);
      setHasMore(cached.items.length < cached.total);
      setLoading(false);
    } else {
      setItems([]);
      setTotal(0);
      setHasMore(true);
      setLoading(true);
    }
    api.assets({ ...params, offset: '0' })
      .then((r) => {
        if (cancelled) return;
        setItems(r.items);
        setTotal(r.total);
        setHasMore(r.items.length < r.total);
        writeCache(cacheKey, { items: r.items.slice(0, CACHE_MAX_ITEMS), total: r.total });
      })
      .catch(() => {
        if (!cancelled) {
          setItems([]);
          setTotal(0);
          setHasMore(false);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cacheKey, params, nonce]);

  // 用 ref 让观察器 / 滚动回调始终读到最新状态，避免闭包过期
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const hasMoreRef = useRef(hasMore);
  hasMoreRef.current = hasMore;
  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const busyRef = useRef(false);
  const loadMoreRef = useRef<() => void>(() => {});

  /** 哨兵是否落在视口（含预加载余量）内，作为自动加载的统一判定 */
  const checkSentinel = useCallback(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (
      rect.top <= window.innerHeight + 240 &&
      hasMoreRef.current &&
      !busyRef.current &&
      !loadingRef.current
    ) {
      loadMoreRef.current();
    }
  }, []);

  const loadMore = useCallback(async () => {
    if (busyRef.current || loadingRef.current || !hasMoreRef.current) return;
    busyRef.current = true;
    setLoadingMore(true);
    setLoadError('');
    let keepGoing = false;
    try {
      const r = await api.assets({ ...params, offset: String(itemsRef.current.length) });
      if (!r.items.length) {
        setHasMore(false);
      } else {
        const next = [...itemsRef.current, ...r.items];
        setItems(next);
        setTotal(r.total);
        const more = next.length < r.total;
        setHasMore(more);
        writeCache(cacheKey, { items: next.slice(0, CACHE_MAX_ITEMS), total: r.total });
        keepGoing = more;
      }
    } catch {
      // 网络失败时保留 hasMore，让「点击重试 / 继续下拉」都能恢复，不会永久卡死
      setLoadError(T('加载失败，可能是网络不稳定，请点下方按钮重试'));
    } finally {
      busyRef.current = false;
      setLoadingMore(false);
      // 观察器只在「进入视口」那一刻回调；若新卡片没把哨兵推出视口，交叉状态不变，
      // 就不会再触发。这里主动补一次检查，保证短卡片 / 大屏也能连续自动加载。
      if (keepGoing) requestAnimationFrame(checkSentinel);
    }
  }, [params, cacheKey, checkSentinel, T]);
  loadMoreRef.current = loadMore;

  // 哨兵是条件渲染的：列表为空时它不在 DOM 里，必须在它出现后重新 observe
  const sentinelVisible = items.length > 0;

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) void loadMoreRef.current();
      },
      { rootMargin: '240px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [sentinelVisible, cols]);

  // 滚动兜底：某些浏览器 / 嵌套预览场景下观察器不触发，滚动时主动判定一次
  useEffect(() => {
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        checkSentinel();
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [checkSentinel]);

  // 瀑布流：按序轮流分配到各列，第一行就是最新的一批，往下不断追加
  const buckets = useMemo(() => {
    const b: Asset[][] = Array.from({ length: cols }, () => []);
    items.forEach((a, i) => b[i % cols].push(a));
    return b;
  }, [items, cols]);

  const rendererLabel = useRendererLabel(meta);
  const hasFilter = Boolean(type || topics.length || author || debounced || label);
  const rules = meta.rules;
  const rulesOn = rules?.enabled ?? true;

  /** 收藏成功后就地替换卡片，星标与「多人收藏」标签立刻更新，不整页重拉 */
  const onFavoriteChanged = (updated: Asset) => {
    setItems((prev) => {
      const next = prev.map((x) => (x.id === updated.id ? updated : x));
      writeCache(cacheKey, { items: next.slice(0, CACHE_MAX_ITEMS), total });
      return next;
    });
  };

  /** 软删除成功后就地移除卡片，并清缓存，避免返回首页时旧缓存把它再显示出来 */
  const onDeleted = (id: string) => {
    setItems((prev) => prev.filter((x) => x.id !== id));
    setTotal((t) => Math.max(0, t - 1));
    clearAssetCaches();
  };

  /** 缓存有 5 分钟有效期，给同事一个强制拉最新的出口 */
  const refresh = () => {
    try {
      localStorage.removeItem(cacheKey);
      localStorage.removeItem(FACETS_KEY);
    } catch {
      /* ignore */
    }
    setNonce((n) => n + 1);
  };

  const onUploaded = (a: Asset) => {
    clearAssetCaches();
    setUploadOpen(false);
    setQ('');
    setType('');
    setTopics([]);
    setAuthor('');
    setSort('recent');
    navigate(withShare(`/a/${a.id}`));
  };

  return (
    <>
      <div className="hero">
        <div className="hero-inner">
          <h1>{T('找到你要的那份成果')}</h1>
          <p>{T('搜索、按主题浏览，或直接点开最近更新。不知道叫什么也能搜——试试描述它的用途。')}</p>
          <div className="searchbar">
            <span className="search-icon">⌕</span>
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={T('搜主题、用途、关键词，例如：用户访谈、竞品分析、复盘、看板')}
            />
            {q && (
              <button className="ghost-btn" onClick={() => setQ('')} style={{ padding: '4px 10px' }}>
                {T('清空')}
              </button>
            )}
          </div>

          <div className="chips">
            <span className={`chip ${!type ? 'active' : ''}`} onClick={() => setType('')}>{T('全部')}</span>
            {(facets?.types ?? []).map(([t, n]) => (
              <span key={t} className={`chip ${type === t ? 'active' : ''}`} onClick={() => setType(type === t ? '' : t)}>
                {rendererLabel(t)}
                <span className="chip-count">{n}</span>
              </span>
            ))}
          </div>

          <div className="filters">
            <select value={author} onChange={(e) => setAuthor(e.target.value)}>
              <option value="">{T('全部作者')}</option>
              {(facets?.authors ?? []).map((a) => (
                <option key={a} value={a}>{a}</option>
              ))}
            </select>
            <select value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="recent">{T('最近更新')}</option>
              <option value="hot">{T('最多查看')}</option>
              <option value="relevance">{T('相关度')}</option>
            </select>
            {hasFilter && (
              <button
                className="ghost-btn"
                onClick={() => {
                  setQ('');
                  setType('');
                  setTopics([]);
                  setAuthor('');
                  setLabel('');
                }}
              >
                {T('重置筛选')}
              </button>
            )}
          </div>

          {/* 系统标签快捷筛选：精华由管理员加精，其余两项由规则自动判定 */}
          <div className="tag-filter quick-filter">
            <div className="tag-filter-head">
              <span className="small faint">{T('快捷筛选')}</span>
              <span className="small faint">
                {rulesOn
                  ? T('· 近 {days} 天浏览 > {views} 人自动标「近期热门」；收藏 > {fav} 人自动标「多人收藏」', {
                      days: rules?.hotDays ?? 7,
                      views: rules?.hotViews ?? 30,
                      fav: rules?.favoriteCount ?? 10,
                    })
                  : T('· 自动标签规则已关闭，仅可筛选精华')}
              </span>
            </div>
            <div className="chips">
              <span className={`chip ${!label ? 'active' : ''}`} onClick={() => setLabel('')}>{T('全部')}</span>
              <span
                className={`chip ${label === 'featured' ? 'active' : ''}`}
                onClick={() => setLabel(label === 'featured' ? '' : 'featured')}
              >
                {T('精华')}
              </span>
              {rulesOn && (
                <>
                  <span
                    className={`chip ${label === 'hot' ? 'active' : ''}`}
                    onClick={() => setLabel(label === 'hot' ? '' : 'hot')}
                  >
                    {T('近期热门')}
                  </span>
                  <span
                    className={`chip ${label === 'many_favorites' ? 'active' : ''}`}
                    onClick={() => setLabel(label === 'many_favorites' ? '' : 'many_favorites')}
                  >
                    {T('多人收藏')}
                  </span>
                </>
              )}
              {label && (
                <button className="ghost-btn" style={{ padding: '3px 10px' }} onClick={() => setLabel('')}>
                  {T('清除「{label}」', { label: labelTitle(label, T) })}
                </button>
              )}
            </div>
          </div>

          {/* Tag 筛选：默认两行折叠，可手动展开；支持单选与多选（OR） */}
          <TopicFilter
            topics={facets?.topics ?? []}
            selected={topics}
            onToggle={(t) =>
              setTopics((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]))
            }
            onClear={() => setTopics([])}
          />
        </div>
      </div>

      {/* 与成果列表共用 .content 容器：横幅宽度随页面自适应，左右边缘始终与卡片对齐 */}
      <div className="content">
        <div className="zone-banner">
          <span className="zone-banner-icon">⌁</span>
          <div className="zone-banner-text">
            <b>{T('精选对话 · 人和 AI 的高质量碰撞')}</b>
            <span>
              {T('按统一模板整理的聊天记录：背景与目的、过程中的分歧与推翻、最终策略与决策，以及一张思考脉络导图。')}
              {(() => {
                const n = facets?.types?.find(([t]) => t === 'chat')?.[1] ?? 0;
                return n ? T(' 已有 {n} 篇。', { n }) : '';
              })()}
            </span>
          </div>
          <button className="primary-btn" onClick={() => navigate(withShare('/chat'))}>{T('进入分区 →')}</button>
        </div>

        <div className="section-head">
          <h2>{debounced ? T('搜索结果') : label ? labelTitle(label, T) : T('最新成果')}</h2>
          <span className="hint">
            {T('{total} 条成果', { total })}{topics.length ? T(' · 已选 {n} 个分类', { n: topics.length }) : ''}
            {label ? ` · ${labelTitle(label, T)}` : ''}
          </span>
          <div className="spacer" />
          <button className="ghost-btn" onClick={refresh} disabled={loading}>{T('刷新')}</button>
          <button className="ghost-btn" onClick={onInstall}>⌘ {T('安装发布 Skill')}</button>
          <button className="primary-btn" onClick={() => setUploadOpen(true)}>+ {T('发布成果')}</button>
        </div>

        {loading && items.length === 0 && <p className="muted">{T('加载中…')}</p>}

        {!loading && items.length === 0 && (
          <div className="empty">
            <h3>{debounced ? T('没找到') : T('还没有任何成果')}</h3>
            <p>
              {debounced
                ? T('试试更口语的说法，或只输入两三个字。')
                : T('点右上角「发布成果」上传文件、登记外部链接，或让 Agent 用 Skill 推送。')}
            </p>
          </div>
        )}

        {items.length > 0 && (
          <>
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
                      onDeleted={onDeleted}
                    />
                  ))}
                </div>
              ))}
            </div>
            <div ref={sentinelRef} className="load-more">
              {loadingMore ? (
                <span className="load-more-status">{T('正在加载下一批…')}</span>
              ) : loadError ? (
                <>
                  <span className="load-more-error">{loadError}</span>
                  <button className="load-more-btn" onClick={() => void loadMore()}>
                    {T('重试加载')}
                  </button>
                  <span className="load-more-hint">{T('已显示 {shown} / {total} 条', { shown: items.length, total })}</span>
                </>
              ) : hasMore ? (
                <>
                  <button className="load-more-btn" onClick={() => void loadMore()}>
                    {T('加载更多')}
                  </button>
                  <span className="load-more-hint">
                    {T('已显示 {shown} / {total} 条 · 继续往下滚动也会自动加载', { shown: items.length, total })}
                  </span>
                </>
              ) : (
                <span className="load-more-status">{T('已全部加载（{n} 条）', { n: items.length })}</span>
              )}
            </div>
          </>
        )}
      </div>

      {uploadOpen && (
        <UploadModal meta={meta} onClose={() => setUploadOpen(false)} onDone={onUploaded} />
      )}
    </>
  );
}
