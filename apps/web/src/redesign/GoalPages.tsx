import React,{useMemo,useState} from 'react';
import {Check,ChevronLeft,ChevronRight,Sparkles} from 'lucide-react';
import type {Any} from './types';
import {clock,todayKey,useQuery,weekdayCN} from './shared';
import {TodoRow} from './blocks';
import {type Ctx} from './context';
import {MobileHeader} from './chrome';
import {MobileInputBar} from './CrmPages';

const GROUP_COLOR: Record<string, string> = {overdue: 'var(--sb-danger)', today: 'var(--sb-primary)', week: 'var(--sb-text-2)', later: 'var(--sb-text-2)', completed: 'var(--sb-success)'};

export function MobileGoals({ctx}: {ctx: Ctx}) {
  const {api} = ctx;
  const tab = ctx.goalTab;
  const goals = useQuery(() => api('/my-goals/tasks'), [ctx.user.id]);
  const [day, setDay] = useState(todayKey());
  const schedule = useQuery(() => api('/my-schedule?date=' + day), [day]);
  const counts = goals.data?.counts || {};
  async function toggle(task: Any) {
    await api('/my-tasks/' + task.id + '/status', {method: 'PATCH', body: {status: task.status === 'completed' ? 'pending' : 'completed'}});
    goals.reload();
  }
  const events: Any[] = schedule.data?.records || [];
  const hours = events.reduce((sum: number, e: Any) => sum + 1, 0);
  function shift(n: number) {
    const d = new Date(Date.parse(day + 'T00:00:00+08:00') + n * 86400000);
    setDay(d.toISOString().slice(0, 10));
  }
  return <div className="sb-mcontent flush">
    <MobileHeader ctx={ctx} title="待办"/>
    <div className="sb-seg" role="tablist">
      {[['todos', '待办'], ['schedule', '日程']].map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => ctx.setGoalTab(id)}>{label}</button>)}
    </div>
    {tab === 'todos' ? <>
      <section className="sb-stats">
        <div><b style={{color: 'var(--sb-danger)'}}>{counts.overdue || 0}</b><span>逾期</span></div>
        <div><b style={{color: 'var(--sb-primary)'}}>{counts.today || 0}</b><span>今天到期</span></div>
        <div><b>{counts.week || 0}</b><span>本周</span></div>
      </section>
      {(goals.data?.groups || []).map((group: Any) => <section className="sb-group" key={group.key}>
        <div className="gh"><i style={{background: GROUP_COLOR[group.key] || 'var(--sb-text-2)'}}/>{group.label} · {group.total}</div>
        {group.records.map((task: Any) => <TodoRow key={task.id} task={task} onToggle={toggle}/>)}
        {!group.records.length && <p className="sb-empty">暂无{group.label}待办</p>}
      </section>)}
      <div className="sb-hint"><Sparkles size={12} color="var(--sb-ai)"/>勾选完成会自动写进今日日报，并把对应洞察标成「已闭环」。</div>
      {goals.loading && <p className="sb-empty">正在读取待办…</p>}
    </> : <>
      <div className="sb-datebar">
        <div className="l">
          <button className="sb-icon-btn" aria-label="前一天" onClick={() => shift(-1)}><ChevronLeft size={16}/></button>
          {day === todayKey() ? '今天 · ' : ''}{day.slice(5)} 周{weekdayCN(new Date(Date.parse(day + 'T00:00:00+08:00')))}
          <button className="sb-icon-btn" aria-label="后一天" onClick={() => shift(1)}><ChevronRight size={16}/></button>
        </div>
        <small>{events.length} 场 · {hours}.0 小时</small>
      </div>
      <section className="sb-timeline">
        {events.map((e: Any, i: number) => <div className="ev" key={e.id}>
          <time className={'tm' + (i === 0 ? ' now' : '')}>{clock(e.scheduledAt)}</time>
          <span className="node"><i className={i === 0 ? 'now' : ''}/><em/></span>
          <div className={'body' + (i === 0 ? ' live' : '')}>
            <div className="tr"><b>{e.name}</b>
              <span className="sb-pill" style={{background: i === 0 ? 'var(--sb-primary)' : 'var(--sb-bg)', color: i === 0 ? '#fff' : 'var(--sb-text)'}}>{e.status === 'completed' ? '已结束' : e.status === 'in_progress' ? '进行中' : '待开始'}</span>
            </div>
            <small>{[e.description || e.content].filter(Boolean).join(' · ') || e.customerId}</small>
          </div>
        </div>)}
        {!events.length && <p className="sb-empty">{schedule.loading ? '正在读取日程…' : '这一天暂无商务活动。'}</p>}
      </section>
    </>}
    <MobileInputBar placeholder="说一句，或问点什么…" onSend={(t) => { void ctx.api('/conversations', {method: 'POST', body: {kind: 'general'}}).then((c: Any) => { sessionStorage.setItem('sb-pending-question', t); ctx.openChat(c.id, t.slice(0, 16)); }); }}/>
  </div>;
}

export function PcGoals({ctx}: {ctx: Ctx}) {
  const {api} = ctx;
  const tab = ctx.goalTab;
  const goals = useQuery(() => api('/my-goals/tasks'), [ctx.user.id]);
  const [day, setDay] = useState(todayKey());
  const schedule = useQuery(() => api('/my-schedule?date=' + day), [day]);
  const counts = goals.data?.counts || {};
  async function toggle(task: Any) {
    await api('/my-tasks/' + task.id + '/status', {method: 'PATCH', body: {status: task.status === 'completed' ? 'pending' : 'completed'}});
    goals.reload();
  }
  const events: Any[] = schedule.data?.records || [];
  return <>
    <div className="sb-pcheader">
      <div className="l"><h1>待办</h1><span className="desc">今日到期、逾期与本周安排</span></div>
      <div className="r"><button className="sb-icon-btn" aria-label="通知" onClick={() => ctx.setPage('notify')}><Sparkles size={18}/></button></div>
    </div>
    <div className="sb-pc-tabs">
      <div className="sb-seg" role="tablist">
        {[['todos', '待办'], ['schedule', '日程']].map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => ctx.setGoalTab(id)}>{label}</button>)}
      </div>
    </div>
    <div style={{padding: '0 20px 20px', display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 900, flex: 1, minHeight: 0, overflowY: 'auto'}}>
      {tab === 'todos' ? <>
        <section className="sb-stats">
          <div><b style={{color: 'var(--sb-danger)'}}>{counts.overdue || 0}</b><span>逾期</span></div>
          <div><b style={{color: 'var(--sb-primary)'}}>{counts.today || 0}</b><span>今天到期</span></div>
          <div><b>{counts.week || 0}</b><span>本周</span></div>
          <div><b style={{color: 'var(--sb-success)'}}>{counts.completed || 0}</b><span>已完成</span></div>
        </section>
        {(goals.data?.groups || []).map((group: Any) => <section className="sb-group" key={group.key}>
          <div className="gh"><i style={{background: GROUP_COLOR[group.key] || 'var(--sb-text-2)'}}/>{group.label} · {group.total}</div>
          <div style={{display: 'flex', flexDirection: 'column', gap: 10, background: '#fff', borderRadius: 16, padding: 14}}>
            {group.records.map((task: Any) => <TodoRow pc key={task.id} task={task} onToggle={toggle}/>)}
          </div>
        </section>)}
      </> : <>
        <div className="sb-datebar">
          <div className="l">
            <button className="sb-icon-btn" aria-label="前一天" onClick={() => setDay(new Date(Date.parse(day + 'T00:00:00+08:00') - 86400000).toISOString().slice(0, 10))}><ChevronLeft size={16}/></button>
            {day === todayKey() ? '今天 · ' : ''}{day.slice(5)} 周{weekdayCN(new Date(Date.parse(day + 'T00:00:00+08:00')))}
            <button className="sb-icon-btn" aria-label="后一天" onClick={() => setDay(new Date(Date.parse(day + 'T00:00:00+08:00') + 86400000).toISOString().slice(0, 10))}><ChevronRight size={16}/></button>
          </div>
          <small>{events.length} 场</small>
        </div>
        <section className="sb-timeline">
          {events.map((e: Any, i: number) => <div className="ev" key={e.id}>
            <time className={'tm' + (i === 0 ? ' now' : '')}>{clock(e.scheduledAt)}</time>
            <span className="node"><i className={i === 0 ? 'now' : ''}/><em/></span>
            <div className={'body' + (i === 0 ? ' live' : '')}>
              <div className="tr"><b>{e.name}</b><span className="sb-pill">{e.status === 'completed' ? '已结束' : '待开始'}</span></div>
              <small>{[e.description || e.content].filter(Boolean).join(' · ') || e.customerId}</small>
            </div>
          </div>)}
          {!events.length && <p className="sb-empty">这一天暂无商务活动。</p>}
        </section>
      </>}
    </div>
  </>;
}
