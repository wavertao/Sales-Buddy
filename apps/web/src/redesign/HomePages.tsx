import React,{useState} from 'react';
import {ArrowUp,Bell,Check,ChevronRight,Plus,Mic} from 'lucide-react';
import type {Any} from './types';
import {clock,todayKey,useQuery} from './shared';
import {CueAvatar,FeedCard,SummaryCard,TodoRow} from './blocks';
import {useCueActions,type Ctx} from './context';
import {MobileHomeHeader} from './chrome';

export function MobileHome({ctx}: {ctx: Ctx}) {
  const {api} = ctx;
  const home = useQuery(() => api('/home-workbench'), [ctx.user.id]);
  const cues = home.data?.cues?.records || [];
  const acts = useCueActions(api, home.reload, (id, title, quote) => ctx.openChat(id, title || '小Cue · 今日重点', quote));
  const total = cues.filter((c: Any) => c.status === 'in_progress').length;
  return <div className="sb-mcontent">
    <MobileHomeHeader ctx={ctx}/>
    <SummaryCard briefing={home.data?.briefing} count={total} loading={home.loading} onChat={() => void newConversation(ctx)}/>
    {home.loading && <p className="sb-empty">正在整理今日重点…</p>}
    {home.error && <p className="sb-empty">{home.error}</p>}
    <div className="sb-feed">
      {cues.slice(0, 8).map((cue: Any) => <FeedCard key={cue.id} cue={cue}
        onLike={(c: Any) => acts.feedback(c, 'like')}
        onDislike={(c: Any) => acts.feedback(c, 'dislike')}
        onComplete={(c: Any) => acts.complete(c)}
        onDiscuss={(c: Any) => acts.discuss(c)}/>)}
      {!home.loading && !cues.length && <p className="sb-empty">今天没有需要特别关注的事项。</p>}
    </div>
  </div>;
}

async function newConversation(ctx: Ctx) {
  const c = await ctx.api('/conversations', {method: 'POST', body: {kind: 'general'}});
  ctx.openChat(c.id, '小Cue · 今日重点');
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

export function PcHome({ctx}: {ctx: Ctx}) {
  const {api} = ctx;
  const home = useQuery(() => api('/home-workbench'), [ctx.user.id]);
  const goals = useQuery(() => api('/my-goals/tasks'), [ctx.user.id]);
  const schedule = useQuery(() => api('/my-schedule?date=' + todayKey()), [ctx.user.id]);
  const report = useQuery(() => api('/my-daily-report'), [ctx.user.id]);
  const cues = home.data?.cues?.records || [];
  const open = cues.filter((c: Any) => c.status !== 'completed');
  const acts = useCueActions(api, home.reload, (id, title, quote) => ctx.openChat(id, title || '小Cue · 今日重点', quote));
  const todayTasks = (goals.data?.groups || []).flatMap((g: Any) => g.records).slice(0, 5);
  const events = (schedule.data?.records || []).slice(0, 4);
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
    <div className="sb-pcbody">
      <div className="sb-col-main">
        <SummaryCard pc briefing={home.data?.briefing} count={open.length} loading={home.loading} onChat={() => void newConversation(ctx)}/>
        <div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between'}}>
          <b style={{fontSize: 14}}>今天需要你处理 · {open.length} 件</b>
          <button style={{fontSize: 11.5, color: 'var(--sb-text-2)'}} onClick={() => ctx.setPage('notify')}>全部动态</button>
        </div>
        <div className="sb-feed">
          {cues.slice(0, 6).map((cue: Any) => <FeedCard key={cue.id} pc cue={cue}
            onLike={(c: Any) => acts.feedback(c, 'like')}
            onDislike={(c: Any) => acts.feedback(c, 'dislike')}
            onComplete={(c: Any) => acts.complete(c)}
            onDiscuss={(c: Any) => acts.discuss(c)}/>)}
          {!home.loading && !cues.length && <p className="sb-empty">今天没有需要特别关注的事项。</p>}
        </div>
        <PcComposer ctx={ctx}/>
      </div>
      <div className="sb-col-side">
        <section className="sb-sidecard">
          <div className="head">
            <h3>今日待办</h3>
            <span style={{display: 'flex', alignItems: 'center', gap: 10}}>
              <button className="sb-add" onClick={() => ctx.setPage('goals')}><Plus size={11}/>添加待办</button>
              <button className="more" onClick={() => ctx.setPage('goals')}>全部待办 <ChevronRight size={12}/></button>
            </span>
          </div>
          {todayTasks.map((t: Any) => <TodoRow pc key={t.id} task={t} onToggle={() => ctx.setPage('goals')}/>)}
          {!todayTasks.length && <p className="sb-empty">今天没有到期待办。</p>}
        </section>
        <section className="sb-sidecard">
          <div className="head">
            <h3>日程</h3>
            <div className="sb-viewseg">
              {['今天', '日', '周', '月'].map((v, i) => <button key={v} className={i === 2 ? 'on' : ''}>{v}</button>)}
            </div>
          </div>
          <div style={{display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, fontWeight: 600}}>
            <span style={{display: 'flex', alignItems: 'center', gap: 6}}><ChevronRight size={14} style={{transform: 'rotate(180deg)'}}/>{todayKey().slice(5)} 本周<ChevronRight size={14}/></span>
            <button style={{color: 'var(--sb-primary)', fontSize: 11, fontWeight: 600}}>今天</button>
          </div>
          <WeekStrip/>
          <div className="sb-agenda">
            {events.map((e: Any, i: number) => <div key={e.id} className={'ev' + (i === 0 ? ' on' : '')}><time>{clock(e.scheduledAt)}</time><i/><span>{e.name}</span></div>)}
            {!events.length && <p className="sb-empty">今天没有安排。</p>}
          </div>
        </section>
        <section className="sb-sidecard">
          <div className="head">
            <h3>今日日报</h3>
            <button className="more" onClick={() => { ctx.setCrmTab('report'); ctx.setPage('crm'); }}>查看日报 <ChevronRight size={12}/></button>
          </div>
          <div style={{display: 'flex', gap: 8}}>
            {[['客户', 2], ['商机', 1], ['活动', events.length], ['进展', report.data?.entries?.length || 0]].map(([label, v]: Any) =>
              <div key={label} style={{display: 'flex', flexDirection: 'column', gap: 2}}>
                <b style={{fontSize: 20, fontWeight: 700}}>{v}</b><span style={{fontSize: 10.5, color: 'var(--sb-text-2)'}}>{label}</span>
              </div>)}
          </div>
          <p style={{margin: 0, fontSize: 11, color: 'var(--sb-text-2)'}}>
            {report.data?.entries?.length ? `今日完成 ${report.data.entries.length} 项待办，已同步日报。` : '今日暂无完成的待办记录。'}
          </p>
        </section>
      </div>
    </div>
  </>;
}

function WeekStrip() {
  const now = new Date();
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const todayIndex = (now.getDay() + 6) % 7;
  return <div className="sb-week">
    {[0, 1, 2, 3, 4, 5, 6].map(i => {
      const d = new Date(monday.getTime() + i * 86400000);
      return <div key={i} className={'d' + (i === todayIndex ? ' on' : '')}>
        <b>{d.getDate()}</b>
        <span className="dots">{(i === todayIndex || i % 2 === 0) && <><i/><i/></>}</span>
      </div>;
    })}
  </div>;
}
