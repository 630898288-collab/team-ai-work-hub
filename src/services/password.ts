import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { db } from '../db.js';
import { dataDir } from '../paths.js';
import { appendSetCookie } from './cookies.js';

/**
 * 成果级访问密码。
 *
 * 设计约束：
 *  1) 校验只认 scrypt 哈希；为了「复制分享链接时自动带密码」，另存一份 AES-GCM 密文，
 *     仅创建者/管理员可通过受控接口取回明文。库里没有可直接读出的密码。
 *  2) 解锁状态用服务端签名 Cookie，按成果粒度记录，并绑定 password_at 版本号：
 *     重置密码后所有旧 Cookie 立即失效，不需要回收浏览器。
 *  3) 所有内容出口都必须过同一道闸门：详情 API、/raw、/go、/dl、embed 探测、浏览计数。
 *     只拦详情页是没用的 —— 别人转发 /raw 直链就能绕过去。
 *  4) 创建者与管理员对自己可见的成果免输密码（密码是给被分享者用的）；
 *     其他访客仍走密码门。判定集中在 canPassGate，避免各出口口径分叉。
 */

const COOKIE = 'hub_pw';
const TTL_MS = 7 * 24 * 3600 * 1000;
const SECRET_FILE = path.join(dataDir, 'unlock-secret');
let cachedSecret: Buffer | null = null;

/** 签名密钥落在数据目录（线上项目目录之外），重新部署不会导致已解锁的同事被踢出 */
function secret(): Buffer {
  if (cachedSecret) return cachedSecret;
  let hex = '';
  try {
    hex = fs.readFileSync(SECRET_FILE, 'utf8').trim();
  } catch {
    /* 首次启动 */
  }
  if (!/^[0-9a-f]{64}$/i.test(hex)) {
    hex = crypto.randomBytes(32).toString('hex');
    try {
      fs.writeFileSync(SECRET_FILE, hex, { mode: 0o600 });
    } catch {
      /* 只读文件系统时退到进程内随机密钥：重启后需重新输密码，不影响发布与存储 */
    }
  }
  cachedSecret = Buffer.from(hex, 'hex');
  return cachedSecret;
}

// 去掉 0/O/1/I/L 这些容易看错或抄错的字符：密码要能口头转述、能在聊天里直接发
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function generatePassword(): string {
  let out = '';
  for (let i = 0; i < 8; i += 1) out += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return out;
}

export function hashPassword(plain: string): string {
  const salt = crypto.randomBytes(16);
  const dk = crypto.scryptSync(plain, salt, 32);
  return `scrypt$${salt.toString('hex')}$${dk.toString('hex')}`;
}

export function verifyPassword(plain: string, stored?: string | null): boolean {
  if (!stored) return false;
  const [alg, saltHex, hashHex] = stored.split('$');
  if (alg !== 'scrypt' || !saltHex || !hashHex) return false;
  try {
    const expected = Buffer.from(hashHex, 'hex');
    const dk = crypto.scryptSync(plain, Buffer.from(saltHex, 'hex'), expected.length);
    return expected.length === dk.length && crypto.timingSafeEqual(dk, expected);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ *
 * 密码密文（仅用于创建者/管理员复制带密码的分享文案）
 * ------------------------------------------------------------------ */

/** 从既有签名密钥派生独立的加密子密钥，避免 HMAC 与 AES 共用同一把钥匙 */
function cipherKey(): Buffer {
  return crypto.createHmac('sha256', secret()).update('password-cipher-v1').digest();
}

/** AES-256-GCM：v1.<iv>.<tag>.<ciphertext>，全部 base64url */
export function encryptPassword(plain: string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', cipherKey(), iv);
  const out = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64url')}.${c.getAuthTag().toString('base64url')}.${out.toString('base64url')}`;
}

/** 取回密码明文；旧数据无密文或密钥更换后返回 null，调用方需降级为纯链接 */
export function decryptPassword(stored?: string | null): string | null {
  if (!stored) return null;
  const parts = stored.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const body = Buffer.from(parts[3], 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', cipherKey(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(body), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ *
 * 发布时设置密码
 * ------------------------------------------------------------------ */

export type PasswordSetting =
  | { mode: 'keep' }
  | { mode: 'generate' }
  | { mode: 'set'; password: string }
  | { mode: 'clear' };

const TRUE = new Set(['1', 'true', 'yes', 'on', 'y']);
const FALSE = new Set(['0', 'false', 'no', 'off']);

/**
 * 区分「没传」与「显式关」很重要：覆盖升级时调用方通常不会带密码字段，
 * 必须保留原密码，否则每发一个新版本就把已分享出去的密码清掉。
 */
export function parsePasswordSetting(get: (k: string) => unknown): PasswordSetting {
  const custom = get('password');
  if (custom !== undefined && custom !== null && String(custom).trim()) {
    const p = String(custom).trim();
    if (p.length < 4) throw new Error('访问密码至少 4 位');
    if (p.length > 64) throw new Error('访问密码最多 64 位');
    return { mode: 'set', password: p };
  }
  const raw = get('password_protect');
  if (raw === undefined || raw === null || String(raw).trim() === '') return { mode: 'keep' };
  const v = String(raw).trim().toLowerCase();
  if (TRUE.has(v)) return { mode: 'generate' };
  if (FALSE.has(v)) return { mode: 'clear' };
  return { mode: 'keep' };
}

export type PasswordResult = {
  passwordProtected: boolean;
  /** 明文仅本次返回；库里只有哈希 */
  accessPassword: string | null;
  generated: boolean;
  /** 已有密码、本次未轮换（覆盖升级时保持共享密码不变） */
  kept: boolean;
  cleared: boolean;
};

export function applyPassword(assetId: string, setting: PasswordSetting): PasswordResult {
  const row = db
    .prepare('SELECT password_protected, password_hash, password_cipher FROM assets WHERE id = ?')
    .get(assetId) as { password_protected: number; password_hash: string | null; password_cipher: string | null } | undefined;
  if (!row) {
    return { passwordProtected: false, accessPassword: null, generated: false, kept: false, cleared: false };
  }
  const already = Boolean(row.password_protected) && Boolean(row.password_hash);
  if (setting.mode === 'keep') {
    return { passwordProtected: already, accessPassword: null, generated: false, kept: true, cleared: false };
  }
  if (setting.mode === 'clear') {
    db.prepare('UPDATE assets SET password_protected = 0, password_hash = NULL, password_at = NULL, password_cipher = NULL WHERE id = ?')
      .run(assetId);
    return { passwordProtected: false, accessPassword: null, generated: false, kept: false, cleared: true };
  }
  // 再次说「要密码」不等于「换一个新密码」：静默轮换会让已经发出去的密码立刻作废。
  // 需要换密码走管理员的 regenerate 接口，是显式动作。
  if (setting.mode === 'generate' && already) {
    return { passwordProtected: true, accessPassword: null, generated: false, kept: true, cleared: false };
  }
  const plain = setting.mode === 'set' ? setting.password : generatePassword();
  const at = new Date().toISOString();
  db.prepare('UPDATE assets SET password_protected = 1, password_hash = ?, password_at = ?, password_cipher = ? WHERE id = ?')
    .run(hashPassword(plain), at, encryptPassword(plain), assetId);
  return {
    passwordProtected: true,
    accessPassword: plain,
    generated: setting.mode === 'generate',
    kept: false,
    cleared: false,
  };
}

/** 发布链路共用的入口：从请求字段解析意图并落到 assets 表，返回一次性明文密码 */
export function applyPublishPassword(assetId: string, fields: Record<string, any>): PasswordResult {
  return applyPassword(assetId, parsePasswordSetting((k) => fields[k]));
}

/** 写库之前先校验自定义密码是否合法，避免「内容已入库、密码却没设上」 */
export function validatePasswordFields(fields: Record<string, any>): string | null {
  try {
    parsePasswordSetting((k) => fields?.[k]);
    return null;
  } catch (e) {
    return String((e as Error).message ?? e);
  }
}

/**
 * 管理端改密码：清除 / 自定义 / 重新生成。
 * 与发布链路的 applyPassword 不同——这里 set/regenerate 无论当前是否已有密码都强制轮换，
 * 并写入新的 password_at 让已发出的解锁 Cookie 立即失效。管理员与归属用户共用此函数，
 * 避免两个入口各写一份 SQL 造成行为分叉。
 */
export function manageAssetPassword(
  assetId: string,
  action: string,
  customPassword?: string,
): { ok: boolean; error?: string; accessPassword: string | null; passwordProtected: boolean } {
  const exists = db.prepare('SELECT id FROM assets WHERE id = ?').get(assetId);
  if (!exists) return { ok: false, error: '不存在', accessPassword: null, passwordProtected: false };

  if (action === 'clear') {
    db.prepare('UPDATE assets SET password_protected = 0, password_hash = NULL, password_at = NULL, password_cipher = NULL WHERE id = ?')
      .run(assetId);
    return { ok: true, accessPassword: null, passwordProtected: false };
  }

  let plain: string;
  if (action === 'set') {
    const p = String(customPassword ?? '').trim();
    if (p.length < 4 || p.length > 64) {
      return { ok: false, error: '访问密码需为 4-64 位', accessPassword: null, passwordProtected: false };
    }
    plain = p;
  } else if (action === 'regenerate') {
    plain = generatePassword();
  } else {
    return { ok: false, error: '不支持的操作', accessPassword: null, passwordProtected: false };
  }

  db.prepare('UPDATE assets SET password_protected = 1, password_hash = ?, password_at = ?, password_cipher = ? WHERE id = ?')
    .run(hashPassword(plain), new Date().toISOString(), encryptPassword(plain), assetId);
  return { ok: true, accessPassword: plain, passwordProtected: true };
}

/* ------------------------------------------------------------------ *
 * 解锁凭证（签名 Cookie）
 * ------------------------------------------------------------------ */

type Grant = { g: Record<string, string>; e: number };

function readCookie(req: FastifyRequest, name: string): string {
  const raw = req.headers.cookie ?? '';
  const hit = raw.split(';').map((s) => s.trim()).find((s) => s.startsWith(`${name}=`));
  if (!hit) return '';
  try {
    return decodeURIComponent(hit.slice(name.length + 1));
  } catch {
    return '';
  }
}

function sign(payload: string): string {
  return crypto.createHmac('sha256', secret()).update(payload).digest('base64url');
}

function readGrant(req: FastifyRequest): Grant | null {
  const raw = readCookie(req, COOKIE);
  if (!raw) return null;
  const [payload, sig] = raw.split('.');
  if (!payload || !sig) return null;
  const a = Buffer.from(sig);
  const b = Buffer.from(sign(payload));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const g = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Grant;
    if (!g || typeof g.e !== 'number' || g.e < Date.now() || !g.g || typeof g.g !== 'object') return null;
    return g;
  } catch {
    return null;
  }
}

/** 已解锁 = 签名有效 + 这条成果的版本号与签发时一致（重置密码后旧凭证作废） */
export function isUnlocked(req: FastifyRequest, row: any): boolean {
  if (!row?.password_protected) return true;
  const g = readGrant(req);
  if (!g) return false;
  return g.g[row.id] != null && g.g[row.id] === String(row.password_at ?? '');
}

/**
 * 统一闸门：创建者（owner_id 命中）与管理员对自己可见的成果免输密码。
 * 所有内容出口都调用它，确保前台/直链/embed 口径完全一致。
 * 注意 ADMIN 免密仅针对已授权访问的成果；隐藏/删除仍由各出口自身的可见性判定处理。
 */
export function canPassGate(req: FastifyRequest, row: any, user?: { id: string; role: 'admin' | 'member' } | null): boolean {
  if (!row?.password_protected) return true;
  if (user && (user.role === 'admin' || (Boolean(row.owner_id) && row.owner_id === user.id))) return true;
  return isUnlocked(req, row);
}

export function grantUnlock(req: FastifyRequest, reply: FastifyReply, row: any): void {
  const g = readGrant(req) ?? { g: {}, e: 0 };
  g.e = Date.now() + TTL_MS;
  // Cookie 不能无限变长：只保留最近 40 条解锁记录，超出按插入顺序淘汰
  const keys = Object.keys(g.g);
  if (keys.length >= 40) for (const k of keys.slice(0, keys.length - 39)) delete g.g[k];
  g.g[row.id] = String(row.password_at ?? '');
  const payload = Buffer.from(JSON.stringify(g)).toString('base64url');
  appendSetCookie(reply, `${COOKIE}=${payload}.${sign(payload)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${TTL_MS / 1000}`);
}

/** 简单爆破防护：同一 IP 对同一成果 60 秒内连续错 8 次就暂停校验 */
const failures = new Map<string, { n: number; reset: number }>();
function failKey(req: FastifyRequest, id: string): string {
  const ip = String(req.headers['x-forwarded-for'] ?? req.ip ?? '').split(',')[0].trim();
  return `${ip}|${id}`;
}
export function tooManyFailures(req: FastifyRequest, id: string): boolean {
  const rec = failures.get(failKey(req, id));
  return Boolean(rec && rec.reset > Date.now() && rec.n >= 8);
}
export function noteUnlockFailure(req: FastifyRequest, id: string): void {
  const key = failKey(req, id);
  const now = Date.now();
  const rec = failures.get(key);
  if (!rec || rec.reset <= now) failures.set(key, { n: 1, reset: now + 60_000 });
  else rec.n += 1;
}
export function clearUnlockFailures(req: FastifyRequest, id: string): void {
  failures.delete(failKey(req, id));
}

/* ------------------------------------------------------------------ *
 * 输出裁剪与响应
 * ------------------------------------------------------------------ */

/** 锁定态的列表卡片：只留「看得见但点不开」的元信息，绝不外泄原件地址与结构化正文 */
export function redactLocked<T extends Record<string, any>>(a: T): T {
  return {
    ...a,
    metadata: {},
    preview_url: null,
    external_url: undefined,
    embed_url: undefined,
    embed_mode: undefined,
    file_path: undefined,
    raw_text: undefined,
    password_hash: undefined,
    password_cipher: undefined,
  };
}

/** 任何响应都不该把哈希或密文带出去（密文只能通过受控接口取明文） */
export function stripPasswordSecret<T extends Record<string, any>>(a: T): T {
  return { ...a, password_hash: undefined, password_cipher: undefined };
}

export function lockedPayload(row: any) {
  return {
    code: 'password_required',
    error: '这条成果设置了访问密码，请输入密码后查看。',
    gate: {
      id: row.id,
      title: row.title,
      type: row.type,
      author: row.author,
      passwordAt: row.password_at ?? null,
    },
  };
}

/* ------------------------------------------------------------------ *
 * 新窗口直链的密码页（/raw、/go、/dl 共用）
 * ------------------------------------------------------------------ */

function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );
}

/** 只接受站内相对路径，避免把 next 变成开放跳转 */
export function safeNext(url: string): string {
  const u = String(url || '/').replace(/\\/g, '/');
  if (!u.startsWith('/') || u.startsWith('//')) return '/';
  return u;
}

/**
 * 独立 HTML 页：即使别人直接转发 /raw/:id 或 /go/:id，浏览器里也只能看到密码框。
 * 用 fetch + JSON（而不是 form 提交），省掉 formbody 解析器；密码页与解锁接口同源，无跨域问题。
 */
export function passwordPage(opts: { title: string; assetId: string; next: string }): string {
  const cfg = JSON.stringify({ id: opts.assetId, next: opts.next }).replace(/</g, '\\u003c');
  const title = escapeHtml(opts.title || '这条成果');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>需要访问密码 · ${title}</title>
<style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
background:#f6f7f9;color:#1f2328;font:14px/1.7 -apple-system,BlinkMacSystemFont,"Hiragino Sans GB","Segoe UI",sans-serif;padding:24px}
.box{width:100%;max-width:400px;background:#fff;border:1px solid #e5e7eb;border-radius:12px;
box-shadow:0 1px 2px rgba(16,24,40,.06),0 1px 3px rgba(16,24,40,.08);padding:30px 28px}
.lock{width:44px;height:44px;border-radius:12px;background:#eff4ff;color:#2563eb;display:flex;
align-items:center;justify-content:center;font-size:22px;margin-bottom:16px}
h1{font-size:17px;margin:0 0 6px}p{font-size:13px;color:#6b7280;margin:0 0 18px}
label{display:block;font-size:12px;color:#6b7280;margin-bottom:6px}input{width:100%;height:40px;padding:0 12px;
border:1px solid #d1d5db;border-radius:8px;font-size:15px;letter-spacing:2px;outline:none}
input:focus{border-color:#2563eb;box-shadow:0 0 0 3px #eff4ff}
button{width:100%;height:40px;margin-top:14px;border:0;border-radius:8px;background:#2563eb;color:#fff;
font-size:14px;cursor:pointer}button:disabled{opacity:.6;cursor:default}
.err{margin-top:12px;font-size:12px;color:#dc2626;min-height:18px}
.foot{margin-top:18px;font-size:11px;color:#9ca3af;line-height:1.6}
</style></head><body><div class="box"><div class="lock">🔒</div>
<h1>这条成果需要访问密码</h1><p>${title} · 输入发布者提供的密码后可查看或下载。</p>
<form id="f"><label for="p">访问密码</label><input id="p" type="password" autocomplete="current-password" autofocus required></form>
<button id="b" type="button">解锁并继续</button><div class="err" id="e"></div>
<div class="foot">密码由发布者设置；忘记密码请联系成果发布者或管理员重置。解锁状态在本浏览器保留 7 天。</div>
</div><script>
const C=${cfg};const form=document.getElementById('f'),input=document.getElementById('p'),
btn=document.getElementById('b'),err=document.getElementById('e');
async function go(){
  if(!input.value){err.textContent='请输入密码';return;}
  err.textContent='';btn.disabled=true;btn.textContent='验证中…';
  try{
    const u=new URL('/api/assets/'+encodeURIComponent(C.id)+'/unlock',location.origin);
    const sc=new URLSearchParams(location.search).get('sharecode');if(sc)u.searchParams.set('sharecode',sc);
    const r=await fetch(u.toString(),{method:'POST',credentials:'same-origin',
      headers:{'content-type':'application/json'},body:JSON.stringify({password:input.value})});
    if(r.ok){location.replace(C.next);return;}
    let msg='密码不正确，请重试。';try{const j=await r.json();if(j.error)msg=j.error;}catch(e){}
    err.textContent=msg;input.select();
  }catch(e){err.textContent='网络异常，请稍后重试。';}
  finally{btn.disabled=false;btn.textContent='解锁并继续';}
}
form.addEventListener('submit',(e)=>{e.preventDefault();go();});btn.addEventListener('click',go);
</script></body></html>`;
}
