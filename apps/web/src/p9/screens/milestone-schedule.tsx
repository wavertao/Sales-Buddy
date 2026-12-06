import React, { useState } from 'react';
import { cx } from '../ui';
import { type DeliveryBoard, delivered } from '../../../../../packages/contracts/bid-delivery';
const toDate = (d: string) => new Date(d + 'T00:00:00');
const fmt = (x: Date) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
const addDays = (d: string, n: number) => { const x = toDate(d); x.setDate(x.getDate() + n); return fmt(x); };
const diffDays = (a: string, b: string) => Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86400000);

const mmdd = (d: string) => d.slice(5);
const cn = (d: string) => `${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日`;
/** 所在周的周一（ISO 周从周一开始）。 */
const monday = (d: string) => { const x = toDate(d); return addDays(d, -((x.getDay() + 6) % 7)); };
/** ISO 8601 周数：与当年度日历周一致（WK01 = 含该年第一个周四的那一周）。 */
function isoWeek(d: string) {
  const x = toDate(d); x.setDate(x.getDate() + 3 - ((x.getDay() + 6) % 7));
  const w1 = new Date(x.getFullYear(), 0, 4);
  return 1 + Math.round(((x.getTime() - w1.getTime()) / 86400000 - 3 + ((w1.getDay() + 6) % 7)) / 7);
}

/** 甘特时间轴：从计划最早开始前 pad 周的周一，到最晚截止后 pad 周的周日；dayW 为每天像素宽。 */
interface Timeline { start: string; days: number; dayW: number; today: string }
function makeTimeline(ranges: { start: string; end: string }[], pad: number, dayW: number, today: string): Timeline {
  const starts = ranges.map(r => r.start).sort(), ends = ranges.map(r => r.end).sort();
  const start = addDays(monday(starts[0] || today), -7 * pad);
  const end = addDays(monday(ends[ends.length - 1] || today), 7 * pad + 6);
  return { start, days: diffDays(start, end) + 1, dayW, today };
}

/** 周刻度：WKxx（当年度 ISO 周），悬停显示该周起止日期。 */
function Weeks({ tl }: { tl: Timeline }) {
  const weeks = Array.from({ length: Math.ceil(tl.days / 7) }, (_, i) => addDays(tl.start, i * 7));
  return (
    <div className="p9-weeks is-px" style={{ width: tl.days * tl.dayW }}>
      {weeks.map(w => (
        <span key={w} style={{ width: 7 * tl.dayW }} title={`${w.slice(0, 4)} 年第 ${isoWeek(w)} 周：${cn(w)} – ${cn(addDays(w, 6))}`} className={cx(tl.today >= w && tl.today <= addDays(w, 6) && 'is-now')}>
          WK{String(isoWeek(w)).padStart(2, '0')}{tl.dayW >= 14 && <small>{mmdd(w).replace('-', '/')}</small>}
        </span>
      ))}
    </div>
  );
}
/** 轨道背景：周分隔线 + 今天竖线。 */
function Track({ tl, children, innerRef }: { tl: Timeline; children?: React.ReactNode; innerRef?: React.Ref<HTMLDivElement> }) {
  const t = diffDays(tl.start, tl.today);
  return (
    <div className="p9-gantt-track is-px" ref={innerRef} style={{ width: tl.days * tl.dayW, backgroundSize: `${7 * tl.dayW}px 100%` }}>
      {t >= 0 && t < tl.days && <i className="p9-today" style={{ left: t * tl.dayW + tl.dayW / 2 }} />}
      {children}
    </div>
  );
}

const PADS: [number, string][] = [[2, '前后 2 周'], [4, '前后 4 周'], [8, '前后 8 周']];
/** 甘特工具条：时间范围（计划前后 N 周）+ 缩放（每天宽度）。 */
function GanttTools({ pad, setPad, dayW, setDayW, onToday }: { pad: number; setPad: (n: number) => void; dayW: number; setDayW: (n: number) => void; onToday: () => void }) {
  return (
    <div className="p9-gantt-tools">
      <span className="p9-muted">时间范围</span>
      <span className="p9-seg">{PADS.map(([n, l]) => <button type="button" key={n} className={cx(pad === n && 'is-on')} onClick={() => setPad(n)}>{l}</button>)}</span>
      <span className="p9-muted">缩放</span>
      <span className="p9-seg">
        <button type="button" onClick={() => setDayW(Math.max(8, dayW - 4))} aria-label="缩小" disabled={dayW <= 8}>−</button>
        <button type="button" className="is-on" onClick={() => setDayW(18)} title="恢复默认">{dayW} px/天</button>
        <button type="button" onClick={() => setDayW(Math.min(40, dayW + 4))} aria-label="放大" disabled={dayW >= 40}>+</button>
      </span>
      <button type="button" className="p9-link" onClick={onToday}>定位到今天</button>
      <span className="p9-grow" />
      <span className="p9-muted">左右滑动查看更多周 · 悬停 WK 看起止日期</span>
    </div>
  );
}


export function MilestoneSchedule({board}: {board:DeliveryBoard}) {
  const [open,setOpen]=useState<string|null>(null);
  const [pad,setPad]=useState(2);
  const [dayW,setDayW]=useState(14);
  const scroller=React.useRef<HTMLDivElement>(null);
  const ranges=board.stages.filter(s=>s.start && s.end);
  const dates=[...ranges,...board.stages.flatMap(s=>s.tasks.filter(t=>t.due).map(t=>({start:t.due,end:t.due})))];
  const tl=makeTimeline(dates,pad,dayW,board.today);
  const grid={gridTemplateColumns:'minmax(200px,1fr) 85px 84px 180px '+tl.days*dayW+'px'};
  function bar(start:string,end:string,tone:string) {
    return <Track tl={tl}>{start && end && <div className={'p9-gantt-bar is-stage tone-'+tone} title={start+' 至 '+end}
      style={{left:diffDays(tl.start,start)*dayW+1,width:(diffDays(start,end)+1)*dayW-2,cursor:'default'}}/>}</Track>;
  }
  return <section className="p9-card milestone-schedule"><header className="p9-card-head"><h3>倒排排期</h3><span className="p9-card-hint">里程碑甘特图</span></header>
    <GanttTools pad={pad} setPad={setPad} dayW={dayW} setDayW={setDayW}
      onToday={()=>scroller.current?.scrollTo({left:Math.max(0,diffDays(tl.start,tl.today)*dayW-60),behavior:'smooth'})}/>
    <div className="p9-gantt-scroll" ref={scroller}>
      <div className="p9-gr is-head" style={grid}><div className="p9-gl">{['里程碑 / 交付任务','负责人','进度','计划日期'].map(h=><strong key={h}>{h}</strong>)}</div><Weeks tl={tl}/></div>
      {board.stages.map(s=>{
        const done=s.tasks.filter(delivered).length;
        return <React.Fragment key={s.side+s.key}><div className="p9-gr is-40" style={grid}><div className="p9-gl">
          <button className="schedule-toggle" aria-expanded={open===s.key} onClick={()=>setOpen(open===s.key?null:s.key)}><span aria-hidden="true">{open===s.key?'▾':'▸'}</span>{s.name}</button>
          <span>{[...new Set(s.tasks.map(t=>t.owner))].join('、')}</span><span>{done}/{s.tasks.length} 完成</span>
          <span>{s.start && s.end ? s.start===s.end?s.end:s.start+' 至 '+s.end:'待 RFP 确认'}</span></div>{bar(s.start,s.end,done===s.tasks.length && done>0?'green':'blue')}</div>
          {open===s.key && s.tasks.map(t=><div key={t.id} className="p9-gr is-44 schedule-child" style={grid}><div className="p9-gl">
            <div><strong>{t.title}</strong>{t.output && t.output!==t.title && <small>{t.output}</small>}</div><span>{t.owner}</span><span data-status={t.state}>{t.state}</span><span>{t.due || '待定'}</span></div>
            {bar(t.due,t.due,delivered(t)?'green':'blue')}</div>)}</React.Fragment>;
      })}
    </div>{!board.stages.length && <p className="delivery-empty">暂无节点排期，请在标书拆解中确认本标书标侧。</p>}</section>;
}
