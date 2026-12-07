import { useEffect, useState } from 'react';
import { api, fmtDate, type AdminUser } from '../../api';

const providerLabel: Record<string, string> = {
  feishu: '飞书',
  admin: '本地账号',
  password: '口令',
};

/** 页码窗口：超过 7 页时只显示当前页附近，避免把整条翻页栏撑爆 */
function pagerPages(current: number, total: number): number[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const start = Math.max(1, Math.min(current - 3, total - 6));
  return Array.from({ length: 7 }, (_, i) => start + i);
}

export default function Users() {
  const [items, setItems] = useState<AdminUser[]>([]);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [active, setActive] = useState(0);
  const [stopped, setStopped] = useState(0);

  const reload = (p = page) =>
    api
      .users(p)
      .then((r) => {
        setItems(r.items);
        setPage(r.page);
        setTotal(r.total);
        setTotalPages(r.totalPages);
        setActive(r.active);
        setStopped(r.stopped);
      })
      .catch((e: Error) => setErr(e.message));

  useEffect(() => {
    reload(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function goToPage(p: number) {
    if (p < 1 || p > totalPages || p === page) return;
    setErr('');
    setMsg('');
    reload(p);
  }

  async function toggleDisabled(u: AdminUser) {
    const next = !u.disabled;
    const text = next
      ? `确定停用「${u.name}」吗？\n\n停用后其登录会话会立即失效，且无法再次登录，直到重新启用。`
      : `确定重新启用「${u.name}」吗？`;
    if (!window.confirm(text)) return;
    setBusy(u.id);
    setErr('');
    setMsg('');
    try {
      await api.setUserDisabled(u.id, next);
      setMsg(next ? `已停用「${u.name}」` : `已启用「${u.name}」`);
      await reload(page);
    } catch (e: any) {
      setErr(e?.message ?? '操作失败');
    }
    setBusy('');
  }

  async function toggleRole(u: AdminUser) {
    const next = u.role !== 'admin';
    const text = next
      ? `确定把「${u.name}」设为管理员吗？\n\n管理员可以上传/删除成果、发布令牌、修改系统设置。`
      : `确定取消「${u.name}」的管理员权限吗？`;
    if (!window.confirm(text)) return;
    setBusy(u.id);
    setErr('');
    setMsg('');
    try {
      await api.setUserRole(u.id, next ? 'admin' : 'member');
      setMsg(next ? `已将「${u.name}」设为管理员` : `已取消「${u.name}」的管理员权限`);
      await reload(page);
    } catch (e: any) {
      setErr(e?.message ?? '操作失败');
    }
    setBusy('');
  }

  return (
    <div className="panel">
      <h3>用户管理（{total}）</h3>
      <div className="sub">
        同事登录后会出现在这里。共 {active} 人正常{stopped > 0 ? `、${stopped} 人已停用` : ''}，按最近访问时间从新到旧排列，每页最多 20 人。
        停用会立即作废其会话。
      </div>

      {err && <div className="alert">{err}</div>}
      {msg && <div className="banner info">{msg}</div>}

      {!items.length ? (
        <div className="faint">还没有人登录过。配置好飞书后，同事首次登录即会出现在这里。</div>
      ) : (
        <>
          <table className="table">
            <thead>
              <tr>
                <th>用户</th>
                <th>来源</th>
                <th>角色</th>
                <th>状态</th>
                <th>最近访问</th>
                <th>访问次数</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {items.map((u) => {
                const isLocal = u.provider === 'admin';
                const lastSeen = u.last_seen_at || u.last_login_at;
                return (
                  <tr key={u.id} style={u.disabled ? { opacity: 0.55 } : undefined}>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {u.avatar ? (
                          <img src={u.avatar} alt="" style={{ width: 28, height: 28, borderRadius: '50%' }} />
                        ) : (
                          <span
                            style={{
                              width: 28,
                              height: 28,
                              borderRadius: '50%',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              background: '#e8eaed',
                              fontSize: 12,
                            }}
                          >
                            {u.name.slice(0, 1)}
                          </span>
                        )}
                        <div>
                          <div>{u.name}</div>
                          {u.email && <div className="faint small">{u.email}</div>}
                        </div>
                      </div>
                    </td>
                    <td className="small">{providerLabel[u.provider] ?? u.provider}</td>
                    <td>
                      <span className={u.role === 'admin' ? 'tag' : 'faint small'}>
                        {u.role === 'admin' ? '管理员' : '成员'}
                      </span>
                    </td>
                    <td>
                      {u.disabled ? (
                        <span className="small">已停用{u.disabled_at ? ` · ${fmtDate(u.disabled_at)}` : ''}</span>
                      ) : (
                        <span className="small verified">正常</span>
                      )}
                    </td>
                    <td className="small">{lastSeen ? fmtDate(lastSeen) : '—'}</td>
                    <td className="small">{Number(u.visit_count ?? 0)} 次</td>
                    <td>
                      {isLocal ? (
                        <span className="faint small">不可停用</span>
                      ) : (
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button className="ghost-btn" disabled={busy === u.id} onClick={() => toggleDisabled(u)}>
                            {u.disabled ? '启用' : '停用'}
                          </button>
                          <button className="ghost-btn" disabled={busy === u.id} onClick={() => toggleRole(u)}>
                            {u.role === 'admin' ? '取消管理员' : '设为管理员'}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <div className="user-pager">
            <button className="ghost-btn" disabled={page <= 1 || !!busy} onClick={() => goToPage(page - 1)}>
              上一页
            </button>
            {pagerPages(page, totalPages).map((p) => (
              <button
                key={p}
                className={p === page ? 'ghost-btn active' : 'ghost-btn'}
                disabled={!!busy}
                onClick={() => goToPage(p)}
              >
                {p}
              </button>
            ))}
            <button className="ghost-btn" disabled={page >= totalPages || !!busy} onClick={() => goToPage(page + 1)}>
              下一页
            </button>
            <span className="small faint">
              第 {page} / {totalPages} 页 · 共 {total} 人
            </span>
          </div>
        </>
      )}
    </div>
  );
}
