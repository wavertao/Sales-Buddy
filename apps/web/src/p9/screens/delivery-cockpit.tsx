import React, { useLayoutEffect, useRef, useState } from 'react';
import { Activity, AlarmClock, BellRing, ChevronRight, FileText, Gauge, Hourglass, TrendingDown, TriangleAlert } from 'lucide-react';
import { delivered, distance, forecastDays, risks, type DeliveryBoard, type DeliveryStage, type DeliveryTask } from '../../../../../packages/contracts/bid-delivery';
import { packageDates, packageDeadline } from '../../../../../packages/contracts/tender-milestones';
import { projectTodoRows, personalTaskGroups, personalTaskLabels, type PersonalTaskFilter } from '../project-todos';
import { COCKPIT, NODES } from '../demo';
import { useP9 } from '../store';
import { Avatar, Btn, Card, Num, Pill } from '../ui';

const dimTone = (value: number) => value >= 80 ? 'green' : value >= 70 ? 'blue' : value >= 60 ? 'orange' : 'red';
function roomText(value: string) {
  return value.replace(/(?<![A-Za-z])(?:DC|AC)(?![A-Za-z])\s*侧?\s*[·:：]?\s*/gi, '').trim();
}

type Issue = { task: DeliveryTask; stage: DeliveryStage; warnings: string[] };
function OverdueTasks({items}: {items: Issue[]}) {
  const {setTab, setTodoId, roomTaskOrigin} = useP9();
  const list = useRef<HTMLDivElement>(null);
  const [expanded,setExpanded] = useState(()=>roomTaskOrigin.current?.expanded ?? false);
  const visible = expanded ? items : items.slice(0,3);

  useLayoutEffect(()=>{
    const saved = roomTaskOrigin.current;
    if (!saved || !list.current) return;
    const row = list.current.querySelector('[data-overdue-id="'+CSS.escape(saved.id)+'"]');
    const target = row?.querySelector<HTMLButtonElement>(saved.control==='title' ? '.p9-issue-title' : '.p9-issue-act button');
    (target ?? list.current).focus({preventScroll:true});
    for (const {element,top} of saved.scroll) if (element.isConnected) element.scrollTop=top;
    roomTaskOrigin.current=null;
  },[roomTaskOrigin]);

  function open(task: DeliveryTask, control: 'title' | 'action') {
    const id = 'delivery:'+task.id;
    const scroll = [];
    for (let element: Element | null = list.current; element; element = element.parentElement) {
      if (element.scrollHeight>element.clientHeight || element===document.scrollingElement) scroll.push({element,top:element.scrollTop});
    }
    setTab('todos');
    roomTaskOrigin.current={id,expanded,control,scroll};
    setTodoId(id);
  }
  return <Card icon={AlarmClock} iconTone="red"
    title="逾期任务" hint="超过交付截止日且尚未完成"
    right={<Pill tone={items.length ? 'red' : 'green'}>{items.length} 项</Pill>} flush
    footer={<><span>共 {items.length} 项</span>
      {items.length>3 && <button type="button" className="p9-link" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded ? '收起' : '展开全部'}<ChevronRight size={11}/></button>}
      <button type="button" className="p9-link" onClick={()=>setTab('todos')}>项目待办<ChevronRight size={11}/></button></>}>
    <div className="p9-issues" ref={list} tabIndex={-1}>{visible.map(({task,stage,warnings},i)=>
      <div className="p9-issue" key={task.id} data-overdue-id={'delivery:'+task.id}>
        <div className="p9-issue-top"><Num n={i+1} tone="red"/>
          <button type="button" className="p9-issue-title" onClick={()=>open(task,'title')}>{roomText(task.title)}</button>
          <span className="p9-grow"/><Pill tone={task.state==='审核驳回'?'red':task.state==='待审核'?'purple':'blue'}>{task.state}</Pill>
          <span className="p9-issue-over">{warnings[0]}</span></div>
        <p className="p9-issue-ai">{roomText(task.reason || task.requirement || task.output)}</p>
        <div className="p9-issue-act"><Avatar name={task.owner || '未指派'} tone="blue"/><span>{roomText(task.owner || '未指派')}</span>
          <span className="p9-issue-src">· {roomText(stage.name)}</span><span className="p9-grow"/>
          <Btn size="sm" icon={FileText} onClick={()=>open(task,'action')}>查看交付物</Btn></div>
      </div>)}
      {!visible.length && <div className="p9-issue">当前没有逾期任务</div>}
    </div>
  </Card>;
}

export function DeliveryCockpit({board,node}: {board:DeliveryBoard; node:number}) {
  const {live, notify, todos, bid, setTab} = useP9();
  const tasks = board.stages.flatMap(stage=>stage.tasks.map(task=>({stage,task})));
  const pending = tasks.filter(({task})=>!delivered(task));
  const issues = pending.map(item=>({...item,warnings:risks(item.task,board.today)}))
    .filter(item=>item.warnings.length)
    .sort((a,b)=>(a.task.due || '9999').localeCompare(b.task.due || '9999'));
  const overdue = issues.filter(({task})=>task.due && task.due<board.today);
  const owners = new Set(overdue.filter(({task})=>task.assigned && task.owner).map(({task})=>task.owner));
  const side = board.settings.selectedSide ?? board.settings.side;
  const deadline = packageDeadline(board.deadline,packageDates(board.settings,side));
  const days = deadline ? distance(board.today,deadline) : null;
  const {required,available} = forecastDays(board,side);
  const lateBeforeBid = overdue.some(({stage})=>stage.node<=6);
  const atRisk = required>available || lateBeforeBid || pending.some(({stage,task})=>stage.node<=6 && task.due && task.due>deadline);
  const watch = issues.some(({stage})=>stage.node<=6);
  const verdict = board.submitted ? '项目已交标' : !deadline ? '交标日期待确认' : atRisk ? '交标存在延期风险' : watch ? '交标需重点跟进' : '预计可按期交标';
  const forecast = board.submitted ? '跟进评标反馈及后续交付物。' : !deadline ? '请在标书排期中补充截止日期。' :
    '按未完成交付物估算，交标前还需 '+required+' 天，可用 '+available+' 天。'+(required>available ? '预计缺口 '+(required-available)+' 天。' : lateBeforeBid ? '请优先处理交标前的逾期任务。' : '');
  const next = board.stages.filter(s=>s.end && s.end>=board.today && s.tasks.some(t=>!delivered(t))).sort((a,b)=>a.end.localeCompare(b.end))[0];
  const score = live?.health?.score ?? COCKPIT.health.score;
  const dims = live?.health?.dims.length ? live.health.dims : COCKPIT.dims;
  const status = score>=COCKPIT.health.safe ? '健康' : '需关注';
  const personal = personalTaskGroups(projectTodoRows(board,todos,bid.round).todos);
  const lowest = [...dims].sort((a,b)=>a[1]-b[1]).slice(0,2);
  return <div className="p9-cockpit">
    <section className="p9-conclusion">
      <span className="p9-ai-mark"><Gauge size={20}/></span><div className="p9-grow">
        <div className="p9-conclusion-title"><b>AI 投标作战室</b><Pill tone="purple">AI 总览 · {board.today.slice(5)} 更新</Pill></div>
        <p>当前节点为{NODES[Math.max(1,node)] || '待确认'}。项目共 {tasks.length} 项交付任务，已完成 {tasks.length-pending.length} 项，剩余 {pending.length} 项，其中 {overdue.length} 项已逾期。{verdict}。</p>
      </div><Btn kind="primary" size="lg" icon={BellRing} disabled={!owners.size} onClick={()=>notify('演示催办：已选中 '+[...owners].map(roomText).join('、'))}>催办逾期任务 · {owners.size} 人</Btn>
    </section>
    <Card icon={Activity} title="健康度" hint="投标项目六维评分" right={<Pill tone={dimTone(score)}>{score} / 100 · {status}</Pill>}>
      <div className="p9-health"><div className="p9-health-score"><div><b className={'tone-'+dimTone(score)}>{score}</b><span>/ 100</span></div>
        <Pill tone={dimTone(score)}>{status} · 安全线 {COCKPIT.health.safe}</Pill><small>{live?.health ? '项目健康度评分' : '演示健康度评分'}</small></div>
        <i className="p9-vline"/><div className="p9-health-dims">{dims.map(([label,value])=><div key={label} className="p9-dim"><span>{label}</span>
          <span className="p9-dim-track"><i className={'tone-'+dimTone(value)} style={{width:value+'%'}}/></span><b className={'tone-'+dimTone(value)}>{value}</b></div>)}</div></div>
      <div className="p9-reason"><TrendingDown size={12} className="ic-red"/>重点关注：{lowest.map(([k,v])=>k+' '+v).join('、')}</div>
    </Card>
    <Card icon={Hourglass} iconTone="red" title="剩余时间" hint="按投标截止日倒排" right={<Pill tone={board.submitted?'green':atRisk?'red':watch?'orange':'blue'}>{verdict}</Pill>}>
      <div className="p9-remain"><div className="p9-remain-count"><div><b>{days===null?'—':Math.abs(days)}</b><span>{days!==null && days<0?'天前截止':'天'}</span></div>
        <small>交标截止 {deadline || '待确认'}</small><small className="tone-orange">当前节点 · {NODES[Math.max(1,node)] || '待确认'}</small></div>
        <i className="p9-vline"/><div className="p9-remain-mid"><div className="p9-cells">
          {(Object.keys(personalTaskLabels) as PersonalTaskFilter[]).map(filter=><button key={filter} type="button" onClick={()=>setTab('todos',filter)}>
            <b>{personal[filter].length}</b><span>{personalTaskLabels[filter]}</span></button>)}</div>
          <div className="p9-remain-key"><span>下一里程碑</span><b className="tone-orange">{next ? next.name+' · '+next.end.slice(5) : '暂无已排期节点'}</b></div>
          <div className="p9-remain-key"><span>交标截止</span><b className="tone-red">{deadline || '待确认'}</b></div></div>
        <div className="p9-remain-risk"><TriangleAlert size={13}/>{forecast}</div></div>
    </Card>
    <OverdueTasks items={overdue}/>
  </div>;
}
