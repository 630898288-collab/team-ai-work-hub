import { db } from './db.js';

/**
 * 管理员在后台改动的可变配置。
 * 约定：`null` = 数据库无覆盖，沿用 .env / 默认值；`''` = 显式清空（覆盖 .env）。
 * 这样"临时清空飞书凭证"和"沿用环境变量"是两件可区分的事。
 */

let cache: Map<string, string> | null = null;

function load(): Map<string, string> {
  if (cache) return cache;
  const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
  cache = new Map(rows.map((r) => [r.key, r.value]));
  return cache;
}

export function getSetting(key: string): string | null {
  const m = load();
  return m.has(key) ? (m.get(key) as string) : null;
}

/** 覆盖值优先；为空/无记录时回落到 env 提供的默认值 */
export function getSettingOr(key: string, fallback: string): string {
  const v = getSetting(key);
  return v === null || v === '' ? fallback : v;
}

export function setSetting(key: string, value: string) {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
  ).run(key, value, new Date().toISOString());
  load().set(key, value);
}

/** 删除覆盖，回到"沿用 .env / 默认值" */
export function deleteSetting(key: string) {
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
  load().delete(key);
}

export function allSettings(): Record<string, string> {
  return Object.fromEntries(load());
}

/** 敏感字段：对外只读"是否配置"，不回传原文 */
const SECRET_KEYS = new Set(['llm.apiKey', 'feishu.appSecret', 'admin.password']);

/** 前端提交这个值表示"保持原样不修改" */
export const KEEP_VALUE = '__KEEP__';

export type SettingsPayload = {
  /** 可直接回填到表单的值；敏感字段为空串 */
  values: Record<string, string>;
  /** 敏感字段是否已配置（用于显示"已配置，留空则不修改"） */
  configured: Record<string, boolean>;
};

/** 给管理后台：敏感字段置空，另用 configured 标记是否已配置 */
export function settingsForAdmin(): SettingsPayload {
  const values: Record<string, string> = {};
  const configured: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(allSettings())) {
    if (SECRET_KEYS.has(k)) {
      configured[k] = Boolean(v);
      values[k] = '';
    } else {
      values[k] = v;
    }
  }
  return { values, configured };
}

/** 保存：跳过 KEEP_VALUE（前端表示保持原样），空字符串视为显式清空 */
export function saveSettings(input: Record<string, unknown>) {
  const changed: string[] = [];
  for (const [k, v] of Object.entries(input)) {
    if (k.startsWith('__')) continue;
    if (typeof v !== 'string') continue;
    if (v === KEEP_VALUE) continue;
    setSetting(k, v);
    changed.push(k);
  }
  return changed;
}
