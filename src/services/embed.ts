import dns from 'node:dns/promises';
import net from 'node:net';
import { db } from '../db.js';

/**
 * 外链「框架式内嵌预览」的服务端探测。
 *
 * 浏览器能不能把对方页面装进 iframe，由对方响应头决定，前端无从读取（跨域）。
 * 所以由服务端先发一次请求，读 X-Frame-Options / CSP frame-ancestors，
 * 把「能嵌 / 不能嵌 / 为什么」告诉前台，避免给用户一块莫名其妙的空白 iframe。
 *
 * 安全边界：外链地址由用户登记，服务端代发请求等于开放了一个探测入口，
 * 因此这里做了私网地址拦截、DNS 解析校验、重定向逐跳校验、超时与限流。
 */

export type EmbedMode = 'auto' | 'always' | 'never';
export type EmbedKind =
  | 'ok'
  | 'xfo-deny'
  | 'xfo-sameorigin'
  | 'xfo-allowfrom'
  | 'csp'
  | 'login'
  | 'mixed'
  | 'unsafe'
  | 'network'
  | 'unknown'
  | 'never'
  | 'no-url'
  | 'redirect-loop';

export type EmbedResult = {
  /** 实际用于 iframe 的地址：自定义嵌入地址优先 */
  url: string;
  /** 原始外链，「新窗口打开」用这个 */
  sourceUrl: string;
  custom: boolean;
  mode: EmbedMode;
  allowed: boolean;
  /** 探测判定被拒，但用户指定了嵌入地址 / 强制内嵌，仍渲染 iframe */
  suppressed: boolean;
  kind: EmbedKind;
  reason: string;
  hint: string;
  vendor: 'feishu' | 'other';
  status: number | null;
  checkedAt: string;
  cached: boolean;
};

type Policy = { allowed: boolean; kind: EmbedKind; reason: string };

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const CACHE_TTL = 24 * 3600 * 1000;

/* ------------------------------ 响应头判定 ------------------------------ */

function headerObject(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((v, k) => {
    out[k.toLowerCase()] = v;
  });
  return out;
}

/** 把 CSP source / X-Frame-Options ALLOW-FROM 里的地址归一化成可比较的 host */
function hostOf(expr: string): string {
  return expr
    .trim()
    .toLowerCase()
    .replace(/'/g, '')
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .replace(/:\d+$/, '')
    .replace(/^\[|\]$/g, '')
    .replace(/^\*\./, '');
}

export function hostMatches(expr: string, ownHost: string): boolean {
  const e = hostOf(expr);
  const h = hostOf(ownHost);
  if (!e || !h || e === 'self') return false;
  return h === e || h.endsWith(`.${e}`);
}

function frameAncestors(csp: string): string[] | null {
  const dir = csp
    .split(';')
    .map((s) => s.trim())
    .find((s) => /^frame-ancestors\b/i.test(s));
  if (!dir) return null;
  return dir.replace(/^frame-ancestors\s+/i, '').trim().split(/\s+/).filter(Boolean);
}

/**
 * 纯函数，便于独立验证：只看响应头，得出「本站点能否把该页面装进 iframe」。
 * ownHost 是本成果台的 host（经反向代理 / 平台网关后可能与监听地址不同）。
 */
export function evaluateFramePolicy(headers: Record<string, string>, ownHost: string): Policy {
  const xfo = (headers['x-frame-options'] ?? '').trim();
  if (xfo) {
    const v = xfo.toLowerCase();
    if (v.includes('deny')) {
      return { allowed: false, kind: 'xfo-deny', reason: `对方站点返回 X-Frame-Options: ${xfo}，明确禁止被嵌入` };
    }
    if (v.includes('sameorigin')) {
      return {
        allowed: false,
        kind: 'xfo-sameorigin',
        reason: '对方站点返回 X-Frame-Options: SAMEORIGIN，只允许它自己站内嵌入',
      };
    }
    if (v.startsWith('allow-from') && !hostMatches(v.slice('allow-from'.length), ownHost)) {
      return { allowed: false, kind: 'xfo-allowfrom', reason: `对方站点只允许 ${xfo} 指定的站点嵌入` };
    }
  }
  const ancestors = frameAncestors(headers['content-security-policy'] ?? '');
  if (ancestors?.length) {
    if (ancestors.some((s) => s.toLowerCase() === "'none'")) {
      return { allowed: false, kind: 'csp', reason: "对方站点的 CSP frame-ancestors 'none' 禁止任何外站嵌入" };
    }
    if (!ancestors.includes('*') && !ancestors.some((s) => hostMatches(s, ownHost))) {
      return {
        allowed: false,
        kind: 'csp',
        reason: `对方站点的 CSP frame-ancestors 只允许 ${ancestors.join(' ')} 嵌入`,
      };
    }
  }
  return { allowed: true, kind: 'ok', reason: '未检测到禁止嵌入的响应头，可以直接内嵌预览' };
}

/* ------------------------------ SSRF 防护 ------------------------------ */

/** 私网 / 回环 / 链路本地 / 保留地址一律拒绝，避免借探测接口打内网 */
export function isBlockedIp(ip: string): boolean {
  const v4 = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 192 && b === 0) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    return false;
  }
  const v6 = ip.toLowerCase();
  if (v6 === '::' || v6 === '::1' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80')) return true;
  if (v6.startsWith('::ffff:')) return isBlockedIp(v6.slice(7));
  return false;
}

/** 系统 DNS 在某些域名上会挂几十秒，探测接口不能跟着一起挂 */
function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(msg)), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

export async function assertPublicUrl(raw: string): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('链接地址格式不正确');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('只允许 http / https 链接');
  if (u.username || u.password) throw new Error('链接地址不允许带账号密码');
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || /\.(local|internal|localhost)$/.test(host)) {
    throw new Error('不允许探测本机或内网地址');
  }
  if (net.isIP(host)) {
    if (isBlockedIp(host)) throw new Error('不允许探测私网 / 回环地址');
    return u;
  }
  let addrs: Array<{ address: string }>;
  try {
    addrs = await withTimeout(dns.lookup(host, { all: true }), 3000, '域名解析超时');
  } catch {
    throw new Error('域名解析失败，暂时无法判断能否内嵌');
  }
  if (!addrs.length || addrs.some((a) => isBlockedIp(a.address))) {
    throw new Error('该域名解析到私网地址，不允许探测');
  }
  return u;
}

/* ------------------------------ 探测与缓存 ------------------------------ */

const RATE = new Map<string, number[]>();
/** 每个账号每分钟最多 60 次探测（浏览式操作够用），避免被当成免费探测服务 */
export function rateLimited(key: string): boolean {
  const now = Date.now();
  const arr = (RATE.get(key) ?? []).filter((t) => now - t < 60_000);
  if (arr.length >= 60) {
    RATE.set(key, arr);
    return true;
  }
  arr.push(now);
  RATE.set(key, arr);
  return false;
}

async function fetchOnce(u: URL): Promise<Response> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(u, {
      method: 'GET',
      redirect: 'manual',
      signal: ctl.signal,
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
    });
    // 只要响应头；立刻丢弃 body，避免把对方整页内容拉回来
    try {
      await res.body?.cancel();
    } catch {
      /* 已关闭的连接忽略 */
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

export function vendorOf(raw: string): 'feishu' | 'other' {
  try {
    const h = new URL(raw).hostname.toLowerCase();
    return /(^|\.)(feishu\.cn|larksuite\.com|feishucdn\.com)$/.test(h) ? 'feishu' : 'other';
  } catch {
    return 'other';
  }
}

function hints(kind: EmbedKind, allowed: boolean, vendor: 'feishu' | 'other', reason: string): string {
  if (vendor === 'feishu' && kind === 'login') {
    return '飞书文档需要登录。浏览器常会拦截 iframe 里的第三方 Cookie，内嵌可能白屏；建议把文档权限设为「互联网上获得链接的人可阅读」，或直接点「新窗口打开」。';
  }
  if (vendor === 'feishu') {
    return '飞书云文档：请把分享权限设为「互联网上获得链接的人可阅读」；公司内部文档在 iframe 里可能因第三方 Cookie 限制无法登录，预览空白时请点「新窗口打开」。若用飞书开放平台的云文档组件，可把官方嵌入地址填到「内嵌预览地址」。';
  }
  if (kind === 'unsafe') {
    return '出于安全考虑，服务端不会替你探测这个地址（内网 / 非网页协议）。请换成公开的 http/https 网页地址，或直接点「新窗口打开」。';
  }
  if (!allowed && ['xfo-deny', 'xfo-sameorigin', 'xfo-allowfrom', 'csp'].includes(kind)) {
    return `对方站点禁止被其他网页嵌入（${reason}）。可以点「新窗口打开」，或把该平台提供的官方嵌入链接填到后台的「内嵌预览地址」；也可以点「仍然尝试内嵌」碰碰运气。`;
  }
  if (kind === 'network' || kind === 'unknown' || kind === 'redirect-loop') {
    return '服务端这次没能确认对方是否允许嵌入，已按「可以尝试」处理。若下方一直空白，请点「新窗口打开」。';
  }
  if (kind === 'login') {
    return '该地址需要登录。内嵌页面里的登录常受第三方 Cookie 限制，预览空白时请点「新窗口打开」。';
  }
  return '若下方预览空白，多半是对方站点要求登录或限制了第三方 Cookie，点「新窗口打开」即可正常查看。';
}

type Stored = { allowed: number; kind: string; reason: string; status: number | null; checked_at: string };

function readCache(url: string): EmbedResult | null {
  const r = db.prepare('SELECT * FROM embed_checks WHERE url = ?').get(url) as Stored | undefined;
  if (!r) return null;
  if (Date.now() - new Date(r.checked_at).getTime() > CACHE_TTL) return null;
  const kind = r.kind as EmbedKind;
  const allowed = Boolean(r.allowed);
  return {
    url,
    sourceUrl: url,
    custom: false,
    mode: 'auto',
    allowed,
    suppressed: false,
    kind,
    reason: r.reason,
    hint: hints(kind, allowed, vendorOf(url), r.reason),
    vendor: vendorOf(url),
    status: r.status,
    checkedAt: r.checked_at,
    cached: true,
  };
}

function saveCache(url: string, p: Omit<EmbedResult, 'url' | 'sourceUrl' | 'custom' | 'mode' | 'suppressed' | 'cached'>) {
  db.prepare(
    `INSERT INTO embed_checks (url, allowed, kind, reason, status, checked_at) VALUES (?,?,?,?,?,?)
     ON CONFLICT(url) DO UPDATE SET allowed=excluded.allowed, kind=excluded.kind, reason=excluded.reason,
       status=excluded.status, checked_at=excluded.checked_at`,
  ).run(url, p.allowed ? 1 : 0, p.kind, p.reason, p.status, p.checkedAt);
}

export async function probeUrl(rawUrl: string, ownHost: string, force = false): Promise<EmbedResult> {
  if (!force) {
    const hit = readCache(rawUrl);
    if (hit) return hit;
  }
  const checkedAt = new Date().toISOString();
  const vendor = vendorOf(rawUrl);
  let p: Policy & { status: number | null };

  try {
    let cur = await assertPublicUrl(rawUrl);
    let res: Response | null = null;
    let loginRedirect = false;
    for (let i = 0; i < 3; i += 1) {
      if (i > 0) await assertPublicUrl(cur.href); // 重定向每一跳都重新校验
      res = await fetchOnce(cur);
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) {
        const next = new URL(loc, cur);
        if (/\/(login|passport|sso|signin|auth)\b|\b(login|signin)=/i.test(next.pathname + next.search)) {
          loginRedirect = true;
          break;
        }
        cur = next;
        continue;
      }
      break;
    }
    if (!res) {
      p = { allowed: true, kind: 'network', reason: '没有拿到对方站点的响应', status: null };
    } else if (loginRedirect) {
      p = { allowed: true, kind: 'login', reason: '该链接会跳转到登录页', status: res.status };
    } else if (res.status === 401 || res.status === 403) {
      p = { allowed: true, kind: 'login', reason: `对方站点返回 ${res.status}，需要登录或有访问限制`, status: res.status };
    } else if (res.status >= 300 && res.status < 400) {
      p = { allowed: true, kind: 'redirect-loop', reason: '重定向次数过多，未能确认对方的嵌入策略', status: res.status };
    } else {
      const policy = evaluateFramePolicy(headerObject(res.headers), ownHost);
      p = { ...policy, status: res.status };
    }
  } catch (e: any) {
    const msg = String(e?.message ?? e);
    // 只有「明确的策略拒绝」才禁止渲染；DNS 解析失败 / 网络不通只是「没确认」，按可尝试处理
    const unsafe = /只允许|私网|本机|内网|地址格式|账号密码/.test(msg);
    p = {
      allowed: !unsafe,
      kind: unsafe ? 'unsafe' : 'network',
      reason: msg,
      status: null,
    };
  }

  const core = {
    ...p,
    hint: hints(p.kind, p.allowed, vendor, p.reason),
    vendor,
    checkedAt,
    cached: false,
  };
  saveCache(rawUrl, core);
  return {
    url: rawUrl,
    sourceUrl: rawUrl,
    custom: false,
    mode: 'auto',
    suppressed: false,
    ...core,
  };
}

/** 按成果的登记配置决定 iframe 地址与是否渲染 */
export async function probeAsset(row: any, ownHost: string, force = false): Promise<EmbedResult> {
  const sourceUrl = String(row.external_url ?? '').trim();
  const customUrl = String(row.embed_url ?? '').trim();
  const rawMode = String(row.embed_mode ?? 'auto').trim();
  const mode: EmbedMode = rawMode === 'always' || rawMode === 'never' ? rawMode : 'auto';
  const custom = Boolean(customUrl);
  const url = customUrl || sourceUrl;
  const base = { url, sourceUrl, custom, mode };

  if (mode === 'never') {
    return {
      ...base,
      allowed: false,
      suppressed: false,
      kind: 'never',
      reason: '管理员把这条链接设为「不内嵌」，只在新窗口打开',
      hint: '如需改回内嵌预览，到后台「编辑元信息」把内嵌方式改成自动判断或始终内嵌。',
      vendor: vendorOf(sourceUrl),
      status: null,
      checkedAt: new Date().toISOString(),
      cached: false,
    };
  }
  if (!url) {
    return {
      ...base,
      allowed: false,
      suppressed: false,
      kind: 'no-url',
      reason: '这条成果没有外部链接地址',
      hint: '',
      vendor: 'other',
      status: null,
      checkedAt: new Date().toISOString(),
      cached: false,
    };
  }

  const probe = await probeUrl(url, ownHost, force);
  // 私网 / 非网页协议优先级最高：服务端不探测，也绝不把 iframe 指向它，
  // 否则等于借用户的浏览器去访问内网，和上面的 SSRF 防护自相矛盾。
  const unsafeTarget = probe.kind === 'unsafe';
  // 用户明确填了专用嵌入地址 / 选了「始终内嵌」→ 探测结果只作为提示，不阻止渲染
  const forceEmbed = !unsafeTarget && (custom || mode === 'always');
  return {
    ...base,
    ...probe,
    url,
    sourceUrl,
    custom,
    mode,
    allowed: unsafeTarget ? false : forceEmbed ? true : probe.allowed,
    suppressed: forceEmbed && !probe.allowed,
  };
}
