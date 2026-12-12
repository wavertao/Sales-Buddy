import React, { useEffect, useMemo, useState } from 'react';
import type { WorkItem } from '../../tender/TenderBreakdown';
import { loadPeople, loadRoleOwners, type Person } from '../../tender/role-owners';
import { useP9 } from '../store';
import { Btn } from '../ui';

/**
 * 016 分发确认：每个交付物落到具体的人。
 * 默认值按「部门默认负责人」配置（标书解析规则 → 系统设置）填；可以逐个改，也可以空着（分发后进「待指派」）。
 * 请求体：POST /bids/:id/tender/dispatch { assignments: { [bidItemId]: userId } }，后端 015 + 016。
 */
export function DispatchConfirm({ items, busy, onConfirm, onCancel }: {
  items: WorkItem[]; busy: boolean; onConfirm: (assignments: Record<string, string>) => void; onCancel: () => void;
}) {
  const { api, bid } = useP9();
  const [people, setPeople] = useState<Person[]>([]);
  const [defaults, setDefaults] = useState<Record<string, string>>({});
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [picked, setPicked] = useState<Record<string, string>>({});
  useEffect(() => {
    let active = true;
    void Promise.all([loadPeople(api, bid.id), loadRoleOwners(api, bid.id)]).then(([p, o]) => {
      if (!active) return;
      setPeople(p); setDefaults(o); setLoadState('ready');
      setPicked(cur => Object.fromEntries(items.map(w => [w.id, cur[w.id] ?? (p.some(person => person.id === o[w.assigneeRole]) ? o[w.assigneeRole] : '')])));
    }).catch(() => { if (active) setLoadState('failed'); });
    return () => { active = false; };
  }, [api, bid.id, items]);
  const empty = items.filter(w => !picked[w.id]).length;
  const roles = useMemo(() => [...new Set(items.map(w => w.assigneeRole).filter(Boolean))], [items]);
  const setRole = (role: string, id: string) => setPicked(p => ({ ...p, ...Object.fromEntries(items.filter(w => w.assigneeRole === role).map(w => [w.id, id])) }));
  const options = people.map(p => <option key={p.id} value={p.id}>{p.name}{p.role ? ' · ' + p.role : ''}</option>);
  return (
    <div className="tb-bsd is-pending dispatch-assign" role="group" aria-label="分发确认" aria-busy={busy || loadState === 'loading'}>
      <b>确认分发 {items.length} 个交付物</b>
      <span>每个交付物指派一位负责人。默认按「部门默认负责人」填，可以逐个改；空着的分发后进「待指派」，之后再指派。分发后仍可修改拆解，新增的交付物再点一次分发。</span>
      {loadState === 'loading' && <span role="status">正在加载人员名单和部门默认负责人…</span>}
      {loadState === 'failed' && <span className="step-alert" role="alert">无法读取人员名单或部门默认负责人，请取消后重试。</span>}
      {roles.length > 1 && !!people.length && <div className="dispatch-assign-roles">
        <small>按部门一次改：</small>
        {roles.map(r => <label key={r}>{r}<select disabled={busy || loadState !== 'ready'} aria-label={r + ' 部门统一指派'} value="" onChange={e => e.target.value && setRole(r, e.target.value)}>
          <option value="">{defaults[r] ? people.find(p => p.id === defaults[r])?.name || '选择' : '选择'}</option>{options}</select></label>)}
      </div>}
      <div className="dispatch-assign-table">
        <div className="dispatch-assign-row is-head"><span>交付物</span><span>主责部门</span><span>负责人</span><span>截止</span></div>
        {items.map(w => (
          <div key={w.id} className="dispatch-assign-row">
            <span title={w.title}>{w.deliverable || w.title}<small>{w.requirementCount ? `${w.requirementCount} 条需求` : '无条款，客户要交的文件'}</small></span>
            <span title={w.ownerReason}>{w.assigneeRole || '—'}</span>
            <span><select disabled={busy || loadState !== 'ready'} aria-label={(w.deliverable || w.title) + ' 负责人'} value={picked[w.id] || ''} onChange={e => setPicked({ ...picked, [w.id]: e.target.value })}>
              <option value="">待指派</option>{options}</select>
              {!!picked[w.id] && picked[w.id] === defaults[w.assigneeRole] && <small>部门默认</small>}</span>
            <span>{w.end?.slice(5) || '—'}</span>
          </div>
        ))}
      </div>
      <span className="tb-bsd-actions">
        {loadState === 'ready' && empty > 0 && <small>{empty} 个没选人，分发后进「待指派」</small>}
        <Btn kind="primary" size="sm" disabled={busy || loadState !== 'ready'} onClick={() => onConfirm(Object.fromEntries(Object.entries(picked).filter(([, v]) => v)))}>分发</Btn>
        <Btn kind="ghost" size="sm" disabled={busy} onClick={onCancel}>取消</Btn>
      </span>
    </div>
  );
}
