// P9.2.1 基本信息（ATB 评审表 + 投标轮次）· P9.2.2 投标策略 · P9.2.3 节点推进确认弹窗
import React, { useEffect, useLayoutEffect, useState } from 'react';
import { Check, ChevronDown, ChevronRight, ChevronsRight, ClipboardList, Mic, RefreshCw, Sparkles, Target, ArrowRight, Undo2, TriangleAlert, PenLine, Plus, Lock } from 'lucide-react';
import type { DeliveryBoard, DeliveryTask } from '../../../../../packages/contracts/bid-delivery';
import './rounds.css';
import * as D from '../demo';
import { useP9 } from '../store';
import { Btn, Card, Check as Checkbox, Modal, Pill, SectionHead, cx } from '../ui';

function YesNo({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return (
    <span className="p9-yesno" role="radiogroup">
      <button type="button" className={cx(value && 'is-on')} onClick={() => onChange(true)} aria-pressed={value}>是</button>
      <button type="button" className={cx(!value && 'is-on')} onClick={() => onChange(false)} aria-pressed={!value}>否</button>
    </span>
  );
}

function JudgeRows({ rows, initial = true }: { rows: [string, string][]; initial?: boolean }) {
  const [vals, setVals] = useState<boolean[]>(rows.map(() => initial));
  return (
    <div className="p9-judge">
      {rows.map(([k, q], i) => (
        <div key={k} className="p9-judge-row">
          <b>{k}</b><span>{q}</span>
          <YesNo value={vals[i]} onChange={v => setVals(vs => vs.map((x, j) => j === i ? v : x))} />
        </div>
      ))}
    </div>
  );
}

/** 投标轮次：不固定个数。只显示已发生的轮次（含回退撤销的留痕）+ 「进入下一轮」入口。 */
function Rounds() {
  const { rounds, curRound, setModal } = useP9();
  const live = rounds.filter(r => r.state !== 'cancelled');
  return (
    <div className="p9-sec">
      <SectionHead name="投标轮次" summary={`当前 ${curRound.no} · ${curRound.label}${curRound.final ? '（最后一轮）' : ''}｜轮次不固定，按客户要求逐轮推进；名称可改`}
        badge={<><Pill tone="blue">第 {live.findIndex(r => r.state === 'now') + 1} 轮</Pill><Btn kind="outline" size="sm" icon={Undo2} disabled={live.length <= 1} onClick={() => setModal({ kind: 'round', dir: 'back' })}>回退到之前轮次</Btn><Btn kind="primary" size="sm" iconRight={ChevronRight} onClick={() => setModal({ kind: 'round', dir: 'next' })}>进入下一轮</Btn></>} />
      <div className="p9-rounds is-open">
        {rounds.map(r => (
          <div key={r.no} className={cx('p9-round-card', 'is-' + r.state)}>
            <span className="p9-round-top"><b>{r.no} · {r.label}</b>{r.final && <em className="p9-round-final">最后一轮</em>}<span className="p9-grow" />
              {r.state !== 'cancelled' && <button type="button" className="p9-round-edit" aria-label={`修改 ${r.no}`} onClick={() => setModal({ kind: 'roundEdit', roundNo: r.roundNo })}><PenLine size={10} /></button>}
              <i>{r.state === 'done' ? '已结束' : r.state === 'now' ? '当前轮次' : '已撤销'}</i></span>
            <small>{r.date ? r.date + ' 开始' : '—'}{r.due ? ` · 截止 ${r.due.slice(5)}` : ''}</small>
            <small className="p9-round-note">{r.locked && <Lock size={9} />}{r.note}</small>
          </div>
        ))}
        <button type="button" className="p9-round-card is-add" onClick={() => setModal({ kind: 'round', dir: 'next' })}><Plus size={12} />进入下一轮</button>
      </div>
    </div>
  );
}

function MultiOpp() {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>(D.OPP_NAME_CHOICES);
  return (
    <span className={cx('p9-field-box is-multi', open && 'is-open')} onClick={() => setOpen(!open)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); }} tabIndex={0} role="combobox" aria-expanded={open}>
      {picked[0] && <span className="p9-chip-sel">{picked[0]}</span>}
      {picked.length > 1 && <b className="p9-more">+{picked.length - 1}</b>}
      <span className="p9-grow" /><ChevronDown size={11} className={cx(open && 'rot-180')} />
      {open && <span className="p9-dropdown" onClick={e => e.stopPropagation()}>
        {D.OPP_NAME_CHOICES.map(o => (
          <button type="button" key={o} className={cx('p9-opt', picked.includes(o) && 'is-on')} onClick={() => setPicked(p => p.includes(o) ? p.filter(x => x !== o) : [...p, o])}><span className={cx('p9-optbox', picked.includes(o) && 'is-on')}>{picked.includes(o) && <Check size={9} strokeWidth={3} />}</span><span>{o}</span></button>
        ))}
      </span>}
    </span>
  );
}

export function Basic() {
  const { atb, setAtbField, notify } = useP9();
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const filledOf = (g: D.AtbGroup) => g.fields.filter(([, v]) => v).length;
  const total = atb.reduce((n, g) => n + g.fields.length, 0);
  const filled = atb.reduce((n, g) => n + filledOf(g), 0);
  return (
    <Card icon={ClipboardList} title="投标基本信息 · ATB 评审表" hint="商机判断四组字段 + SPP 团队角色；缺失项按 ATB 表提示补填"
      right={<><Pill tone={filled >= total ? 'green' : 'orange'}>{filled} / {total} 已填</Pill><Btn kind="primary" size="sm" icon={Check} onClick={() => notify('ATB 评审表已保存，缺失项已同步为待澄清')}>保存</Btn></>}>
      <div className="p9-secs">
        <Rounds />
        <div className="p9-sec">
          <SectionHead name="投标必要性判断" summary="3 项判断" bar="purple" badge={<><button type="button" className="p9-ai-link" onClick={() => notify('AI 提示：需求真实性请附业主与资金路径证据（如投资批复、融资意向书）')}>AI 提示</button><button type="button" className="p9-link" onClick={() => notify('填写规则：三项均为「是」才建议投标；任一为「否」需在备注写明理由并经 SPP 负责人确认')}>查看填写规则<ChevronRight size={10} /></button></>} />
          <JudgeRows rows={D.NECESSITY} />
        </div>
        {atb.map(g => {
          const done = filledOf(g);
          const isFold = folded[g.key];
          return (
            <div key={g.key} className="p9-sec">
              <SectionHead name={g.name} summary={done === 0 ? `${g.fields.length} 项 · 全部待补` : done === g.fields.length || g.key === 'basic' ? `${g.fields.length} 项` : `${g.fields.length} 项 · 缺 ${g.key === 'team' ? g.fields.filter(([, v]) => !v).map(([k]) => k).join('、') : g.fields.length - done + ' 项'}`}
                progress={{ done, total: g.fields.length }}
                action={<>{isFold ? '展开' : '收起'}{isFold ? <ChevronRight size={10} /> : <ChevronDown size={10} className="rot-180" />}</>}
                onAction={() => setFolded(f => ({ ...f, [g.key]: !f[g.key] }))} />
              {!isFold && (
                <div className="p9-fields">
                  {g.fields.map(([k, v]) => (
                    <label key={k} className="p9-field">
                      <span className="p9-field-label">{k}</span>
                      {k === '商机名称' ? <MultiOpp /> : (
                        <span className={cx('p9-field-box', !v && 'is-missing')}>
                          <input value={v} placeholder="点击填写" onChange={e => setAtbField(g.key, k, e.target.value)} />
                        </span>
                      )}
                    </label>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

export function Strategy() {
  const { bid, call, notify, syncNode } = useP9();
  const path = '/bids/' + encodeURIComponent(bid.id) + '/strategy';
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState(false);
  const [adopted, setAdopted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  React.useEffect(() => {
    let active = true;
    setFailed(false);
    void call(path).then(data => {
      if (!active) return;
      if (!data) { setFailed(true); return; }
      const s = data.strategy;
      const value = s.text ?? [s.scope, s.customer, s.competition].filter(Boolean).join('\n\n');
      setDraft(value); setSaved(value); setEditing(!value); setAdopted(s.status === 'archived');
    });
    return () => { active = false; };
  }, [path, call, attempt]);

  async function persist(adopt: boolean) {
    setBusy(true);
    const value = draft.trim();
    const result = await call(path, 'PUT', { text: value, status: adopt ? 'archived' : 'saved' });
    setBusy(false);
    if (!result) return;
    setSaved(value); setDraft(value); setEditing(false); setAdopted(adopt);
    syncNode(Math.max(1, result.currentNode));
    notify(adopt ? '已采用此策略' : '策略草稿已保存');
  }
  return <Card title="投标策略" icon={Target} right={<Pill tone={adopted && !editing ? 'green' : 'blue'}>{editing ? '编辑中' : adopted ? '已采用' : '草稿'}</Pill>}>
    {saved === null ? (failed ? <Btn onClick={() => retry(attempt + 1)}>重新读取策略</Btn> : <p>正在读取策略…</p>) :
      <div className="delivery-strategy"><label htmlFor="bid-strategy">策略正文</label>
        <textarea id="bid-strategy" rows={12} maxLength={20000} value={draft} readOnly={!editing} disabled={busy}
          placeholder="输入本次投标的策略，可分段填写报价思路、技术响应和团队分工。" onChange={e => setDraft(e.target.value)} />
        <div className="delivery-actions">{editing ? <>
          <Btn disabled={busy} onClick={() => { setDraft(saved); setEditing(false); }}>取消</Btn>
          <Btn disabled={busy || !draft.trim()} onClick={() => void persist(false)}>保存草稿</Btn>
        </> : <Btn icon={PenLine} onClick={() => setEditing(true)}>编辑</Btn>}
        <Btn kind="primary" icon={Check} disabled={busy || !draft.trim() || (!editing && adopted)} onClick={() => void persist(true)}>采用此策略</Btn></div>
      </div>}
  </Card>;
}

/** 节点弹窗定位：贴在被点节点的正下方、左缘对齐节点；靠右放不下时向左收，始终留 12px 边距。窗口缩放时重算。 */
function usePopPos(index: number, width: number) {
  const calc = () => {
    const el = document.querySelectorAll<HTMLElement>('.p9-node')[index - 1];
    if (!el) return { left: 12, top: 129 };
    const r = el.getBoundingClientRect();
    return { left: Math.max(12, Math.min(r.left, window.innerWidth - width - 12)), top: r.bottom + 8 };
  };
  const [pos, setPos] = useState(calc);
  useLayoutEffect(() => {
    const on = () => setPos(calc());
    on(); window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, width]);
  return pos;
}

/** P9.2.3：点节点条当前阶段弹出，贴在节点条下方、无遮罩。 */
export function AdvanceModal() {
  const { node, setModal, advanceNode, curRound, online } = useP9();
  const [from] = useState(node);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const close = () => { if (!pending) setModal(null); };
  const confirm = async () => {
    setPending(true);
    setError('');
    try {
      if (await advanceNode(from, note)) setModal(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '节点保存失败，请重试');
    } finally {
      setPending(false);
    }
  };
  const next = Math.min(9, node + 1);
  return (
    <div className="p9-pop-layer" onClick={close}>
      <div className="p9-modal is-pop" style={{ width: 520, ...usePopPos(node, 520) }} onClick={e => e.stopPropagation()} role="dialog" aria-label="推进到下一节点">
        <header className="p9-modal-head"><ChevronsRight size={15} className="ic-blue" /><h3>推进到下一节点</h3><span className="p9-grow" /><button type="button" className="p9-modal-x" onClick={close} aria-label="关闭">×</button></header>
        <div className="p9-modal-body is-gap12">
          <div className="p9-flow">
            <div className="p9-flow-card is-now"><b>{D.NODE_NO[node]} {D.NODES[node]}</b><small>进行中 · 10-20 14:20 起</small></div>
            <ArrowRight size={16} className="ic-gray" />
            <div className="p9-flow-card"><b>{D.NODE_NO[next]} {D.NODES[next]}</b><small>待开始 · 推进后转为进行中</small></div>
          </div>
          <div className="p9-precheck">
            <div className="p9-precheck-head"><Sparkles size={12} /><b>AI 前置检查</b><span className="p9-grow" />{!online && <Pill tone="green">3 / 3 通过</Pill>}</div>
            {online ? <div className="p9-precheck-item">确认时核验当前节点的推进条件</div> : D.ADVANCE_CHECKS.map(c => <div key={c} className="p9-precheck-item"><Check size={10} />{c}</div>)}
          </div>
          <div className="p9-mf">
            <span className="p9-mf-label">推进说明<small>（选填）会写进节点日志</small></span>
            <span className="p9-textarea"><textarea maxLength={2000} value={note} onChange={e => setNote(e.target.value)} placeholder="例如：拆标分解表已通过 BSD 审核，责任人已确认；开工会安排 10-22 14:00" /><Mic size={13} /></span>
          </div>
          <p className="p9-modal-tip">推进后 {D.NODE_NO[node]} {D.NODES[node]} 转为「已完成 · 只读」；{D.NODE_NO[next]} {D.NODES[next]} 转为「进行中」，其待办 / 会议 / 澄清自动继承当前轮次 {curRound.no}</p>
          {error && <p className="p9-modal-tip" role="alert">{error}</p>}
        </div>
        <footer className="p9-modal-foot"><span className="p9-grow" /><Btn kind="outline" size="lg" onClick={close}>取消</Btn><Btn kind="primary" size="lg" icon={Check} disabled={pending || node !== from || node >= 9} onClick={confirm}>确认推进</Btn></footer>
      </div>
    </div>
  );
}

/** 阶段回退确认：点节点条上已完成的节点触发，贴在节点条下方、无遮罩（与推进弹窗同一套样式）。 */
export function RollbackModal({ to }: { to: number }) {
  const { node, setModal, rollbackNode } = useP9();
  const [from] = useState(node);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [reason, setReason] = useState('');
  const close = () => { if (!pending) setModal(null); };
  const confirm = async () => {
    setPending(true);
    setError('');
    try {
      if (await rollbackNode(from, to, reason)) setModal(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '节点保存失败，请重试');
    } finally {
      setPending(false);
    }
  };
  const lost = D.NODES.slice(to + 1, node + 1);
  return (
    <div className="p9-pop-layer" onClick={close}>
      <div className="p9-modal is-pop" style={{ width: 520, ...usePopPos(to, 520) }} onClick={e => e.stopPropagation()} role="dialog" aria-label="回退到此节点">
        <header className="p9-modal-head"><Undo2 size={15} className="ic-orange" /><h3>回退到「{D.NODE_NO[to]} {D.NODES[to]}」</h3><span className="p9-grow" /><button type="button" className="p9-modal-x" onClick={close} aria-label="关闭">×</button></header>
        <div className="p9-modal-body is-gap12">
          <div className="p9-flow">
            <div className="p9-flow-card is-now"><b>{D.NODE_NO[node]} {D.NODES[node]}</b><small>当前节点 · 进行中</small></div>
            <ArrowRight size={16} className="ic-gray" />
            <div className="p9-flow-card is-back"><b>{D.NODE_NO[to]} {D.NODES[to]}</b><small>回退后重新转为进行中</small></div>
          </div>
          <div className="p9-backwarn">
            <div className="p9-precheck-head"><TriangleAlert size={12} /><b>回退影响</b></div>
            <div className="p9-precheck-item">「{lost.join('、')}」将转为待开始，节点完成时间清空</div>
            <div className="p9-precheck-item">这些节点下已建的待办 / 会议 / 澄清保留，不会删除</div>
            <div className="p9-precheck-item">回退会写入节点日志</div>
          </div>
          <div className="p9-mf">
            <span className="p9-mf-label is-strong">回退原因<i className="p9-req">*</i></span>
            <span className="p9-textarea"><textarea maxLength={2000} value={reason} onChange={e => setReason(e.target.value)} placeholder="例如：BSD 审核退回，拆标分解表需按新版招标文件重新拆解" /><Mic size={13} /></span>
          </div>
          {error && <p className="p9-modal-tip" role="alert">{error}</p>}
        </div>
        <footer className="p9-modal-foot"><span className="p9-grow" /><Btn kind="outline" size="lg" onClick={close}>取消</Btn><Btn kind="danger" size="lg" icon={Undo2} disabled={pending || node !== from || to >= node || !reason.trim()} onClick={confirm}>确认回退</Btn></footer>
      </div>
    </div>
  );
}

/** 当前项目的交付物看板（进入下一轮时选择要重新提交的交付物、回退时统计影响）。 */
function useDeliveryTasks() {
  const { api, bid } = useP9();
  const [tasks, setTasks] = useState<(DeliveryTask & { roundNo?: number; stageName: string })[] | null>(null);
  useEffect(() => {
    let alive = true;
    api('/bids/' + encodeURIComponent(bid.id) + '/delivery')
      .then((b: DeliveryBoard) => { if (alive) setTasks(b.stages.flatMap(st => st.tasks.map(t => ({ ...t, stageName: st.name })))); })
      .catch(() => { if (alive) setTasks([]); });
    return () => { alive = false; };
  }, [api, bid.id]);
  return tasks;
}
const RESUBMIT = /报价|价格|商务|偏差/;

/** 进入下一轮 / 回退到之前轮次（居中弹窗）。 */
export function RoundModal({ dir }: { dir: 'next' | 'back' }) {
  return dir === 'next' ? <NextRoundModal /> : <RollbackRoundModal />;
}

function NextRoundModal() {
  const { rounds, curRound, node, setModal, advanceRound } = useP9();
  const nextNo = Math.max(...rounds.map(r => r.roundNo)) + 1;
  const [name, setName] = useState(D.defaultRoundName(nextNo));
  const [dueAt, setDueAt] = useState('');
  const [reason, setReason] = useState('');
  const [final, setFinal] = useState(false);
  const [lock, setLock] = useState(false);
  const tasks = useDeliveryTasks();
  const curTasks = (tasks || []).filter(t => (t.roundNo || 1) === curRound.roundNo);
  const [carry, setCarry] = useState<Set<string> | null>(null);
  const picked = carry ?? new Set(curTasks.filter(t => RESUBMIT.test(t.category + t.output + t.title)).map(t => t.id));
  const toggle = (id: string) => setCarry(() => { const s = new Set(picked); s.has(id) ? s.delete(id) : s.add(id); return s; });
  const minNode = final ? D.FINAL_ROUND_MIN_NODE : D.ROUND_MIN_NODE;
  const early = node < minNode;
  const [busy, setBusy] = useState(false);
  return (
    <Modal icon={ChevronsRight} title={`进入下一轮 · R${nextNo}`} width={560} onClose={() => setModal(null)} footer={<>
      <span className="p9-grow" />
      <Btn kind="outline" size="lg" onClick={() => setModal(null)}>取消</Btn>
      <Btn kind="primary" size="lg" icon={Check} disabled={busy || !name.trim()} onClick={async () => { setBusy(true); await advanceRound({ name, dueAt, reason, final, lockPrevious: lock, carryDeliveryTaskIds: [...picked] }); setModal(null); }}>{early ? '仍然进入下一轮' : '确认进入'}</Btn>
    </>}>
      <div className="p9-flow">
        <div className="p9-flow-card is-now"><b>{curRound.no} · {curRound.label}</b><small>当前轮次 · 推进后结束</small></div>
        <ArrowRight size={16} className="ic-gray" />
        <div className="p9-flow-card"><b>R{nextNo} · {name || '…'}</b><small>推进后成为当前轮次，新建记录自动挂此轮</small></div>
      </div>
      {early && <div className="p9-round-alert"><TriangleAlert size={12} /><span>当前节点是「{D.NODE_NO[node]} {D.NODES[node]}」。{final ? '进入最后一轮' : '进入下一轮'}一般至少要到「{D.NODE_NO[minNode]} {D.NODES[minNode]}」。请确认是否继续；节点需要你在节点条上手动推进。</span></div>}
      <div className="p9-mf"><span className="p9-mf-label is-strong">轮次名称<i className="p9-req">*</i></span>
        <span className="p9-round-names">{[D.defaultRoundName(nextNo), ...D.ROUND_NAME_CHOICES].map(n => <button type="button" key={n} className={cx(name === n && 'is-on')} onClick={() => setName(n)}>{n}</button>)}</span>
        <span className="p9-field-box"><input className="p9-round-input" value={name} maxLength={20} onChange={e => setName(e.target.value)} placeholder="也可以自己输入，如：第二次澄清后报价" /></span>
      </div>
      <div className="p9-round-row">
        <label className="p9-mf"><span className="p9-mf-label">本轮截止日<small>选填</small></span><span className="p9-field-box"><input className="p9-round-input" type="date" value={dueAt} onChange={e => setDueAt(e.target.value)} /></span></label>
        <label className="p9-round-check"><Checkbox checked={final} onChange={() => setFinal(!final)} label="这是最后一轮" />这是最后一轮</label>
      </div>
      <div className="p9-mf"><span className="p9-mf-label">进入原因 / 客户要求<small>选填，写入操作日志</small></span><span className="p9-textarea"><textarea value={reason} onChange={e => setReason(e.target.value)} placeholder="例如：客户发来第二轮报价邀请，要求 11-20 前重新提交报价与商务偏差" /></span></div>
      <div className="p9-mf"><span className="p9-mf-label is-strong">本轮需要重新提交的交付物<small>勾选的在 R{nextNo} 各复制一份（状态清零、待重新上传），不勾的不复制</small></span>
        <div className="p9-round-carry">
          {tasks === null ? <div className="p9-empty-row">正在读取交付物…</div> : !curTasks.length ? <div className="p9-empty-row">{curRound.no} 还没有交付物</div> : curTasks.map(t => (
            <label key={t.id} className="p9-round-carry-row"><Checkbox checked={picked.has(t.id)} onChange={() => toggle(t.id)} label={t.output || t.title} /><b>{t.output || t.title}</b><small>{t.side} 侧 · {t.stageName} · {t.owner || '未派'}</small></label>
          ))}
        </div>
      </div>
      <label className="p9-round-check is-block"><Checkbox checked={lock} onChange={() => setLock(!lock)} label="锁定上一轮" /><span><b>锁定 {curRound.no} 的任务和待办</b><small>锁定后 {curRound.no} 的任务、待办只能查看，不能再办理或修改；不锁定则可以继续办理（例如上一轮的澄清拖到本轮才答复）。之后也可以在轮次卡片上修改。</small></span></label>
    </Modal>
  );
}

function RollbackRoundModal() {
  const { rounds, todos, setModal, rollbackRound } = useP9();
  const options = rounds.filter(r => r.state === 'done');
  const [to, setTo] = useState(options[options.length - 1]?.roundNo || 0);
  const [reason, setReason] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const tasks = useDeliveryTasks();
  const target = rounds.find(r => r.roundNo === to);
  if (!target) return null;
  const after = (n?: number) => (n || 1) > to;
  const doneish = ['已完成', '已归档', '已取消'];
  const cancelTodos = todos.filter(t => after(t.roundNo) && !doneish.includes(t.status));
  const later = (tasks || []).filter(t => after(t.roundNo));
  const cancelTasks = later.filter(t => !['已完成', '已归档'].includes(t.state));
  const keptFiles = later.filter(t => t.filename).length;
  const dropped = rounds.filter(r => r.roundNo > to && r.state !== 'cancelled');
  const ok = !!reason.trim() && typed.trim().toUpperCase() === target.no && !busy;
  return (
    <Modal icon={Undo2} title="回退到之前轮次" width={540} onClose={() => setModal(null)} footer={<>
      <span className="p9-grow" />
      <Btn kind="outline" size="lg" onClick={() => setModal(null)}>取消</Btn>
      <Btn kind="danger" size="lg" icon={Undo2} disabled={!ok} onClick={async () => { setBusy(true); await rollbackRound(to, reason); setModal(null); }}>确认回退到 {target.no}</Btn>
    </>}>
      <div className="p9-mf"><span className="p9-mf-label is-strong">回退到</span>
        <span className="p9-round-names">{options.map(r => <button type="button" key={r.no} className={cx(to === r.roundNo && 'is-on')} onClick={() => { setTo(r.roundNo); setTyped(''); }}>{r.no} · {r.label}</button>)}</span>
      </div>
      <div className="p9-round-alert is-danger"><TriangleAlert size={12} /><div>
        <b>回退后以下内容会被取消，不能自动恢复：</b>
        <ul>
          <li>撤销轮次：{dropped.map(r => `${r.no} · ${r.label}`).join('、')}（保留记录，标记为已撤销）</li>
          <li>取消待办：{cancelTodos.length} 项未完成的待办</li>
          <li>取消任务：{tasks === null ? '统计中…' : `${cancelTasks.length} 项未完成的交付任务`}</li>
        </ul>
        <b>会保留：</b>已上传的交付物文件{tasks === null ? '' : `（${keptFiles} 份）`}、标书及招标文件、报价版本、澄清和会议记录。{target.no} 恢复为当前轮次{target.locked ? '并解除锁定' : ''}。
      </div></div>
      <div className="p9-mf"><span className="p9-mf-label is-strong">回退原因<i className="p9-req">*</i></span><span className="p9-textarea"><textarea value={reason} onChange={e => setReason(e.target.value)} placeholder="例如：客户撤回 BAFO 邀请，回到第二轮补充澄清" /></span></div>
      <div className="p9-mf"><span className="p9-mf-label is-strong">请输入 {target.no} 确认回退<i className="p9-req">*</i></span><span className="p9-field-box"><input className="p9-round-input" value={typed} onChange={e => setTyped(e.target.value)} placeholder={target.no} /></span></div>
    </Modal>
  );
}

/** 修改轮次：名称、截止日、是否最后一轮、是否锁定（只对已结束轮次）。 */
export function RoundEditModal({ roundNo }: { roundNo: number }) {
  const { rounds, setModal, updateRound } = useP9();
  const r = rounds.find(x => x.roundNo === roundNo);
  const [name, setName] = useState(r?.label || '');
  const [dueAt, setDueAt] = useState(r?.due || '');
  const [final, setFinal] = useState(!!r?.final);
  const [locked, setLocked] = useState(!!r?.locked);
  if (!r) return null;
  return (
    <Modal icon={PenLine} title={`修改轮次 · ${r.no}`} width={440} onClose={() => setModal(null)} footer={<>
      <span className="p9-grow" />
      <Btn kind="outline" size="lg" onClick={() => setModal(null)}>取消</Btn>
      <Btn kind="primary" size="lg" icon={Check} disabled={!name.trim()} onClick={() => { void updateRound(roundNo, { name: name.trim(), dueAt, final, ...(r.state === 'done' ? { locked } : {}) }); setModal(null); }}>保存</Btn>
    </>}>
      <div className="p9-mf"><span className="p9-mf-label is-strong">轮次名称<i className="p9-req">*</i></span>
        <span className="p9-round-names">{[D.defaultRoundName(roundNo), ...D.ROUND_NAME_CHOICES].map(n => <button type="button" key={n} className={cx(name === n && 'is-on')} onClick={() => setName(n)}>{n}</button>)}</span>
        <span className="p9-field-box"><input className="p9-round-input" value={name} maxLength={20} onChange={e => setName(e.target.value)} /></span>
      </div>
      <div className="p9-round-row">
        <label className="p9-mf"><span className="p9-mf-label">本轮截止日</span><span className="p9-field-box"><input className="p9-round-input" type="date" value={dueAt} onChange={e => setDueAt(e.target.value)} /></span></label>
        <label className="p9-round-check"><Checkbox checked={final} onChange={() => setFinal(!final)} label="最后一轮" />这是最后一轮</label>
      </div>
      {r.state === 'done' && <label className="p9-round-check is-block"><Checkbox checked={locked} onChange={() => setLocked(!locked)} label="锁定本轮" /><span><b>锁定 {r.no} 的任务和待办</b><small>锁定后只能查看，不能再办理或修改。</small></span></label>}
    </Modal>
  );
}
