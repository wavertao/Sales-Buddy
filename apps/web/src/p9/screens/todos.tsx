import type { DeliveryEditor } from './delivery';
import { projectTodoRows, personalTaskGroups, personalTaskLabels } from '../project-todos';
import { type DeliveryTask } from '../../../../../packages/contracts/bid-delivery';
// P9.7 待办与澄清：列表（勾选 / 评论 / 详情）· 待办详情（完成结果 + 评论时间线）· 完成确认弹层 · 评论弹层
import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, AtSign, BellRing, Check, CircleCheck, CircleCheckBig, CloudUpload, FileText, ListTodo, MessageSquare, Mic, Paperclip, PenLine, Plus, RotateCcw, Smile, Trash2, X } from 'lucide-react';
import * as D from '../demo';
import { useP9 } from '../store';
import { Avatar, Btn, Check as Checkbox, Modal, Pill, cx } from '../ui';
import { RoundBadge } from '../round-tag';

const isDone = (t: D.Todo) => ['已完成', '已归档', '已取消'].includes(t.status);
const AV: Record<string, 'blue' | 'purple' | 'orange'> = { 王强: 'blue', 李明: 'purple', 陈磊: 'blue', 王芳: 'orange', 张伟: 'blue' };

function WorkflowStatus({status, onOpen, title}: {status: D.Todo['status'] | D.Clar['status']; onOpen?: () => void; title?: string}) {
  return onOpen
    ? <button type="button" className="p9-workflow-status" data-status={status} onClick={onOpen} aria-label={title+'，'+status}>{status}</button>
    : <span className="p9-workflow-status" data-status={status}>{status}</span>;
}

function Chips<T extends string>({ value, onChange, counts }: { value: T; onChange: (v: T) => void; counts: [T, number][] }) {
  return <span className="p9-mini-chips">{counts.map(([k, n]) => <button type="button" key={k} aria-pressed={value===k} className={cx(value === k && 'is-on')} onClick={() => onChange(k)}>{k} {n}</button>)}</span>;
}

export function ProjectTodos({editor,onBack,backLabel}: {
  editor: DeliveryEditor; onBack:()=>void; backLabel:string;
}) {
  const { todos: projectTodos, clars, todoId, setTodoId, setModal, notify, user, clarComments, clarId, setClarId, bid, personalFilter, setPersonalFilter, rounds, curRound } = useP9();
  const {links, byRecord, deliveryRows, todos} = projectTodoRows(editor.board,projectTodos);
  // 轮次筛选：「当前轮」= 本轮事项 + 以前轮次还没办完的事项（带原轮次标签）
  const [rf, setRf] = useState('当前轮');
  const lockedRounds = new Set(rounds.filter(r => r.locked).map(r => r.no));
  const inRound = (round: string, done: boolean) => rf === '全部' || (rf === '当前轮' ? round === curRound.no || (!done && !lockedRounds.has(round)) : round === rf);
  const personal = personalTaskGroups(todos);
  const [showProjectTasks, setShowProjectTasks] = useState(() => personalFilter === '全部' || !personal.全部.length);
  const [cf, setCf] = useState('全部');
  const [deliveryComment, setDeliveryComment] = useState<{taskId:string; todo:D.Todo}|null>(null);
  const clar = clars.find(c => c.id === clarId);
  if (clar) return <ClarDetail clar={clar} onBack={() => setClarId(null)} />;
  if (todoId) {
    const index = links.findIndex(({task})=>'delivery:'+task.id === todoId || task.recordId === todoId);
    const link = links[index];
    const todo = link ? deliveryRows[index] : projectTodos.find(t=>t.id===todoId);
    const back = onBack;
    if (!todo) return <section className="p9-card"><p>当前项目中找不到这条待办。</p><Btn onClick={back}>返回{backLabel}</Btn></section>;
    return <TodoDetail key={todo.id} todo={todo} onBack={back} backLabel={backLabel} delivery={link?.task}
      commentId={link ? (link.task.recordId && byRecord.has(link.task.recordId) ? link.task.recordId : undefined) : todo.id}
      actions={link && editor.detail(link.task,link.stage)}/>;
  }
  const linkByRow = new Map(links.map(link=>['delivery:'+link.task.id, link]));
  // 交付物行：已关联原待办记录的沿用原评论；其余走交付物评论接口。
  function openComments(t: D.Todo) {
    const link = linkByRow.get(t.id);
    if (!link) return setModal({kind:'comment', todoId:t.id});
    const recordId = link.task.recordId;
    if (recordId && byRecord.has(recordId)) return setModal({kind:'comment', todoId:recordId});
    setDeliveryComment({taskId:link.task.id, todo:t});
  }
  // 筛选：我的（剩余）/ 逾期 / 已完成 / 全部（= 项目全部待办）。原来的「全部（我的全部）」和「项目全部」重复，已合并。
  const taskFilters = {我的: personal.我的, 逾期: personal.逾期, 已完成: personal.已完成, 全部: todos};
  type TaskFilter = keyof typeof taskFilters;
  const taskFilter: TaskFilter = showProjectTasks || personalFilter === '全部' ? '全部' : personalFilter;
  const tRows = taskFilters[taskFilter].filter(t => inRound(t.round, isDone(t)));
  function selectTaskFilter(filter: TaskFilter) {
    setShowProjectTasks(filter === '全部');
    if (filter !== '全部') setPersonalFilter(filter);
  }
  const isMineClar = (c: D.Clar) => c.owner === user?.name;
  const cRows = clars.filter(c => inRound(c.round, c.status === '已答复') && (cf === '全部' || (cf === '我的' ? isMineClar(c) : c.status === '待答复')));
  const roundFilter = <label className="p9-round-filter">轮次<select value={rf} onChange={e => setRf(e.target.value)}><option value="当前轮">当前轮（{curRound.no}）+ 未完成</option><option value="全部">全部轮次</option>{rounds.filter(r => r.state !== 'cancelled').map(r => <option key={r.no} value={r.no}>{r.no} · {r.label}</option>)}</select></label>;
  const open = clars.filter(c => c.status === '待答复').length;
  return (
    <div className="p9-col is-gap12">
      <section className="p9-card">
        <header className="p9-card-head">
          <div className="p9-card-head-left"><ListTodo size={13} className="ic-blue" /><h3>{taskFilter === '全部' ? '项目全部待办' : personalTaskLabels[taskFilter]} · {tRows.length} 项</h3><span className="p9-card-hint tone-purple">按交付物查看与办理</span></div>
          <div className="p9-card-head-right">{roundFilter}{!bid.deliveryOnly && editor.archive}<Chips value={taskFilter} onChange={selectTaskFilter} counts={(Object.keys(taskFilters) as (keyof typeof taskFilters)[]).map(key=>[key,taskFilters[key].length])} />{!bid.deliveryOnly && <Btn kind="primary" size="sm" icon={Plus} onClick={() => notify(`新建待办：默认挂当前轮次 ${curRound.no} · ${curRound.label}，可关联计划条目`)}>新建</Btn>}</div>
        </header>
        <div className="p9-table p9-todo-table" style={{ '--cols': '18px minmax(0,1fr) 34px 88px 54px 50px 40px 108px' } as React.CSSProperties}>
          <div className="p9-tr is-head"><div /><div className="p9-th">待办事项</div><div className="p9-th is-center">轮次</div><div className="p9-th">来源</div><div className="p9-th">负责人</div><div className="p9-th">截止</div><div className="p9-th">优先级</div><div className="p9-th is-right">评论 · 办理状态</div></div>
          {!tRows.length && <div className="p9-empty-row">{taskFilter==='我的' ? '当前没有分配给我的待办。' : '当前筛选下没有待办。'}</div>}
          {tRows.map(t => (
            <div key={t.id} data-task-row={t.id} className="p9-tr is-36">
              {t.id.startsWith('delivery:') ? <span aria-hidden="true"/> : <Checkbox checked={isDone(t)} onChange={() => lockedRounds.has(t.round) ? notify(`${t.round} 已锁定，任务和待办只能查看`) : isDone(t) ? notify('已完成的待办可在详情里「重新打开」') : setModal({ kind: 'complete', todoId: t.id })} label={t.title} />}
              <button type="button" className={cx('p9-todo-title', isDone(t) && 'is-done')} onClick={() => setTodoId(t.id)}><span>{t.title}</span>{t.deliveryRequirement && <small className="todo-requirement">{t.deliveryRequirement}</small>}</button>
              <div className="p9-td-c is-center"><RoundBadge round={t.round} /></div>
              <div className="p9-td-c is-muted">{t.src}</div>
              <div className="p9-td-c">{t.owner}</div>
              <div className={cx('p9-td-c is-bold', t.due === '今天' && !isDone(t) ? 'tone-red' : 'is-muted')}>{t.due}</div>
              <div><span className={'p9-pri is-' + t.pri}>{t.pri}</span></div>
              <div className="p9-row-ops">
                <button type="button" className="p9-cmt" onClick={()=>openComments(t)} aria-label="评论"><MessageSquare size={10}/>{t.comments.some(c=>!c.system) ? t.comments.filter(c=>!c.system).length : null}</button>
                <WorkflowStatus status={t.status} title={t.title} onOpen={()=>setTodoId(t.id)}/>
              </div>
            </div>
          ))}
        </div>
        <footer className="p9-card-foot"><span>已完成 {tRows.filter(t=>t.status==='已完成' || t.status==='已归档').length} 项 · 逾期 {tRows.filter(t=>t.overdue && !isDone(t)).length} 项</span></footer>
      </section>
      {!bid.deliveryOnly && <section className="p9-card">
        <header className="p9-card-head">
          <div className="p9-card-head-left"><h3>澄清条目</h3><span className="p9-card-hint tone-orange">{clars.length} 条 · 未闭环 {open}</span></div>
          <div className="p9-card-head-right">{roundFilter}<Chips value={cf} onChange={setCf} counts={[['我的', clars.filter(isMineClar).length], ['全部', clars.length], ['待答复', open]]} /><Btn kind="primary" size="sm" icon={Plus} onClick={() => notify('新建澄清：选择方向（pre-bid / post-bid）与类别（技术 / 商务 / 偏差）')}>新建</Btn></div>
        </header>
        <div className="p9-table" style={{ '--cols': '18px 52px 34px 60px minmax(0,1fr) 60px 52px 56px 54px' } as React.CSSProperties}>
          <div className="p9-tr is-head"><div /><div className="p9-th is-center">类型</div><div className="p9-th is-center">轮次</div><div className="p9-th">来源</div><div className="p9-th">问题</div><div className="p9-th">责任方</div><div className="p9-th">截止</div><div className="p9-th">状态</div><div className="p9-th is-right">评论</div></div>
          {cRows.map(c => (
            <div key={c.id} className="p9-tr is-34">
              <Checkbox checked={c.status === '已答复'} label={c.q} onChange={() => notify(c.status === '已答复' ? '已答复的澄清可在详情中重开' : '请先填写答复内容再关闭')} />
              <div className="p9-td-c is-center"><Pill tone={c.type === '技术' ? 'blue' : c.type === '商务' ? 'purple' : 'green'} shape="tag">{c.type}</Pill></div>
              <div className="p9-td-c is-center"><RoundBadge round={c.round} /></div>
              <div className="p9-td-c is-muted p9-mono">{c.dir}</div>
              <button type="button" className="p9-todo-title is-normal" onClick={() => setClarId(c.id)}>{c.q}</button>
              <div className="p9-td-c">{c.owner}</div>
              <div className="p9-td-c tone-green p9-mono">{c.due}</div>
              <div><WorkflowStatus status={c.status} title={c.q} onOpen={()=>setClarId(c.id)}/></div>
              <div className="p9-row-ops"><button type="button" className="p9-cmt" onClick={() => setModal({ kind: 'clarComment', clarId: c.id })} aria-label="评论"><MessageSquare size={10} />{(clarComments[c.id] || []).filter(x => !x.system).length}</button></div>
            </div>
          ))}
        </div>
        <footer className="p9-card-foot"><span>已答复 {clars.length - open} · 待答复 {open} · pre-bid {clars.filter(c => c.dir === 'pre-bid').length} / post-bid {clars.filter(c => c.dir === 'post-bid').length}</span><button type="button" className="p9-link" onClick={() => setCf('全部')}>查看全部</button></footer>
      </section>}
      {deliveryComment && <DeliveryCommentModal taskId={deliveryComment.taskId} todo={deliveryComment.todo}
        onClose={()=>setDeliveryComment(null)} onOpenDetail={()=>{ setDeliveryComment(null); setTodoId(deliveryComment.todo.id); }}/>}
    </div>
  );
}

/** 交付物待办的评论弹层：与普通待办评论弹层同一套样式，数据走交付物评论接口。 */
function DeliveryCommentModal({ taskId, todo, onClose, onOpenDetail }: { taskId: string; todo: D.Todo; onClose: () => void; onOpenDetail: () => void }) {
  const { api, bid, notify } = useP9();
  const path = '/bids/'+encodeURIComponent(bid.id)+'/delivery/'+encodeURIComponent(taskId)+'/comments';
  const [comments, setComments] = useState<D.Comment[] | null>(null);
  const [text, setText] = useState('');
  useEffect(()=>{
    let active=true;
    api(path).then(rows=>{ if(active) setComments(rows); }).catch(e=>{ if(active){ setComments([]); notify(e.message); } });
    return ()=>{ active=false; };
  },[api,path,notify]);
  const send = async () => {
    const value = text.trim();
    if (!value) return;
    try { setComments(await api(path,{method:'POST',body:{text:value}})); setText(''); } catch(e) { notify((e as Error).message); }
  };
  return (
    <Modal icon={MessageSquare} title={`评论 · ${comments ? comments.filter(c => !c.system).length : '…'} 条`} width={480} onClose={onClose} className="is-comment" footer={<>
      <span className="p9-modal-foot-note">评论会同步给负责人与提出人</span><span className="p9-grow" />
      <button type="button" className="p9-link" onClick={onOpenDetail}>查看完整详情 ›</button>
      <Btn kind="primary" size="lg" icon={ArrowUp} onClick={() => void send()}>发送</Btn>
    </>}>
      <div className="p9-cm-todo"><b>{todo.full || todo.title}</b><small>负责人 {todo.owner} · 截止 {todo.due} · 来源 {todo.src}</small></div>
      <div className="p9-cm-list">{comments ? <CommentList comments={comments} hideSystem /> : <div className="p9-empty-row">正在读取评论…</div>}</div>
      <div className="p9-cm-input">
        <textarea value={text} onChange={e => setText(e.target.value)} placeholder="追加评论，@ 可提醒同事…" onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send(); }} />
        <div className="p9-cm-tools"><AtSign size={11} /><Paperclip size={11} /><Smile size={11} /><Mic size={11} /><span className="p9-grow" /><small>Ctrl + Enter 发送</small></div>
      </div>
    </Modal>
  );
}

/** 评论列表：系统动态灰字；人工评论可删除（index 为原数组下标）。 */
function CommentList({ comments, hideSystem, onDelete }: { comments: D.Comment[]; hideSystem?: boolean; onDelete?: (index: number) => void }) {
  const [confirm, setConfirm] = useState<number | null>(null);
  if (!comments.some(c => !hideSystem || !c.system)) return <div className="p9-empty-row">还没有评论，写下第一条吧</div>;
  return (
    <div className="p9-comments">
      {comments.map((c, i) => c.system ? (hideSystem ? null :
        <div key={i} className="p9-cmt-sys"><i />系统 · {c.time}　{c.text}</div>
      ) : (
        <div key={i} className="p9-cmt-row">
          <Avatar name={c.who} tone={AV[c.who] || 'purple'} size={24} />
          <div className="p9-grow">
            <div className="p9-cmt-meta"><b>{c.who}</b><small>{c.time}</small><span className="p9-grow" />
              {onDelete && (confirm === i
                ? <span className="p9-cmt-confirm">删除这条评论？<button type="button" className="tone-red" onClick={() => { onDelete(i); setConfirm(null); }}>删除</button><button type="button" onClick={() => setConfirm(null)}>取消</button></span>
                : <button type="button" className="p9-cmt-del" onClick={() => setConfirm(i)} aria-label="删除评论"><Trash2 size={11} /></button>)}
            </div>
            <p>{c.text}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

function CommentInput({ onSend, placeholder = '写评论，@ 可提醒同事…' }: { onSend: (text: string) => void; placeholder?: string }) {
  const [text, setText] = useState('');
  const send = () => { if (!text.trim()) return; onSend(text.trim()); setText(''); };
  return (
    <div className="p9-comment-input">
      <label><input value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') send(); }} placeholder={placeholder} /><Mic size={12} /></label>
      <button type="button" className="p9-send is-lg" onClick={send} disabled={!text.trim()} aria-label="发送"><ArrowUp size={14} /></button>
    </div>
  );
}

function TodoDetail({ todo, onBack, backLabel, delivery, actions, commentId }: {
  todo: D.Todo; onBack: () => void; backLabel:string; delivery?:DeliveryTask; actions?:React.ReactNode; commentId?:string;
}) {
  const { reopenTodo, commentTodo, deleteComment, setModal, notify, bid } = useP9();
  const done = isDone(todo);
  const x = D.TODO_DETAIL_EXTRA;
  const res = todo.result;
  const short = todo.title.replace(/（.*）$/, '');
  return (
    <div className="p9-todo-detail">
      <div className="p9-crumb"><button type="button" className="p9-link" onClick={onBack}><ArrowLeft size={11} />{backLabel}</button><span>/</span><b>{short}</b></div>
      <section className="p9-card">
        <div className="p9-td-head">
          <div className="p9-grow">
            <h2>{todo.full || todo.title}</h2>
            <div className="p9-td-tags">
              <WorkflowStatus status={todo.status}/>
              <span className={'p9-pri is-' + todo.pri}>{todo.pri}</span>
              <RoundBadge round={todo.round} withName />
              <Pill tone="gray">{todo.src}</Pill>
            </div>
          </div>
          {!delivery && <>
          {done ? <Btn kind="ghost" icon={RotateCcw} onClick={() => reopenTodo(todo.id)}>重新打开</Btn> : <Btn kind="primary" size="sm" icon={CircleCheck} onClick={() => setModal({ kind: 'complete', todoId: todo.id })}>完成</Btn>}
          <Btn kind="soft" size="sm" icon={PenLine} onClick={() => notify('编辑：可改标题、负责人、截止时间与优先级')}>编辑</Btn>
          </>}
          <Btn kind="soft" size="sm" icon={BellRing} onClick={() => notify(`已催办 ${todo.owner}`)}>催办</Btn>
        </div>
        <div className="p9-td-info">
          {(delivery ? [['负责人',todo.owner],['截止时间',todo.due],['里程碑',todo.src],['标侧',delivery.side+' 侧'],['所属项目',bid.project],['交付状态',delivery.state]] : [['负责人', `${todo.owner}（${D.ROLE_OF[todo.owner] || '—'}）`], ['截止时间', todo.id === 't1' ? x.deadline : todo.due], ['创建人 / 时间', x.creator], ['关联客户', x.customer], ['关联商机', x.opp], ['关联线索', x.lead]]).map(([k, v]) => <div key={k}><span>{k}</span><b>{v}</b></div>)}
        </div>
      </section>
      {actions && <section className="p9-card"><header className="p9-card-head"><h3>交付物办理</h3></header>{actions}</section>}
      {res && (
        <section className="p9-result">
          <div className="p9-result-head"><CircleCheckBig size={13} /><b>{res.outcome}</b><small>{res.who} · {res.time}</small></div>
          <p className="p9-result-note">{res.note}</p>
          {(res.file || todo.id === 't1') && <div className="p9-result-file"><Paperclip size={11} /><span className="tone-blue">{res.file || x.result.file}</span><small>{x.result.sync}</small></div>}
        </section>
      )}
      {commentId ? <section className="p9-card is-fill">
        <header className="p9-card-head"><div className="p9-card-head-left"><MessageSquare size={13} className="ic-blue" /><h3>评论与动态 · {todo.comments.length}</h3></div><span className="p9-card-hint">最新在前</span></header>
        <CommentList comments={todo.comments} onDelete={i => deleteComment(commentId, i)} />
        <span className="p9-grow" />
        <CommentInput onSend={t => commentTodo(commentId, t)} />
      </section> : delivery && <DeliveryComments taskId={delivery.id}/>}
    </div>
  );
}

function DeliveryComments({taskId}:{taskId:string}) {
  const {api,bid,notify} = useP9();
  const path = '/bids/'+encodeURIComponent(bid.id)+'/delivery/'+encodeURIComponent(taskId)+'/comments';
  const [comments,setComments] = useState<D.Comment[]>([]);
  const [loading,setLoading] = useState(true);
  useEffect(()=>{
    let active=true;
    api(path).then(rows=>{if(active)setComments(rows);}).catch(e=>{if(active)notify(e.message);})
      .finally(()=>{if(active)setLoading(false);});
    return ()=>{active=false;};
  },[api,path,notify]);
  const send = async (text:string) => {
    try {setComments(await api(path,{method:'POST',body:{text}}));} catch(e) {notify((e as Error).message);}
  };
  return <section className="p9-card is-fill"><header className="p9-card-head"><div className="p9-card-head-left"><MessageSquare size={13}/><h3>评论与动态 · {comments.length}</h3></div></header>
    {loading ? <p>正在读取评论…</p> : <CommentList comments={comments}/>}<CommentInput onSend={send}/></section>;
}

/** P9.7.3 完成确认弹层（PC）。 */
export function CompleteModal({ todoId }: { todoId: string }) {
  const { todos, setModal, completeTodo, setTodoId } = useP9();
  const t = todos.find(x => x.id === todoId);
  const [outcome, setOutcome] = useState('已完成');
  const [note, setNote] = useState(todoId === 't1' ? '已完成：项目地点补福建宁德；我司供货范围补 DC Block + PCS；投标保证金补 500 万元（2%）。' : '');
  const [file, setFile] = useState<{ name: string; size: string } | null>(todoId === 't1' ? { name: '供货范围截图.png', size: '1.2 MB' } : null);
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  if (!t) return null;
  const pick = (f?: File) => { if (f) setFile({ name: f.name, size: (f.size / 1048576).toFixed(1) + ' MB' }); };
  return (
    <Modal icon={CircleCheck} title="完成这条待办" width={520} onClose={() => setModal(null)} className="is-complete" footer={<>
      <span className="p9-modal-foot-note">完成后不可再修改结果，可继续评论</span><span className="p9-grow" />
      <Btn kind="outline" size="lg" onClick={() => setModal(null)}>取消</Btn>
      <Btn kind="primary" size="lg" icon={Check} disabled={!note.trim()} onClick={() => { completeTodo(t.id, outcome, note.trim(), file ? `${file.name} · ${file.size}` : undefined); setModal(null); setTodoId(t.id); }}>确认完成</Btn>
    </>}>
      <div className="p9-cm-todo"><b>{t.title}</b><small>来源 {t.src}　负责人 {t.owner}　<span className="tone-red">截止 {t.due}</span></small></div>
      <div className="p9-mf"><span className="p9-mf-label is-strong">完成情况<i className="p9-req">*</i></span>
        <div className="p9-outcomes">{D.COMPLETE_OUTCOMES.map(([k, tone]) => <button type="button" key={k} className={cx(outcome === k && 'is-on')} onClick={() => setOutcome(k)}><i className="p9-radio" /><i className={'p9-dot tone-' + tone} />{k}</button>)}</div>
      </div>
      <div className="p9-mf"><span className="p9-mf-label is-strong">说明<i className="p9-req">*</i><small>会写进这条待办的历史，并汇总到今日日报</small></span>
        <span className="p9-textarea is-tall"><textarea value={note} maxLength={200} onChange={e => setNote(e.target.value)} placeholder="写一句完成情况…" /><span className="p9-ta-foot"><Mic size={11} /><span className="p9-grow" />{note.length} / 200</span></span>
      </div>
      <div className={cx('p9-drop', drag && 'is-drag')} onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={e => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files[0]); }}>
        <input ref={input} type="file" hidden onChange={e => pick(e.target.files?.[0])} />
        <span><CloudUpload size={15} className="ic-blue" />拖拽文件到这里，或 <button type="button" className="p9-link" onClick={() => input.current?.click()}>选择文件</button></span>
        <small>支持 PDF / Word / Excel / 图片，单个不超过 20 MB</small>
      </div>
      {file && <div className="p9-attached"><FileText size={10} />已附 1 个：{file.name}<small>· {file.size}</small><span className="p9-grow" /><button type="button" className="p9-plain" onClick={() => setFile(null)} aria-label="移除附件"><X size={10} /></button></div>}
    </Modal>
  );
}

/** P9.7.4 评论弹层。 */
export function CommentModal({ todoId }: { todoId: string }) {
  const { todos, setModal, commentTodo, deleteComment, setTodoId } = useP9();
  const t = todos.find(x => x.id === todoId);
  const [text, setText] = useState('');
  if (!t) return null;
  const send = () => { if (!text.trim()) return; commentTodo(t.id, text.trim()); setText(''); };
  return (
    <Modal icon={MessageSquare} title={`评论 · ${t.comments.filter(c => !c.system).length} 条`} width={480} onClose={() => setModal(null)} className="is-comment" footer={<>
      <span className="p9-modal-foot-note">评论会同步给负责人与提出人</span><span className="p9-grow" />
      <button type="button" className="p9-link" onClick={() => { setModal(null); setTodoId(t.id); }}>查看完整详情 ›</button>
      <Btn kind="primary" size="lg" icon={ArrowUp} onClick={send}>发送</Btn>
    </>}>
      <div className="p9-cm-todo"><b>{t.full || t.title}</b><small>负责人 {t.owner} · 截止 {t.due} · 来源 {t.src}</small></div>
      <div className="p9-cm-list"><CommentList comments={t.comments} hideSystem onDelete={i => deleteComment(t.id, i)} /></div>
      <div className="p9-cm-input">
        <textarea value={text} onChange={e => setText(e.target.value)} placeholder="追加评论，@ 可提醒同事…" onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); }} />
        <div className="p9-cm-tools"><AtSign size={11} /><Paperclip size={11} /><Smile size={11} /><Mic size={11} /><span className="p9-grow" /><small>Ctrl + Enter 发送</small></div>
      </div>
    </Modal>
  );
}

/** 澄清详情（Tab 内二级页）：问题 + 基本信息 + 答复 + 评论与动态。 */
function ClarDetail({ clar, onBack }: { clar: D.Clar; onBack: () => void }) {
  const { clarComments, commentClar, deleteClarComment, answerClar, notify } = useP9();
  const [draft, setDraft] = useState(clar.answer || '');
  const [inBid, setInBid] = useState(clar.status === '已答复');
  const answered = clar.status === '已答复';
  const comments = clarComments[clar.id] || [];
  return (
    <div className="p9-todo-detail">
      <div className="p9-crumb"><button type="button" className="p9-link" onClick={onBack}><ArrowLeft size={11} />待办与澄清</button><span>/</span><b>澄清条目</b></div>
      <section className="p9-card">
        <div className="p9-td-head">
          <div className="p9-grow">
            <h2>{clar.q}</h2>
            <div className="p9-td-tags">
              <WorkflowStatus status={clar.status}/>
              <Pill tone={clar.type === '技术' ? 'blue' : clar.type === '商务' ? 'purple' : 'green'}>{clar.type}</Pill>
              <RoundBadge round={clar.round} withName />
              <Pill tone="gray">{clar.dir}</Pill>
            </div>
          </div>
          {answered && <Btn kind="ghost" icon={RotateCcw} onClick={() => answerClar(clar.id, null)}>重新打开</Btn>}
          <Btn kind="soft" size="sm" icon={BellRing} onClick={() => notify(`已催办 ${clar.owner}：截止 ${clar.due}`)}>催办</Btn>
        </div>
        <div className="p9-td-info">
          {[['责任方', `${clar.owner}（${D.ROLE_OF[clar.owner] || '—'}）`], ['答复截止', clar.due], ['方向', clar.dir === 'pre-bid' ? 'pre-bid · 交标前答疑' : 'post-bid · 评标期澄清'], ['来源', clar.dir === 'pre-bid' ? '招标文件答疑会' : '客户澄清会（第一轮）'], ['关联条款', clar.type === '技术' ? '第四章 技术要求' : '第五章 商务条款'], ['标书影响', inBid ? '已写入标书' : '待评估']].map(([k, v]) => <div key={k}><span>{k}</span><b>{v}</b></div>)}
        </div>
      </section>
      <section className="p9-card">
        <header className="p9-card-head"><div className="p9-card-head-left"><PenLine size={13} className="ic-blue" /><h3>我方答复</h3><span className="p9-card-hint">{answered ? '已提交 · 可重新打开修改' : '提交后同步到澄清台账，并可写入标书'}</span></div>
          <label className="p9-inbid"><Checkbox checked={inBid} onChange={() => setInBid(!inBid)} label="答复写入标书" />答复写入标书（编制影响项）</label>
        </header>
        <div className="p9-card-body">
          {answered ? <p className="p9-result-note is-plain">{clar.answer || "答复内容未录入，可「重新打开」后补录。"}</p> : (
            <span className="p9-textarea is-tall"><textarea value={draft} maxLength={500} onChange={e => setDraft(e.target.value)} placeholder="写下对客户的书面答复…" /><span className="p9-ta-foot"><Mic size={11} /><span className="p9-grow" />{draft.length} / 500</span></span>
          )}
          {!answered && <div className="p9-btn-row"><Btn kind="primary" size="sm" icon={Check} disabled={!draft.trim()} onClick={() => answerClar(clar.id, draft.trim())}>提交答复</Btn></div>}
        </div>
      </section>
      <section className="p9-card is-fill">
        <header className="p9-card-head"><div className="p9-card-head-left"><MessageSquare size={13} className="ic-blue" /><h3>评论与动态 · {comments.length}</h3></div><span className="p9-card-hint">最新在前</span></header>
        <CommentList comments={comments} onDelete={i => deleteClarComment(clar.id, i)} />
        <span className="p9-grow" />
        <CommentInput onSend={t => commentClar(clar.id, t)} />
      </section>
    </div>
  );
}

/** 澄清条目评论弹层（与待办评论同一套样式）。 */
export function ClarCommentModal({ clarId }: { clarId: string }) {
  const { clars, clarComments, commentClar, deleteClarComment, setModal, setClarId } = useP9();
  const c = clars.find(x => x.id === clarId);
  const [text, setText] = useState('');
  if (!c) return null;
  const list = clarComments[c.id] || [];
  const send = () => { if (!text.trim()) return; commentClar(c.id, text.trim()); setText(''); };
  return (
    <Modal icon={MessageSquare} title={`评论 · ${list.filter(x => !x.system).length} 条`} width={480} onClose={() => setModal(null)} className="is-comment" footer={<>
      <span className="p9-modal-foot-note">评论会同步给责任方与提出人</span><span className="p9-grow" />
      <button type="button" className="p9-link" onClick={() => { setModal(null); setClarId(c.id); }}>查看完整详情 ›</button>
      <Btn kind="primary" size="lg" icon={ArrowUp} disabled={!text.trim()} onClick={send}>发送</Btn>
    </>}>
      <div className="p9-cm-todo"><b>{c.q}</b><small>{c.type} · {c.dir} · 责任方 {c.owner} · 截止 {c.due} · {c.status}</small></div>
      <div className="p9-cm-list"><CommentList comments={list} hideSystem onDelete={i => deleteClarComment(c.id, i)} /></div>
      <div className="p9-cm-input">
        <textarea value={text} onChange={e => setText(e.target.value)} placeholder="追加评论，@ 可提醒同事…" onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); }} />
        <div className="p9-cm-tools"><AtSign size={11} /><Paperclip size={11} /><Smile size={11} /><Mic size={11} /><span className="p9-grow" /><small>Ctrl + Enter 发送</small></div>
      </div>
    </Modal>
  );
}
