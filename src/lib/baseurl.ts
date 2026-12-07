import { config } from '../config.js';

/**
 * 站点对外基址。本地跑用 localhost 即可；部署到线上（反向代理后）时域名是动态分配的，
 * 写死在配置里会生成错误的分享链接，因此优先从代理头推断。
 */
export function resolveBaseUrl(req: { headers: Record<string, unknown> }): string {
  const explicit = process.env.PUBLIC_BASE_URL;
  if (explicit) return explicit.replace(/\/$/, '');

  const first = (v: unknown) => String(v ?? '').split(',')[0].trim();
  const proto = first(req.headers['x-forwarded-proto']) || 'https';
  const host = first(req.headers['x-forwarded-host']) || first(req.headers['host']);
  if (host) return `${proto}://${host}`;

  return config.publicBaseUrl.replace(/\/$/, '');
}
