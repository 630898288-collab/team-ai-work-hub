/**
 * 线上部署的分享码透传工具。
 *
 * 平台网关（CloudStudio Gateway）要求首次访问必须带 ?sharecode=XXX，
 * 校验通过后下发 30 天的 __wb_rsc cookie；之后同浏览器不带码也能进。
 * 但「同事首次打开」没有这个 cookie，链接一旦丢码就会看到「链接不完整」403 页。
 *
 * 因此：站内所有跳转都要保留分享码（保证地址栏随时可复制），
 * 任何「复制链接」都必须复制带码的完整地址，而不是 iframe 的 /raw 直链。
 */

import { getLang } from './i18n';

const STORAGE_KEY = 'hub:sharecode';

function readFromUrl(): string {
  try {
    return new URLSearchParams(window.location.search).get('sharecode')?.trim() ?? '';
  } catch {
    return '';
  }
}

function storedCode(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY)?.trim() ?? '';
  } catch {
    return '';
  }
}

// 模块加载时把首访的分享码记下来，后续站内跳转即使丢了 query 也能补回
const bootCode = readFromUrl();
if (bootCode) {
  try {
    window.localStorage.setItem(STORAGE_KEY, bootCode);
  } catch {
    /* 隐私模式下忽略 */
  }
}

/**
 * 服务端下发的兜底分享码。
 * 管理员常用裸域名访问（网关 cookie 已建立），地址栏和 localStorage 从来没带过码，
 * 只靠「浏览器记忆」会生成无码链接，同事首次打开被网关 403 拦下。
 * 应用必须自己知道这个码，由 /api/meta 返回。
 */
let configuredCode = '';

/** 注入服务端配置的分享码，并顺手把码补回地址栏 */
export function configureShareCode(code: string): void {
  const c = (code ?? '').trim();
  if (!c) return;
  configuredCode = c;
  // 地址栏 / 本地已有码时不覆盖：以用户实际访问所用的分享码为准
  if (!readFromUrl() && !storedCode()) {
    try {
      window.localStorage.setItem(STORAGE_KEY, c);
    } catch {
      /* 隐私模式下忽略 */
    }
  }
  ensureShareInUrl();
}

/** 当前有效的分享码：地址栏 > 首访缓存 > 服务端配置 */
export function getShareCode(): string {
  return readFromUrl() || storedCode() || configuredCode;
}

/** 给站内路径补上分享码，供 react-router 的 navigate / Link to 使用 */
export function withShare(path: string): string {
  const code = getShareCode();
  if (!code) return path;
  return `${path}${path.includes('?') ? '&' : '?'}sharecode=${encodeURIComponent(code)}`;
}

/** 生成可直接发给同事的完整绝对链接 */
export function shareUrl(path: string): string {
  return window.location.origin + withShare(path);
}

/**
 * 百度网盘式分享文案：链接与密码一次复制。
 * 无密码时只给链接；密码为空但成果确实加密（旧数据）时给出明确提示，
 * 避免同事拿到一条打不开的链接而不知道原因。
 */
export function buildShareText(title: string, link: string, password: string | null, legacy?: boolean): string {
  const en = getLang() === 'en';
  const head = en ? `[${title || 'Shared resource'}] ${link}` : `【${title || '成果分享'}】${link}`;
  if (password) {
    return en
      ? `${head}\nPassword: ${password}\nOpen the link and enter the password to view.`
      : `${head}\n访问密码：${password}\n打开链接后输入密码即可查看。`;
  }
  if (legacy) {
    return en
      ? `${head}\n(Legacy encrypted item — ask the publisher to reset the password and share again.)`
      : `${head}\n（该成果为旧格式加密，请联系发布者重置密码后重新分享。）`;
  }
  return head;
}

/**
 * 把分享码补回地址栏。
 * 后端 302 重定向（飞书登录回调成功后 redirect('/')、账号停用 redirect('/?disabled=1')）
 * 都会丢掉 query，导致用户此时复制地址栏又拿到一条无码链接。
 * 用 replaceState 静默补回，不触发路由跳转、不影响页面状态。
 */
export function ensureShareInUrl(): void {
  if (typeof window === 'undefined') return;
  const code = getShareCode();
  if (!code) return;
  try {
    const u = new URL(window.location.href);
    if (u.searchParams.get('sharecode')) return;
    u.searchParams.set('sharecode', code);
    window.history.replaceState(window.history.state, '', u.toString());
  } catch {
    /* 非标准环境下忽略 */
  }
}

/** 老浏览器 / 无用户手势场景的同步兜底 */
function syncCopy(text: string): boolean {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

/**
 * 复制到剪贴板，带老浏览器兜底；返回是否成功。
 * clipboard API 在非安全上下文、权限被拒、或某些内嵌/自动化环境里可能既不 resolve 也不 reject，
 * 会让「点了没反应」。这里给它 1 秒超时，超时立刻走同步兜底，保证按钮一定有反馈。
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      const ok = await Promise.race([
        navigator.clipboard.writeText(text).then(() => true, () => false),
        new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), 1000)),
      ]);
      if (ok) return true;
    }
  } catch {
    /* 落到同步兜底 */
  }
  return syncCopy(text);
}
