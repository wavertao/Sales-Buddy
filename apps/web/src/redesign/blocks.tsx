import React,{useState} from 'react';
import {
  Activity, AlarmClock, ArrowRight, Bell, Calendar, CalendarDays, Check, CheckCircle2, ChevronDown, ChevronRight,
  Circle, CircleAlert, ClipboardList, FileCheck2, FileText, Lightbulb, ListTodo, MessageCircle, Mic, Sparkles, Target,
  ThumbsDown, ThumbsUp, TrendingUp, Users, Zap,
} from 'lucide-react';
import cueImage from '../../../../designs/assets/xiao-cue/xiao-cue-v1.png';
import type {Any} from './types';
import {cueKind, dueLabel, initials, avatarColor, relTime, stamp, typeLabel} from './shared';

const CUE_ICON: Record<string, Any> = {
  opportunity: TrendingUp,
  lead: Target,
  customer: Users,
  approval: FileCheck2,
  overdue: AlarmClock,
  activity: CalendarDays,
  task: ListTodo,
};

export function CueIcon({cue, size = 16}: {cue: Any; size?: number}) {
  const Icon = CUE_ICON[cueKind(cue)] || ListTodo;
  return <Icon size={size}/>;
}

export function SummaryCard({briefing, count, onChat, pc = false, loading}: Any) {
  const text = briefing?.description || (loading ? '小Cue 正在整理今日重点…' : '今天暂时没有需要特别关注的事项。');
  const meta = briefing?.createdAt ? `小Cue 已读完 ${count ?? 0} 条动态 · ${stamp(briefing.createdAt).slice(-5)} 更新` : `小Cue 已读完 ${count ?? 0} 条动态`;
  return <section className={'sb-summary' + (pc ? ' pc' : '')} aria-label="今日总结" style={pc ? {padding: 14} : undefined}>
    <div className="head">
      <CueAvatar size={pc ? 30 : 32}/>
      <div className="txt">
        <b>今日总结</b>
        <small>{meta}</small>
      </div>
      <button className="link" onClick={onChat}>开始对话 <ChevronRight size={12}/></button>
    </div>
    <p>{text}</p>
    <div className="foot">
      <span className="sb-pill primary">{count ?? 0} 件 · 已按优先级排序</span>
      {pc && <span style={{fontSize: 11.5, color: 'var(--sb-text-2)'}}>全部动态</span>}
    </div>
  </section>;
}

export function CueAvatar({size = 30}: {size?: number}) {
  return <img src={cueImage} alt="小Cue" style={{width: size, height: size, borderRadius: 999, objectFit: 'cover', flex: 'none'}}/>;
}

export function FeedCard({cue, onLike, onDislike, onDiscuss, onComplete, pc = false}: Any) {
  const done = cue.status === 'completed';
  const when = relTime(cue.createdAt);
  return <article className={'sb-feed-card' + (done ? ' is-done' : '')} style={pc ? {padding: 12, gap: 8} : undefined}>
    <button className="row" onClick={() => onDiscuss(cue)} aria-label={'和 小Cue 讨论：' + cue.title} style={{textAlign: 'left'}}>
      <span className="ico"><CueIcon cue={cue}/></span>
      <span className="col">
        <h4>{cue.title}</h4>
        <p>{cue.description}</p>
      </span>
    </button>
    <div className="act" style={pc ? {paddingLeft: 40} : undefined}>
      <div className="left">
        <button className={'hit' + (cue.feedback === 'like' ? ' on-like' : '')} title="点赞" aria-label={'点赞：' + cue.title} onClick={() => onLike(cue)}>
          <ThumbsUp size={16} fill={cue.feedback === 'like' ? 'currentColor' : 'none'}/>
        </button>
        <button className={'hit' + (cue.feedback === 'dislike' ? ' on-dislike' : '')} title="点踩" aria-label={'点踩：' + cue.title} onClick={() => onDislike(cue)}>
          <ThumbsDown size={16} fill={cue.feedback === 'dislike' ? 'currentColor' : 'none'}/>
        </button>
        <button className="hit" title="讨论" aria-label={'发起会话：' + cue.title} onClick={() => onDiscuss(cue)}><MessageCircle size={16}/></button>
      </div>
      <div className="right">
        <button className={'done' + (done ? ' on' : '')} onClick={() => onComplete(cue)} aria-pressed={done}>
          {done ? <Check size={11}/> : <Circle size={11}/>}
          {done ? '已完成' : '完成'}
        </button>
        <span className="time">{when}</span>
      </div>
    </div>
  </article>;
}

export function CustomerRow({record, onClick}: Any) {
  return <button className="sb-customer" onClick={() => onClick(record)}>
    <span className="sb-avatar" style={{background: avatarColor(record.id || record.name)}}>{initials(record.name)}</span>
    <span className="t">
      <b>{record.name}</b>
      <small>{[record.id, record.country || record.region, (record.roles || [])[0] || record.businessMode || record.stage].filter(Boolean).join(' · ')}</small>
    </span>
    <span className="chev">›</span>
  </button>;
}

export function TodoRow({task, onToggle, pc = false, compact = false}: Any) {
  const done = task.status === 'completed';
  const prio = task.priority || 'P3';
  return <button className={'sb-taskrow' + (done ? ' done' : '')} onClick={() => onToggle(task)} aria-pressed={done} style={pc ? undefined : {padding: 12, borderRadius: 12, background: 'var(--sb-card)', alignItems: 'flex-start'}}>
    <span className="box" style={pc ? undefined : {width: 18, height: 18, borderRadius: 5, marginTop: 1}}>{done && <Check size={12}/>}</span>
    <span className="t" style={pc ? undefined : {gap: 6}}>
      <span style={{display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap'}}>
        <b>{task.name || task.title}</b>
        <span className={'sb-pill ' + (prio === 'P0' ? 'danger' : prio === 'P1' ? 'primary' : '')} style={{padding: '2px 7px', fontSize: 9}}>{prio}</span>
      </span>
      {!compact && <p style={{margin: 0, fontSize: pc ? undefined : 11, color: 'var(--sb-text-2)', lineHeight: 1.4}}>{task.description || task.content || '暂无描述'}</p>}
      <small className={prio === 'P0' && pc ? 'p0' : ''} style={{fontSize: pc ? undefined : 10}}>{compact ? '截止 ' : '预计完成日期：'}{dueLabel(task.dueAt)}{!compact && `，发起人：${task.creatorName || '我'}`}</small>
    </span>
  </button>;
}

export function ToolCard({tool, onClick}: Any) {
  return <button className="sb-tool" onClick={onClick}>
    <span className="top">
      <span className="ico"><tool.icon size={16}/></span>
      <span className="t"><b>{tool.name}</b><small>{tool.desc}</small></span>
      <span className="chev"><ChevronRight size={14}/></span>
    </span>
    {tool.meta && <>
      <span className="sep"/>
      <span className="foot"><Activity size={12}/>{tool.meta}</span>
    </>}
  </button>;
}

export function PcToolCard({tool, onClick}: Any) {
  return <button className="sb-pctool" onClick={onClick}>
    <span className="top">
      <span className="ico"><tool.icon size={18}/></span>
      <span className="t"><b>{tool.name}</b><small>{tool.desc}</small></span>
      <ChevronRight size={16} style={{color: 'var(--sb-text-2)'}}/>
    </span>
    {tool.meta && <span className="foot">{tool.meta}</span>}
  </button>;
}

export function ReportSummary({report, counts, onExpand}: Any) {
  const [open, setOpen] = useState(false);
  return <section className="sb-report-card">
    <div className="head">
      <span className="l"><Sparkles size={14} color="var(--sb-ai)"/>日报摘要（AI生成）</span>
      <span style={{fontSize: 10, fontWeight: 600, color: 'var(--sb-text-2)'}}>数据截止 {stamp(new Date().toISOString()).slice(-5)}</span>
    </div>
    <div className="body">
      {report?.entries?.length
        ? `· 今日完成待办 ${report.entries.length} 项${report.pending ? `，${report.pending} 项日报同步待重试` : ''}\n· ${report.insights?.length || 0} 条关联洞察${report.corrections?.length ? `，${report.corrections.length} 条更正已记录` : ''}\n· 逾期待办 ${counts.overdue} 项，今日日程 ${counts.activities} 场`
        : `· 今日暂无完成的待办记录\n· 逾期待办 ${counts.overdue} 项，今天到期 ${counts.today} 项\n· 今日日程 ${counts.activities} 场，${counts.customers} 位客户最近有更新`}
      {open && report?.entries?.map((e: Any) => <div key={e.id} style={{marginTop: 6}}>· {e.title} · {stamp(e.completedAt)}</div>)}
    </div>
    <div className="sb-metrics">
      {[['客户', counts.customers], ['商机', counts.opportunities], ['活动', counts.activities], ['进展', counts.progress], ['任务', counts.tasks]].map(([label, value]: Any) =>
        <div key={label}><b>{value ?? 0}</b><span>{label}</span></div>)}
    </div>
    <button className="sb-expand" onClick={() => { setOpen(!open); onExpand?.(); }}>
      {open ? '收起完整总结' : '展开完整总结'}<ChevronDown size={12}/>
    </button>
  </section>;
}

export function ReportTable({title, badge, icon, values, note}: Any) {
  const Icon = icon || Users;
  return <section className="sb-tablecard">
    <div className="head">
      <span className="l"><Icon size={14}/>{title}</span>
      <span className="sb-pill primary">{badge}</span>
    </div>
    <div className="sb-table">
      <div className="tr th">{['客户', '商机', '活动', '进展', '任务'].map(h => <span key={h}>{h}</span>)}</div>
      <div className="sep"/>
      <div className="tr td">{values.map((v: number, i: number) => <span key={i}>{v}</span>)}</div>
    </div>
    <span className="note"><CircleAlert size={11}/>{note}</span>
  </section>;
}

export function MonthBars({rows}: {rows: {label: string; prev: number; now: number}[]}) {
  const max = Math.max(1, ...rows.flatMap(r => [r.prev, r.now]));
  return <section className="sb-tablecard">
    <div className="head">
      <span className="l"><TrendingUp size={14}/>月度汇总对比（按模块）</span>
      <span className="sb-pill primary">本月 vs 上月</span>
    </div>
    <div className="sb-bar">
      <div className="legend">
        <span><i style={{background: '#4F6CF766'}}/>上月</span>
        <span><i style={{background: 'var(--sb-primary)'}}/>本月</span>
      </div>
      <div className="chart">
        {rows.map(r => <div className="grp" key={r.label}>
          <div className="pair">
            <i style={{height: Math.max(4, Math.round(r.prev / max * 100))}}/>
            <i className="now" style={{height: Math.max(4, Math.round(r.now / max * 100))}}/>
          </div>
        </div>)}
      </div>
      <div className="names">{rows.map(r => <span key={r.label}>{r.label}</span>)}</div>
    </div>
  </section>;
}

export function ChatBubble({message, streaming}: Any) {
  const me = message.role === 'user';
  return <div className={'sb-brow' + (me ? ' me' : '')}>
    <div className={'sb-bubble ' + (me ? 'me' : 'ai')}>
      {typeof message.content === 'string'
        ? <p>{message.content}</p>
        : <div className="md">{message.content}</div>}
      {streaming && <span className="sb-spin" style={{display: 'inline-block', width: 10, height: 10, borderRadius: 5, background: 'var(--sb-primary)', marginLeft: 4}}/>}
    </div>
  </div>;
}

export function SettingRow({label, value, hint, onClick}: Any) {
  return <button className="sb-row" onClick={onClick}>
    <span className="l">{label}</span>
    <span className="r">{hint && <span className="sub">{hint}</span>}{value}<ChevronRight size={14}/></span>
  </button>;
}

export const typeIcon: Record<string, Any> = {
  customer: Users, lead: Target, opportunity: TrendingUp, activity: CalendarDays, task: ClipboardList, contact: Users,
};
