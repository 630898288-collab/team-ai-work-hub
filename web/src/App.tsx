import { useCallback, useEffect, useState } from 'react';
import { Routes, Route, useNavigate, Link, useLocation, Navigate } from 'react-router-dom';
import { api, type Meta } from './api';
import { LogoIcon } from './brand';
import { withShare, ensureShareInUrl, configureShareCode } from './share';
import { ForceZh, LangSwitch, useLang, useT } from './i18n';
import { siteOf } from './site';
import Home from './pages/Home';
import Detail from './pages/Detail';
import Admin from './pages/Admin';
import Login from './pages/Login';
import AdminLogin from './pages/AdminLogin';
import Favorites from './pages/Favorites';
import ChatZone from './pages/ChatZone';
import SkillInstallModal from './pages/SkillInstallModal';

/** 固定底部导航：任何页面都能一步切到「我的收藏」 */
function BottomNav() {
  const T = useT();
  const location = useLocation();
  const tabs = [
    { to: '/', label: T('首页'), icon: '▤' },
    { to: '/chat', label: T('精选对话'), icon: '⌁' },
    { to: '/favorites', label: T('我的收藏'), icon: '★' },
  ];
  return (
    <nav className="bottom-nav" aria-label={T('主导航')}>
      {tabs.map((t) => {
        const active = t.to === '/' ? location.pathname === '/' : location.pathname.startsWith(t.to);
        return (
          <Link key={t.to} to={withShare(t.to)} className={active ? 'active' : ''}>
            <span className="nav-icon">{t.icon}</span>
            <span>{t.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

export default function App() {
  const T = useT();
  const { lang } = useLang();
  const [meta, setMeta] = useState<Meta | null>(null);
  const [err, setErr] = useState('');
  const [installOpen, setInstallOpen] = useState(false);
  const location = useLocation();

  const load = useCallback(() => {
    api.meta()
      .then((m) => {
        // 应用自己记住分享码，裸域名访问时也能生成带码链接
        if (m.site?.shareCode) configureShareCode(m.site.shareCode);
        setMeta(m);
      })
      .catch((e: Error) => setErr(e.message));
  }, []);

  // 站点名可后台配置，这里让浏览器标签页与后台设置保持一致（英文模式用英文站名；后台固定中文）
  const isAdminRoute = location.pathname.startsWith('/admin');
  const site = siteOf(meta, isAdminRoute ? 'zh' : lang);
  useEffect(() => {
    document.title = site.name;
  }, [site.name]);

  useEffect(() => {
    load();
    const onUnauth = () => setMeta((m) => (m ? { ...m, auth: { ...m.auth, loggedIn: false, user: null, isAdmin: false } } : m));
    window.addEventListener('hub:unauthorized', onUnauth);
    return () => window.removeEventListener('hub:unauthorized', onUnauth);
  }, [load]);

  // 后端 302 重定向会丢掉 query（如飞书登录回调跳回 '/'），这里把分享码补回地址栏，
  // 保证用户任何时候复制地址栏都能拿到完整链接。
  useEffect(() => {
    ensureShareInUrl();
  }, [location.pathname, location.search]);

  if (err) return <div className="empty"><h3>{T('服务未就绪')}</h3><p>{err}</p></div>;
  if (!meta) return <div className="empty"><p>{T('加载中…')}</p></div>;

  // 未登录：自动跳到显式的 /login（地址栏可见，把这个地址转发给同事也能直接落到登录页）。
  // 管理员仍走独立的 /admin/login（飞书没配好时也能进来配置）。
  if (meta.auth.provider !== 'none' && !meta.auth.loggedIn) {
    const base = withShare('/login');
    const disabled = new URLSearchParams(location.search).get('disabled') === '1';
    const loginTo = disabled ? `${base}${base.includes('?') ? '&' : '?'}disabled=1` : base;
    return (
      <Routes>
        <Route path="/admin/login" element={<AdminLogin meta={meta} onSuccess={load} />} />
        <Route path="/login" element={<Login meta={meta} onSuccess={load} />} />
        <Route path="*" element={<Navigate to={loginTo} replace />} />
      </Routes>
    );
  }

  return (
    <div className="app">
      {location.pathname.startsWith('/admin') ? (
        <ForceZh>
          <Header meta={meta} onAuthChange={load} onInstall={() => setInstallOpen(true)} />
        </ForceZh>
      ) : (
        <Header meta={meta} onAuthChange={load} onInstall={() => setInstallOpen(true)} />
      )}
      <Routes>
        <Route path="/" element={<Home meta={meta} onInstall={() => setInstallOpen(true)} />} />
        <Route path="/login" element={<Navigate to={withShare('/')} replace />} />
        <Route path="/a/:id" element={<Detail meta={meta} />} />
        <Route path="/chat" element={<ChatZone />} />
        <Route path="/favorites" element={<Favorites meta={meta} />} />
        <Route path="/admin/login" element={<Navigate to={withShare('/admin')} replace />} />
        <Route
          path="/admin"
          element={
            <ForceZh>
              {meta.auth.isAdmin ? (
                <Admin meta={meta} />
              ) : (
                <div className="empty">
                  <h3>无管理权限</h3>
                  <Link to={withShare('/')}>返回首页</Link>
                </div>
              )}
            </ForceZh>
          }
        />
        <Route path="*" element={<div className="empty"><h3>{T('页面不存在')}</h3><Link to={withShare('/')}>{T('返回首页')}</Link></div>} />
      </Routes>
      <BottomNav />
      {installOpen && <SkillInstallModal meta={meta} onClose={() => setInstallOpen(false)} />}
    </div>
  );
}

function Header({ meta, onAuthChange, onInstall }: { meta: Meta; onAuthChange: () => void; onInstall: () => void }) {
  const T = useT();
  const { lang } = useLang();
  const navigate = useNavigate();
  const isDetail = location.pathname.startsWith('/a/');
  const isAdmin = location.pathname.startsWith('/admin');
  const site = siteOf(meta, isAdmin ? 'zh' : lang);
  return (
    <header className="header">
      <div className="header-inner">
        <Link to={withShare('/')} className="logo" style={{ color: 'inherit' }} title={site.name}>
          <LogoIcon size={28} />
          <span className="logo-text">{site.name}</span>
        </Link>
        <span className="faint small header-sub">{site.subtitle} · {meta.auth.provider === 'none' ? T('免登录') : meta.auth.user?.name}</span>
        <div className="spacer" />
        {!isAdmin && <LangSwitch />}
        <button className="ghost-btn header-install-btn" onClick={onInstall} title={T('安装成果发布 Skill，让 Agent 直接推送 HTML')}>
          ⌘ {T('安装发布 Skill')}
        </button>
        {!isDetail && meta.auth.isAdmin && (
          <button className="ghost-btn" onClick={() => navigate(withShare('/admin'))}>{T('管理后台')}</button>
        )}
        {meta.auth.provider !== 'none' && (
          <button
            className="ghost-btn"
            onClick={async () => {
              await api.logout();
              onAuthChange();
            }}
          >
            {T('退出')}
          </button>
        )}
      </div>
    </header>
  );
}
