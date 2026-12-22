import type { Meta } from './api';
import { DEFAULT_SITE, DEFAULT_SITE_EN } from './brand';
import type { Lang } from './i18n';

/**
 * 按当前语言取站点品牌信息。
 * 英文模式：优先后台配置的英文站点名/副标题（site.nameEn / site.subtitleEn），
 * 未填写时回退到内置中性英文默认名，避免把中文站名硬塞进英文界面。
 */
export function siteOf(meta: Pick<Meta, 'site'> | null | undefined, lang: Lang = 'zh') {
  const s = { ...DEFAULT_SITE, ...(meta?.site ?? {}) };
  if (lang !== 'en') return s;
  const name = (s.nameEn ?? '').trim() || DEFAULT_SITE_EN.name;
  const subtitle = (s.subtitleEn ?? '').trim() || DEFAULT_SITE_EN.subtitle;
  return { ...s, name, shortName: name, subtitle };
}
