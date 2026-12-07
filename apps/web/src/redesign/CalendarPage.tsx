import React, {useEffect, useRef, useState} from 'react';
import {ChevronLeft, ChevronRight, Plus, Search, X} from 'lucide-react';
import {businessDay} from '../../../../packages/workbench';
import {PcPageHeader} from './chrome';
import type {Ctx} from './context';
import {clock, todayKey, useNow, useQuery} from './shared';
import './calendar.css';

type View = 'day' | 'week' | 'month';
type CalendarEvent = {
  id: string;
  name: string;
  scheduledAt: string;
  endsAt?: string;
  endAt?: string;
  description?: string;
  content?: string;
  location?: string;
  participants?: string[];
  status: string;
  activityType?: string;
  entityType?: string;
  customerName?: string;
};

const weekdays = ['一', '二', '三', '四', '五', '六', '日'];
const views: {id: View; label: string; description: string}[] = [
  {id: 'day', label: '日', description: '本周的会议与安排'},
  {id: 'week', label: '周', description: '一周的安排'},
  {id: 'month', label: '月', description: '整月的安排'},
];
const statuses: Record<string, string> = {completed: '已结束', in_progress: '进行中'};
const eventEnd = (event: CalendarEvent) => event.endAt || event.endsAt;
const endClock = (event: CalendarEvent) => clock(eventEnd(event));

const dateAt = (day: string) => new Date(day + 'T12:00:00Z');
const dateKey = (date: Date) => date.toISOString().slice(0, 10);
const shortDate = (day: string) => day.slice(5);
const shortRange = (days: string[]) => `${shortDate(days[0])} ~ ${shortDate(days.at(-1)!)}`;
const dayNumber = (day: string) => dateAt(day).getUTCDate();

function shiftDay(day: string, amount: number) {
  const d = dateAt(day);
  d.setUTCDate(d.getUTCDate() + amount);
  return dateKey(d);
}

function shiftMonth(day: string, amount: number) {
  const date = dateAt(day);
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + amount);
  return dateKey(date);
}

function weekOf(day: string) {
  const start = shiftDay(day, -((dateAt(day).getUTCDay() + 6) % 7));
  return weekdays.map((_, index) => shiftDay(start, index));
}

function monthOf(day: string) {
  const start = weekOf(shiftMonth(day, 0))[0];
  const end = weekOf(shiftDay(shiftMonth(day, 1), -1)).at(-1)!;
  const days = [];
  for (let date = start; date <= end; date = shiftDay(date, 1)) days.push(date);
  return days;
}

function useSchedule(ctx: Ctx, days: string[]) {
  const start = days[0];
  const end = days.at(-1)!;
  const query = useQuery(async () => ({
    start, end, records: (await ctx.api(`/my-schedule?date=${start}&end=${end}`)).records,
  }), [ctx.user.id, start, end]);
  const matches = query.data?.start === start && query.data?.end === end;
  const events: CalendarEvent[] = matches ? query.data.records : [];
  const byDay = new Map<string, CalendarEvent[]>();
  events.forEach(event => {
    const date = businessDay(event.scheduledAt);
    const entries = byDay.get(date) || [];
    entries.push(event);
    byDay.set(date, entries);
  });
  return {events, byDay, error: query.error, loading: !query.error && (query.loading || !matches), reload: query.reload};
}

function DateNav({label, period, onShift, onToday, todayLabel = '今天'}: {
  label: string; period: string; onShift: (offset: number) => void; onToday: () => void; todayLabel?: string;
}) {
  return <div className="sb-calendar-date-nav">
    <div>
      <button type="button" aria-label={`上一${period}`} onClick={() => onShift(-1)}><ChevronLeft size={14}/></button>
      <strong>{label}</strong>
      <button type="button" aria-label={`下一${period}`} onClick={() => onShift(1)}><ChevronRight size={14}/></button>
    </div>
    <button className="sb-calendar-today" type="button" onClick={onToday}>{todayLabel}</button>
  </div>;
}

function ScheduleMessage({error, loading, empty}: {error: string; loading: boolean; empty?: string}) {
  const message = error || (loading ? '正在读取日程…' : empty);
  return message ? <p className="sb-empty" role="status">{message}</p> : null;
}

function EventDialog({event, onClose}: {event: CalendarEvent; onClose: () => void}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className="sb-calendar-dialog" onClose={onClose} aria-label="日程详情">
    <div className="sb-calendar-dialog-head">
      <h2>{event.name}</h2>
      <button className="sb-icon-btn" type="button" aria-label="关闭日程详情" onClick={onClose}><X size={18}/></button>
    </div>
    <p>{businessDay(event.scheduledAt)} · {clock(event.scheduledAt)}{endClock(event) && `–${endClock(event)}`}</p>
    <p>{statuses[event.status] || '待开始'}</p>
    {event.location && <p>{event.location}</p>}
    {!!event.participants?.length && <p>{event.participants.join(" / ")}</p>}
    {event.description || event.content ? <p>{event.description || event.content}</p> : null}
  </dialog>;
}

function CreateEventDialog({ctx, day, onClose, onCreated}: {
  ctx: Ctx; day: string; onClose: () => void; onCreated: (record: CalendarEvent) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const request = useRef({key: '', id: ''});
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const customers = useQuery(() => ctx.api('/crm/customer?q=' + encodeURIComponent(search.trim())), [ctx.user.id, search]);
  const options: {id: string; name: string}[] = customers.data?.records || [];
  useEffect(() => { ref.current?.showModal(); }, []);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current) return;
    const data = new FormData(event.currentTarget);
    const fields = {
      name: String(data.get('name') || '').trim(),
      customerId: String(data.get('customerId') || ''),
      scheduledAt: String(data.get('start')) + ':00+08:00',
      description: String(data.get('description') || '').trim(),
    };
    if (!fields.name) { setError('请填写日程标题。'); return; }
    const key = JSON.stringify(fields);
    if (request.current.key !== key) {
      const entropy = crypto.getRandomValues(new Uint32Array(4));
      request.current = {key, id: Array.from(entropy, number => number.toString(16).padStart(8, '0')).join('')};
    }
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await ctx.api('/my-schedule', {method: 'POST', body: {fields, requestId: request.current.id}});
      onCreated(result.record);
    } catch (error) {
      setError(error instanceof Error ? error.message : '日程创建失败，请重试。');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  return <dialog ref={ref} className="sb-calendar-dialog" onClose={onClose} onCancel={event => {
    if (saving.current) event.preventDefault();
  }} aria-label="新建日程">
    <div className="sb-calendar-dialog-head">
      <h2>新建日程</h2>
      <button className="sb-icon-btn" type="button" aria-label="关闭新建日程" onClick={onClose} disabled={busy}><X size={18}/></button>
    </div>
    <form className="sb-calendar-form" onSubmit={submit}>
      <label>日程标题<input name="name" required maxLength={200} disabled={busy}/></label>
      <label>搜索客户<input value={search} onChange={event => setSearch(event.target.value)} disabled={busy}/></label>
      <label>关联客户<select name="customerId" required defaultValue="" disabled={busy || customers.loading}>
        <option value="">{customers.loading ? '正在读取客户…' : '选择客户'}</option>
        {options.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
      </select></label>
      {customers.error && <p role="status">{customers.error}</p>}
      <label>开始时间<input name="start" type="datetime-local" defaultValue={day + 'T09:00'} required disabled={busy}/></label>
      <label>说明<textarea name="description" rows={3} maxLength={10000} disabled={busy}/></label>
      {error && <p role="alert">{error}</p>}
      <button className="sb-calendar-create" type="submit" disabled={busy || customers.loading || !options.length}>{busy ? '正在保存…' : '保存日程'}</button>
    </form>
  </dialog>;
}

export function HomeSchedule({ctx, today, selected, onSelect, onOpen}: {
  ctx: Ctx; today: string; selected: string; onSelect: (date: string) => void; onOpen: () => void;
}) {
  const days = weekOf(selected);
  const schedule = useSchedule(ctx, days);
  const events = schedule.byDay.get(selected) || [];
  const [active, setActive] = useState<CalendarEvent | null>(null);
  return <section className="sb-sidecard sb-home-schedule" aria-label="日程">
    <div className="head"><h3>日程</h3>
      <button className="more" type="button" onClick={onOpen}>查看更多 <ChevronRight size={12}/></button>
    </div>
    <DateNav label={shortRange(days)} period="周" onShift={offset => onSelect(shiftDay(selected, offset * 7))} onToday={() => onSelect(today)}/>
    <div className="sb-home-weekdays" aria-hidden="true">{weekdays.map(day => <span key={day}>{day}</span>)}</div>
    <div className="sb-week">
      {days.map(date => {
        const count = schedule.byDay.get(date)?.length || 0;
        return <button key={date} type="button" className={'d' + (date === selected ? ' on' : '')}
          aria-label={`查看 ${date} 日程`} aria-pressed={date === selected} aria-current={date === today ? 'date' : undefined}
          onClick={() => onSelect(date)}>
          <b>{dayNumber(date)}</b>
          <span className="dots" aria-hidden="true">{Array.from({length: Math.min(count, 3)}, (_, index) => <i key={index}/>)}</span>
        </button>;
      })}
    </div>
    <div className="sb-agenda">
      {events.slice(0, 4).map(event => <button key={event.id} type="button" className={'ev' + (event.status === 'in_progress' ? ' on' : '')}
        onClick={() => setActive(event)}><time>{clock(event.scheduledAt)}</time><i/><span>{event.name}</span></button>)}
      <ScheduleMessage error={schedule.error} loading={schedule.loading} empty={events.length ? '' : selected === today ? '今天没有安排。' : '这一天没有安排。'}/>
    </div>
    {active && <EventDialog event={active} onClose={() => setActive(null)}/>}
  </section>;
}

function minutes(time: string) {
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

function timeLabel(value: number) {
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:00`;
}

function eventTone(event: CalendarEvent) {
  return event.entityType === 'lead' || event.entityType === 'opportunity' ||
    ['call', 'visit'].includes(event.activityType || '') ? 'customer' : 'standard';
}

function placeEvents(events: CalendarEvent[]) {
  const placements = events.map(event => {
    const start = minutes(clock(event.scheduledAt));
    const duration = (Date.parse(eventEnd(event) || '') - Date.parse(event.scheduledAt)) / 60000;
    return {event, start, end: Math.min(1440, start + (duration > 0 ? duration : 30)), lane: 0, lanes: 1};
  }).sort((a, b) => a.start - b.start || b.end - a.end);
  let group: typeof placements = [];
  let laneEnds: number[] = [];
  function finishGroup() {
    group.forEach(item => { item.lanes = laneEnds.length; });
    group = [];
    laneEnds = [];
  }
  for (const item of placements) {
    if (laneEnds.every(end => end <= item.start)) finishGroup();
    const free = laneEnds.findIndex(end => end <= item.start);
    item.lane = free === -1 ? laneEnds.length : free;
    laneEnds[item.lane] = item.end;
    group.push(item);
  }
  finishGroup();
  return placements;
}

function TimeGrid({days, today, byDay, onDay, onEvent}: {
  days: string[]; today: string; byDay: Map<string, CalendarEvent[]>;
  onDay: (date: string) => void; onEvent: (event: CalendarEvent) => void;
}) {
  const weekly = days.length > 1;
  const now = useNow();
  const columns = days.map(day => placeEvents(byDay.get(day) || []));
  const appointments = columns.flat();
  const start = Math.floor(Math.min(540, ...appointments.map(item => item.start)) / 60) * 60;
  const end = Math.min(1440, Math.ceil(Math.max(1140, ...appointments.map(item => item.end)) / 60) * 60);
  const intervals = Array.from({length: Math.ceil((end - start) / 120)}, (_, i) => start + i * 120);
  const percentAt = (minute: number) => 100 * (minute - start) / (end - start);
  const nowIso = new Date(now).toISOString();
  const nowMinute = minutes(clock(nowIso));
  const showNow = businessDay(nowIso) === today && nowMinute >= start && nowMinute < end;
  return <div className={`sb-calendar-time-shell ${weekly ? 'is-week' : 'is-day'}`}>
    {weekly && <div className="sb-calendar-week-head"><span/>{days.map((date, i) =>
      <button type="button" key={date} aria-label={`查看 ${date} 日程`} aria-current={date === today ? 'date' : undefined}
        onClick={() => onDay(date)}><span>周{weekdays[i]}</span><b>{shortDate(date).slice(3)}</b></button>)}</div>}
    <div className="sb-calendar-time-grid" style={{minHeight: Math.max(360, (end - start) * .62)}}>
      {intervals.map(time => <div key={time} className="sb-calendar-hour" style={{top: `${percentAt(time)}%`}}><time>{timeLabel(time)}</time></div>)}
      <div className="sb-calendar-time-columns">
        {days.map((date, i) => <div className="sb-calendar-time-column" key={date}>
          {columns[i].map(({event, start: begins, end: finishes, lane, lanes}) => <button
            type="button" key={event.id} className="sb-calendar-event-block"
            data-tone={eventTone(event)} data-compact={finishes - begins <= 35}
            style={{top: `${percentAt(begins)}%`, height: `max(11px, calc(${percentAt(finishes) - percentAt(begins)}% - 3px))`,
              left: `calc(${100 * lane / lanes}% + var(--calendar-event-gutter))`,
              width: `calc(${100 / lanes}% - var(--calendar-event-gutter) - var(--calendar-event-end-gutter))`}}
            onClick={() => onEvent(event)} title={`${clock(event.scheduledAt)} ${event.name}`}>
            <b>{event.name}</b>
            {!weekly && <small>{[event.participants?.join(' / '), event.location].filter(Boolean).join(' · ') || event.customerName || event.description || event.content}</small>}
          </button>)}
          {!weekly && date === today && showNow && <div className="sb-calendar-now" aria-hidden="true" style={{top: `${percentAt(nowMinute)}%`}}/>}
        </div>)}
      </div>
    </div>
  </div>;
}

function MonthGrid({days, selected, today, byDay, onDay, onEvent}: {
  days: string[]; selected: string; today: string; byDay: Map<string, CalendarEvent[]>; onDay: (date: string) => void; onEvent: (event: CalendarEvent) => void;
}) {
  return <>
    <div className="sb-calendar-month-weekdays">{weekdays.map(day => <span key={day}>{day}</span>)}</div>
    <div className="sb-calendar-month-grid">
      {days.map(date => {
        const events = byDay.get(date) || [];
        return <div key={date} className="sb-calendar-month-cell" data-today={date === today} data-outside={date.slice(0, 7) !== selected.slice(0, 7)}>
          <button type="button" className="date" onClick={() => onDay(date)} aria-label={`查看 ${date} 日程`} aria-current={date === today ? 'date' : undefined}>{shortDate(date).slice(3)}</button>
          {events.slice(0, 2).map(event => <button type="button" className="event" data-tone={eventTone(event)} key={event.id} onClick={() => onEvent(event)} title={event.name}>
            <i/><span>{clock(event.scheduledAt)} {event.name}</span>
          </button>)}
          {events.length > 2 && <button type="button" className="extra" onClick={() => onDay(date)}>+{events.length - 2} 更多</button>}
        </div>;
      })}
    </div>
  </>;
}

export function CalendarPage({ctx, today: workbenchDay, initialDay}: {ctx: Ctx; today: string; initialDay: string}) {
  const today = workbenchDay || todayKey();
  const [selected, setSelected] = useState(initialDay || today);
  const [view, setView] = useState<View>('day');
  const [creating, setCreating] = useState(false);
  const [active, setActive] = useState<CalendarEvent | null>(null);
  const [search, setSearch] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const days = view === 'month' ? monthOf(selected) : view === 'week' ? weekOf(selected) : [selected];
  const schedule = useSchedule(ctx, days);
  const term = search.trim().toLocaleLowerCase('zh-CN');
  const filtered = new Map<string, CalendarEvent[]>();
  for (const [day, records] of schedule.byDay) {
    filtered.set(day, records.filter(event => !term || [
      event.name, event.description, event.content, event.location, event.customerName, ...(event.participants || []),
    ].some(field => field?.toLocaleLowerCase('zh-CN').includes(term))));
  }
  const date = dateAt(selected);
  const monthLabel = `${date.getUTCFullYear()}年${date.getUTCMonth() + 1}月`;
  const label = view === 'day' ? `${monthLabel}${date.getUTCDate()}日${selected === today ? ' 今天' : ''}` : monthLabel;
  const period = view === 'day' ? '天' : view === 'week' ? '周' : '月';
  const shortcut = /Mac|iPhone|iPad/i.test(navigator.platform) ? '⌘ K' : 'Ctrl K';

  useEffect(() => {
    if (creating || active) return;
    function handleShortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      searchInput.current?.focus();
      searchInput.current?.select();
    }
    window.addEventListener('keydown', handleShortcut);
    return () => window.removeEventListener('keydown', handleShortcut);
  }, [active, creating]);

  function shift(offset: number) {
    setSelected(date => view === 'month' ? shiftMonth(date, offset) : shiftDay(date, offset * (view === 'week' ? 7 : 1)));
  }
  function showDay(date: string) { setSelected(date); setView('day'); }
  function showCreated(record: CalendarEvent) {
    setSearch('');
    showDay(businessDay(record.scheduledAt));
    setCreating(false);
    schedule.reload();
    ctx.toast('日程已创建');
  }
  return <>
    <PcPageHeader ctx={ctx} title="日程" className="sb-calendar-title" description={`小Cue · ${views.find(item => item.id === view)?.description}`}
      actions={<button type="button" className="sb-icon-btn" aria-label="新建日程" title="新建日程" onClick={() => setCreating(true)}><Plus size={18}/></button>}/>
    <div className="sb-calendar">
      <div className="sb-calendar-toolbar">
        <div className="sb-calendar-tools">
          <button className="sb-calendar-toolbar-today" type="button" onClick={() => setSelected(today)}>今天</button>
          <button type="button" className="sb-calendar-step" aria-label={`上一${period}`} onClick={() => shift(-1)}><ChevronLeft size={16}/></button>
          <button type="button" className="sb-calendar-step" aria-label={`下一${period}`} onClick={() => shift(1)}><ChevronRight size={16}/></button>
          <h2 aria-live="polite">{label}</h2>
        </div>
        <div className="sb-calendar-tools">
          <label className="sb-calendar-search">
            <Search size={15} aria-hidden="true"/>
            <input type="search" ref={searchInput} aria-label="搜索日程" aria-keyshortcuts="Meta+K Control+K"
              placeholder="搜索日程" value={search} onChange={event => setSearch(event.target.value)}/>
            <kbd aria-hidden="true">{shortcut}</kbd>
          </label>
          <div className="sb-calendar-view-segment" aria-label="日程视图" role="group">
            {views.map(item => <button key={item.id} type="button" aria-pressed={view === item.id} onClick={() => setView(item.id)}>{item.label}</button>)}
          </div>
        </div>
      </div>
      <section className="sb-calendar-card" aria-label={`${views.find(item => item.id === view)?.label}视图`}>
        <ScheduleMessage error={schedule.error} loading={schedule.loading}
          empty={[...filtered.values()].some(records => records.length) ? '' : term ? '未找到匹配的日程。' : '这段时间没有安排。'}/>
        {view === 'month'
          ? <MonthGrid days={days} selected={selected} today={today} byDay={filtered} onDay={showDay} onEvent={setActive}/>
          : <TimeGrid days={days} today={today} byDay={filtered} onDay={showDay} onEvent={setActive}/>}
      </section>
    </div>
    {active && <EventDialog event={active} onClose={() => setActive(null)}/>}
    {creating && <CreateEventDialog ctx={ctx} day={selected} onClose={() => setCreating(false)} onCreated={showCreated}/>}
  </>;
}
