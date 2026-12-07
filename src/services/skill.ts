/**
 * Skill 共享（type='skill'）的专属元信息。
 *
 * 设计约束：
 * - 不新增数据库列，所有字段存进 assets.metadata.skill（已有 JSON 列），
 *   这样「直传 zip」与「GitHub 链接」两种形态共用同一套字段和同一张卡片。
 * - 服务端只做原样存储与下载转发，绝不解包、不执行、不预览包内脚本。
 */
export type SkillMeta = {
  /** 显式下载直链（GitHub archive / Release 附件）；留空时直传形态由 /dl/:id 返回文件 */
  downloadUrl?: string;
  /** 仓库或项目主页，用于「查看来源」 */
  repoUrl?: string;
  /** 安装到技能目录时的目录名，如 publish-html-hub */
  skillDir?: string;
  /** 是否需要 .env 等本地配置 */
  requiresEnv?: boolean;
  /** 安装补充说明 */
  installNote?: string;
};

/** 字段名兼容下划线、驼峰、以及带 skill_ 前缀的写法（表单 / multipart / JSON 都能用） */
const ALIASES: Record<keyof SkillMeta, string[]> = {
  downloadUrl: ['skill_download_url', 'skillDownloadUrl', 'download_url', 'downloadUrl'],
  repoUrl: ['skill_repo_url', 'skillRepoUrl', 'repo_url', 'repoUrl'],
  skillDir: ['skill_dir', 'skillDir'],
  requiresEnv: ['skill_requires_env', 'skillRequiresEnv', 'requires_env', 'requiresEnv'],
  installNote: ['skill_install_note', 'skillInstallNote', 'install_note', 'installNote'],
};

function text(v: unknown): string {
  return v == null ? '' : String(v).trim();
}

/** 从任意字段读取器收集 Skill 元信息；没有有效字段时返回 undefined，避免污染 metadata */
export function collectSkillMeta(get: (k: string) => unknown): SkillMeta | undefined {
  const out: SkillMeta = {};
  for (const [key, names] of Object.entries(ALIASES) as Array<[keyof SkillMeta, string[]]>) {
    let found: unknown;
    for (const n of names) {
      const v = get(n);
      if (v !== undefined && v !== null && text(v) !== '') {
        found = v;
        break;
      }
    }
    if (found === undefined) continue;
    if (key === 'requiresEnv') {
      const s = text(found).toLowerCase();
      if (['true', '1', 'yes', '是', '需要'].includes(s)) out.requiresEnv = true;
      else if (['false', '0', 'no', '否', '不需要'].includes(s)) out.requiresEnv = false;
    } else {
      const s = text(found);
      if (s) (out as Record<string, unknown>)[key] = s.slice(0, 1000);
    }
  }
  // 只接受 http/https：这些值会直接写进 <a href> 或 302 Location，不能放 javascript:/data:/file:
  for (const k of ['downloadUrl', 'repoUrl'] as const) {
    if (out[k] && !/^https?:\/\//i.test(out[k]!)) delete out[k];
  }
  return Object.keys(out).length ? out : undefined;
}

/** JSON 发布接口的便捷入口 */
export function skillMetaFromObject(o: Record<string, unknown> | undefined | null): SkillMeta | undefined {
  return o ? collectSkillMeta((k) => o[k]) : undefined;
}

/** 从 assets.metadata 里读出 skill 段；兼容字符串与已解析对象两种形态 */
export function parseSkillMeta(metadata: unknown): SkillMeta {
  let m: any = metadata;
  if (typeof m === 'string') {
    try {
      m = JSON.parse(m);
    } catch {
      return {};
    }
  }
  const s = m?.skill;
  return s && typeof s === 'object' && !Array.isArray(s) ? (s as SkillMeta) : {};
}

/** 把本次提交的 skill 字段合并进 metadata，保留 metaSource 等其它键与已有 skill 字段 */
export function mergeSkillMeta(base: unknown, patch?: SkillMeta): Record<string, unknown> {
  let out: Record<string, unknown> = {};
  if (typeof base === 'string') {
    try {
      const parsed = JSON.parse(base);
      if (parsed && typeof parsed === 'object') out = { ...parsed };
    } catch {
      /* 脏数据当空对象处理 */
    }
  } else if (base && typeof base === 'object') {
    out = { ...(base as Record<string, unknown>) };
  }
  if (patch && Object.keys(patch).length) {
    const prev = parseSkillMeta(out);
    out.skill = { ...prev, ...patch };
  }
  return out;
}

export type SkillDownload =
  | { kind: 'file'; filePath: string; fileName: string }
  | { kind: 'url'; url: string };

/**
 * 解析一条 Skill 成果的下载目标。
 * 直传文件优先于外链直链：同 slug 从「GitHub 链接」覆盖成「直传 zip」时，
 * 旧 metadata 里残留的 downloadUrl 不能把刚上传的文件盖掉。
 */
export function resolveSkillDownload(row: any): SkillDownload | null {
  const skill = parseSkillMeta(row?.metadata);
  if (row?.source_kind === 'upload' && row?.file_path) {
    const base = String(row.file_path).split(/[\\/]/).pop() || 'skill.zip';
    return {
      kind: 'file',
      filePath: String(row.file_path),
      // 落盘名带 12 位随机前缀，下载时去掉，恢复用户看到的原文件名
      fileName: base.replace(/^[0-9a-f]{12}-/, '') || 'skill.zip',
    };
  }
  if (skill.downloadUrl && /^https?:\/\//i.test(skill.downloadUrl)) {
    return { kind: 'url', url: skill.downloadUrl };
  }
  const ext = String(row?.external_url ?? '').trim();
  if (/^https?:\/\//i.test(ext)) return { kind: 'url', url: ext };
  return null;
}
