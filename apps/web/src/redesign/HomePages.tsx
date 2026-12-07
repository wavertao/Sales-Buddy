import React,{useEffect,useRef,useState} from 'react';
import {ArrowUp,Bell,CalendarDays,Check,ChevronRight,Circle,ListTodo,Plus,Mic,Sparkles} from 'lucide-react';
import type {Any} from './types';
import {clock,dueLabel,relTime,todayKey,useQuery} from './shared';
import {CueAvatar,FeedCard,SummaryCard,TodoRow} from './blocks';
import {useCueActions,type Ctx} from './context';
import {MobileHomeHeader} from './chrome';
import {HomeSchedule} from './CalendarPage';

function useHomeWorkbench(ctx: Ctx) {
  const home = useQuery(() => ctx.api('/home-workbench'), [ctx.user.id]);
  const generation = home.data?.generation;
  const generating = generation?.day === home.data?.day && generation?.status === 'running';
  const generationError = generation?.day === home.data?.day && generation?.status === 'failed'
    ? generation.error || '今日重点生成失败，等待自动重试。'
    : '';
  useEffect(() => {
    const timer = window.setInterval(home.reload, generating ? 2500 : 30000);
    return () => window.clearInterval(timer);
  }, [ctx.user.id, generating]);
  return {...home, generating, issue: home.error || generationError};
}

function FeedStatus({home, count}: {home: ReturnType<typeof useHomeWorkbench>; count: number}) {
  if (home.issue) return <p className="sb-empty" role="status">{home.issue}</p>;
  if (home.generating || (home.loading && !home.data)) return <p className="sb-empty" role="status">正在整理今日重点…</p>;
  if (!count) return <p className="sb-empty">今天没有需要特别关注的事项。</p>;
  return null;
}

export function MobileHome({ctx}: {ctx: Ctx}) {
  const {api} = ctx;
  const home = useHomeWorkbench(ctx);
  const cues = home.data?.cues?.records || [];
  const acts = useCueActions(api, home.reload, (id, title, quote) => ctx.openChat(id, title || '小Cue · 今日重点', quote), ctx.toast);
  const total = home.data?.cues?.total ?? cues.length;
  const tasks: Any[] = home.data?.tasks || [];
  const schedule: Any[] = home.data?.schedule || [];
  return <div className="sb-mcontent">
    <MobileHomeHeader ctx={ctx}/>
    <SummaryCard briefing={home.data?.briefing} count={total} loading={!home.issue && (home.generating || (home.loading && !home.data))} onChat={() => void newConversation(ctx)}/>
    <div className="sb-feed">
      {cues.slice(0, 8).map((cue: Any) => <FeedCard key={cue.id} cue={cue}
        onLike={(c: Any) => acts.feedback(c, 'like')}
        onDislike={(c: Any) => acts.feedback(c, 'dislike')}
        onComplete={(c: Any) => acts.complete(c)}
        onDiscuss={(c: Any) => acts.discuss(c)}/>)}
      <FeedStatus home={home} count={cues.length}/>
    </div>
    {!cues.length && (tasks.length > 0 || schedule.length > 0) && <div className="sb-feed">
      {tasks.map((t: Any) => {
        const done = t.status === 'completed';
        return <article key={t.id} className={'sb-feed-card' + (done ? ' is-done' : '')}>
          <div className="row">
            <span className="ico"><ListTodo size={16}/></span>
            <div className="col">
              <h4>{t.name || t.title}</h4>
              <p>{t.description || t.content || ''}</p>
            </div>
          </div>
          <div className="act">
            <div className="left"/>
            <div className="right">
              <button className={'done' + (done ? ' on' : '')} onClick={() => void toggleHomeTask(ctx, t, home.reload)} aria-pressed={done}>
                {done ? <Check size={11}/> : <Circle size={11}/>}
                {done ? '已完成' : '完成'}
              </button>
              <span className="time">{relTime(t.dueAt)}</span>
            </div>
          </div>
        </article>;
      })}
      {schedule.map((e: Any) => <article key={e.id} className="sb-feed-card">
        <div className="row">
          <span className="ico"><CalendarDays size={16}/></span>
          <div className="col">
            <h4>{e.name}</h4>
            <p>{e.description || e.content || e.customerName || ''}</p>
          </div>
        </div>
        <div className="act">
          <div className="left"/>
          <div className="right"><span className="time">{clock(e.scheduledAt)}</span></div>
        </div>
      </article>)}
    </div>}
  </div>;
}

async function toggleHomeTask(ctx: Ctx, task: Any, reload: () => void) {
  const done = task.status === 'completed';
  try {
    await ctx.api('/my-tasks/' + encodeURIComponent(task.id) + '/status', {method: 'PATCH', body: {status: done ? 'pending' : 'completed'}});
    reload();
    ctx.toast(done ? '待办已恢复' : '待办已完成，已同步今日日报');
  } catch (error: Any) {
    ctx.toast(error.message || '操作失败，请重试');
  }
}

async function newConversation(ctx: Ctx) {
  try {
    const c = await ctx.api('/conversations', {method: 'POST', body: {kind: 'general'}});
    ctx.openChat(c.id, '小Cue · 今日重点');
  } catch (error: Any) {
    ctx.toast(error.message || '无法开始对话，请重试');
  }
}

function PcComposer({ctx}: {ctx: Ctx}) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  async function send() {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const conv = await ctx.api('/conversations', {method: 'POST', body: {kind: 'general'}});
      sessionStorage.setItem('sb-pending-question', text.trim());
      ctx.openChat(conv.id, text.trim());
      setText('');
    } catch (error: Any) {
      ctx.toast(error.message || '无法开始对话，请重试');
    } finally { setBusy(false); }
  }
  return <div className="sb-composer">
    <textarea aria-label="给纵横智能体发送消息" placeholder="给纵横智能体发送消息" value={text} onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}/>
    <div className="ctl">
      <div className="l"><button className="attach" aria-label="附件"><Plus size={16}/></button></div>
      <div className="r">
        <button className="mic" aria-label="语音输入"><Mic size={16}/></button>
        <button className="send" aria-label="发送" disabled={!text.trim() || busy} onClick={() => void send()}><ArrowUp size={16}/></button>
      </div>
    </div>
  </div>;
}

export function PcHome({ctx, scheduleDay, onScheduleDay, onOpenSchedule}: {
  ctx: Ctx; scheduleDay: string; onScheduleDay: (day: string) => void; onOpenSchedule: (today: string, day: string) => void;
}) {
  const {api} = ctx;
  const home = useHomeWorkbench(ctx);
  const report = useQuery(() => api('/my-daily-report'), [ctx.user.id]);
  const goals = useQuery(() => api('/my-goals/tasks?group=today'), [ctx.user.id]);
  const taskBusy = useRef(false);
  const todayTasks: Any[] = (goals.data?.groups || []).flatMap((group: Any) => group.records || []).slice(0, 5);
  async function completeTask(task: Any) {
    if (taskBusy.current) return;
    taskBusy.current = true;
    try {
      const result = await api('/my-tasks/' + task.id + '/status', {method: 'PATCH', body: {status: 'completed'}});
      goals.setData((current: Any) => current && {...current, groups: current.groups.map((group: Any) => ({
        ...group, records: group.records.filter((row: Any) => row.id !== task.id),
      }))});
      goals.reload();
      report.reload();
      home.reload();
      ctx.toast(result.reportSync === 'pending' ? '待办已完成，日报同步待重试' : '待办已完成，已同步今日日报');
    } catch (error: Any) {
      ctx.toast(error.message || '操作失败，请重试');
    } finally { taskBusy.current = false; }
  }
  const cues = home.data?.cues?.records || [];
  const count = home.data?.cues?.total ?? cues.length;
  const acts = useCueActions(api, home.reload, (id, title, quote) => ctx.openChat(id, title || '小Cue · 今日重点', quote), ctx.toast);
  const day = home.data?.day || todayKey();
  const reportEntries = (report.data?.entries || []).filter((entry: Any) => entry.status === 'completed');
  const customers = useQuery(() => api('/crm/customer?cursor=0'), [ctx.user.id]);
  const opps = useQuery(() => api('/crm/opportunity?cursor=0'), [ctx.user.id]);
  const customerTotal = customers.data?.total ?? (customers.data?.records || []).length;
  const oppTotal = opps.data?.total ?? (opps.data?.records || []).length;
  const daySchedule = home.data?.schedule || [];
  const counts = goals.data?.counts || {};
  const reportAt = clock(new Date().toISOString());
  return <>
    <div className="sb-pcheader">
      <div className="l">
        <CueAvatar size={28}/>
        <h1>小Cue</h1>
        <span className="desc">今天要处理的事都在这</span>
      </div>
      <div className="r">
        <button className="sb-icon-btn" aria-label="通知" onClick={() => ctx.setPage('notify')}><Bell size={18}/></button>
      </div>
    </div>
    <div className="sb-pcbody sb-pc-home-body">
      <div className="sb-col-main">
        <div className="sb-home-feed-scroll">
          <SummaryCard pc briefing={home.data?.briefing} count={count} loading={!home.issue && (home.generating || (home.loading && !home.data))} onChat={() => void newConversation(ctx)}/>
          <div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between'}}>
            <b style={{fontSize: 14}}>今天需要你处理 · {count} 件</b>
            <button style={{fontSize: 11.5, color: 'var(--sb-text-2)'}} onClick={() => ctx.setPage('notify')}>全部动态</button>
          </div>
          <div className="sb-feed">
            {cues.map((cue: Any) => <FeedCard key={cue.id} pc cue={cue}
              onLike={(c: Any) => acts.feedback(c, 'like')}
              onDislike={(c: Any) => acts.feedback(c, 'dislike')}
              onComplete={(c: Any) => acts.complete(c)}
              onDiscuss={(c: Any) => acts.discuss(c)}/>)}
            <FeedStatus home={home} count={cues.length}/>
          </div>
        </div>
        <PcComposer ctx={ctx}/>
      </div>
      <div className="sb-col-side">
        <section className="sb-sidecard sb-home-todos" aria-label="今日待办">
          <div className="head">
            <h3>今日待办</h3>
            <button type="button" className="more" onClick={() => ctx.setPage('todos')}>查看更多 <ChevronRight size={12}/></button>
          </div>
          {todayTasks.map(task => <TodoRow pc compact key={task.id} task={task} onToggle={completeTask}/>)}
          {!todayTasks.length && <p className="sb-empty" role="status">{goals.error || (goals.loading ? '正在读取待办…' : '今天没有到期待办。')}</p>}
        </section>
        <HomeSchedule ctx={ctx} today={day} selected={scheduleDay || day} onSelect={onScheduleDay}
          onOpen={() => onOpenSchedule(day, scheduleDay || day)}/>
        <section className="sb-sidecard">
          <div className="head">
            <h3 style={{display:'flex',alignItems:'center',gap:6}}><Sparkles size={14} color="var(--sb-ai)"/>日报概要 <small className="sb-report-tag">（AI 生成）</small></h3>
            <button type="button" className="more" onClick={() => { ctx.setCrmTab('report'); ctx.setPage('crm'); }}>数据截止 {reportAt} · 完整日报 <ChevronRight size={12}/></button>
          </div>
          <ul className="sb-report-lines">
            <li>今日完成待办 {reportEntries.length} 项{reportEntries.length ? '' : '，暂无记录'}</li>
            <li>逾期待办 {counts.overdue || 0} 项，今天到期 {counts.today || 0} 项</li>
            <li>今日日程 {daySchedule.length} 场，{customerTotal} 位客户最近有更新</li>
          </ul>
          <div className="sb-report-stats">
            {[['客户', customerTotal], ['商机', oppTotal], ['活动', daySchedule.length], ['进展', reportEntries.length], ['任务', counts.today || 0]].map(([label, value]: Any) =>
              <div key={label}><b>{report.data || home.data ? value : '—'}</b><span>{label}</span></div>)}
          </div>
        </section>
      </div>
    </div>
  </>;
}
