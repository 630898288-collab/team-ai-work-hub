import { useEffect, useRef, useState } from 'react';
import { api, type Asset, type PasswordGateInfo } from '../api';
import { copyText } from '../share';
import { useLang, useT } from '../i18n';

/**
 * 详情页的密码门。服务端对 /api/assets/:id 返回 401 + gate 时渲染，
 * 解锁成功后直接拿接口回带的完整成果对象，不必再发一次详情请求。
 * 新窗口打开的 /raw、/go、/dl 由服务端给独立 HTML 密码页，不走这个组件。
 */
export default function PasswordGate({
  assetId,
  gate,
  onUnlocked,
  onBack,
}: {
  assetId: string;
  gate: PasswordGateInfo | null;
  onUnlocked: (a: Asset) => void;
  onBack: () => void;
}) {
  const T = useT();
  const { lang } = useLang();
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = async () => {
    if (busy || !password.trim()) return;
    setBusy(true);
    setErr('');
    try {
      const r = await api.unlock(assetId, password);
      onUnlocked(r.asset);
    } catch (e: any) {
      setErr(e?.message ?? T('密码不正确，请重试'));
      inputRef.current?.select();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pw-gate-wrap">
      <div className="pw-gate">
        <div className="pw-gate-icon">🔒</div>
        <h2>{T('这条成果需要访问密码')}</h2>
        <p className="pw-gate-sub">
          {T('{title} · 由发布者设置，输入密码后可查看内容、下载安装包或打开原件。', { title: gate?.title || T('该成果') })}
        </p>
        <label htmlFor="pw-input">{T('访问密码')}</label>
        <input
          ref={inputRef}
          id="pw-input"
          type="password"
          autoComplete="current-password"
          value={password}
          disabled={busy}
          placeholder={T('请输入发布者提供的密码')}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submit();
          }}
        />
        {err && <div className="pw-gate-err">{err}</div>}
        <button className="primary-btn pw-gate-btn" disabled={busy || !password.trim()} onClick={() => void submit()}>
          {busy ? T('验证中…') : T('解锁并查看')}
        </button>
        <div className="pw-gate-foot">
          {T('解锁状态在本浏览器保留 7 天。忘记密码请联系发布者{author}或管理员重置。', {
            author: gate?.author ? (lang === 'en' ? ` (${gate.author})` : `（${gate.author}）`) : '',
          })}
          <br />
          {T('新窗口打开、转发的直链同样需要密码。')}
        </div>
        <button className="ghost-btn pw-gate-back" onClick={onBack}>← {T('返回首页')}</button>
      </div>
    </div>
  );
}

/** 发布成功后的密码展示：明文只出现这一次，关掉窗口就再也查不到 */
export function IssuedPasswordPanel({
  password,
  kept,
  note,
  onDone,
}: {
  password: string | null;
  kept?: boolean;
  note?: string;
  onDone: () => void;
}) {
  const T = useT();
  const [copied, setCopied] = useState(false);
  return (
    <div className="pw-issued">
      <div className="pw-issued-icon">✅</div>
      <h3>{T('已发布到共享台')}</h3>
      {note && <p className="pw-issued-hint">{note}</p>}
      {password ? (
        <>
          <p>{T('本次生成的访问密码如下。请立即复制保存 —— 服务端只存哈希，关掉后就查不到了。')}</p>
          <div className="pw-issued-code">
            <code>{password}</code>
            <button
              className="ghost-btn"
              onClick={async () => {
                const ok = await copyText(password);
                if (!ok) {
                  window.prompt(T('自动复制失败，请手动复制：'), password);
                  return;
                }
                setCopied(true);
                window.setTimeout(() => setCopied(false), 2000);
              }}
            >
              {copied ? `✓ ${T('已复制')}` : T('复制密码')}
            </button>
          </div>
          <p className="pw-issued-hint">
            {T('同事打开详情页、新窗口直链或下载链接时都需要输入这个密码。忘记时管理员可在后台重新生成，旧密码立即失效。')}
          </p>
        </>
      ) : kept ? (
        <p>{T('这条成果此前已设密码，本次覆盖升级保持原密码不变，无需重新通知同事。')}</p>
      ) : (
        <p>{T('这条成果没有开启密码访问。')}</p>
      )}
      <button className="primary-btn" onClick={onDone}>{T('完成')}</button>
    </div>
  );
}
