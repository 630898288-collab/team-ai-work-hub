import { useMemo, useState } from 'react';
import { type Asset, type SkillMeta, fmtDate } from '../api';
import { copyText, shareUrl, withShare } from '../share';

/**
 * Skill 共享的详情页主区。
 * 与 HTML/PDF 的根本区别：安装包不可在浏览器里预览，交付动作是「下载」或「复制安装指令」。
 */
export default function SkillPanel({ asset }: { asset: Asset }) {
  const [copied, setCopied] = useState('');

  const skill: SkillMeta = useMemo(() => {
    const raw = (asset.metadata as Record<string, unknown> | undefined)?.skill;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as SkillMeta) : {};
  }, [asset.metadata]);

  const skillDir = skill.skillDir || asset.slug || 'my-skill';
  const dlPath = `/dl/${asset.id}`;
  const downloadUrl = shareUrl(dlPath);
  const detailUrl = shareUrl(`/a/${asset.id}`);
  const sourceUrl = skill.repoUrl || (asset.preview_url?.startsWith('http') ? asset.preview_url : '');

  const command = useMemo(() => {
    const lines = [
      `请帮我安装 Skill「${asset.title}」并配置好，装完后告诉我它能做什么、什么时候该用。`,
      '',
      '【1】下载安装包',
      `下载链接：${downloadUrl}`,
      '用 curl -L 或浏览器下载；如果下载下来是网页而不是 ZIP，打开成果台详情页点一次「下载 Skill 安装包」再试：',
      detailUrl,
    ];
    if (skill.downloadUrl) lines.push(`原始下载直链（备用）：${skill.downloadUrl}`);
    lines.push(
      '',
      '【2】安装到技能目录',
      '解压后找到含 SKILL.md 的那层目录，整体复制到你当前 Agent 的技能目录（你平时加载 Skill 的那个目录）。',
      `不要照抄任何示例路径，以你自己运行环境的实际位置为准；目录名必须是 ${skillDir}。`,
      '不确定技能目录在哪，就先查平台说明或已有 Skill 的位置；确实找不到再问我，不要凭猜测新建目录。',
      '目标目录已存在时先改名备份再替换，不要留下两份同名 Skill。',
      '',
      '【3】配置',
      skill.requiresEnv
        ? '按包内 .env.example 创建 .env 并填好需要的凭据；.env 属于个人配置，不要提交到 Git、不要转发给别人。'
        : '这个 Skill 无需额外配置。',
      '',
      '【4】自检并回报',
      '确认 SKILL.md 存在，读一遍它的触发条件、输入与用法，重点记住「什么时候该调用它」。',
      `完成后回复「已安装 ${asset.title}」并用一句话说明它能帮我做什么。以后遇到相关任务直接调用，不要每次都问我怎么装。`,
    );
    if (skill.installNote) lines.push('', `补充说明：${skill.installNote}`);
    return lines.join('\n');
  }, [asset.title, downloadUrl, detailUrl, skill, skillDir]);

  const copy = async (text: string, key: string) => {
    setCopied(`pending:${key}`);
    const ok = await copyText(text);
    if (!ok) {
      const pre = document.querySelector<HTMLPreElement>('.skill-share .skill-code');
      if (pre) {
        const range = document.createRange();
        range.selectNodeContents(pre);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
    }
    setCopied(ok ? key : `fail:${key}`);
    window.setTimeout(() => setCopied(''), 4000);
  };

  const copyLabel = (key: string) => {
    if (copied === `pending:${key}`) return '正在复制…';
    if (copied === key) return '已复制，发给 Agent 即可 ✓';
    if (copied === `fail:${key}`) return '已选中文本，请按 ⌘/Ctrl+C';
    return '一键复制安装指令';
  };

  return (
    <div className="skill-share">
      <div className="skill-share-head">
        <div>
          <div className="skill-share-kicker">Skill 共享 · 可下载安装</div>
          <h2>{asset.title}</h2>
          {asset.summary && <p className="skill-share-summary">{asset.summary}</p>}
        </div>
        <span className="skill-dir-chip" title="安装到技能目录时使用的目录名">{skillDir}</span>
      </div>

      {asset.description && <div className="skill-share-desc">{asset.description}</div>}

      <div className="skill-share-actions">
        <a className="primary-btn" href={withShare(dlPath)} rel="noreferrer">
          下载 Skill 安装包 ↓
        </a>
        <button className="primary-btn" onClick={() => void copy(command, 'cmd')}>
          {copyLabel('cmd')}
        </button>
        {sourceUrl && (
          <a className="ghost-btn" href={sourceUrl} target="_blank" rel="noreferrer">
            查看仓库 / 来源 ↗
          </a>
        )}
        <button className="ghost-btn" onClick={() => void copy(downloadUrl, 'link')}>
          {copied === 'link' ? '已复制直链 ✓' : '复制下载直链'}
        </button>
      </div>

      <div className="skill-share-meta">
        <span>v{asset.version ?? 1}</span>
        <span>{asset.author || '匿名'} · {fmtDate(asset.updated_at)}</span>
        {asset.file_size ? <span>{(asset.file_size / 1024).toFixed(0)} KB</span> : null}
        <span>{skill.requiresEnv ? '需要 .env 配置' : '无需额外配置'}</span>
        <span>{asset.source_kind === 'upload' ? '安装包托管在成果台' : '安装包托管在 GitHub / 外部'}</span>
      </div>

      <div className="skill-share-howto">
        <b>两种用法：</b>直接下载 ZIP 自己放进技能目录；或复制下面整段指令发给任意 Agent，它会按自身环境的技能目录下载、安装并读完 SKILL.md。
      </div>
      <pre className="skill-code">{command}</pre>

      <div className="skill-share-warn">
        安装包内含可执行脚本，请确认来源可信；解压后先读一遍 SKILL.md 再安装。成果台只做原样存储与下载，不解包、不执行其中的代码。
      </div>
      {copied === 'fail:cmd' && (
        <div className="banner" style={{ marginTop: 10 }}>
          自动复制被浏览器拦截，已帮你选中上面的文本，按 ⌘/Ctrl + C 即可复制。
        </div>
      )}
    </div>
  );
}
