import { useId } from 'react';

/** 站点品牌默认值；后台「系统设置 → 站点信息」可覆盖，由 /api/meta 下发 */
export const DEFAULT_SITE = {
  name: '团队 AI 成果共享台',
  shortName: 'AI 成果共享台',
  subtitle: '团队成果沉淀 · 检索 · 复用',
};

/** 英文模式的内置默认站名/副标题：后台未填英文字段时使用 */
export const DEFAULT_SITE_EN = {
  name: 'Team AI Work Hub',
  shortName: 'AI Work Hub',
  subtitle: 'Team AI outputs, organized & searchable',
};

/**
 * 站点图标：中心节点 + 三个共享节点，表达「成果汇聚到一处、大家共用」。
 * 渐变 id 按实例生成，避免同一页面出现多个图标时互相覆盖。
 */
export function LogoIcon({ size = 28, radius = 9 }: { size?: number; radius?: number }) {
  const gid = useId().replace(/:/g, '');
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" style={{ display: 'block', flexShrink: 0 }}>
      <defs>
        <linearGradient id={gid} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#2563eb" />
          <stop offset="1" stopColor="#06b6d4" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx={radius} fill={`url(#${gid})`} />
      <g stroke="#fff" strokeWidth="1.7" strokeLinecap="round" opacity="0.9">
        <path d="M10.3 11.6 L13.7 14.4" />
        <path d="M21.7 11.6 L18.3 14.4" />
        <path d="M16 19.4 L16 21.9" />
      </g>
      <circle cx="16" cy="16.4" r="3.3" fill="#fff" />
      <circle cx="8.6" cy="10" r="2.2" fill="#fff" />
      <circle cx="23.4" cy="10" r="2.2" fill="#fff" />
      <circle cx="16" cy="24" r="2.2" fill="#fff" />
    </svg>
  );
}

/** 居中展示的大图标 + 站点名，登录页共用 */
export function BrandLockup({ name, subtitle, size = 44 }: { name: string; subtitle?: string; size?: number }) {
  return (
    <div className="brand-lockup">
      <LogoIcon size={size} radius={11} />
      <div>
        <div className="brand-lockup-name">{name}</div>
        {subtitle && <div className="brand-lockup-sub">{subtitle}</div>}
      </div>
    </div>
  );
}
