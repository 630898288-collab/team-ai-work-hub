import { useEffect, useState } from 'react';
import { api, KEEP, type SettingsResponse } from '../../api';

const SECRET_KEYS = new Set(['llm.apiKey', 'feishu.appSecret', 'admin.password']);

const PROVIDERS = [
  { value: 'none', label: '不启用' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'ark', label: '火山引擎 ark' },
  { value: 'custom', label: '自定义（OpenAI 兼容）' },
];

const row: React.CSSProperties = { display: 'grid', gridTemplateColumns: '150px 1fr', gap: 12, alignItems: 'center', marginBottom: 12 };
const hint: React.CSSProperties = { fontSize: 12, opacity: 0.6, marginTop: 4, lineHeight: 1.6 };

export default function Settings() {
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; ms?: number; model?: string; reply?: string; error?: string } | null>(null);

  const load = () =>
    api.settings().then((r) => {
      setData(r);
      setForm(r.values);
    });

  useEffect(() => {
    load().catch((e: Error) => setErr(e.message));
  }, []);

  const configured = data?.configured ?? {};
  const eff = data?.effective;

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function save() {
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      const payload: Record<string, string> = {};
      for (const [k, v] of Object.entries(form)) {
        // 敏感字段留空且此前已配置 → 保持原样，不清空
        payload[k] = SECRET_KEYS.has(k) && !v && configured[k] ? KEEP : v;
      }
      const r = await api.saveSettings(payload);
      setData({ values: r.values, configured: r.configured, effective: r.effective });
      setForm(r.values);
      setMsg(r.changed.length ? `已保存并生效：${r.changed.join('、')}` : '没有变更');
      setTest(null);
    } catch (e: any) {
      setErr(e?.message ?? '保存失败');
    }
    setBusy(false);
  }

  async function testLlm() {
    setTesting(true);
    setTest(null);
    try {
      setTest(await api.testLlm());
    } catch (e: any) {
      setTest({ ok: false, error: e?.message ?? '测试失败' });
    }
    setTesting(false);
  }

  function fillRedirect() {
    setForm((f) => ({ ...f, 'feishu.redirectUri': `${window.location.origin}/api/auth/feishu/callback` }));
  }

  if (!data) return <div className="panel"><h3>系统设置</h3><div className="faint">加载中…</div></div>;

  return (
    <div className="panel">
      <h3>系统设置</h3>
      <div className="sub">改动保存后立即生效，无需重启服务。留空表示沿用环境变量中的值。</div>

      {err && <div className="alert">{err}</div>}
      {msg && <div className="banner info">{msg}</div>}

      {/* ---------- 站点信息 ---------- */}
      <h4 style={{ marginTop: 18, marginBottom: 10 }}>站点信息</h4>

      <div style={row}>
        <label>站点名称</label>
        <input
          className="text-input"
          placeholder="团队 AI 成果共享台"
          value={form['site.name'] ?? ''}
          onChange={set('site.name')}
        />
      </div>

      <div style={row}>
        <label>简称</label>
        <div>
          <input
            className="text-input"
            placeholder="AI 成果共享台"
            value={form['site.shortName'] ?? ''}
            onChange={set('site.shortName')}
          />
          <div style={hint}>用在页头、返回按钮等窄位置。留空则用默认简称。</div>
        </div>
      </div>

      <div style={row}>
        <label>副标题</label>
        <input
          className="text-input"
          placeholder="市场部 · 内部成果沉淀与检索"
          value={form['site.subtitle'] ?? ''}
          onChange={set('site.subtitle')}
        />
      </div>
      <div style={hint}>显示在页头与登录页，用来一句话说明这是谁的台子、拿来干什么。</div>

      <div style={row}>
        <label>英文站点名</label>
        <div>
          <input
            className="text-input"
            placeholder="Team AI Work Hub"
            value={form['site.nameEn'] ?? ''}
            onChange={set('site.nameEn')}
          />
          <div style={hint}>访客把网页切到英文时，页头与登录页显示的站名。留空使用默认英文名 Team AI Work Hub；不影响中文界面。</div>
        </div>
      </div>

      <div style={row}>
        <label>英文副标题</label>
        <div>
          <input
            className="text-input"
            placeholder="Team AI outputs, organized & searchable"
            value={form['site.subtitleEn'] ?? ''}
            onChange={set('site.subtitleEn')}
          />
          <div style={hint}>英文模式下的副标题；留空使用默认英文副标题。这里只翻译界面框架，不改动已上传成果的标题与内容。</div>
        </div>
      </div>

      <div style={row}>
        <label>分享码</label>
        <div>
          <input
            className="text-input"
            placeholder={eff?.share?.code || '留空即可（自建部署）'}
            value={form['share.code'] ?? ''}
            onChange={set('share.code')}
          />
          <div style={hint}>
            平台网关要求首次访问带 <code>?sharecode=</code>。应用用它给「复制分享链接」和站内跳转补码，
            即使用裸域名进来的管理员也能拿到完整链接。留空沿用部署默认码（占位符即当前生效值）；
            若平台换了新的分享码，在这里改一次即可。
          </div>
        </div>
      </div>

      {/* ---------- 大模型 ---------- */}
      <h4 style={{ marginTop: 18, marginBottom: 10 }}>大模型（自动生成成果卡片描述与检索词）</h4>

      <div style={row}>
        <label>服务商</label>
        <select className="text-input" value={form['llm.provider'] ?? 'none'} onChange={set('llm.provider')}>
          {PROVIDERS.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
      </div>

      <div style={row}>
        <label>API Key</label>
        <div>
          <input
            className="text-input"
            type="password"
            autoComplete="off"
            placeholder={configured['llm.apiKey'] ? '已配置，留空则不修改' : '填写 API Key'}
            value={form['llm.apiKey'] ?? ''}
            onChange={set('llm.apiKey')}
          />
          {configured['llm.apiKey'] && <div style={hint}>当前已配置。要清空请把下方「清除此项覆盖」勾上后保存空值。</div>}
        </div>
      </div>

      <div style={row}>
        <label>模型名</label>
        <input
          className="text-input"
          placeholder="例如 deepseek-chat"
          value={form['llm.model'] ?? ''}
          onChange={set('llm.model')}
        />
      </div>

      <div style={row}>
        <label>接口地址</label>
        <input
          className="text-input"
          placeholder="留空则用服务商默认地址"
          value={form['llm.baseUrl'] ?? ''}
          onChange={set('llm.baseUrl')}
        />
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 6, flexWrap: 'wrap' }}>
        <button className="ghost-btn" disabled={testing} onClick={testLlm}>
          {testing ? '测试中…' : '测试连通性'}
        </button>
        <span className="faint small">
          当前生效：{eff?.llm.provider ?? '-'} / {eff?.llm.model || '-'}
          {eff?.llm.enabled ? ' · 已启用' : ' · 未启用'}
        </span>
      </div>

      {test && (
        <div className={test.ok ? 'banner info' : 'alert'} style={{ marginTop: 8 }}>
          {test.ok ? (
            <>连通正常 · {test.ms}ms · 模型 {test.model}{test.reply ? ` · 回复「${test.reply}」` : ''}</>
          ) : (
            <>连通失败：{test.error}</>
          )}
        </div>
      )}

      {/* ---------- 飞书登录 ---------- */}
      <h4 style={{ marginTop: 24, marginBottom: 10 }}>飞书登录（同事的访问入口）</h4>

      {eff?.feishu.ready ? (
        <div className="banner info">飞书登录已就绪，前台已开放飞书入口。</div>
      ) : (
        <div className="banner">飞书凭证未配置，前台会提示同事联系管理员。</div>
      )}

      <div style={row}>
        <label>App ID</label>
        <input
          className="text-input"
          placeholder="cli_xxxxxxxx"
          value={form['feishu.appId'] ?? ''}
          onChange={set('feishu.appId')}
        />
      </div>

      <div style={row}>
        <label>App Secret</label>
        <div>
          <input
            className="text-input"
            type="password"
            autoComplete="off"
            placeholder={configured['feishu.appSecret'] ? '已配置，留空则不修改' : '填写 App Secret'}
            value={form['feishu.appSecret'] ?? ''}
            onChange={set('feishu.appSecret')}
          />
        </div>
      </div>

      <div style={row}>
        <label>回调地址</label>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="text-input"
            placeholder="https://你的域名/api/auth/feishu/callback"
            value={form['feishu.redirectUri'] ?? ''}
            onChange={set('feishu.redirectUri')}
          />
          <button className="ghost-btn" style={{ whiteSpace: 'nowrap' }} onClick={fillRedirect}>
            填入当前站点
          </button>
        </div>
      </div>
      <div style={hint}>
        这个地址必须同时填到飞书开放平台应用的「安全设置 → 重定向 URL」里，否则登录会失败。
      </div>

      <div style={row}>
        <label>管理员名单</label>
        <input
          className="text-input"
          placeholder="飞书邮箱或手机号，多个用逗号分隔"
          value={form['feishu.adminUsers'] ?? ''}
          onChange={set('feishu.adminUsers')}
        />
      </div>
      <div style={hint}>
        名单内的人飞书登录后即为管理员。留空时，第一位登录者自动成为管理员，之后登录的都是普通成员。
      </div>

      {/* ---------- 管理员账号 ---------- */}
      <h4 style={{ marginTop: 24, marginBottom: 10 }}>管理员账号（/admin/login 登录用）</h4>

      <div style={row}>
        <label>账号</label>
        <input
          className="text-input"
          placeholder="admin"
          value={form['admin.username'] ?? ''}
          onChange={set('admin.username')}
        />
      </div>

      <div style={row}>
        <label>密码</label>
        <div>
          <input
            className="text-input"
            type="password"
            autoComplete="new-password"
            placeholder={configured['admin.password'] ? '已配置，留空则不修改' : '设置新密码'}
            value={form['admin.password'] ?? ''}
            onChange={set('admin.password')}
          />
        </div>
      </div>
      <div style={hint}>
        这是独立于飞书的入口，飞书没配好时也进得来，建议改掉默认密码。
      </div>

      {/* ---------- 信息自动处理规则 ---------- */}
      <h4 style={{ marginTop: 24, marginBottom: 10 }}>信息自动处理规则（系统标签）</h4>
      <div style={hint}>
        标签按当前数据实时计算，不写进人工填写的标签里。改动保存后立即生效，无需重启、也不用重跑历史数据。
      </div>

      <div style={row}>
        <label>启用自动标签</label>
        <select className="text-input" value={form['rules.enabled'] ?? 'true'} onChange={set('rules.enabled')}>
          <option value="true">启用</option>
          <option value="false">关闭</option>
        </select>
      </div>

      <div style={row}>
        <label>热门统计窗口</label>
        <div>
          <input
            className="text-input"
            type="number"
            min="1"
            placeholder={String(eff?.rules?.hotDays ?? 7)}
            value={form['rules.hotDays'] ?? ''}
            onChange={set('rules.hotDays')}
          />
          <div style={hint}>近多少天内的去重浏览人数参与「近期热门」判定，默认 7 天。</div>
        </div>
      </div>

      <div style={row}>
        <label>近期热门阈值</label>
        <div>
          <input
            className="text-input"
            type="number"
            min="1"
            placeholder={String(eff?.rules?.hotViews ?? 30)}
            value={form['rules.hotViews'] ?? ''}
            onChange={set('rules.hotViews')}
          />
          <div style={hint}>
            近 N 天内浏览人数<strong>超过</strong>这个值 → 自动标「近期热门」，并在首页默认排序中置顶。默认 30 人。
          </div>
        </div>
      </div>

      <div style={row}>
        <label>多人收藏阈值</label>
        <div>
          <input
            className="text-input"
            type="number"
            min="1"
            placeholder={String(eff?.rules?.favoriteCount ?? 10)}
            value={form['rules.favoriteCount'] ?? ''}
            onChange={set('rules.favoriteCount')}
          />
          <div style={hint}>累计收藏人数<strong>超过</strong>这个值 → 自动标「多人收藏」。默认 10 人。</div>
        </div>
      </div>

      <div style={hint}>
        当前生效：{eff?.rules?.enabled ? '已启用' : '已关闭'} · 近 {eff?.rules?.hotDays ?? 7} 天浏览 &gt;{' '}
        {eff?.rules?.hotViews ?? 30} 人标「近期热门」 · 收藏 &gt; {eff?.rules?.favoriteCount ?? 10} 人标「多人收藏」。
        关闭后首页只保留管理员手动加精的「精华」筛选。
      </div>

      {/* ---------- 成果发布 Skill ---------- */}
      <h4 style={{ marginTop: 24, marginBottom: 10 }}>成果发布 Skill（前台安装弹窗）</h4>
      <div style={hint}>
        前台点「安装成果发布 Skill」会给当前账号签发一条专属发布令牌，并把下面的仓库地址写进安装指令。
        仓库里的 <code>.env.example</code> 是空模板、不含任何令牌，所以每位同事都必须把自己的令牌填进 .env 才能发布。
        换仓库时在这里改一次即可，无需重新构建前端。
      </div>

      <div style={row}>
        <label>GitHub 仓库地址</label>
        <div>
          <input
            className="text-input"
            placeholder={eff?.skill?.repoUrl || 'https://github.com/xxx/publish-html-hub'}
            value={form['skill.repoUrl'] ?? ''}
            onChange={set('skill.repoUrl')}
          />
          <div style={hint}>
            当前生效：{eff?.skill?.repoUrl || '（默认仓库）'} · ZIP 直链：{eff?.skill?.zipUrl || '—'}
          </div>
        </div>
      </div>

      <div style={row}>
        <label>成果台地址（可选）</label>
        <div>
          <input
            className="text-input"
            placeholder="留空则用用户当前访问的域名"
            value={form['skill.hubUrl'] ?? ''}
            onChange={set('skill.hubUrl')}
          />
          <div style={hint}>
            写进 .env 的 HUB_URL，必须是裸域名、不带 <code>?sharecode</code>；分享码会自动用「站点信息 → 分享码」的值填到 HUB_SHARECODE。
            一般留空即可：前端会取用户当前访问的域名，代理/多域名场景也不会错。
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
        <button className="primary-btn" disabled={busy} onClick={save}>
          {busy ? '保存中…' : '保存设置'}
        </button>
        <button className="ghost-btn" disabled={busy} onClick={() => load().then(() => setMsg('已重新加载'))}>
          重新加载
        </button>
      </div>
    </div>
  );
}
