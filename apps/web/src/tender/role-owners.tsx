import React, { useEffect, useState } from 'react';
import { UserCheck } from 'lucide-react';

/**
 * 016 部门 → 默认负责人（chao 2026-12-11 确认：分发时要有这个配置）。
 * 交付物的主责是部门/角色代码（审查清单的角色字典，如 SLS、BSPD），分发时按这里自动填具体的人，分发弹窗里还可以逐个改。
 * 这份配置不进审查清单版本（改人不需要试跑、发布），保存即生效。
 *
 * 接口（后端 016）：
 *   GET /tender/assignees             → [{ id, name, role? }]   可指派的人（先列本团队所有用户）
 *   GET /tender/settings/role-owners  → { owners: { [roleCode]: userId } }
 *   PUT /tender/settings/role-owners  { owners: { [roleCode]: userId | null } }   admin、manager 可改
 */
export type Person = { id: string; name: string; role?: string };
type Api = (path: string, init?: { method?: string; body?: unknown }) => Promise<any>;

export async function loadPeople(api: Api, bidId?: string): Promise<Person[]> {
  const people = await api('/tender/assignees' + (bidId ? '?bidId=' + encodeURIComponent(bidId) : ''));
  return Array.isArray(people) ? people : [];
}
export async function loadRoleOwners(api: Api, bidId?: string): Promise<Record<string, string>> {
  const result = await api('/tender/settings/role-owners' + (bidId ? '?bidId=' + encodeURIComponent(bidId) : ''));
  return result?.owners && typeof result.owners === 'object' ? result.owners : {};
}

export function RoleOwnersPanel({ api, roles, canEdit }: { api: Api; roles: { code: string; label: string }[]; canEdit: boolean }) {
  const [people, setPeople] = useState<Person[]>([]);
  const [owners, setOwners] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [state, setState] = useState<'loading' | 'ready' | 'saving' | 'offline'>('loading');
  const [msg, setMsg] = useState('');
  useEffect(() => {
    let active = true;
    setState('loading');
    void Promise.all([loadPeople(api), api('/tender/settings/role-owners').then((r: { owners?: Record<string, string> }) => r?.owners || {})])
      .then(([p, o]) => { if (active) { setPeople(p); setOwners(o); setSaved(o); setState('ready'); } })
      .catch(() => { if (active) setState('offline'); });
    return () => { active = false; };
  }, [api]);
  const dirty = roles.some((r) => (owners[r.code] || '') !== (saved[r.code] || ''));
  async function save() {
    setState('saving'); setMsg('');
    try {
      const body = Object.fromEntries(roles.filter(r => (owners[r.code] || '') !== (saved[r.code] || '')).map(r => [r.code, owners[r.code] || null]));
      const r = await api('/tender/settings/role-owners', { method: 'PUT', body: { owners: body } });
      const next = r?.owners || owners; setOwners(next); setSaved(next); setMsg('已保存，下次分发按这个自动填人');
    } catch (e) { setMsg('保存失败：' + (e as Error).message); }
    finally { setState('ready'); }
  }
  const name = (id?: string) => people.find((p) => p.id === id)?.name;
  return (
    <div className="rp-card cl-pad cl-roles">
      <div className="cl-part-head"><UserCheck size={14} /><b>部门默认负责人</b><small>分发交付物时，按主责部门自动填这个人；分发时还可以逐个改。改这里不用试跑、发布，保存就生效。</small></div>
      {state === 'offline' && <p className="cl-banner">暂时无法读取部门默认负责人，请关闭后重试。</p>}
      <table className="rp-table">
        <thead><tr><th style={{ width: 180 }}>部门 / 角色</th><th>默认负责人</th></tr></thead>
        <tbody>
          {roles.map((r) => (
            <tr key={r.code}>
              <td><b>{r.code}</b>{r.label && <small className="rp-muted"> · {r.label}</small>}</td>
              <td>{canEdit && state !== 'offline'
                ? <select className="cl-input" value={owners[r.code] || ''} disabled={state !== 'ready'} onChange={(e) => setOwners({ ...owners, [r.code]: e.target.value })}>
                    <option value="">不设（分发时手选）</option>
                    {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.role ? ' · ' + p.role : ''}</option>)}
                  </select>
                : name(owners[r.code]) || <span className="rp-muted">未设</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {canEdit && state !== 'offline' && <div className="cl-row">
        <button className="rp-btn primary" disabled={!dirty || state !== 'ready'} onClick={() => void save()}>保存</button>
        {msg && <small className="rp-muted">{msg}</small>}
      </div>}
    </div>
  );
}
