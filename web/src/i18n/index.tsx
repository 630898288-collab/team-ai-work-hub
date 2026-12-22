import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { EN } from './en';

export type Lang = 'zh' | 'en';
export type Vars = Record<string, string | number>;

const STORAGE_KEY = 'hub_lang';

function readStoredLang(): Lang {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}

// 非 React 模块（api.ts / share.ts）也需要读当前语言，这里保留一份模块级快照
let currentLang: Lang = readStoredLang();

export function getLang(): Lang {
  return currentLang;
}

function format(template: string, vars?: Vars): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

/** 把中文原文当 key 翻译；英文缺词时回退中文，保证界面不出现空文案 */
export function t(zh: string, vars?: Vars, lang: Lang = currentLang): string {
  const out = lang === 'en' ? EN[zh] ?? zh : zh;
  return format(out, vars);
}

type Ctx = { lang: Lang; setLang: (l: Lang) => void };
const LangCtx = createContext<Ctx>({ lang: 'zh', setLang: () => {} });

export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => {
    const l = readStoredLang();
    currentLang = l;
    return l;
  });

  const setLang = useCallback((l: Lang) => {
    currentLang = l;
    setLangState(l);
    try {
      window.localStorage.setItem(STORAGE_KEY, l);
    } catch {
      /* 隐私模式下忽略持久化失败 */
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  }, [lang]);

  const value = useMemo(() => ({ lang, setLang }), [lang, setLang]);
  return <LangCtx.Provider value={value}>{children}</LangCtx.Provider>;
}

export function useLang() {
  return useContext(LangCtx);
}

/** 后台界面固定中文：局部覆盖语言上下文，不改变前台记忆的语言选择 */
export function ForceZh({ children }: { children: ReactNode }) {
  const value = useMemo<Ctx>(() => ({ lang: 'zh', setLang: () => {} }), []);
  useEffect(() => {
    const prev = document.documentElement.lang;
    document.documentElement.lang = 'zh-CN';
    return () => {
      document.documentElement.lang = prev;
    };
  }, []);
  return <LangCtx.Provider value={value}>{children}</LangCtx.Provider>;
}

/** 组件里用这个取翻译函数：语言切换时组件会随 Context 重新渲染 */
export function useT() {
  const { lang } = useContext(LangCtx);
  return useCallback((zh: string, vars?: Vars) => t(zh, vars, lang), [lang]);
}

/** 内容类型标签（对应后端 renderers）在前台的英文名 */
const TYPE_LABELS_EN: Record<string, string> = {
  html: 'Web Page',
  pdf: 'PDF Report',
  link: 'External Link',
  tip: 'Must-read',
  md: 'Doc',
  image: 'Image',
  skill: 'Skill Share',
  chat: 'Curated Chat',
};

export function typeLabel(type: string, lang: Lang, zhLabel?: string): string {
  if (lang === 'en') return TYPE_LABELS_EN[type] ?? zhLabel ?? type;
  return zhLabel ?? type;
}

/** 时效字段显示名（存储值保持中文，仅展示层按语言映射） */
export function freshnessLabel(v: string, lang: Lang): string {
  if (lang !== 'en' || !v) return v;
  const map: Record<string, string> = {
    evergreen: 'Evergreen',
    '6个月': '6 months',
    '一次性': 'One-off',
    '需定期更新': 'Update periodically',
  };
  return map[v] ?? v;
}

/** 页头与登录页的语言切换按钮：默认中文，点击切换英文并记住选择 */
export function LangSwitch({ className = '' }: { className?: string }) {
  const { lang, setLang } = useLang();
  const next: Lang = lang === 'zh' ? 'en' : 'zh';
  const tip = lang === 'zh' ? 'Switch to English' : '切换到中文';
  return (
    <button
      type="button"
      className={`ghost-btn lang-switch ${className}`.trim()}
      onClick={() => setLang(next)}
      title={tip}
      aria-label={tip}
    >
      {lang === 'zh' ? 'EN' : '中文'}
    </button>
  );
}
