import React,{useEffect,useMemo,useRef,useState} from 'react';
import {ArrowRight,ArrowUp,Building2,Calendar,CalendarDays,Check,ChevronLeft,ChevronRight,ChevronsLeft,ChevronsRight,Ellipsis,Globe,List,MapPin,Mic,Plus,Search,Sparkles,SquarePen,Users,UsersRound,Zap,MessageSquare} from 'lucide-react';
import type {Any} from './types';
import {avatarColor,dueLabel,initials,relTime,stamp,todayKey,typeLabel,useQuery} from './shared';
import {CueAvatar,CustomerRow,MonthBars,ReportSummary,ReportTable} from './blocks';
import {useCueActions,type Ctx} from './context';
import {MobileHeader} from './chrome';

const TABS = [['report', '日报'], ['customer', '客户'], ['lead', '线索'], ['opportunity', '商机'], ['activity', '活动']];

async function startChat(ctx: Ctx, question: string) {
  const conv = await ctx.api('/conversations', {method: 'POST', body: {kind: 'general'}});
  sessionStorage.setItem('sb-pending-question', question);
  ctx.openChat(conv.id, question.slice(0, 16));
}

function AiCard({title, lines, single, onChat}: {title: string; lines: string[]; single?: boolean; onChat: () => void}) {
  return <section className="sb-ai-card">
    <div className="head">
      <span className="label"><Sparkles size={16}/>{title}</span>
      <button className="more" onClick={onChat}>开始对话 <ChevronRight size={14}/></button>
    </div>
    {single
      ? <p>{lines[0]}</p>
      : <div style={{display: 'flex', flexDirection: 'column', gap: 2}}>
        {lines.map((l, i) => <div key={i} style={{fontSize: 11.5, lineHeight: 1.5}}><b style={{color: 'var(--sb-ai)', fontSize: 11.5}}>· </b>{l}</div>)}
      </div>}
  </section>;
}

function Guess({title, items, onAsk, withIcon}: {title: string; items: string[]; onAsk: (q: string) => void; withIcon?: boolean}) {
  return <section style={{display: 'flex', flexDirection: 'column', gap: 8}}>
    <div className="sb-guess" style={{gap: 0}}>
      <span className="spark" style={{fontSize: title === '猜你想问' ? 15 : 14}}><Sparkles size={16}/>{title}</span>
    </div>
    <div className="sb-guess">
      {items.map(q => <button key={q} onClick={() => onAsk(q)}>{withIcon ? <span style={{display: 'flex', alignItems: 'center', gap: 8}}><MessageSquare size={14} style={{color: 'var(--sb-text-2)'}}/>{q}</span> : q}<ChevronRight size={14} style={{color: 'var(--sb-text-2)'}}/></button>)}
    </div>
  </section>;
}

export function LeadCard({record, customer, onOpen, onChat}: Any) {
  const info = [record.source, customer?.name, record.status === 'converted' ? '已转商机' : record.stage].filter(Boolean).join(' · ');
  return <article className="sb-card-lead">
    <div className="main">
      <div className="col">
        <div className="name-row">
          <b>{record.name}</b>
          <button className="detail" onClick={() => onOpen(record)}>查看详情 <ChevronRight size={10}/></button>
        </div>
        <small>{info || '线索'}</small>
      </div>
    </div>
    <div className="act">
      {(record.capacity || record.budget) && <span className="sb-pill primary"><Zap size={12}/>{record.capacity || record.budget}</span>}
      <div className="btns">
        <button onClick={() => onOpen(record)}>编辑</button>
        <button onClick={() => onChat(record)}>记录进展</button>
      </div>
    </div>
  </article>;
}

export function OppCard({record, customer, onOpen, onChat, onAssess}: Any) {
  const info = [record.stage, record.winRate ? '赢单 ' + record.winRate + '%' : '', record.status].filter(Boolean).join(' · ');
  return <article className="sb-card-lead">
    <div className="main">
      <div className="col">
        <div className="name-row"><b>{record.name}</b><button className="detail" onClick={() => onOpen(record)}>查看详情 <ChevronRight size={10}/></button></div>
        <small>{info || customer?.name || '商机'}</small>
      </div>
    </div>
    <div className="act">
      {(record.capacity || record.amount) && <span className="sb-pill primary"><Zap size={12}/>{record.capacity || record.amount}</span>}
      <div className="btns">
        {record.assess !== 'started' && <button onClick={() => onAssess(record)}>发起协同评估</button>}
        <button onClick={() => onChat(record)}>记录进展</button>
      </div>
    </div>
  </article>;
}

const ACT_LABEL: Record<string, string> = {meeting: '技术交流', visit: '客户拜访', call: '电话沟通', presentation: '发布会', conference: '峰会/论坛', email: '邮件'};

export function ActivityCard({record, customer, onOpen, onChat}: Any) {
  const date = record.scheduledAt ? new Date(record.scheduledAt) : null;
  const days = date ? Math.ceil((date.getTime() - Date.now()) / 86400000) : null;
  const soon = days !== null && days >= 0 && days <= 3;
  return <article className="sb-card-act" onClick={() => onOpen(record)}>
    <div className="tr">
      <span className="sb-pill primary" style={{padding: '4px 8px', fontSize: 10}}>{ACT_LABEL[record.activityType] || record.activityType || '活动'}</span>
      <span className="sb-pill" style={{padding: '4px 8px', background: soon ? '#FFF4E5' : 'var(--sb-bg)', color: soon ? 'var(--sb-warning)' : 'var(--sb-text-2)'}}>
        <Calendar size={12}/>{date ? dueLabel(record.scheduledAt) : '待定'}{soon && days !== null ? ` · 剩 ${days} 天` : ''}
      </span>
    </div>
    <b className="topic">{record.name}</b>
    <div className="meta"><Building2 size={12}/>{customer?.name || record.customerId || '—'}</div>
    <div className="area">
      <span><Users size={12}/>{record.participants?.slice(0, 2).join('、') || '待确认'}</span>
      <span><Globe size={12}/>{record.country || customer?.country || '—'}</span>
      <span><MapPin size={12}/>{record.city || record.region || '—'}</span>
    </div>
  </article>;
}

function useCrm(type: string) {
  return null as Any;
}

export function MobileCrm({ctx}: {ctx: Ctx}) {
  const {api} = ctx;
  const tab = ctx.crmTab;
  const [q, setQ] = useState('');
  const customers = useQuery(() => api('/crm/customer?cursor=0'), [ctx.user.id]);
  const list = useQuery(() => api('/crm/' + tab + '?cursor=0' + (q ? '&q=' + encodeURIComponent(q) : '')), [tab, q]);
  const goals = useQuery(() => api('/my-goals/tasks'), [ctx.user.id]);
  const schedule = useQuery(() => api('/my-schedule?date=' + todayKey()), [ctx.user.id]);
  const report = useQuery(() => api('/my-daily-report'), [ctx.user.id]);
  const customerMap = useMemo(() => {
    const map: Any = {};
    (customers.data?.records || []).forEach((c: Any) => { map[c.id] = c; });
    return map;
  }, [customers.data]);
  const records: Any[] = list.data?.records || [];
  const counts = {
    overdue: goals.data?.counts?.overdue || 0,
    today: goals.data?.counts?.today || 0,
    activities: schedule.data?.records?.length || 0,
    customers: records.filter((r: Any) => tab === 'customer').length || 0,
    opportunities: tab === 'opportunity' ? records.length : 0,
    progress: report.data?.entries?.length || 0,
    tasks: report.data?.entries?.length || 0,
  };
  const onAsk = (text: string) => void startChat(ctx, text);
  return <div className="sb-mcontent flush">
    <MobileHeader ctx={ctx} title="客户经营"/>
    <div className="sb-seg" role="tablist">
      {TABS.map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => ctx.setCrmTab(id)}>{label}</button>)}
    </div>
    {tab === 'report' && <>
      <ReportSummary report={report.data} counts={{...counts, customers: customers.data?.total || 0, opportunities: 0}}/>
      <div className="sb-section-head"><h3 style={{fontSize: 16, fontWeight: 600}}>今日日报</h3></div>
      <ReportTable title="今日汇总" badge={todayKey()} icon={Users} values={[counts.customers, counts.opportunities, counts.activities, counts.progress, counts.tasks]} note="今日新增/当日发生数"/>
      <ReportTable title="本月汇总对比" badge={todayKey().slice(0, 7)} icon={CalendarDays} values={[customers.data?.total || 0, 0, counts.activities, counts.progress, counts.tasks]} note="本月累计值"/>
      <MonthBars rows={[{label: '客户', prev: 0, now: customers.data?.total || 0}, {label: '商机', prev: 0, now: counts.opportunities}, {label: '活动', prev: 0, now: counts.activities}, {label: '进展', prev: 0, now: counts.progress}, {label: '任务', prev: 0, now: counts.tasks}]}/>
    </>}
    {tab === 'customer' && <>
      <section className="sb-ai-card">
        <div className="head">
          <span className="label"><Sparkles size={16}/>AI 综合分析</span>
          <button className="more" onClick={() => onAsk('帮我分析一下本月客户经营情况')}>开始对话 <ChevronRight size={14}/></button>
        </div>
        <p>共 {customers.data?.total || 0} 家客户，覆盖 {new Set((customers.data?.records || []).map((c: Any) => c.country).filter(Boolean)).size} 个国家或地区；最近 7 天有 {records.filter((r: Any) => Date.now() - Date.parse(r.updatedAt || 0) < 7 * 86400000).length} 家客户有更新。</p>
      </section>
      <div className="sb-section-head">
        <h3 style={{fontSize: 15}}>客户清单</h3>
        <div className="sb-section-actions">
          <button className="sb-btn-light" onClick={() => onAsk('查询所有客户的近期进展')}><Search size={14}/>查询所有客户</button>
          <button className="sb-btn-primary" onClick={() => onAsk('帮我新建一个客户')}><Plus size={12}/>新建客户</button>
        </div>
      </div>
      <div className="sb-list">
        {records.map((r: Any) => <CustomerRow key={r.id} record={r} onClick={() => ctx.openRecord(r)}/>)}
        {!records.length && <p className="sb-empty">{list.loading ? '正在读取客户…' : '暂无客户'}</p>}
      </div>
      <Guess title="猜你想问" items={['这个月哪家客户贡献最大？', '帮我分析下华东地区的客户分布', '有哪些客户需要近期拜访？', '新客户跟进情况怎么样？']} onAsk={onAsk}/>
    </>}
    {(tab === 'lead' || tab === 'opportunity') && <>
      <AiCard title="AI 综合分析" onChat={() => onAsk(tab === 'lead' ? '帮我梳理线索跟进重点' : '帮我梳理商机推进重点')} lines={tab === 'lead'
        ? [`共 ${list.data?.total || 0} 条线索，其中 ${records.filter((r: Any) => r.status !== 'converted').length} 条仍在跟进。`, `风险线索：${records.slice(0, 2).map((r: Any) => r.name).join('、') || '暂无'}。`, '推进建议：优先补齐近期无跟进记录的线索，并确认预算来源。']
        : [`共 ${list.data?.total || 0} 个商机，覆盖 ${new Set(records.map((r: Any) => r.stage)).size} 个阶段。`, `推进重点：${records.slice(0, 2).map((r: Any) => r.name).join('、') || '暂无'}。`, '建议本周安排一次报价复核，并确认客户决策链。']}/>
      <div className="sb-section-head">
        <h3 style={{fontSize: 12, fontWeight: 700}}>{tab === 'lead' ? 'TOP5 线索' : 'TOP5 商机'} · {list.data?.total || 0}</h3>
        <div className="sb-section-actions">
          <button className="sb-btn-light" onClick={() => onAsk(tab === 'lead' ? '查询所有线索' : '查询所有商机')}><Search size={14}/>{tab === 'lead' ? '查询所有线索' : '查询所有商机'}</button>
          {tab === 'lead' && <button className="sb-btn-primary" onClick={() => onAsk('把这条线索转成商机')}><Plus size={11}/>创建商机</button>}
        </div>
      </div>
      <div className="sb-list" style={{gap: 10}}>
        {records.slice(0, 5).map((r: Any) => tab === 'lead'
          ? <LeadCard key={r.id} record={r} customer={customerMap[r.customerId]} onOpen={ctx.openRecord} onChat={(x: Any) => onAsk('为「' + x.name + '」记录一条进展')}/>
          : <OppCard key={r.id} record={r} customer={customerMap[r.customerId]} onOpen={ctx.openRecord} onChat={(x: Any) => onAsk('为「' + x.name + '」记录一条进展')} onAssess={(x: Any) => onAsk('为「' + x.name + '」发起协同评估')}/>)}
        {!records.length && <p className="sb-empty">{list.loading ? '正在读取…' : '暂无数据'}</p>}
      </div>
      <Guess title="猜你想问" items={['CATL 储能项目最近有什么进展？', '我有哪些待跟进的线索？', '本周商机金额与赢率变化？']} onAsk={onAsk}/>
    </>}
    {tab === 'activity' && <>
      <AiCard single title="AI 活动洞察" onChat={() => onAsk('帮我看看今天活动的准备情况')} lines={[records[0]
        ? `最近一场是「${records[0].name}」，计划完成 ${dueLabel(records[0].scheduledAt)}。本月共 ${list.data?.total || 0} 场活动，${records.filter((r: Any) => r.status !== 'completed').length} 场待完成。`
        : `本月共 ${list.data?.total || 0} 场活动。`]}/>
      <div className="sb-section-head">
        <h3 style={{fontSize: 15}}>最近的商务活动</h3>
        <div className="sb-section-actions">
          <button className="sb-btn-light" onClick={() => onAsk('查询所有商务活动')}><List size={14}/>全部活动</button>
          <button className="sb-btn-primary" onClick={() => onAsk('帮我新建一个商务活动')}><Plus size={12}/>新建活动</button>
        </div>
      </div>
      <div className="sb-list" style={{gap: 8}}>
        {records.slice(0, 5).map((r: Any) => <ActivityCard key={r.id} record={r} customer={customerMap[r.customerId]} onOpen={ctx.openRecord} onChat={onAsk}/>)}
        {!records.length && <p className="sb-empty">{list.loading ? '正在读取活动…' : '暂无活动'}</p>}
      </div>
      <Guess title="猜你想问" withIcon items={['最近一场活动还差哪些准备？', '本周有哪些活动要提前准备？', '哪些活动还没确认客户关键人？', '本月活动预算还剩多少？']} onAsk={onAsk}/>
    </>}
    <MobileInputBar placeholder="说一句，或问点什么…" onSend={(t) => onAsk(t)}/>
  </div>;
}

export function MobileInputBar({placeholder = '说一句，或问点什么…', onSend, noNav}: {placeholder?: string; onSend: (t: string) => void; noNav?: boolean}) {
  const [text, setText] = useState('');
  return <form className={'sb-minput' + (noNav ? ' no-nav' : '')} onSubmit={e => { e.preventDefault(); if (!text.trim()) return; onSend(text.trim()); setText(''); }}>
    <button type="button" aria-label="更多"><Plus size={18}/></button>
    <input aria-label="输入内容" placeholder={placeholder} value={text} onChange={e => setText(e.target.value)}/>
    {text.trim() ? <button className="send" type="submit" aria-label="发送"><ArrowRight size={16}/></button> : <button type="button" aria-label="语音输入"><MicIcon/></button>}
  </form>;
}

function MicIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#8E8EA0" strokeWidth="2" strokeLinecap="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 19v3"/></svg>;
}

export function PcCrm({ctx, onNewChat}: {ctx: Ctx; onNewChat: () => void}) {
  const {api} = ctx;
  const tab = ctx.crmTab;
  const [assistantOpen, setAssistantOpen] = useState(true);
  const [draft, setDraft] = useState('');
  const [listening, setListening] = useState(false);
  const assistantToggle = useRef<HTMLButtonElement>(null);
  const assistantInput = useRef<HTMLInputElement>(null);
  const pendingFocus = useRef<'toggle' | 'input' | null>(null);
  const recognition = useRef<Any>(null);

  useEffect(() => {
    if (pendingFocus.current === 'toggle') assistantToggle.current?.focus();
    if (pendingFocus.current === 'input') assistantInput.current?.focus();
    pendingFocus.current = null;
  }, [assistantOpen]);

  useEffect(() => () => {
    if (recognition.current) {
      recognition.current.onend = recognition.current.onerror = recognition.current.onresult = null;
      recognition.current.abort();
    }
  }, []);

  function toggleAssistant(open: boolean, focus: 'toggle' | 'input' = 'toggle') {
    pendingFocus.current = focus;
    setAssistantOpen(open);
  }

  function startSpeech() {
    toggleAssistant(true, 'input');
    const Speech = (window as Any).SpeechRecognition || (window as Any).webkitSpeechRecognition;
    if (!Speech) {
      ctx.toast('当前浏览器不支持语音识别，请使用文字输入');
      return;
    }
    const speech = new Speech();
    recognition.current = speech;
    speech.lang = 'zh-CN';
    speech.onresult = (event: Any) => {
      const transcript = event.results[0][0].transcript;
      setDraft(previous => previous ? previous + ' ' + transcript : transcript);
    };
    speech.onerror = () => ctx.toast('语音识别失败，请检查麦克风权限');
    speech.onend = () => { setListening(false); recognition.current = null; };
    try {
      speech.start();
      setListening(true);
    } catch {
      recognition.current = null;
      ctx.toast('无法启动麦克风，请使用文字输入');
    }
  }
  const customers = useQuery(() => api('/crm/customer?cursor=0'), [ctx.user.id]);
  const list = useQuery(() => api('/crm/' + tab + '?cursor=0'), [tab]);
  const records: Any[] = list.data?.records || [];
  const customerMap = useMemo(() => { const map: Any = {}; (customers.data?.records || []).forEach((c: Any) => { map[c.id] = c; }); return map; }, [customers.data]);
  const onAsk = (text: string) => void startChat(ctx, text);
  return <>
    <div className="sb-pcheader sb-pc-crm-header">
      <div className="l">
        <button className="sb-icon-btn" aria-label="返回" onClick={() => ctx.setPage('home')}><ChevronLeft size={18}/></button>
        <h1>客户经营</h1>
        <span className="desc">客户 / 线索 / 商机 / 活动的推进情况</span>
      </div>
      <div className="r">
        <button className="sb-icon-btn" aria-label="更多" onClick={ctx.openMenu}><Ellipsis size={18}/></button>
      </div>
    </div>
    <div className="sb-pc-tabs">
      <div className="sb-seg" role="tablist">
        {TABS.map(([id, label]) => <button key={id} role="tab" aria-selected={tab === id} onClick={() => ctx.setCrmTab(id)}>{label}</button>)}
      </div>
    </div>
    <div className="sb-pc-content sb-pc-crm">
      <div className="col">
        {tab === 'report' ? <>
          <ReportSummary report={null} counts={{overdue: 0, today: 0, activities: 0, customers: customers.data?.total || 0, opportunities: 0, progress: 0, tasks: 0}}/>
          <ReportTable title="今日汇总" badge={todayKey()} values={[0, 0, 0, 0, 0]} note="今日新增/当日发生数"/>
          <ReportTable title="本月汇总对比" badge={todayKey().slice(0, 7)} values={[customers.data?.total || 0, 0, 0, 0, 0]} note="本月累计值"/>
        </> : <>
          <section className="sb-ai-card">
            <div className="head">
              <span className="label"><Sparkles size={16}/>AI 综合分析</span>
              <button className="more" onClick={() => onAsk('帮我分析' + (typeLabel(tab)) + '的推进情况')}>开始对话 <ChevronRight size={14}/></button>
            </div>
            <p>{tab === 'activity'
              ? `本月共 ${list.data?.total || 0} 场活动，${records.filter((r: Any) => r.status !== 'completed').length} 场待完成。`
              : `共 ${list.data?.total || 0} ${typeLabel(tab)}，最近 7 天有 ${records.filter((r: Any) => Date.now() - Date.parse(r.updatedAt || 0) < 7 * 86400000).length} 条有更新。`}</p>
          </section>
          <div className="sb-section-head">
            <h3 style={{fontSize: 15}}>{tab === 'activity' ? '最近的商务活动' : tab === 'customer' ? '客户清单' : 'TOP5 ' + typeLabel(tab)}</h3>
            <div className="sb-section-actions">
              <button className="sb-btn-light" onClick={() => onAsk('查询所有' + typeLabel(tab))}><Search size={14}/>查询所有{typeLabel(tab)}</button>
              {tab !== 'opportunity' && <button className="sb-btn-primary" onClick={() => onAsk('帮我新建一个' + typeLabel(tab))}><Plus size={12}/>新建{typeLabel(tab)}</button>}
            </div>
          </div>
          <div className="sb-list" style={{gap: ['activity', 'customer'].includes(tab) ? 8 : 10}}>
            {tab === 'customer' && records.map((r: Any) => <CustomerRow key={r.id} record={r} onClick={() => ctx.openRecord(r)}/>)}
            {tab === 'lead' && records.map((r: Any) => <LeadCard key={r.id} record={r} customer={customerMap[r.customerId]} onOpen={ctx.openRecord} onChat={(x: Any) => onAsk('为「' + x.name + '」记录一条进展')}/>)}
            {tab === 'opportunity' && records.map((r: Any) => <OppCard key={r.id} record={r} customer={customerMap[r.customerId]} onOpen={ctx.openRecord} onChat={(x: Any) => onAsk('为「' + x.name + '」记录一条进展')} onAssess={(x: Any) => onAsk('为「' + x.name + '」发起协同评估')}/>)}
            {tab === 'activity' && records.map((r: Any) => <ActivityCard key={r.id} record={r} customer={customerMap[r.customerId]} onOpen={ctx.openRecord} onChat={onAsk}/>)}
            {!records.length && <p className="sb-empty">{list.loading ? '正在读取…' : '暂无数据'}</p>}
          </div>
        </>}
      </div>
      {!assistantOpen && <aside className="sb-crm-chat-rail" aria-label="小Cue">
        <button ref={assistantToggle} type="button" aria-label="展开小Cue" aria-expanded={false} title="展开小Cue" onClick={() => toggleAssistant(true)}><ChevronsLeft size={15}/></button>
        <span className="rail-divider" aria-hidden="true"/>
        <CueAvatar size={26}/>
        <button className="rail-current" type="button" aria-label="当前旁聊" title="当前旁聊" onClick={() => toggleAssistant(true)}><MessageSquare size={14}/></button>
        <button type="button" aria-label="新建对话" title="新建对话" onClick={onNewChat}><SquarePen size={14}/></button>
        <button className="rail-voice" type="button" aria-label="语音输入" title="语音输入" onClick={startSpeech}><Mic size={14}/></button>
        <button type="button" aria-label="更多小Cue操作" title="更多" onClick={ctx.openMenu}><Ellipsis size={14}/></button>
      </aside>}
      {assistantOpen && <aside className="sb-aside-chat" aria-label="小Cue">
        <div className="head">
          <span className="l"><CueAvatar size={26}/><span className="t"><b>小Cue</b><small>已接入当前页数据</small></span></span>
          <button ref={assistantToggle} className="sb-icon-btn" aria-label="收起小Cue" aria-expanded={true} onClick={() => toggleAssistant(false)}><ChevronsRight size={13}/></button>
        </div>
        <div className="log">
          <div className="turn">
            <span className="h"><CueAvatar size={16}/>小Cue</span>
            <p>{tab === 'customer' ? `当前共 ${customers.data?.total || 0} 家客户。需要我把最近更新过的客户整理成跟进清单吗？` : `当前${typeLabel(tab)}共 ${list.data?.total || 0} 条。需要我按阶段和风险优先级整理一遍吗？`}</p>
          </div>
        </div>
        <form className="in" onSubmit={e => { e.preventDefault(); if (draft.trim()) { onAsk(draft.trim()); setDraft(''); } }}>
          <input ref={assistantInput} name="q" aria-label="问一句" placeholder="问一句，或让我改…" value={draft} onChange={event => setDraft(event.target.value)}/>
          <div className="row">
            <span className="l"><Plus size={14}/><UsersRound size={14}/>{listening && <button type="button" onClick={() => recognition.current?.stop()}>结束录音</button>}</span>
            <button className="send" type="submit" aria-label="发送"><ArrowUp size={14}/></button>
          </div>
        </form>
      </aside>}
    </div>
  </>;
}
