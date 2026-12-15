import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { config, generatedAdminPassword } from './config.js';
import { db } from './db.js';
import { assetRoutes } from './routes/assets.js';
import { adminRoutes } from './routes/admin.js';
import { authRoutes } from './routes/auth.js';
import { settingsRoutes } from './routes/settings.js';
import { publishRoutes } from './routes/publish.js';
import { uploadRoutes } from './routes/upload.js';
import { linkRoutes } from './routes/links.js';
import { skillRoutes } from './routes/skill.js';
import { embedRoutes } from './routes/embed.js';
import { renderer } from './services/renderers.js';
import { sessionUser } from './auth.js';
import { ensureVisitor, isTopLevelView, recordView } from './services/views.js';
import { resolveSkillDownload } from './services/skill.js';
import { canPassGate, passwordPage, safeNext } from './services/password.js';

const app = Fastify({ logger: false, bodyLimit: 256 * 1024 * 1024 });

/**
 * 直链防护：软删除或管理员隐藏的成果，普通用户即使拿着旧链接也打不开 /raw、/go、/dl。
 * 管理员保留预览能力，便于在后台核查后决定恢复或取消隐藏。
 */
function blockedFromFrontend(row: any, req: any): boolean {
  if (!row?.deleted_at && !row?.hidden) return false;
  return sessionUser(req)?.user.role !== 'admin';
}

/**
 * 密码闸门：返回 true 表示已发出密码页、调用方必须立刻 return。
 * 这几个路由都是浏览器顶层导航（新窗口、别人转发的直链），所以给的是可以直接输密码的 HTML 页，
 * 不是 401 JSON。解锁成功后密码页自己跳回原地址，分享码等 query 参数原样保留。
 */
function sendPasswordGate(row: any, req: any, reply: any): boolean {
  if (canPassGate(req, row, sessionUser(req)?.user)) return false;
  reply.header('content-type', 'text/html; charset=utf-8');
  reply.header('cache-control', 'no-store');
  reply.header('referrer-policy', 'no-referrer');
  reply.header('x-frame-options', 'DENY');
  reply.code(200).send(
    passwordPage({ title: row.title, assetId: row.id, next: safeNext(String(req.url ?? '/')) }),
  );
  return true;
}

// 每个浏览器先拿到稳定的匿名访客号。SPA 首屏 /api/meta 就会带上它，
// 之后新窗口 /raw、外链 /go、未登录访问都能按「同一个人」去重统计。
app.addHook('onRequest', async (req, reply) => {
  ensureVisitor(req, reply);
});

await app.register(multipart, { limits: { fileSize: 256 * 1024 * 1024 } });
await app.register(assetRoutes);
await app.register(adminRoutes);
await app.register(authRoutes);
await app.register(settingsRoutes);
await app.register(publishRoutes);
await app.register(uploadRoutes);
await app.register(linkRoutes);
await app.register(skillRoutes);
await app.register(embedRoutes);

// 原始文件服务：沙箱化，避免上传的 HTML 脚本碰主站会话与数据
app.get('/raw/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
  if (!row) return reply.code(404).send({ error: '不存在' });
  // 软删除 / 管理员隐藏后旧链接也不能再被普通用户直接打开；管理员仍可预览以便核查
  if (blockedFromFrontend(row, req)) {
    return reply.code(404).send({ error: '不存在' });
  }
  // 直链必须过密码：只拦详情页的话，转发 /raw 就能把原件整个拿走
  if (sendPasswordGate(row, req, reply)) return;
  // 新窗口打开 / 别人转发的 /raw 直链：服务端直接记一次浏览，不依赖前端 JS、也不要求登录。
  // 详情页自己的 iframe/embed/img 预加载不算（同一次浏览已由 /api/assets/:id/view 记过）。
  if (isTopLevelView(req)) recordView(req, reply, id, 'raw');
  if (row.source_kind === 'url' || !row.file_path) {
    return row.external_url ? reply.redirect(row.external_url, 302) : reply.code(404).send({ error: '无文件' });
  }
  try {
    const buf = await fsPromises.readFile(row.file_path);
    const def = renderer(row.type);
    reply.header('content-type', def.mime || 'application/octet-stream');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-content-type-options', 'nosniff');
    // Skill 安装包只作为附件下载，不能被浏览器当作页面内嵌打开
    if (row.type === 'skill') {
      reply.header('content-disposition', "attachment; filename*=UTF-8''skill.zip");
    }
    // 沙箱隔离（无 allow-same-origin）：脚本跑得起来，但碰不到主站会话与数据。
    // 资源策略放开到 *，否则大量成果的内联样式/字体/CDN 资源会被 CSP 拦掉。
    reply.header(
      'content-security-policy',
      [
        'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-modals allow-forms allow-downloads',
        "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'",
        "script-src * data: blob: 'unsafe-inline' 'unsafe-eval'",
        "style-src * data: 'unsafe-inline'",
        'img-src * data: blob:',
        'font-src * data:',
        'connect-src * data: blob:',
        'media-src * data: blob:',
        'frame-src * data: blob:',
      ].join('; '),
    );
    return reply.send(buf);
  } catch {
    return reply.code(404).send({ error: '文件已丢失' });
  }
});

/**
 * 外链「新窗口打开」统一走这个中转：先记一次浏览再 302 到原地址。
 * 直接跳 external_url 的话，浏览器一离开本站就再也无从统计，未登录的人更是完全没记录。
 */
app.get('/go/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const row = db.prepare(
    'SELECT id, title, external_url, deleted_at, hidden, password_protected, password_hash, password_at FROM assets WHERE id = ?',
  ).get(id) as any;
  if (!row || !row.external_url || !/^https?:\/\//i.test(row.external_url)) {
    return reply.code(404).send({ error: '不存在' });
  }
  if (blockedFromFrontend(row, req)) {
    return reply.code(404).send({ error: '不存在' });
  }
  // 先过密码再 302：否则拿着 /go 直链就能跳到外部原件，密码形同虚设
  if (sendPasswordGate(row, req, reply)) return;
  recordView(req, reply, id, 'outbound');
  return reply.redirect(row.external_url, 302);
});

/**
 * Skill 共享的统一下载口：两种形态共用一个按钮地址。
 * - 直传 zip：服务端读文件，以 attachment 返回（带真实文件名）
 * - GitHub 形态：302 到显式下载直链或仓库地址
 * 两条路径都记一次浏览，登录与否都算；服务端不解包、不执行包内任何脚本。
 */
app.get('/dl/:id', async (req, reply) => {
  const { id } = req.params as { id: string };
  const row = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as any;
  if (!row || row.type !== 'skill') return reply.code(404).send({ error: '不存在' });
  if (blockedFromFrontend(row, req)) {
    return reply.code(404).send({ error: '不存在' });
  }
  // 下载口同样过密码：Skill 安装包和 GitHub 直链都不能绕过闸门
  if (sendPasswordGate(row, req, reply)) return;
  const target = resolveSkillDownload(row);
  if (!target) return reply.code(404).send({ error: '该 Skill 还没有安装包' });
  recordView(req, reply, id, 'skill-download');
  if (target.kind === 'url') return reply.redirect(target.url, 302);
  try {
    const buf = await fsPromises.readFile(target.filePath);
    reply.header('content-type', 'application/zip');
    reply.header(
      'content-disposition',
      `attachment; filename="skill.zip"; filename*=UTF-8''${encodeURIComponent(target.fileName)}`,
    );
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    return reply.send(buf);
  } catch {
    return reply.code(404).send({ error: '安装包已丢失' });
  }
});

// 前端静态资源
if (fs.existsSync(config.webDist)) {
  await app.register(fastifyStatic, { root: config.webDist, prefix: '/' });
  app.setNotFoundHandler((req, reply) => {
    if ((req.url ?? '').startsWith('/api') || (req.url ?? '').startsWith('/raw')) {
      return reply.code(404).send({ error: 'not found' });
    }
    return reply.sendFile('index.html');
  });
} else {
  app.get('/', async (_req, reply) => {
    reply.type('html').send(
      `<meta charset="utf-8"><div style="font:14px/1.8 -apple-system,Hiragino Sans GB,sans-serif;padding:40px">
       <h2>前端未构建</h2><p>先跑 <code>npm run dev:web</code>（开发）或 <code>npm run build:web</code>（构建后由本服务托管）。</p>
       <p>API 已就绪：<a href="/api/meta">/api/meta</a> · <a href="/api/assets">/api/assets</a></p></div>`,
    );
  });
}

const port = config.port;
app.listen({ port, host: '0.0.0.0' }).then(() => {
  console.log(`${config.site.name} 已启动: http://localhost:${port}`);
  console.log(`数据目录: ${config.dataDir}`);
  const fs2 = config.auth.feishu;
  const ready = Boolean(fs2.appId && fs2.appSecret);
  console.log(
    `登录方式: ${config.auth.provider}` +
      (config.auth.provider === 'feishu' ? (ready ? '（凭证已配置）' : '（凭证未配置，前台将提示联系管理员）') : ''),
  );
  console.log(`管理员入口: /admin/login`);
  // 未显式配置口令时，把本次随机生成的初始密码打印一次，避免开源项目带弱默认口令。
  if (config.auth.adminPassword === generatedAdminPassword) {
    console.log(`后台初始密码（本次启动随机生成，建议用 .env 的 ADMIN_PASSWORD 固定）: ${generatedAdminPassword}`);
  }
});
