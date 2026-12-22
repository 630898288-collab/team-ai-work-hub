import { useEffect, useMemo, useState } from 'react';
import { api, type Meta, type SkillToken } from '../api';
import { copyText } from '../share';
import { useT } from '../i18n';

type Mode = 'agent' | 'github';
type TFn = (zh: string, vars?: Record<string, string | number>) => string;

/** 生成可直接粘给 Agent 的安装指令：仓库、安装路径、.env 四项配置、自检要求全部自带 */
function buildAgentCommand(info: SkillToken, hubUrl: string, T: TFn) {
  const i = info.install;
  const env = [
    `HUB_URL=${hubUrl}`,
    `HUB_TOKEN=${info.token}`,
    `HUB_SHARECODE=${i.shareCode}`,
    `HUB_AUTHOR=${i.author}`,
  ].join('\n');

  return [
    ...(i.repoUrl ? [] : [
      T('注意：当前尚未配置成果发布 Skill 的仓库地址。请先让管理员在「后台 → 系统设置 → 成果发布 Skill」填写仓库地址，再复制这段指令。'),
      '',
    ]),
    T('请帮我安装「成果发布 Skill」并配置好。装完后我说「把这个成果发布到成果台」，你就按 SKILL.md 第一步自己判断该发哪种形态、填好完整元信息并推送。下面的信息已经齐全，请自己执行完，不要再向我索要配置。'),
    '',
    T('这个 Skill 不只是发 HTML，判断规则务必记住：'),
    T('- 已上线的网站/平台/在线文档/GitHub 仓库 → 用 --link 登记为外部链接，不上传文件；'),
    T('- 只有本地 HTML Demo → 上传 Demo 文件；PDF → 直接上传，浏览器能翻页看；'),
    T('- 本机 localhost / 127.0.0.1 / 内网地址 → 不要发布（同事打不开），改建议我发 HTML Demo；没有 Demo 就问我「要不要做一份 HTML Demo」或「把系统搭建思路写成一份 HTML 分享文档」；'),
    T('- Word/PPT/Excel → 浏览器打不开，先转成 PDF/HTML 再发，或找公开在线链接走 --link；'),
    T('- 分享的是 Skill（目录含 SKILL.md，或 .zip 安装包）→ 走「Skill共享」通道：本地目录用 --skill 自动打包上传，已发布到 GitHub 的用 --link <仓库> --type skill 并填好 ZIP 下载直链；不要当成普通 HTML 发，也不要漏掉技能目录名和下载直链；'),
    T('- 每次使用这个 Skill，脚本会自动检查 GitHub 上的新版本并在输出里给 update 字段：若 update.available=true，先问我「要现在更新吗」，我同意才执行 --self-update 并重跑原任务，我拒绝就执行 --dismiss-update 后继续；不要擅自更新、不要重填 .env；'),
    T('- 发布后按脚本返回的 preview 字段告诉我能不能在浏览器直接打开看；若 hidden=true，要说明成果被管理员隐藏、前台暂时不显示。'),
    '',
    T('【1】下载 Skill'),
    T('仓库：{repo}', { repo: i.repoUrl }),
    T('ZIP 直链：{zip}', { zip: i.zipUrl }),
    T('执行：git clone --depth 1 {repo} /tmp/publish-html-hub-src', { repo: i.repoUrl }),
    T('如果 git 不可用或网络不通，就下载上面的 ZIP 并解压（解压出的目录名会带 -main 后缀）。'),
    '',
    T('【2】安装到技能目录'),
    T('装到你当前 Agent 的技能目录（也就是你平时加载 SKILL.md 的那个目录）。不要照抄任何示例路径，以你自己运行环境的实际位置为准。'),
    T('把含 SKILL.md、scripts/、.env.example 的那层目录整体复制过去，目录名必须是 {dir}。', { dir: i.skillDir }),
    T('不确定技能目录在哪，就先查你所在平台的说明或已有 Skill 的位置；确实找不到再问我，不要凭猜测新建目录。'),
    T('目标目录已存在时先改名备份再替换，不要留下两份同名 Skill。'),
    '',
    T('【3】写入我的专属配置'),
    T('在【2】刚装好的 {dir} 目录里执行 cp .env.example .env，然后把 .env 写成下面四行（不要加引号）：', { dir: i.skillDir }),
    env,
    '',
    T('说明：'),
    T('- HUB_URL 用裸域名，不要带 ?sharecode；分享码单独填 HUB_SHARECODE，脚本会自动拼接。'),
    T('- 仓库里的 .env.example 是空模板，不含任何令牌。HUB_TOKEN 是我个人专属令牌，必须按上面填好，否则发布会返回 403。'),
    T('- .env 属于个人凭据：不要提交到 Git、不要转发给别人、不要写进任何成果文件。'),
    '',
    T('【4】自检并回报'),
    T('确认 SKILL.md、VERSION、scripts/publish.mjs、scripts/update.mjs 都存在、.env 四项都已填写；读一遍 SKILL.md，重点记住「第零步：运行时自动检查更新」和「第一步：先判断发什么形态」的决策树，以及必填字段规格（标题 / 一句话价值 / 作用与价值 / 标签 / 检索词 / 时效）。'),
    T('完成后回复「已安装，发布者={author}，已理解形态判断规则」。以后我说「发布到成果台」就直接调用这个 Skill，不要每次都问我发链接还是发文件。', { author: i.author }),
    '',
    T('补充：这条令牌由成果台管理员在后台管理，可被停用或删除。若之后发布提示「令牌无效或已停用」，我会回成果台点「安装成果发布 Skill」拿新令牌。'),
  ].join('\n');
}

export default function SkillInstallModal({ meta, onClose }: { meta: Meta; onClose: () => void }) {
  const T = useT();
  const [mode, setMode] = useState<Mode>('agent');
  const [info, setInfo] = useState<SkillToken | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [showToken, setShowToken] = useState(true);
  const [copied, setCopied] = useState('');

  const load = () => {
    setErr('');
    api.skillToken()
      .then(setInfo)
      .catch((e: Error) => setErr(e.message));
  };
  useEffect(load, []);

  const hubUrl = (info?.install.hubUrl || meta.skill?.hubUrl || window.location.origin).replace(/\/+$/, '');
  const envText = useMemo(() => {
    if (!info) return '';
    return [
      `HUB_URL=${hubUrl}`,
      `HUB_TOKEN=${info.token}`,
      `HUB_SHARECODE=${info.install.shareCode}`,
      `HUB_AUTHOR=${info.install.author}`,
    ].join('\n');
  }, [info, hubUrl]);
  const command = useMemo(() => (info ? buildAgentCommand(info, hubUrl, T) : ''), [info, hubUrl, T]);

  /** 剪贴板不可用时把代码块选中，用户直接 ⌘/Ctrl+C 就能拿走，不必手动拖选一大段 */
  const selectCode = (text: string) => {
    const pre = Array.from(document.querySelectorAll<HTMLPreElement>('.skill-code')).find(
      (el) => el.textContent === text,
    );
    if (!pre) return;
    const range = document.createRange();
    range.selectNodeContents(pre);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  };

  /** 点击瞬间就给反馈，避免剪贴板 API 慢/挂起时用户以为按钮没反应 */
  const copy = async (text: string, key: string) => {
    setCopied(`pending:${key}`);
    const ok = await copyText(text);
    if (!ok) selectCode(text);
    setCopied(ok ? key : `fail:${key}`);
    window.setTimeout(() => setCopied(''), 4000);
  };
  const copyLabel = (key: string, done: string, normal: string) => {
    if (copied === `pending:${key}`) return T('正在复制…');
    if (copied === key) return done;
    if (copied === `fail:${key}`) return T('已选中文本，请按 ⌘/Ctrl+C');
    return normal;
  };

  const reset = async () => {
    if (!window.confirm(T('重置后当前令牌立即作废，已经装好的 Skill 需要把新令牌重新写进 .env 才能发布。确定要重置吗？'))) return;
    setBusy(true);
    setErr('');
    try {
      setInfo(await api.resetSkillToken());
      setCopied('');
    } catch (e: any) {
      setErr(T('重置失败：{message}', { message: e.message }));
    }
    setBusy(false);
  };

  const repoUrl = info?.install.repoUrl ?? meta.skill?.repoUrl ?? '';
  const zipUrl = info?.install.zipUrl ?? meta.skill?.zipUrl ?? '';
  const skillDir = info?.install.skillDir ?? meta.skill?.skillDir ?? 'publish-html-hub';

  return (
    <div
      className="modal-mask"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div className="modal skill-modal">
        <h3>{T('安装成果发布 Skill')}</h3>
        <p className="hint" style={{ marginTop: -8 }}>
          {T('装好之后说一句「把这个成果发布到成果台」，Agent 会自己判断形态：已上线的平台 / GitHub 仓库登记为外部链接，本地 HTML Demo 与 PDF 直接上传，Skill 走「Skill共享」通道（可下载安装包 + 一键复制安装指令）；本机 localhost 链接不会发布，会改建议做一份 Demo 或写一份搭建思路文档。')}
        </p>

        {err && <div className="banner" style={{ marginTop: 12 }}>{err}</div>}

        {!info && !err && <div className="faint" style={{ padding: '24px 0' }}>{T('正在为你生成专属发布令牌…')}</div>}

        {info && (
          <>
            <div className="publish-tabs">
              <button type="button" className={`publish-tab ${mode === 'agent' ? 'active' : ''}`} onClick={() => setMode('agent')}>
                {T('复制指令给 Agent')}
              </button>
              <button type="button" className={`publish-tab ${mode === 'github' ? 'active' : ''}`} onClick={() => setMode('github')}>
                {T('去 GitHub 下载安装')}
              </button>
            </div>

            {/* 个人专属令牌：两种方式都要用到，GitHub 的 .env.example 是空模板 */}
            <div className="skill-token-box">
              <div className="skill-token-head">
                <b>{T('你的专属发布令牌')}</b>
                <span className="small faint">
                  {info.created
                    ? T('本次为你新签发')
                    : T('沿用上次签发的令牌（重复打开不会变，已装好的 Skill 不受影响）')}
                </span>
              </div>
              <div className="skill-token-value mono">
                {showToken ? info.token : `${info.token.slice(0, 8)}${'•'.repeat(16)}`}
                <button className="ghost-btn" onClick={() => setShowToken((v) => !v)}>{showToken ? T('隐藏') : T('显示')}</button>
                <button className="ghost-btn" onClick={() => void copy(info.token, 'token')}>
                  {copyLabel('token', T('已复制 ✓'), T('复制令牌'))}
                </button>
              </div>
              <div className="skill-token-foot small faint">
                {T('绑定账号：{name} · 管理员可停用或删除 · 令牌等同发布权限，不要转发给别人', { name: info.ownerName })}
                <button className="ghost-btn" disabled={busy} onClick={() => void reset()} style={{ marginLeft: 8 }}>
                  {T('重置令牌')}
                </button>
              </div>
            </div>

            {mode === 'agent' ? (
              <>
                <div className="hint" style={{ margin: '14px 0 8px' }}>
                  {T('把下面整段复制，直接粘给任意 Agent，它会自己下载、按自身环境的技能目录安装并写好 .env。仓库不含通用令牌，这段指令里已经带上你自己的令牌，也写明了「发链接还是发文件」的判断规则。')}
                </div>
                <pre className="skill-code">{command}</pre>
                <div className="skill-actions">
                  <button className="primary-btn" onClick={() => void copy(command, 'command')}>
                    {copyLabel('command', T('已复制，发给 Agent 即可 ✓'), T('一键复制安装指令'))}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="hint" style={{ margin: '14px 0 8px' }}>
                  {T('手动安装：下载仓库 → 把目录放到本机技能目录 → 把上面的令牌填进 .env。')}
                </div>
                <div className="skill-steps">
                  <div><span>1</span> {T('打开 GitHub 仓库，点 Code → Download ZIP（或直接下 ZIP）')}</div>
                  <div><span>2</span> {T('解压后把目录重命名为 {dir}，放到你所用 Agent 的技能目录下（不同 Agent 位置不同，按它自身的技能目录来）', { dir: skillDir })}</div>
                  <div><span>3</span> {T('在技能目录执行 cp .env.example .env，按下面内容填好四项；仓库里没有令牌，必须自己填 HUB_TOKEN')}</div>
                  <div><span>4</span> {T('读一遍 SKILL.md 的「第一步：先判断发什么形态」——线上地址走 --link，本地 Demo / PDF 传文件，本机链接不发布')}</div>
                </div>
                {repoUrl ? (
                  <div className="skill-actions" style={{ justifyContent: 'flex-start' }}>
                    <a className="primary-btn skill-link" href={repoUrl} target="_blank" rel="noreferrer">
                      {T('打开 GitHub 仓库 ↗')}
                    </a>
                    <a className="ghost-btn skill-link" href={zipUrl} target="_blank" rel="noreferrer">
                      {T('直接下载 ZIP ↗')}
                    </a>
                  </div>
                ) : (
                  <div className="hint" style={{ margin: '10px 0' }}>
                    {T('管理员尚未配置 Skill 仓库地址。请在「后台 → 系统设置 → 成果发布 Skill」填写仓库地址后，再回到这里手动安装。')}
                  </div>
                )}
                <pre className="skill-code skill-code-short">{envText}</pre>
                <div className="skill-actions">
                  <button className="ghost-btn" onClick={() => void copy(envText, 'env')}>
                    {copyLabel('env', T('已复制 ✓'), T('复制 .env 配置'))}
                  </button>
                </div>
              </>
            )}
            {copied.startsWith('fail:') && (
              <div className="banner" style={{ marginTop: 10 }}>
                {T('自动复制被浏览器拦截，已帮你选中上面的文本，按 ⌘/Ctrl + C 即可复制。')}
              </div>
            )}
          </>
        )}

        <div className="modal-actions" style={{ marginTop: 16 }}>
          <button className="ghost-btn" onClick={onClose} disabled={busy}>{T('关闭')}</button>
        </div>
      </div>
    </div>
  );
}
