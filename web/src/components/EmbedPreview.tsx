import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Asset, type EmbedProbe } from '../api';
import { withShare } from '../share';
import { useT } from '../i18n';

type Props = { asset: Asset; isAdmin?: boolean };

function hostLabel(url: string): string {
  try {
    return new URL(url, window.location.href).host;
  } catch {
    return url.slice(0, 60);
  }
}

/**
 * 外部链接的「框架式网页内嵌」。
 *
 * 浏览器能否把对方页面装进 iframe 由对方响应头决定，前端跨域读不到，
 * 所以先问服务端 /api/assets/:id/embed：能嵌就直接渲染 iframe；
 * 明确拒绝就解释原因并给降级出口，而不是丢一块空白框给用户。
 */
export default function EmbedPreview({ asset, isAdmin = false }: Props) {
  const T = useT();
  const [probe, setProbe] = useState<EmbedProbe | null>(null);
  const [checking, setChecking] = useState(true);
  const [probeErr, setProbeErr] = useState('');
  const [forced, setForced] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [slow, setSlow] = useState(false);
  const [hintOverride, setHintOverride] = useState<boolean | null>(null);
  const [reasonExpanded, setReasonExpanded] = useState(false);
  const [full, setFull] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  const sourceUrl = asset.preview_url ?? '';
  const frameUrl = probe?.url || sourceUrl;
  // 外链新窗口统一走站内 /go/:id 中转，由服务端记一次浏览再跳原地址；
  // 站内 /raw 直链则保持原样（服务端会直接计数）。
  const openUrl = /^https?:\/\//i.test(sourceUrl) ? withShare(`/go/${asset.id}`) : sourceUrl;

  const runProbe = (force = false) => {
    setChecking(true);
    setProbeErr('');
    api
      .embedProbe(asset.id, force)
      .then((r) => {
        setProbe(r);
        setHintOverride(null);
      })
      .catch((e: Error) => setProbeErr(e.message))
      .finally(() => setChecking(false));
  };

  useEffect(() => {
    setProbe(null);
    setForced(false);
    setFrameLoaded(false);
    setSlow(false);
    setReasonExpanded(false);
    runProbe(false);
    // 改了嵌入地址 / 内嵌方式后重新探测
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset.id, asset.embed_url, asset.embed_mode]);

  useEffect(() => {
    const onChange = () => setFull(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  // 混合内容：HTTPS 页面里嵌 HTTP 网页会被浏览器直接拦掉
  const mixedContent = window.location.protocol === 'https:' && /^http:\/\//i.test(frameUrl);
  const blocked = Boolean(frameUrl) && !forced && (
    mixedContent ||
    (probe !== null && !probe.allowed)
  );
  const showFrame = Boolean(frameUrl) && !blocked;

  useEffect(() => {
    if (!showFrame || frameLoaded) {
      setSlow(false);
      return;
    }
    const t = window.setTimeout(() => setSlow(true), 6000);
    return () => window.clearTimeout(t);
  }, [showFrame, frameLoaded, reloadKey]);

  const reason = mixedContent
    ? T('当前站点是 HTTPS，浏览器会阻止在页面里加载 HTTP 内容。请把链接换成 https 地址。')
    : probe?.reason || T('该网页暂不支持在此处内嵌预览。');
  const hint = probe?.hint || T('若下方预览空白，多半是对方站点要求登录或限制了第三方 Cookie，点「新窗口打开」即可正常查看。');
  const needsHint = Boolean(
    probe && (probe.vendor === 'feishu' || probe.kind === 'login' || probe.suppressed || probe.kind === 'network' || probe.kind === 'unknown'),
  );
  const hintVisible = hintOverride === null ? needsHint : hintOverride;

  const sameOrigin = (() => {
    try {
      return new URL(frameUrl, window.location.href).origin === window.location.origin;
    } catch {
      return false;
    }
  })();
  // 跨域页面必须允许 same-origin，否则飞书 / 在线文档这类要登录、要 Cookie 的页面会白屏；
  // 同源地址则刻意不给，避免被嵌入的内容碰到主站会话。
  const sandbox = sameOrigin
    ? 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads'
    : 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-presentation';

  const refresh = () => {
    setFrameLoaded(false);
    setSlow(false);
    setReloadKey((k) => k + 1);
  };

  const toggleFull = async () => {
    const el = wrapRef.current;
    if (!el) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await el.requestFullscreen();
    } catch {
      /* 浏览器不支持时忽略，布局本身仍可最大化 */
    }
  };

  return (
    <div className={`embed-frame${full ? ' is-full' : ''}`} ref={wrapRef}>
      <div className="embed-toolbar">
        <span className={`embed-state${blocked ? ' blocked' : ''}`}>{blocked ? T('无法内嵌') : T('内嵌预览')}</span>
        <span className="embed-host mono" title={frameUrl}>{hostLabel(frameUrl)}</span>
        {checking && <span className="small faint">· {T('正在检测…')}</span>}
        {probe?.suppressed && <span className="small embed-warn">· {T('对方可能拒绝嵌入，已按你的设置强制显示')}</span>}
        <div className="spacer" />
        {showFrame && (
          <button className="ghost-btn" onClick={() => setHintOverride(!hintVisible)} title={T('查看内嵌说明')}>
            {hintVisible ? T('收起说明') : T('预览说明')}
          </button>
        )}
        <button className="ghost-btn" onClick={refresh} disabled={!showFrame}>{T('刷新')}</button>
        <button className="ghost-btn" onClick={() => void toggleFull()}>{full ? T('退出全屏') : T('全屏')}</button>
        <a className="ghost-btn" href={openUrl} target="_blank" rel="noreferrer">{T('新窗口打开')}</a>
      </div>

      {showFrame && hintVisible && (
        <div className="embed-hintbar">
          <span className="small">{hint}</span>
          <div className="spacer" />
          <button className="ghost-btn" onClick={() => runProbe(true)} disabled={checking}>{T('重新检测')}</button>
          <button className="ghost-btn" onClick={() => setHintOverride(false)}>{T('收起')}</button>
        </div>
      )}

      {/* 不能内嵌时，把说明与「新窗口打开」入口放在预览区顶部，避免用户滚到页面底部才看到 */}
      {!showFrame && (
        <div className="embed-blocked">
          <div className="embed-blocked-icon" aria-hidden="true">
            <svg width="34" height="34" viewBox="0 0 40 40" fill="none" stroke="currentColor" strokeWidth="1.6">
              <rect x="4" y="7" width="32" height="26" rx="3" />
              <path d="M4 14h32M10 10.5h.01M14 10.5h.01" />
              <path d="M15 24l10-6M15 18l10 6" strokeLinecap="round" />
            </svg>
          </div>
          <h3>{T('这个网页不能被直接内嵌')}</h3>
          {/* 跳转入口置顶：不能内嵌时用户第一件事就是打开原链接，不能让它排在长篇原因之后 */}
          <div className="embed-blocked-actions">
            <a className="primary-btn" href={openUrl} target="_blank" rel="noreferrer">{T('新窗口打开原链接 ↗')}</a>
            {probe?.mode !== 'never' && probe?.kind !== 'unsafe' && (
              <button className="ghost-btn" onClick={() => setForced(true)}>{T('仍然尝试内嵌')}</button>
            )}
            {isAdmin && <Link className="ghost-btn" to={withShare('/admin')}>{T('去后台配置嵌入地址')}</Link>}
          </div>
          <p className={`embed-reason${reasonExpanded ? '' : ' collapsed'}`}>{reason}</p>
          {reason.length > 120 && (
            <button className="reason-toggle" onClick={() => setReasonExpanded((v) => !v)}>
              {reasonExpanded ? T('收起原因') : T('展开完整原因')}
            </button>
          )}
          <p className="small faint embed-blocked-hint">{hint}</p>
          <div className="embed-howto">
            <b>{T('想让它能内嵌，三条路：')}</b>
            <div>{T('① 该平台若提供官方「嵌入链接 / iframe 地址」，把它填到登记表单或后台编辑里的「内嵌预览地址」；')}</div>
            <div>{T('② 内容在自己站点时，让站点去掉 X-Frame-Options 或放宽 CSP frame-ancestors；')}</div>
            <div>{T('③ 或者就保持现在这样，点「新窗口打开」——链接内容不受任何影响。')}</div>
            <div className="small faint" style={{ marginTop: 8 }}>
              {T('飞书云文档：把分享权限设为「互联网上获得链接的人可阅读」再登记；内部文档需要登录，浏览器常拦截 iframe 的第三方 Cookie，预览空白时请用新窗口打开。')}
            </div>
          </div>
          <div className="small faint mono embed-url">{frameUrl}</div>
        </div>
      )}
      {showFrame && (
        <div className="embed-stage">
          {!frameLoaded && !slow && (
            <div className="embed-loading">
              <div className="embed-spinner" />
              <div>{T('正在加载网页…')}</div>
            </div>
          )}
          {!frameLoaded && slow && (
            <div className="embed-slowbar small">
              {T('网页加载较慢，可能是对方站点要求登录或限制了内嵌。可以直接点右上角「新窗口打开」。')}
            </div>
          )}
          <iframe
            key={reloadKey}
            src={frameUrl}
            title={asset.title}
            sandbox={sandbox}
            allow="fullscreen; autoplay; clipboard-read; clipboard-write; encrypted-media"
            referrerPolicy="no-referrer"
            onLoad={() => setFrameLoaded(true)}
          />
        </div>
      )}
      {probeErr && <div className="embed-probe-err small">{T('自动检测失败（{err}），已直接尝试内嵌；预览空白请点「新窗口打开」。', { err: probeErr })}</div>}
    </div>
  );
}
