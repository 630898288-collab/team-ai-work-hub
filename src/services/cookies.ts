import type { FastifyReply } from 'fastify';

/**
 * 追加一条 Set-Cookie。
 * Fastify 5 的 reply.header('set-cookie', value) 本身就对已存在的 set-cookie 做追加
 * （见 fastify/lib/reply.js），所以这里只负责去重，不要再手动拼数组——那会重复下发 cookie。
 * 登录响应同时要写会话 cookie，全局钩子里又写了匿名访客 cookie，两条都要保留。
 */
export function appendSetCookie(reply: FastifyReply, value: string) {
  const prev = reply.getHeader('set-cookie');
  const list = Array.isArray(prev) ? prev.map(String) : prev ? [String(prev)] : [];
  if (list.includes(value)) return;
  reply.header('set-cookie', value);
}
