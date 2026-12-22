import { useRef, useState, type ChangeEvent } from 'react';
import { api, type Asset, type Meta } from '../api';
import { useLang, useT } from '../i18n';
import { IssuedPasswordPanel } from '../components/PasswordGate';

type Mode = 'file' | 'link';

type FormState = {
  url: string;
  title: string;
  summary: string;
  description: string;
  tags: string;
  search_terms: string;
  freshness: string;
  use_cases: string;
  audience: string;
  topics: string;
  slug: string;
  note: string;
  embed_url: string;
  embed_mode: string;
  /** 资料类型：'' = 按文件自动判断，'skill' = Skill共享，'tip' = 干货 */
  type: string;
  skill_dir: string;
  skill_download_url: string;
  skill_repo_url: string;
  skill_requires_env: string;
  skill_install_note: string;
};

const INITIAL: FormState = {
  url: '',
  title: '',
  summary: '',
  description: '',
  tags: '',
  search_terms: '',
  freshness: 'evergreen',
  use_cases: '',
  audience: '',
  topics: '',
  slug: '',
  note: '',
  embed_url: '',
  embed_mode: 'auto',
  type: '',
  skill_dir: '',
  skill_download_url: '',
  skill_repo_url: '',
  skill_requires_env: 'false',
  skill_install_note: '',
};

/** 与 Agent Skill 的必填口径一致：不管传文件还是登记链接，都不能只有一个标题 */
const REQUIRED: Array<[keyof FormState, string]> = [
  ['title', '标题'],
  ['summary', '一句话价值'],
  ['description', '作用与价值'],
  ['tags', '标签'],
  ['search_terms', '检索词'],
  ['freshness', '时效'],
];

export default function UploadModal({
  meta,
  onClose,
  onDone,
}: {
  meta: Meta;
  onClose: () => void;
  onDone: (a: Asset) => void;
}) {
  const T = useT();
  const { lang } = useLang();
  const [mode, setMode] = useState<Mode>('file');
  const [file, setFile] = useState<File | null>(null);
  const [form, setForm] = useState<FormState>(INITIAL);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  /** 勾选后由服务端随机生成密码；不勾就不传该字段，覆盖升级时保留原有密码 */
  const [needPassword, setNeedPassword] = useState(false);
  const [issued, setIssued] = useState<{ password: string | null; kept: boolean; asset: Asset; note: string } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const isFeishuLink = /feishu\.cn|larksuite\.com/i.test(form.url);
  const isSkill = form.type === 'skill';
  const isTip = form.type === 'tip';

  const setter = (k: keyof FormState) => (
    e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
  ) => setForm((f) => ({ ...f, [k]: e.target.value }));

  /** 干货只收外部资讯链接（公众号文章 / 网页），选它就自动切到链接 Tab，避免选完还得手动切 */
  const onTypeChange = (e: ChangeEvent<HTMLSelectElement>) => {
    const v = e.target.value;
    if (v === 'tip') setMode('link');
    setForm((f) => ({ ...f, type: v }));
    setErr('');
  };

  async function pick(f: File | null) {
    if (!f) return;
    setFile(f);
    setErr('');
    let autoTitle = f.name.replace(/\.[^.]+$/, '');
    if (/\.html?$/i.test(f.name)) {
      try {
        const head = await f.slice(0, 200000).text();
        const m = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || head.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
        const t = m?.[1]?.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
        if (t) autoTitle = t;
      } catch {
        /* 读不到就退回文件名 */
      }
    }
    setForm((prev) => {
      const next = prev.title ? prev : { ...prev, title: autoTitle };
      // 拖进 ZIP 就自动切成 Skill 共享，并预填技能目录名，省掉一次手动选择
      if (/\.zip$/i.test(f.name) && !prev.type) {
        return { ...next, type: 'skill', skill_dir: prev.skill_dir || f.name.replace(/\.zip$/i, '') };
      }
      return next;
    });
  }

  /** 元信息表单在两种模式下完全一致，只有「内容来源」不同 */
  function payload(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(form)) {
      // 内嵌配置单独在 submit 里按模式补，空 embed_url 也要能发出去（用于清空旧配置）
      if (k === 'url' || k === 'embed_url' || k === 'embed_mode' || !String(v).trim()) continue;
      out[k] = String(v).trim();
    }
    return out;
  }

  async function submit() {
    if (mode === 'file' && !file) {
      setErr(T('请先选择要上传的文件'));
      return;
    }
    if (mode === 'link' && !form.url.trim()) {
      setErr(T('请填写链接地址'));
      return;
    }
    if (mode === 'file' && isSkill && file && !/\.zip$/i.test(file.name)) {
      setErr(T('Skill 共享需要上传 .zip 安装包；普通文件请切换回「普通成果」'));
      return;
    }
    const missing = REQUIRED.filter(([k]) => !String(form[k] ?? '').trim()).map(([, label]) => T(label));
    if (missing.length) {
      setErr(T('请填写：{fields}', { fields: missing.join(lang === 'en' ? ', ' : '、') }));
      return;
    }
    setBusy(true);
    setErr('');
    try {
      let r: { asset: Asset; incomplete?: string[]; accessPassword?: string | null; passwordKept?: boolean };
      if (mode === 'file') {
        const fd = new FormData();
        fd.append('file', file!);
        for (const [k, v] of Object.entries(payload())) fd.append(k, v);
        if (needPassword) fd.append('password_protect', 'true');
        r = await api.uploadPublic(fd);
      } else {
        r = await api.addLinkPublic({
          url: form.url.trim(),
          ...payload(),
          embed_url: form.embed_url.trim(),
          embed_mode: form.embed_mode,
          ...(needPassword ? { password_protect: 'true' } : {}),
        });
      }
      // 明文密码只回一次，必须先让用户看到并复制，再关闭弹窗
      const showPassword = Boolean(r.accessPassword) || needPassword || Boolean(r.incomplete?.length);
      if (showPassword) {
        setIssued({
          password: r.accessPassword ?? null,
          kept: Boolean(r.passwordKept),
          asset: r.asset,
          note: r.incomplete?.length
            ? T('已发布，但仍有字段为空：{fields}', { fields: r.incomplete.join(lang === 'en' ? ', ' : '、') })
            : '',
        });
        return;
      }
      onDone(r.asset);
    } catch (e: any) {
      setErr(T('发布失败：{message}', { message: e.message }));
    } finally {
      setBusy(false);
    }
  }

  if (issued) {
    return (
      <div className="modal-mask">
        <div className="modal upload-modal">
          <IssuedPasswordPanel
            password={issued.password}
            kept={issued.kept}
            note={issued.note}
            onDone={() => onDone(issued.asset)}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      className="modal-mask"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="modal upload-modal">
        <h3>{T('发布成果')}</h3>

        <div className="publish-tabs">
          <button
            type="button"
            className={`publish-tab ${mode === 'file' ? 'active' : ''}`}
            disabled={busy}
            onClick={() => { setMode('file'); setErr(''); }}
          >
            {T('上传文件')}
          </button>
          <button
            type="button"
            className={`publish-tab ${mode === 'link' ? 'active' : ''}`}
            disabled={busy}
            onClick={() => { setMode('link'); setErr(''); }}
          >
            {T('外部链接')}
          </button>
        </div>

        <div className="field" style={{ marginTop: 14 }}>
          <label>{T('资料类型')}</label>
          <select value={form.type} onChange={onTypeChange} disabled={busy}>
            <option value="">{T('普通成果（按文件自动判断）')}</option>
            <option value="tip">{T('干货（公众号文章 / 网页资讯，内嵌打开）')}</option>
            <option value="skill">{T('Skill共享（可下载 + 一键复制安装指令）')}</option>
          </select>
        </div>

        <p className="hint">
          {isTip
            ? T('干货：粘贴公众号文章或网页资讯的地址，详情页会内嵌打开原文。系统先检测对方是否允许内嵌；公众号文章一般可直接嵌，若对方站点拒绝，会保留「新窗口打开」。')
            : isSkill
              ? mode === 'file'
                ? T('Skill 共享：上传打包好的 ZIP，同事可下载安装包，或复制整段安装指令发给 Agent 自动安装。')
                : T('Skill 已发布到 GitHub：填仓库地址与 ZIP 下载直链，不占用成果台存储；同事点下载会跳到 GitHub。')
              : mode === 'file'
                ? T('不用 Agent 也能发：选文件、填好信息，发布后立刻出现在首页。')
                : T('成果已经发布成应用、在线文档或看板？直接登记 URL，不传文件，同事点卡片即可在页面里内嵌预览。')}
          {' '}{T('发布者自动记为 {name}，不用手填。', { name: meta.auth.user?.name ?? T('当前登录用户') })}
        </p>

        {mode === 'file' ? (
          <>
            <div
              className={`dropzone ${over ? 'over' : ''}`}
              onClick={() => !busy && fileRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(true);
              }}
              onDragLeave={() => setOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(false);
                if (!busy) void pick(e.dataTransfer.files?.[0] ?? null);
              }}
            >
              {file
                ? T('已选择：{name}（{size} KB）', { name: file.name, size: (file.size / 1024).toFixed(0) })
                : isSkill
                  ? T('点击选择 Skill 安装包 .zip，或拖到这里')
                  : T('点击选择文件，或拖到这里（HTML / PDF / Markdown / 文本 / 图片）')}
            </div>
            <input
              ref={fileRef}
              type="file"
              accept={isSkill
                ? '.zip'
                : '.html,.htm,.pdf,.md,.markdown,.txt,.png,.jpg,.jpeg,.gif,.webp,.svg,.zip'}
              hidden
              onChange={(e) => {
                void pick(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />
          </>
        ) : (
          <>
            <div className="field" style={{ marginTop: 14 }}>
              <label>{T('链接地址')} <span className="req">*</span></label>
              <input
                type="url"
                value={form.url}
                onChange={setter('url')}
                placeholder={isTip
                  ? T('https://mp.weixin.qq.com/s/… 或任意资讯文章地址')
                  : T('https://… 已发布的应用、在线文档、数据看板等')}
              />
            </div>
            <div className="field-grid">
              <div className="field">
                <label>{T('内嵌预览地址（可选）')}</label>
                <input
                  type="url"
                  value={form.embed_url}
                  onChange={setter('embed_url')}
                  placeholder={T('留空 = 直接用上面的链接内嵌')}
                />
              </div>
              <div className="field">
                <label>{T('内嵌方式')}</label>
                <select value={form.embed_mode} onChange={setter('embed_mode')}>
                  <option value="auto">{T('自动判断（推荐）')}</option>
                  <option value="always">{T('始终内嵌')}</option>
                  <option value="never">{T('不内嵌，只给打开按钮')}</option>
                </select>
              </div>
            </div>
            <div className="hint embed-form-hint">
              {T('发布后详情页会把网页直接嵌在页面里预览；系统先自动检测对方是否允许内嵌，被拒绝时会说明原因并保留「新窗口打开」。若平台提供官方嵌入链接（如飞书云文档组件），填到上面「内嵌预览地址」即可强制使用。')}
            </div>
            {isFeishuLink && (
              <div className="banner info" style={{ marginTop: 8 }}>
                {T('这是飞书文档：请先把分享权限设为「互联网上获得链接的人可阅读」。公司内部文档需要登录，浏览器常会拦截 iframe 里的第三方 Cookie，若预览空白请点「新窗口打开」；也可以把飞书开放平台云文档组件生成的嵌入地址填到上面。')}
              </div>
            )}
          </>
        )}

        {isSkill && (
          <div className="skill-form">
            <div className="skill-form-title">{T('Skill 安装信息')}</div>
            <div className="field-grid">
              <div className="field">
                <label>{T('技能目录名')}</label>
                <input
                  value={form.skill_dir}
                  onChange={setter('skill_dir')}
                  placeholder={T('如 geo-report-writer，即安装时的目录名')}
                />
              </div>
              <div className="field">
                <label>{T('是否需要 .env 配置')}</label>
                <select value={form.skill_requires_env} onChange={setter('skill_requires_env')}>
                  <option value="false">{T('不需要')}</option>
                  <option value="true">{T('需要（包内应有 .env.example）')}</option>
                </select>
              </div>
              <div className="field">
                <label>{T('安装包下载直链（GitHub 形态必填）')}</label>
                <input
                  value={form.skill_download_url}
                  onChange={setter('skill_download_url')}
                  placeholder="https://github.com/.../archive/refs/heads/main.zip"
                />
              </div>
              <div className="field">
                <label>{T('仓库 / 来源地址')}</label>
                <input
                  value={form.skill_repo_url}
                  onChange={setter('skill_repo_url')}
                  placeholder="https://github.com/..."
                />
              </div>
            </div>
            <div className="field">
              <label>{T('安装补充说明（可选）')}</label>
              <input
                value={form.skill_install_note}
                onChange={setter('skill_install_note')}
                placeholder={T('如：需要先配置飞书多维表权限')}
              />
            </div>
            <div className="hint skill-form-hint">
              {T('安装包只做原样存储与下载，平台不解包、不执行其中脚本。请不要把 .env、令牌或凭据打进 ZIP。')}
              {mode === 'link' && ` ${T('GitHub 形态不上传文件，务必填好 ZIP 下载直链，否则「下载」只会打开仓库主页。')}`}
            </div>
          </div>
        )}

        {err && <div className="banner" style={{ marginTop: 12 }}>{err}</div>}

        <div className="field-grid" style={{ marginTop: 16 }}>
          <div className="field">
            <label>{T('标题')} <span className="req">*</span></label>
            <input value={form.title} onChange={setter('title')} placeholder={T('说清是什么，建议 ≤20 字')} />
          </div>
          <div className="field">
            <label>{T('一句话价值')} <span className="req">*</span></label>
            <input value={form.summary} onChange={setter('summary')} placeholder={T('同事扫一眼判断跟自己有没有关')} />
          </div>
        </div>

        <div className="field">
          <label>{T('作用与价值')} <span className="req">*</span></label>
          <textarea
            value={form.description}
            onChange={setter('description')}
            placeholder={T('2-3 句：这是什么 → 核心结论/内容 → 为什么值得看')}
          />
        </div>

        <div className="field-grid">
          <div className="field">
            <label>{T('标签')} <span className="req">*</span></label>
            <input value={form.tags} onChange={setter('tags')} placeholder={T('3-6 个，逗号分隔')} />
          </div>
          <div className="field">
            <label>{T('检索词')} <span className="req">*</span></label>
            <input value={form.search_terms} onChange={setter('search_terms')} placeholder={T('6-12 个口语/简称/同义词，逗号分隔')} />
          </div>
          <div className="field">
            <label>{T('时效')} <span className="req">*</span></label>
            <select value={form.freshness} onChange={setter('freshness')}>
              <option value="evergreen">{T('长期有效')}</option>
              <option value="6个月">{T('6个月')}</option>
              <option value="一次性">{T('一次性')}</option>
              <option value="需定期更新">{T('需定期更新')}</option>
            </select>
          </div>
          <div className="field">
            <label>{T('主题（分类）')}</label>
            <input value={form.topics} onChange={setter('topics')} placeholder={T('1-3 个业务大类，逗号分隔')} />
          </div>
          <div className="field">
            <label>{T('适用场景')}</label>
            <input value={form.use_cases} onChange={setter('use_cases')} placeholder={T('什么时候该看，逗号分隔')} />
          </div>
          <div className="field">
            <label>{T('适合谁')}</label>
            <input value={form.audience} onChange={setter('audience')} placeholder={T('如 市场部、电商团队')} />
          </div>
          <div className="field">
            <label>{T('稳定标识 slug（可选）')}</label>
            <input value={form.slug} onChange={setter('slug')} placeholder={T('留空自动生成')} />
          </div>
          <div className="field">
            <label>{T('版本说明（可选）')}</label>
            <input value={form.note} onChange={setter('note')} placeholder={T('如 v1 首版 / 换了地址')} />
          </div>
        </div>
        <div className="hint" style={{ marginTop: 2 }}>
          {mode === 'file'
            ? T('填了 slug 后，以后再传同一个 slug 就是覆盖升级（旧版本保留可回滚）；不填则每次都是新卡片。')
            : T('填了 slug 后，以后再登记同一个 slug 就是更新这条链接（旧版本保留可回滚）；不填则每次都是新卡片。')}
        </div>

        <div className="pw-publish-box">
          <label className="pw-publish-check">
            <input
              type="checkbox"
              checked={needPassword}
              disabled={busy}
              onChange={(e) => setNeedPassword(e.target.checked)}
            />
            <span>{T('开启密码访问（发布时随机生成 8 位密码）')}</span>
          </label>
          <div className="hint">
            {T('开启后，详情页、新窗口打开、转发的直链与下载都要求输入密码。密码只在发布成功后显示一次，请立即复制保存；忘记密码只能由管理员重置。不勾选时，覆盖升级会保留这条成果原有的密码设置。')}
          </div>
        </div>

        <div className="modal-actions">
          <button className="ghost-btn" onClick={onClose} disabled={busy}>{T('取消')}</button>
          <button className="primary-btn" onClick={submit} disabled={busy}>
            {busy ? T('发布中…') : isTip ? T('发布干货到共享台') : mode === 'file' ? T('发布到共享台') : T('登记链接到共享台')}
          </button>
        </div>
      </div>
    </div>
  );
}
