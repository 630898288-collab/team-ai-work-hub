import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { db } from '../db.js';
import { requireAccess } from '../auth.js';
import { probeAsset, rateLimited } from '../services/embed.js';
import { canPassGate, lockedPayload } from '../services/password.js';

/**
 * 只探测「已经登记在库里的成果」，不开放任意 URL 探测入口：
 * 既够前台详情页用，也把服务端代发请求的风险收在本站数据范围内。
 */
export async function embedRoutes(app: FastifyInstance) {
  app.get('/api/assets/:id/embed', async (req: FastifyRequest, reply: FastifyReply) => {
    const user = requireAccess(req, reply);
    if (!user) return;
    if (rateLimited(`embed:${user.id}`)) {
      return reply.code(429).send({ error: '探测太频繁，请稍后再试' });
    }
    const { id } = req.params as { id: string };
    const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
    // 软删除 / 管理员隐藏：普通用户连探测接口也不该拿到内容
    if (!row || ((row.deleted_at || row.hidden) && user.role !== 'admin')) {
      return reply.code(404).send({ error: '不存在' });
    }
    // 探测结果里带外部原件地址，未解锁时不能从这里绕过去
    if (!canPassGate(req, row, user)) return reply.code(401).send(lockedPayload(row));
    const force = String((req.query as Record<string, string> | undefined)?.force ?? '') === '1';
    // 网关做了 TLS 终止时 host 才是稳定的判断依据，协议不参与比对
    const ownHost = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0].trim();
    return probeAsset(row, ownHost, force);
  });
}
