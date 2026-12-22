import { useEffect, useState } from 'react';
import type { Asset } from '../api';
import { copyText } from '../share';
import { t as translate, useLang, type Lang, type Vars } from '../i18n';

/**
 * 成果访问密码的确认 + 结果弹窗。
 * 不依赖 window.confirm：宿主浏览器/内置预览环境可能拦截原生弹窗，
 * 且列表页的成功提示固定在顶部，用户在表格行点击时看不到任何反馈。
 * fixedLang 用于后台页面：后台界面固定中文，不跟随前台的英文切换。
 */
export type PasswordAction = 'regenerate' | 'clear';
export type PasswordActionResult = { asset: Asset; accessPassword: string | null };
export type PasswordActionTarget = {
  id: string;
  title: string;
  action: PasswordAction;
  passwordProtected: boolean;
};

export default function PasswordActionDialog({
  target,
  runAction,
  onDone,
  onClose,
  fixedLang,
}: {
  target: PasswordActionTarget | null;
  runAction: (id: string, action: PasswordAction) => Promise<PasswordActionResult>;
  onDone: (r: PasswordActionResult) => void;
  onClose: () => void;
  fixedLang?: Lang;
}) {
  const { lang } = useLang();
  const L = fixedLang ?? lang;
  const T = (zh: string, vars?: Vars) => translate(zh, vars, L);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** undefined=确认阶段；null=取消密码成功；字符串=重置后的新密码 */
  const [issued, setIssued] = useState<string | null | undefined>(undefined);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!target) return;
    setBusy(false);
    setError('');
    setIssued(undefined);
    setCopied(false);
  }, [target]);

  if (!target) return null;

  const close = () => {
    if (!busy) onClose();
  };

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const r = await runAction(target.id, target.action);
      setIssued(r.accessPassword ?? null);
      onDone(r);
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  };

  const message = target.action === 'clear'
    ? T('取消「{title}」的访问密码？取消后任何人都能直接打开内容、下载与新窗口直链。', { title: target.title })
    : target.passwordProtected
      ? T('重新生成「{title}」的访问密码？旧密码和已经解锁的浏览器会立即失效，需要把新密码重新发出去。', { title: target.title })
      : T('为「{title}」设置访问密码？详情页、新窗口直链与下载都会要求输入密码。', { title: target.title });

  return (
    <div className="modal-mask" onClick={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="modal pw-action-modal" role="dialog" aria-modal="true" aria-label={T('访问密码操作')}>
        {issued === undefined ? (
          <>
            <h3>{target.action === 'clear' ? T('取消访问密码') : target.passwordProtected ? T('重置访问密码') : T('设置访问密码')}</h3>
            <p className="pw-action-text">{message}</p>
            {error && <div className="banner danger">{error}</div>}
            <div className="modal-actions">
              <button className="ghost-btn" disabled={busy} onClick={close}>{T('取消')}</button>
              <button className="primary-btn" disabled={busy} onClick={() => void confirm()}>
                {busy ? T('处理中…') : target.action === 'clear' ? T('确认取消') : T('确认生成')}
              </button>
            </div>
          </>
        ) : (
          <>
            <h3>{target.action === 'clear' ? T('已取消访问密码') : T('新访问密码已生成')}</h3>
            {target.action === 'clear' ? (
              <p className="pw-action-text">{T('「{title}」现在可以直接打开，内容、下载与新窗口直链都不再需要密码。', { title: target.title })}</p>
            ) : (
              <>
                <p className="pw-action-text">{T('请立即复制保存。服务端只存哈希，关掉弹窗后无法再次查看；旧密码与已解锁的浏览器立即失效。')}</p>
                <div className="pw-action-code">
                  <code>{issued}</code>
                  <button
                    className="ghost-btn"
                    onClick={async () => {
                      const ok = await copyText(issued ?? '');
                      if (!ok) {
                        window.prompt(T('自动复制失败，请手动复制：'), issued ?? '');
                        return;
                      }
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 2000);
                    }}
                  >
                    {copied ? `✓ ${T('已复制')}` : T('复制密码')}
                  </button>
                </div>
              </>
            )}
            <div className="modal-actions">
              <button className="primary-btn" onClick={onClose}>{T('完成')}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
