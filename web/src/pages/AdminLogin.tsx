import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type Meta } from '../api';
import { DEFAULT_SITE, LogoIcon } from '../brand';
import { withShare } from '../share';

/**
 * 管理员独立登录页。
 * 与前台登录方式解耦：即便飞书凭证还没配好，管理员也能进来配置系统。
 */
export default function AdminLogin({ meta, onSuccess }: { meta: Meta; onSuccess: () => void }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const site = { ...DEFAULT_SITE, ...(meta.site ?? {}) };

  async function submit() {
    if (!username.trim() || !password) {
      setErr('请填写账号和密码');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      await api.adminLogin(username.trim(), password);
      await onSuccess();
      navigate(withShare('/admin'));
    } catch (e: any) {
      setErr(e?.message ?? '登录失败');
    }
    setBusy(false);
  }

  return (
    <div className="login-wrap">
      <div className="login-card">
        <div className="login-brand">
          <LogoIcon size={40} radius={11} />
        </div>
        <h2>管理员登录</h2>
        <p>{site.name} · 用管理员账号密码登录，可配置系统与管理成果</p>

        <input
          className="text-input"
          placeholder="管理员账号"
          value={username}
          autoComplete="username"
          onChange={(e) => setUsername(e.target.value)}
        />
        <input
          className="text-input"
          type="password"
          placeholder="管理员密码"
          value={password}
          autoComplete="current-password"
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !busy && submit()}
        />

        {err && <div className="alert">{err}</div>}

        <button className="primary-btn" style={{ width: '100%' }} disabled={busy} onClick={submit}>
          {busy ? '登录中…' : '登录'}
        </button>

        <Link className="ghost-btn" to={withShare('/')} style={{ display: 'block', textAlign: 'center', marginTop: 10 }}>
          返回{site.shortName}
        </Link>

        <div className="faint small" style={{ marginTop: 14, textAlign: 'center', lineHeight: 1.7 }}>
          默认账号密码见项目 <code>.env</code>（ADMIN_USERNAME / ADMIN_PASSWORD）
          <br />
          登录后可在「系统设置」中修改
        </div>
      </div>
    </div>
  );
}
