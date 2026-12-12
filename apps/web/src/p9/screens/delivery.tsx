import { MilestoneSchedule } from './milestone-schedule';
import { DeliveryCockpit } from './delivery-cockpit';
import { deliveryFileFolders } from './archive-files';
import { DeliveryFiles, type ComplianceCounts } from './delivery-files';
import { AssessPanel, AssignControl, canManageBid } from './delivery-assess';
import { packageDeadline, packageDates, tenderSides, type TenderSide, type TenderDates } from '../../../../../packages/contracts/tender-milestones';
import React, { useEffect, useState } from 'react';
import { Download, FolderOpen } from 'lucide-react';
import { delivered, deliveryPhase, risks, type AssessmentVerdict, type DeliveryBoard, type DeliveryTask, type DeliveryStage, type DeliveryState } from '../../../../../packages/contracts/bid-delivery';
import { useP9 } from '../store';
import { Btn, Card } from '../ui';

export interface DeliveryEditor {
  board: DeliveryBoard;
  settings: React.ReactNode;
  archive: React.ReactNode;
  openTodo: (id: string) => void;
  refresh?: () => void;
  detail: (task: DeliveryTask, stage: DeliveryStage) => React.ReactNode;
}

function FileProgress({task}: {task:DeliveryTask}) {
  const phase = deliveryPhase(task);
  // 016：招标解析出来的交付物，前面多两步「指派」「评估」
  const pre = task.tenderDerived && task.assessmentRequired !== false ? [
    { label: task.assigned ? '已指派' : '待指派', done: task.assigned, current: phase === '待指派' },
    { label: phase === '待评估' ? '待评估' : task.assigned ? '已评估' : '评估', done: task.assigned && phase !== '待评估', current: phase === '待评估' },
  ] : [];
  const preSteps = pre.map((p,i)=><span key={'pre'+i} data-status={p.done ? '已完成' : p.current ? '待审核' : undefined}
    className={'file-step '+(p.done ? 'step-done' : p.current ? 'step-current' : '')}><i aria-hidden="true">{p.done ? '✓' : '●'}</i>{p.label}</span>);
  if (phase === '待指派' || phase === '待评估') return <span className="file-progress"><span className="file-steps" aria-label={'当前状态：'+phase}>{preSteps}
    {['上传','审核','完成','归档'].map(l=><span key={l} className="file-step"><i aria-hidden="true">●</i>{l}</span>)}</span>
    <small>下一步 · {phase === '待指派' ? '投标负责人指派具体负责人' : task.mine ? '逐条填能否达成，然后提交评估' : '等待 '+task.owner+' 提交评估'}</small></span>;
  const completed = task.state==='已归档' ? 4 : task.state==='已完成' ? 3 : task.state==='待审核' ? 1 : 0;
  const rejected = task.state==='审核驳回';
  const stepStates: DeliveryState[] = ['待上传', rejected ? '审核驳回' : '待审核', '已完成', '已归档'];
  const labels = [rejected ? '待重传' : completed ? '已上传' : '待上传',
    rejected ? '审核驳回' : completed>1 ? '已审核' : '待审核',
    completed>=3 ? '已完成' : '完成', completed===4 ? '已归档' : completed===3 ? '待归档' : '归档'];
  const next = rejected ? '按驳回意见修改后重传' : task.state==='待上传' ? '上传交付物' :
    task.state==='待审核' ? '审核文件并给出结论' : task.state==='已完成' ? (task.filename ? '分类打包归档' : '补传归档文件') : '';
  if (!task.filename && delivered(task)) return <span className="file-progress"><strong className="file-outcome" data-status="已完成">任务已完成</strong><small>下一步 · 补传附件，办理审核归档</small></span>;
  return <span className="file-progress"><span className="file-steps" aria-label={'当前状态：'+task.state}>{preSteps}
    {labels.map((label,i)=><span key={i} data-status={i<=completed || (rejected && i===1) ? stepStates[i] : undefined} className={'file-step '+(rejected && i===1 ? 'step-rejected' : i<completed ? 'step-done' : i===completed ? 'step-current' : '')}>
      <i aria-hidden="true">{rejected && i===1 ? '!' : i<completed ? '✓' : '●'}</i>{label}</span>)}</span>
    {next && <small className={rejected ? 'step-alert' : ''}>下一步 · {next}</small>}</span>;
}

function TaskDetail({ t, stageKey, today, action }: { t: DeliveryTask; stageKey: string; today: string; action: Action }) {
  const { openArchiveFolder, rounds, bid, user } = useP9();
  const phase = deliveryPhase(t);
  const manage = canManageBid(bid, user);
  const canReview = t.canReview ?? manage;
  const canAssign = (t.canAssign ?? manage) && !delivered(t);
  const folders = t.state === '已归档' && t.filename ? deliveryFileFolders(stageKey, t, no => rounds.find(r => r.roundNo === no)?.label) : null;
  const [reason, setReason] = useState('');
  const [reject, setReject] = useState(false);
  const warnings = risks(t, today);
  const [counts, setCounts] = useState<ComplianceCounts>({ total: 0, pending: 0, unverified: 0, loaded: false });
  const blocking = counts.pending + counts.unverified;
  const waitAssess = phase === '待指派' || phase === '待评估';
  const folderLink = folders && <button type="button" className="delivery-folder-link" aria-label={'定位到文件夹：文件 / '+folders.join(' / ')+'，'+t.filename}
    onClick={e=>{ e.preventDefault(); e.stopPropagation(); openArchiveFolder({folders, taskId:t.id}); }}>
    <FolderOpen size={15}/><span>文件 / {folders.join(' / ')}</span><b>定位到文件夹 ›</b></button>;
  return <section className="delivery-task inline-delivery" aria-label={t.title}>
    <header><strong>{t.title}</strong><FileProgress task={t}/>{folderLink}</header>
    {(canAssign || !t.assigned) && <AssignControl task={t} canAssign={canAssign} onAssign={id=>action('assign',t,{assigneeId:id})}/>}
    <div className="delivery-detail"><dl>

      <dt>交付截止</dt><dd>{t.due || '待 RFP 确认'}</dd>
      <dt>应交材料</dt><dd>{t.output}</dd><dt>交付要求</dt><dd>{t.requirement}</dd>
      <dt>交付风险</dt><dd>{warnings.join('；') || (delivered(t) ? '交付任务已完成' : t.state === '待审核' ? '等待审核结论，请预留修改时间。' : !t.due ? '日期待 RFP 确认，请跟进客户通知。' : '尚有排期余量，请在截止前留足审核时间。')}</dd>
      {t.reason && <><dt>驳回意见</dt><dd>{t.reason}</dd></>}
    </dl><DeliveryFiles task={t} onCounts={setCounts}/>
    {t.tenderDerived && t.assessmentRequired !== false && t.assigned && !delivered(t) && <AssessPanel task={t} counts={counts} onSubmit={(verdict,note)=>action('assess',t,{verdict,note})}/>}
    <div className="delivery-actions">
      {canReview && t.state==='已完成' && t.filename && <span data-status="已归档"><Btn kind="primary" onClick={()=>void action('archive',t)}>归档此交付物</Btn></span>}
      {t.filename && <Btn icon={Download} onClick={() => void action('file',t)}>下载 {t.filename}</Btn>}
      {(t.assessmentRequired ? t.mine : t.mine || canReview) && (!t.filename || t.state === '审核驳回') && (t.tenderDerived && !counts.loaded && !delivered(t) ? <span className="p9-btn kind-outline size-md is-disabled">等待加载客户需求</span> : waitAssess && !delivered(t) ? <span className="p9-btn kind-outline size-md is-disabled" title="指派、评估之后才能上传">{phase === '待指派' ? '待指派负责人' : '先提交评估再上传'}</span>
        : blocking > 0 && !delivered(t) ? <span className="p9-btn kind-outline size-md is-disabled" title="先在上方逐条填写能否达成；待验证的要改成结论">还有 {blocking} 条需求{counts.unverified ? '未填或待验证' : '未填能否达成'}</span> : <label data-status="待上传" className="p9-btn kind-outline size-md delivery-upload">
        {t.state === '审核驳回' ? '修改后重新上传' : delivered(t) ? '补传归档文件' : '上传交付物'}<input type="file" aria-label="上传交付物" onChange={e => { const f=e.target.files?.[0]; if(f) void action('upload',t,f); e.target.value=''; }}/></label>)}
      {t.state === '待审核' && !canReview && <span className="delivery-wait">等待投标负责人审核</span>}
      {t.state === '待审核' && canReview && <><span data-status="已完成"><Btn kind="primary" onClick={() => void action('approve',t)}>审核通过</Btn></span><span data-status="审核驳回"><Btn onClick={() => setReject(!reject)}>驳回</Btn></span></>}
    </div>{reject && t.state === '待审核' && <div className="delivery-reject"><input aria-label="驳回原因" placeholder="说明需要补充或修改的内容" value={reason} onChange={e=>setReason(e.target.value)} />
      <span data-status="审核驳回"><Btn disabled={!reason.trim()} onClick={() => void action('reject',t,reason)}>确认驳回</Btn></span></div>}</div>
  </section>;
}
type Action = (kind: 'upload'|'approve'|'reject'|'archive'|'file'|'assess'|'assign', t?: DeliveryTask, value?: File|string|{verdict:AssessmentVerdict;note:string}|{assigneeId:string}) => Promise<boolean>;

export function Delivery({ mode, renderDocs }: { renderDocs?:(editor: DeliveryEditor)=>React.ReactNode; mode: 'plan'|'cockpit'|'tasks' }) {
  const { bid, api, node, notify, tab, setTab, setTodoId, setView, reloadList } = useP9();
  const base = '/bids/' + encodeURIComponent(bid.id) + '/delivery';
  const [board, setBoard] = useState<DeliveryBoard | null>(null);
  const [error,setError] = useState('');
  const [retry,setRetry] = useState(0);
  const [busy,setBusy] = useState(false);
  useEffect(() => {
    if (busy) return;
    let active = true;
    let loading = false;
    async function refresh() {
      if (loading) return;
      loading = true;
      try {
        const latest = await api(base);
        if (active) { setBoard(latest); setError(''); }
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : String(err));
      } finally { loading = false; }
    }
    setError('');
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    },10000);
    return () => {active=false;window.clearInterval(timer);};
  }, [base, api, retry, busy, tab]);
  const action: Action = async (kind,t,value) => {
    if (busy) return false;
    const verdict = value && typeof value === 'object' && 'verdict' in value ? value.verdict : undefined;
    setBusy(true);
    try {
      const route = base + '/' + encodeURIComponent(t?.id || '');
      if (kind === 'approve' || kind === 'reject') {
        await api(route + '/review',{method:'POST',body:{action:kind,revision:t?.revision,reason:value || ''}});
      } else if (kind === 'assess') {
        await api(route + '/assessment',{method:'POST',body:value});
      } else if (kind === 'assign') {
        await api(route + '/assignee',{method:'PATCH',body:value});
      } else {
        const headers: Record<string, string> = { Authorization: 'Bearer ' + (localStorage.getItem('sb-token') || '') };
        if (kind === 'archive' && t) headers['X-Delivery-Task'] = encodeURIComponent(t.id);
        let file: File | undefined;
        if (value instanceof File) {
          if (value.size === 0 || value.size > 20*1024*1024) throw new Error('请选择 20 MB 以内的非空文件');
          file=value; headers['Content-Type']='application/octet-stream';
          headers['X-Delivery-Filename']=encodeURIComponent(value.name); headers['X-Delivery-Revision']=String(t?.revision);
        }
        const result = await fetch('/api' + (kind === 'archive' ? base + '/archive' : route + '/file'), {
          method: kind === 'file' ? 'GET':'POST', headers,body:file,
        });
        if (!result.ok) throw new Error((await result.json()).message || '文件操作失败');
        if (kind !== 'upload') {
          const url=URL.createObjectURL(await result.blob());
          const link=document.createElement('a'); link.href=url; link.download=kind === 'archive' ? (t?.title || bid.number)+'-交付归档.zip' : t!.filename;
          link.click(); window.setTimeout(()=>URL.revokeObjectURL(url),15000);
        }
      }
      if (kind !== 'file') {
        if (kind === 'assess' && verdict === 'reassign' && bid.deliveryOnly) {
          setView('list');
          reloadList();
        } else {
          try { setBoard(await api(base)); }
          catch { setRetry(value => value + 1); }
        }
        notify({
          upload: '已上传，等待审核', approve: '审核通过', reject: '已退回修改', archive: '已生成分类归档包',
          assess: verdict === 'reassign' ? '已退回投标负责人改派' : verdict === 'risk' ? '已提交评估，投标负责人可查看风险说明' : '已提交评估，开始执行',
          assign: '已指派，负责人可在待办中查看',
        }[kind]);
      }
      return true;
    } catch(e) { notify(e instanceof Error ? e.message : String(e)); setRetry(n=>n+1); return false; }
    finally { setBusy(false); }
  };
  if (error && !board) return <Card title="任务读取失败"><p>{error}</p><Btn onClick={()=>setRetry(n=>n+1)}>重试</Btn></Card>;
  if (!board) return <Card title="正在读取交付计划…" />;
  const side = board.settings.selectedSide;
  const dates = packageDates(board.settings,side ?? board.settings.side);
  async function changeSetting(field: keyof TenderDates | 'selectedSide' | 'publishedTime', value: string) {
    setBusy(true);
    try {
      const updated = await api(base+'/settings',{method:'PUT',body:{side,field,value}});
      setBoard(updated);
    } catch (e) {notify(e instanceof Error ? e.message : '计划更新失败');}
    finally {setBusy(false);}
  }
  if (mode === 'plan') return <MilestoneSchedule board={board}/>;
  if (mode === 'tasks') {
    const source = board.settings.dateSources || {};
    const settings = <details className="breakdown-settings"><summary>标书排期设置</summary>
        <div className="bid-plan-settings">
          <div><label htmlFor="bid-plan-side">本标书标侧</label>
            <select id="bid-plan-side" value={side || ''} onChange={e=>void changeSetting('selectedSide',e.target.value)}>
              <option value="" disabled>请选择标侧</option>{tenderSides.map(s=><option key={s} value={s}>{s} 侧</option>)}
            </select>
            <small>{board.settings.sideSource || (side ? '本标书已确认标侧' : '请选择本次投标的范围')}</small></div>
          <div><label htmlFor="bid-plan-published">招标文件发布时间</label>
            <div className="publication-inputs"><input id="bid-plan-published" aria-label="招标文件发布日期" type="date" disabled={!side} max={dates.deadline || undefined} value={dates.published || ''} onChange={e=>void changeSetting('published',e.target.value)}/>
            <input type="time" aria-label="发布时间（选填）" title="发布时间（选填）" disabled={!side || !dates.published} value={board.settings.publishedTime || ''} onChange={e=>void changeSetting('publishedTime',e.target.value)}/></div>
            <small>{source.published ? source.published+(board.settings.publicationFile ? ' · '+board.settings.publicationFile : '') : '可先手填，解读标书后回写'} </small></div>
          <div><label htmlFor="bid-plan-deadline">投标截止日</label>
            <input id="bid-plan-deadline" type="date" disabled={!side} min={dates.published || undefined} value={packageDeadline(board.deadline,dates)} onChange={e=>void changeSetting('deadline',e.target.value)}/>
            <small>{source.deadline || (dates.deadline ? '已登记' : dates.published ? '按发布日期推算' : '沿用项目截止日')}</small></div>
        </div>
        <div className="bid-plan-settings">{(['feedback','bafo'] as const).map(field=><label key={field}>{field==='feedback'?'评标反馈':'BAFO提交'}（RFP 日期）<input type="date" disabled={!side} value={dates[field]} onChange={e=>void changeSetting(field,e.target.value)}/></label>)}</div>
        {board.settings.publicationNotice && <p className="plan-date-note" role="status">{board.settings.publicationNotice}</p>}

      </details>;
    return <fieldset className="delivery-board breakdown-board" disabled={busy}>{renderDocs?.({
      board, settings, refresh: () => setRetry(value => value + 1), archive:<Btn icon={Download} disabled={!board.stages.some(stage=>stage.tasks.some(t=>delivered(t) && !!t.filename))} onClick={()=>void action('archive')}>分类打包归档</Btn>,
      openTodo:id=>{setTab('todos');setTodoId('delivery:'+id);},
      detail:(task,stage)=><TaskDetail key={task.id} t={task} stageKey={stage.key} today={board.today} action={action}/>
    })}</fieldset>;
  }
  return <DeliveryCockpit board={board} node={node}/>;
}
