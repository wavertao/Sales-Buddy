import React, { useEffect, useState } from 'react';
import { ASSESSMENT_LABEL, type AssessmentVerdict, type DeliveryTask } from '../../../../../packages/contracts/bid-delivery';
import type { BidRow } from '../demo';
import { useP9 } from '../store';
import { Btn } from '../ui';
import type { ComplianceCounts } from './delivery-files';
import { loadPeople, type Person } from '../../tender/role-owners';

/**
 * 016 分发后的「指派 → 评估」两步。
 * 接口：
 *   GET   /tender/assignees                           → [{ id, name, role? }]  可指派的人（见 tender/role-owners.tsx）
 *   PATCH /bids/:id/delivery/:task/assignee           { assigneeId }
 *   POST  /bids/:id/delivery/:task/assessment         { verdict: 'ok'|'risk'|'reassign', note }
 */

type UserLike = { id?: string; name?: string; role?: string } | null | undefined;

/** 投标负责人、主管、管理员可以指派、改派、审核（和 015 的 canEdit 口径一致） */
export const canManageBid = (bid: BidRow | undefined, user: UserLike) =>
  !!bid?.mine || user?.role === 'admin' || user?.role === 'manager';

export function usePeople(): Person[] {
  const { api, bid } = useP9();
  const [people, setPeople] = useState<Person[]>([]);
  useEffect(() => {
    let active = true;
    void loadPeople(api, bid.id).then(list => { if (active) setPeople(list); }).catch(() => { if (active) setPeople([]); });
    return () => { active = false; };
  }, [api, bid.id]);
  return people;
}

export function PersonSelect({ value, onChange, label, placeholder = '选择负责人' }: { value: string; onChange: (id: string) => void; label: string; placeholder?: string }) {
  const people = usePeople();
  return <select aria-label={label} value={value} onChange={e => onChange(e.target.value)}>
    <option value="">{placeholder}</option>
    {people.map(p => <option key={p.id} value={p.id}>{p.name}{p.role ? ' · ' + p.role : ''}</option>)}
  </select>;
}

/** 指派 / 改派：负责人、主管、管理员可改；其他人看到「待指派」提示 */
export function AssignControl({ task, canAssign, onAssign }: { task: DeliveryTask; canAssign: boolean; onAssign: (id: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(!task.assigned);
  const [who, setWho] = useState(task.assigneeId || '');
  useEffect(() => { setWho(task.assigneeId || ''); setEditing(!task.assigned); }, [task.assigneeId, task.assigned]);
  const reassigned = task.assessment?.verdict === 'reassign';
  if (!canAssign) return task.assigned ? null
    : <p className="delivery-assign is-empty">这个交付物还没有指派负责人，等投标负责人指派。</p>;
  if (!editing) return <p className="delivery-assign">负责人：<b>{task.owner}</b>
    <button type="button" className="tb-linkbtn" onClick={() => setEditing(true)}>改派</button></p>;
  return <div className={'delivery-assign is-editing' + (task.assigned ? '' : ' is-empty')}>
    {reassigned && <p className="delivery-assess-note is-risk">{task.assessment!.by} 退回改派：{task.assessment!.note}</p>}
    <span>{task.assigned ? '改派给' : '指派给'}</span>
    <PersonSelect label="负责人" value={who} onChange={setWho} />
    <Btn kind="primary" size="sm" disabled={!who || who === task.assigneeId} onClick={() => void onAssign(who).then(saved => { if (saved) setEditing(false); })}>确定</Btn>
    {task.assigned && <Btn kind="ghost" size="sm" onClick={() => { setWho(task.assigneeId || ''); setEditing(false); }}>取消</Btn>}
    <small>{task.assigned ? '改派后，新负责人收到待办，原负责人填过的能否达成保留。' : '指派后，负责人收到待办，先逐条填能否达成再提交评估。'}</small>
  </div>;
}

const VERDICTS: AssessmentVerdict[] = ['ok', 'risk', 'reassign'];
const NOTE_HINT: Record<AssessmentVerdict, string> = {
  ok: '补充说明（选填）',
  risk: '写明风险和需要的支持：缺什么资料、要哪个部门配合、可能延期几天',
  reassign: '写明原因，例如不属于本部门、没有相关资质或人手',
};

/**
 * 整体评估：逐条能否达成填完后，负责人给交付物一个结论。这一步就是「接收」。
 * - 可按时完成 → 执行中
 * - 有风险，需要支持 → 执行中，说明推给投标负责人
 * - 无法承担，请改派 → 回到待指派
 * 「待验证」不挡评估（验证本来就在执行中做），只挡上传送审。
 */
export function AssessPanel({ task, counts, onSubmit }: { task: DeliveryTask; counts: ComplianceCounts; onSubmit: (v: AssessmentVerdict, note: string) => Promise<boolean> }) {
  const done = task.assessment && task.assessment.verdict !== 'reassign' ? task.assessment : null;
  const [editing, setEditing] = useState(!done);
  const [verdict, setVerdict] = useState<AssessmentVerdict>(done?.verdict || 'ok');
  const [note, setNote] = useState(done?.note || '');
  useEffect(() => { setEditing(!done); setVerdict(done?.verdict || 'ok'); setNote(done?.note || ''); }, [done?.verdict, done?.note, done?.at]);
  if (!editing && done) return <section className={'delivery-assess is-done' + (done.verdict === 'risk' ? ' is-risk' : '')}>
    <b>评估：{ASSESSMENT_LABEL[done.verdict]}</b><small>{done.by} · {done.at.slice(5, 16).replace('T', ' ')}</small>
    {done.note && <p className="delivery-assess-note">{done.note}</p>}
    {task.mine && task.state === '待上传' && <button type="button" className="tb-linkbtn" onClick={() => setEditing(true)}>修改评估</button>}
  </section>;
  if (task.state !== '待上传' || task.filename) return null;
  if (!task.mine) return <section className="delivery-assess is-wait"><b>等待 {task.owner} 提交评估</b>
    <small>负责人逐条填完能否达成后，给出整体结论：能否按时完成、有没有风险。</small></section>;
  const needNote = verdict !== 'ok';
  const notReady = verdict !== 'reassign' && (!counts.loaded || counts.pending > 0);
  return <section className="delivery-assess">
    <b>提交评估</b><small>逐条能否达成填完后，告诉投标负责人这个交付物整体能不能按时完成。</small>
    <div className="delivery-assess-options" role="radiogroup" aria-label="整体评估">
      {VERDICTS.map(v => <label key={v} className={'delivery-assess-option is-' + v + (verdict === v ? ' on' : '')}>
        <input type="radio" name={'assess-' + task.id} checked={verdict === v} onChange={() => setVerdict(v)} />{ASSESSMENT_LABEL[v]}</label>)}
    </div>
    <textarea value={note} maxLength={1000} onChange={e => setNote(e.target.value)} placeholder={NOTE_HINT[verdict] + (needNote ? '（必填）' : '')} />
    <div className="delivery-actions">
      <Btn kind="primary" size="sm" disabled={notReady || (needNote && !note.trim())}
        title={notReady ? `还有 ${counts.pending} 条没填能否达成` : undefined}
        onClick={() => void onSubmit(verdict, note.trim()).then(saved => { if (saved) setEditing(false); })}>{verdict === 'reassign' ? '退回改派' : '提交评估'}</Btn>
      {done && <Btn kind="ghost" size="sm" onClick={() => setEditing(false)}>取消</Btn>}
      {notReady && <small className="step-alert">{!counts.loaded ? '等待加载客户需求。' : `还有 ${counts.pending} 条没填能否达成，填完才能提交（选「请改派」不用填）。`}</small>}
      {!notReady && counts.unverified > 0 && verdict !== 'reassign' && <small>有 {counts.unverified} 条待验证，可以先提交评估，上传送审前要改成结论。</small>}
    </div>
  </section>;
}
