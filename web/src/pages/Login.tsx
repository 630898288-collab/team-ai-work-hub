import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type Meta } from '../api';
import { LogoIcon } from '../brand';
import { withShare, shareUrl, copyText, getShareCode } from '../share';
import { LangSwitch, useLang, useT } from '../i18n';
import { siteOf } from '../site';

export default function Login({ meta, onSuccess: _onSuccess }: { meta: Meta; onSuccess: () => void }) {
  const T = useT();
  const { lang } = useLang();
  const [params] = useSearchParams();
  const disabled = params.get('disabled') === '1';
  const feishuReady = meta.auth.feishuReady;
  const provider = meta.auth.provider;
  const site = siteOf(meta, lang);
  const [copied, setCopied] = useState(false);
  const code = getShareCode();

  // 免登录模式（本地调试用）时无需展示登录页
  if (provider === 'none') return null;

  return (
    <div className="login-wrap">
      <LangSwitch className="login-lang-switch" />
      <div className="login-card">
        <div className="login-brand">
          <LogoIcon size={44} radius={11} />
        </div>
        <h2>{site.name}</h2>
        <p>{T('{subtitle} · 飞书登录后可查看', { subtitle: site.subtitle })}</p>

        {disabled && <div className="alert">{T('该账号已被管理员停用，如需恢复请联系管理员。')}</div>}

        {feishuReady ? (
          <>
            <a
              className="primary-btn"
              href={withShare('/api/auth/feishu/start')}
              style={{ display: 'block', textAlign: 'center', marginTop: 18 }}
            >
              {T('使用飞书登录')}
            </a>
            <div className="faint small" style={{ marginTop: 8, textAlign: 'center' }}>
              {T('若飞书提示「暂无权限」，请联系管理员确认应用已发布并开放可用范围')}
            </div>
          </>
        ) : (
          <div className="banner" style={{ marginTop: 18 }}>
            <strong>{T('尚未配置飞书登录')}</strong>
            <div className="small" style={{ marginTop: 6 }}>
              {T('请联系管理员在「管理后台 → 系统设置」中填写飞书 App ID 与 App Secret。')}
            </div>
          </div>
        )}

        <div className="login-sep">{T('管理员')}</div>
        <Link className="ghost-btn" to="/admin/login" style={{ display: 'block', textAlign: 'center' }}>
          {T('管理员登录')}
        </Link>
        <div className="faint small" style={{ marginTop: 10, textAlign: 'center' }}>
          {T('用账号密码登录，用于配置系统与上传成果')}
        </div>

        {/* 转发提示：裸域名会被平台网关拦成「链接不完整」，必须发带分享码的完整地址 */}
        <div className="login-share">
          <div className="small faint">
            {T('转发给同事请用下面这个完整地址；只发域名会被网关提示「链接不完整」。')}
          </div>
          {code ? (
            <>
              <div className="mono small login-share-url">{shareUrl('/')}</div>
              <button
                className="ghost-btn"
                style={{ width: '100%', marginTop: 8 }}
                onClick={async () => {
                  const link = shareUrl('/');
                  const ok = await copyText(link);
                  if (!ok) {
                    window.prompt(T('自动复制失败，请手动复制完整地址：'), link);
                    return;
                  }
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 2000);
                }}
              >
                {copied ? `✓ ${T('已复制完整地址')}` : T('复制完整访问地址')}
              </button>
            </>
          ) : (
            <div className="small faint" style={{ marginTop: 6 }}>
              {T('应用尚未取到分享码，请联系管理员在「系统设置 → 分享码」里确认配置。')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** 供 App 调用：退出后回到未登录态 */
export function useLogout() {
  return async (onDone: () => void) => {
    await api.logout();
    onDone();
  };
}
