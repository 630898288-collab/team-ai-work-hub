import { getLang, t as translate, type Lang } from './i18n';

/** type='chat' 时存在 assets.metadata.conversation 里的精选对话（结构由服务端校验） */
export type ConversationNode = {
  stage: string;
  trigger: string;
  humanPush: string;
  aiResponse: string;
  turn: string;
  kind: 'start' | 'question' | 'overturn' | 'decision';
};
export type Conversation = {
  schema: 1;
  headline: string;
  meta: { author: string; date: string; model: string; domain: string; turns: number };
  why: { background: string; question: string; initialAssumption: string };
  sparks: {
    nodes: ConversationNode[];
    disagreements: string[];
    overturned: string[];
    insights: string[];
    iterations: Array<{ from: string; to: string; reason: string }>;
  };
  outcome: {
    strategy: string;
    conclusions: string[];
    decisions: string[];
    openQuestions: string[];
  };
  takeaways: { quotes: string[]; frameworks: string[]; prompts: string[] };
  excerpts: Array<{ role: 'human' | 'ai'; text: string }>;
};

/** type='skill' 时存在 assets.metadata.skill 里的专属元信息 */
export type SkillMeta = {
  downloadUrl?: string;
  repoUrl?: string;
  skillDir?: string;
  requiresEnv?: boolean;
  installNote?: string;
};

export type Asset = {
  id: string;
  title: string;
  type: string;
  source_kind: string;
  status: string;
  author: string;
  summary: string;
  description: string;
  use_cases: string[];
  audience: string[];
  tags: string[];
  topics: string[];
  search_terms: string[];
  freshness: string;
  verified_at: string | null;
  ai_generated: number;
  human_verified: number;
  metadata: Record<string, unknown>;
  view_count: number;
  last_view_at: string | null;
  created_at: string;
  updated_at: string;
  preview_url: string | null;
  /** 外链框架式内嵌预览：专用嵌入地址（可空）与内嵌方式 */
  embed_url?: string | null;
  embed_mode?: 'auto' | 'always' | 'never' | string | null;
  file_size?: number;
  slug?: string;
  version?: number;
  change_note?: string;
  /* 规则派生 / 加精字段（列表与详情都会返回） */
  featured?: number;
  featured_at?: string | null;
  featured_by?: string;
  favorite_count?: number;
  /** 近 N 天去重浏览人数 / 今日浏览次数（含未登录访问） */
  recent_views?: number;
  today_views?: number;
  favorited?: boolean;
  /** featured | hot | many_favorites */
  labels?: string[];
  /** 管理员置顶：前台列表固定排在最前 */
  pinned?: number;
  pinned_at?: string | null;
  pinned_by?: string;
  /** 归属账号；后台可见的软删除记录 */
  owner_id?: string;
  deleted_at?: string | null;
  deleted_by?: string;
  /** 管理员隐藏：前台不可见，后台可查可恢复 */
  hidden?: number;
  hidden_at?: string | null;
  hidden_by?: string;
  /** 服务端按当前登录用户算好：是否显示「删除」按钮 */
  can_delete?: boolean;
  /** 密码访问：1 = 需密码；password_at 是重置版本号，前端只用来显示状态 */
  password_protected?: number;
  password_at?: string | null;
};

/** 需要访问密码时服务端返回的最小信息（不含正文与原件地址） */
export type PasswordGateInfo = {
  id: string;
  title: string;
  type: string;
  author: string;
  passwordAt: string | null;
};

export class PasswordRequiredError extends Error {
  code = 'password_required';
  gate: PasswordGateInfo | null;
  constructor(message: string, gate?: PasswordGateInfo | null) {
    super(message);
    this.name = 'PasswordRequiredError';
    this.gate = gate ?? null;
  }
}

/** 发布接口返回的「一次性明文密码」，null = 本次没有生成新密码 */
export type AccessPasswordResult = {
  accessPassword?: string | null;
  passwordProtected?: boolean;
  passwordGenerated?: boolean;
  passwordKept?: boolean;
};

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: 'same-origin', ...init });
  if (res.status === 401) {
    let body: { code?: string; error?: string; gate?: PasswordGateInfo } | null = null;
    try {
      body = await res.json();
    } catch {
      /* 非 JSON 的 401 按未登录处理 */
    }
    // 密码门不是「登录失效」：不能触发全局跳登录页，否则会被带到登录页而不是密码框
    if (body?.code === 'password_required') {
      throw new PasswordRequiredError(body.error ?? translate('这条成果需要访问密码'), body.gate);
    }
    window.dispatchEvent(new CustomEvent('hub:unauthorized'));
    throw new Error(translate('未登录'));
  }
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status} ${text.slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

/** 成果发布 Skill 的安装来源配置（后台可改仓库地址） */
export type SkillConfig = {
  repoUrl: string;
  zipUrl: string;
  /** 留空时前端用 window.location.origin */
  hubUrl: string;
  skillDir: string;
};

export type SkillToken = {
  token: string;
  /** true = 本次新签发；false = 复用该账号原有的专属令牌 */
  created: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  enabled: boolean;
  ownerName: string;
  install: SkillConfig & { shareCode: string; author: string; hubUrlNote: string };
};

export type PublishToken = {
  token: string;
  name: string;
  creator: string;
  created_at: string;
  last_used_at: string | null;
  enabled: boolean;
  owner_id: string | null;
  owner_name: string;
  source: 'user' | 'admin' | 'env';
};

export type Meta = {
  site?: {
    name: string;
    shortName: string;
    subtitle: string;
    /** 英文模式站点名与副标题（后台可配；未填时前端用内置英文默认名） */
    nameEn?: string;
    subtitleEn?: string;
    shareCode?: string;
  };
  auth: { provider: string; loggedIn: boolean; user: { name: string } | null; isAdmin: boolean; feishuReady: boolean };
  renderers: Array<{ type: string; label: string; preview: string; color: string; uploadable: boolean }>;
  llm: { enabled: boolean; provider: string; model: string };
  rules?: { enabled: boolean; hotDays: number; hotViews: number; favoriteCount: number };
  skill?: SkillConfig & { shareCode: string };
  storage?: { dataDir: string };
};

export type SettingsResponse = {
  values: Record<string, string>;
  configured: Record<string, boolean>;
  effective: {
    llm: { provider: string; model: string; baseUrl: string; enabled: boolean };
    feishu: { appId: string; redirectUri: string; ready: boolean; adminUsers: string[] };
    auth: { provider: string; adminUsername: string };
    share: { code: string };
    rules: { enabled: boolean; hotDays: number; hotViews: number; favoriteCount: number };
    skill: SkillConfig;
  };
};

export type AdminUser = {
  id: string;
  name: string;
  avatar: string;
  email: string;
  provider: string;
  role: string;
  disabled: boolean;
  disabled_at: string | null;
  last_login_at: string | null;
  visit_count: number;
  last_seen_at: string | null;
};

/** 服务端探测结果：这条外链能不能被装进 iframe，以及为什么 */
export type EmbedProbe = {
  url: string;
  sourceUrl: string;
  custom: boolean;
  mode: 'auto' | 'always' | 'never';
  allowed: boolean;
  suppressed: boolean;
  kind: string;
  reason: string;
  hint: string;
  vendor: 'feishu' | 'other';
  status: number | null;
  checkedAt: string;
  cached: boolean;
};

/** 敏感字段提交这个值 = 保持原样不修改 */
export const KEEP = '__KEEP__';

/** 记一次浏览后服务端返回的最新计数 */
export type ViewResult = {
  ok: boolean;
  counted: boolean;
  view_count: number;
  today_views: number;
  recent_views: number;
  source: string;
};

/** 后台浏览量统计面板 */
export type ViewsSummary = {
  totalViews: number;
  todayViews: number;
  recentDays: number;
  recentVisitors: number;
  anonymousVisitors: number;
  assetCount: number;
  top: Array<{ id: string; title: string; view_count: number; today_views: number; recent_visitors: number }>;
};

/**
 * 清掉首页列表 / 分类的本地缓存。
 * 发布、删除、恢复、置顶后必须调用，否则 5 分钟内的旧缓存会把已删除的卡片继续显示出来。
 */
export function clearAssetCaches() {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && (k.startsWith('hub:list:') || k === 'hub:facets:v2')) keys.push(k);
    }
    keys.forEach((k) => localStorage.removeItem(k));
  } catch {
    /* 隐私模式 / 配额满时静默降级 */
  }
}

export const api = {
  meta: () => req<Meta>('/api/meta'),
  facets: () => req<{ tags: [string, number][]; topics: [string, number][]; types: [string, number][]; authors: string[] }>('/api/facets'),
  assets: (params: Record<string, string>) =>
    req<{ items: Asset[]; total: number }>(`/api/assets?${new URLSearchParams(params)}`),
  asset: (id: string) => req<Asset>(`/api/assets/${id}`),
  /** 外链内嵌可性探测；force=true 跳过服务端 24h 缓存重查 */
  embedProbe: (id: string, force = false) => req<EmbedProbe>(`/api/assets/${id}/embed${force ? '?force=1' : ''}`),
  /**
   * 记一次浏览。刻意走裸 fetch：这个接口不需要登录，401 不该触发全局跳登录页；
   * 返回最新计数供详情页就地更新，失败静默（统计失败不能影响看内容）。
   */
  view: async (id: string): Promise<ViewResult | null> => {
    try {
      const res = await fetch(`/api/assets/${id}/view`, { method: 'POST', credentials: 'same-origin' });
      if (!res.ok) return null;
      return (await res.json()) as ViewResult;
    } catch {
      return null;
    }
  },
  viewsSummary: () => req<ViewsSummary>('/api/admin/views/summary'),
  /** 收藏 / 取消收藏（toggle），返回刷新后的成果对象 */
  toggleFavorite: (id: string) => req<{ asset: Asset }>(`/api/assets/${id}/favorite`, { method: 'POST' }),
  /** 我的收藏列表 */
  favorites: (params: Record<string, string> = {}) =>
    req<{ items: Asset[]; total: number }>(`/api/favorites?${new URLSearchParams(params)}`),
  /** 前台用户软删除自己发布的成果（后台仍可见，管理员可恢复） */
  deleteMine: (id: string) => req<{ ok: boolean; deleted_at: string; deleted_by: string }>(`/api/assets/${id}`, { method: 'DELETE' }),
  /** 管理员加精 / 取消加精 */
  setFeatured: (id: string, featured: boolean) =>
    req<{ ok: boolean; asset: Asset }>(`/api/admin/assets/${id}/feature`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ featured }),
    }),
  /** 管理员置顶 / 取消置顶 */
  setPinned: (id: string, pinned: boolean) =>
    req<{ ok: boolean; asset: Asset }>(`/api/admin/assets/${id}/pin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pinned }),
    }),
  /** 管理员恢复被前台软删除的成果 */
  restore: (id: string) => req<{ ok: boolean; asset: Asset }>(`/api/admin/assets/${id}/restore`, { method: 'POST' }),
  /** 管理员隐藏 / 取消隐藏：只影响前台可见性，数据与文件全部保留 */
  setHidden: (id: string, hidden: boolean) =>
    req<{ ok: boolean; asset: Asset }>(`/api/admin/assets/${id}/hide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hidden }),
    }),
  adminLogin: (username: string, password: string) =>
    req<{ ok: boolean; user: { id: string; name: string; role: string } }>('/api/admin/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    }),
  logout: () => req<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  adminAssets: () => req<{ items: Asset[] }>('/api/admin/assets'),
  upload: (form: FormData) => req<{ asset: Asset; aiError?: string } & AccessPasswordResult>('/api/admin/assets', { method: 'POST', body: form }),
  uploadPublic: (form: FormData) =>
    req<{ asset: Asset; created: boolean; url: string; incomplete: string[] } & AccessPasswordResult>('/api/upload', {
      method: 'POST',
      body: form,
    }),
  /** 校验访问密码：成功后服务端签发解锁 Cookie，并直接回带完整成果对象 */
  unlock: async (id: string, password: string): Promise<{ ok: boolean; asset: Asset }> => {
    const res = await fetch(`/api/assets/${encodeURIComponent(id)}/unlock`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    let data: { error?: string } & Record<string, unknown> = {};
    try {
      data = await res.json();
    } catch {
      /* 非 JSON 响应按状态码报错 */
    }
    if (!res.ok) throw new Error(data.error ?? translate('验证失败（{status}）', { status: res.status }));
    return data as unknown as { ok: boolean; asset: Asset };
  },
  /** 管理员重新生成 / 指定 / 清除某条成果的访问密码（后台用，含已删除成果） */
  setAssetPassword: (id: string, action: 'regenerate' | 'clear' | 'set', password?: string) =>
    req<{ ok: boolean; action: string; accessPassword: string | null; passwordProtected: boolean; asset: Asset }>(
      `/api/admin/assets/${id}/password`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, password }),
      },
    ),
  /** 归属用户管理自己成果的访问密码（详情页用，服务端按 owner_id 校验） */
  setOwnAssetPassword: (id: string, action: 'regenerate' | 'clear' | 'set', password?: string) =>
    req<{ ok: boolean; action: string; accessPassword: string | null; passwordProtected: boolean; asset: Asset }>(
      `/api/assets/${id}/password`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, password }),
      },
    ),
  /** 取回自己成果的密码明文，仅用于拼「链接+密码」分享文案；旧数据 legacy=true */
  getSharePassword: (id: string) => req<{ password: string | null; legacy: boolean }>(`/api/assets/${id}/password`),
  /** 前台用户自助登记外部链接（会话鉴权，发布者自动记为当前登录用户） */
  addLinkPublic: (body: Record<string, unknown>) =>
    req<{ asset: Asset; created: boolean; url: string; incomplete: string[] } & AccessPasswordResult>('/api/links', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  addLink: (body: Record<string, unknown>) =>
    req<{ asset: Asset }>('/api/admin/assets/link', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  update: (id: string, body: Record<string, unknown>) =>
    req<{ asset: Asset }>(`/api/admin/assets/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  regenerate: (id: string) => req<{ asset: Asset }>(`/api/admin/assets/${id}/regenerate`, { method: 'POST' }),
  verify: (id: string) => req<{ ok: boolean }>(`/api/admin/assets/${id}/verify`, { method: 'POST' }),
  remove: (id: string) => req<{ ok: boolean }>(`/api/admin/assets/${id}`, { method: 'DELETE' }),
  versions: (id: string) => req<{ items: Array<{ id: string; version: number; note: string; created_by: string; created_at: string }> }>(`/api/admin/assets/${id}/versions`),
  rollback: (id: string, version: number) =>
    req<{ asset: Asset }>(`/api/admin/assets/${id}/rollback`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ version }),
    }),
  replace: (id: string, form: FormData) => req<{ asset: Asset }>(`/api/admin/assets/${id}/replace`, { method: 'POST', body: form }),
  /** 前台安装弹窗：确保当前登录账号有一条专属发布令牌（幂等） */
  skillToken: () => req<SkillToken>('/api/skill/token', { method: 'POST' }),
  /** 换一枚新令牌，旧令牌立即作废 */
  resetSkillToken: () => req<SkillToken>('/api/skill/token/reset', { method: 'POST' }),
  tokens: () => req<{ items: PublishToken[] }>('/api/admin/tokens'),
  createToken: (name: string) =>
    req<{ token: string }>('/api/admin/tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name }),
    }),
  setTokenEnabled: (token: string, enabled: boolean) =>
    req<{ ok: boolean; enabled: boolean }>(`/api/admin/tokens/${encodeURIComponent(token)}/enabled`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled }),
    }),
  deleteToken: (token: string) => req<{ ok: boolean }>(`/api/admin/tokens/${encodeURIComponent(token)}`, { method: 'DELETE' }),

  settings: () => req<SettingsResponse>('/api/admin/settings'),
  saveSettings: (body: Record<string, string>) =>
    req<{ ok: boolean; changed: string[] } & SettingsResponse>('/api/admin/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  resetSetting: (key: string) =>
    req<{ ok: boolean } & SettingsResponse>('/api/admin/settings/reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key }),
    }),
  testLlm: () =>
    req<{ ok: boolean; ms?: number; model?: string; reply?: string; error?: string }>(
      '/api/admin/settings/test-llm',
      { method: 'POST' },
    ),

  users: (page = 1) =>
    req<{
      items: AdminUser[];
      total: number;
      page: number;
      pageSize: number;
      totalPages: number;
      active: number;
      stopped: number;
    }>(`/api/admin/users?page=${encodeURIComponent(String(page))}`),
  setUserDisabled: (id: string, disabled: boolean) =>
    req<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(id)}/disabled`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ disabled }),
    }),
  setUserRole: (id: string, role: 'admin' | 'member') =>
    req<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(id)}/role`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role }),
    }),
};

export function fmtDate(s?: string | null, lang: Lang = getLang()) {
  if (!s) return '';
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  const diff = Date.now() - d.getTime();
  const day = 86400000;
  if (diff < day) return translate('今天', undefined, lang);
  if (diff < 2 * day) return translate('昨天', undefined, lang);
  if (diff < 30 * day) return translate('{n} 天前', { n: Math.floor(diff / day) }, lang);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
