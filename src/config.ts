import 'dotenv/config';
import crypto from 'node:crypto';
import { dataDir, dbPath, filesDir, webDist } from './paths.js';
import { getSettingOr } from './settings.js';

// 不带弱默认口令：没在 .env 里显式配置 ADMIN_PASSWORD 时，每次启动随机生成一个，
// 由 server.ts 在控制台打印一次。生产部署应显式配置或用后台设置覆盖。
export const generatedAdminPassword = crypto.randomBytes(9).toString('base64url');

export const config = {
  port: Number(process.env.PORT ?? 8787),
  dataDir,
  publicBaseUrl: process.env.PUBLIC_BASE_URL ?? `http://localhost:${process.env.PORT ?? 8787}`,
  dbPath,
  filesDir,
  webDist,

  // 站点品牌信息：后台可改，改完立即生效
  get site() {
    return {
      name: getSettingOr('site.name', process.env.SITE_NAME ?? '团队 AI 成果共享台'),
      shortName: getSettingOr('site.shortName', process.env.SITE_SHORT_NAME ?? 'AI 成果共享台'),
      subtitle: getSettingOr('site.subtitle', process.env.SITE_SUBTITLE ?? '团队成果沉淀 · 检索 · 复用'),
      // 英文模式显示：留空时前端回退内置英文默认名
      nameEn: getSettingOr('site.nameEn', process.env.SITE_NAME_EN ?? ''),
      subtitleEn: getSettingOr('site.subtitleEn', process.env.SITE_SUBTITLE_EN ?? ''),
    };
  },

  // 平台网关分享码。应用自己必须知道它：管理员常用裸域名（网关 cookie 已建立）访问，
  // 地址栏和 localStorage 里都没有码，只靠前端记忆会生成无码链接，同事首次打开被 403 拦下。
  // 优先级：后台设置 > 环境变量 > 当前部署返回的分享链接里的码。
  get share() {
    return {
      code: getSettingOr('share.code', process.env.PUBLIC_SHARECODE ?? ''),
    };
  },

  // 以下用 getter：管理员在后台改动后立即生效，无需重启
  get auth() {
    return {
      // feishu（前台强制飞书）| none（免登录，仅本地调试）
      provider: (getSettingOr('auth.provider', process.env.AUTH_PROVIDER ?? 'feishu') || 'feishu') as
        | 'none'
        | 'feishu',
      // 管理员独立入口的账号密码，与前台登录方式无关
      adminUsername: getSettingOr('admin.username', process.env.ADMIN_USERNAME ?? 'admin'),
      adminPassword: getSettingOr('admin.password', process.env.ADMIN_PASSWORD ?? generatedAdminPassword),
      feishu: {
        appId: getSettingOr('feishu.appId', process.env.FEISHU_APP_ID ?? ''),
        appSecret: getSettingOr('feishu.appSecret', process.env.FEISHU_APP_SECRET ?? ''),
        redirectUri: getSettingOr(
          'feishu.redirectUri',
          process.env.FEISHU_REDIRECT_URI ?? '',
        ),
      },
      adminUsers: getSettingOr('feishu.adminUsers', process.env.ADMIN_USERS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    };
  },

  get publish() {
    return {
      enabled: (process.env.PUBLISH_ENABLED ?? 'true') !== 'false',
      // 环境变量里配的令牌，启动时写入令牌表（供 Agent / Skill 调用发布接口）
      token: process.env.PUBLISH_TOKEN ?? '',
    };
  },

  // 信息自动处理规则：达到阈值即给成果派生系统标签，阈值后台可调、改完立即生效。
  // 判定口径统一为「严格大于阈值」：近 hotDays 天内浏览人数 > hotViews → 近期热门；
  // 累计收藏人数 > favoriteCount → 多人收藏。
  get rules() {
    const num = (key: string, envKey: string, fallback: number) => {
      const n = Number(getSettingOr(key, process.env[envKey] ?? String(fallback)));
      return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
    };
    return {
      enabled: (getSettingOr('rules.enabled', process.env.RULES_ENABLED ?? 'true') || 'true').toLowerCase() !== 'false',
      hotDays: num('rules.hotDays', 'RULES_HOT_DAYS', 7),
      hotViews: num('rules.hotViews', 'RULES_HOT_VIEWS', 30),
      favoriteCount: num('rules.favoriteCount', 'RULES_FAVORITE_COUNT', 10),
    };
  },

  // 前台「安装成果发布 Skill」弹窗用：仓库地址可后台改，避免换仓库要重新构建前端。
  // hubUrl 留空时前端用 window.location.origin（用户从哪个域名访问就用哪个，代理场景也正确）。
  get skill() {
    const repoUrl = getSettingOr('skill.repoUrl', process.env.SKILL_REPO_URL ?? '').replace(/\/+$/, '');
    return {
      repoUrl,
      zipUrl: repoUrl ? `${repoUrl}/archive/refs/heads/main.zip` : '',
      hubUrl: getSettingOr('skill.hubUrl', process.env.SKILL_HUB_URL ?? '').replace(/\/+$/, ''),
      skillDir: 'publish-html-hub',
    };
  },

  get llm() {
    return {
      provider: getSettingOr(
        'llm.provider',
        process.env.LLM_PROVIDER ?? 'none',
      ) as 'none' | 'deepseek' | 'openai' | 'ark' | 'custom',
      apiKey: getSettingOr('llm.apiKey', process.env.LLM_API_KEY ?? ''),
      model: getSettingOr('llm.model', process.env.LLM_MODEL ?? 'deepseek-chat'),
      baseUrl: getSettingOr('llm.baseUrl', process.env.LLM_BASE_URL ?? ''),
    };
  },
};

const presets: Record<string, { baseUrl: string; model: string }> = {
  deepseek: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  openai: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  ark: { baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: '' },
};

export function llmEndpoint() {
  const p = presets[config.llm.provider];
  const baseUrl = config.llm.baseUrl || p?.baseUrl || '';
  const model = config.llm.model || p?.model || '';
  return { baseUrl, model, apiKey: config.llm.apiKey };
}

export function llmEnabled() {
  const { baseUrl, apiKey, model } = llmEndpoint();
  return config.llm.provider !== 'none' && Boolean(baseUrl && apiKey && model);
}
