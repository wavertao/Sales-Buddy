import React,{useRef,useState} from 'react';
import {ArrowUp,Check,ChevronRight,ListTodo,Mic,Paperclip,Plus,Search} from 'lucide-react';
import type {Any} from './types';
import {clock,todayKey,typeLabel,useQuery} from './shared';
import {type Ctx} from './context';
import {MobileHeader} from './chrome';

/* 移动端待办列表 / 待办详情（设计来源：pen C17.1a `PUeqA` 与 C17.1a.1 `QTgUx`）
 * 结构照桌面版，宽度按移动端 390 / Content padding [12,12,110,12] / gap 12 / 卡片 r16 简化：
 * 桌面表格里的「负责人」列在 390 宽下放不下（本人待办恒为本人），下沉到标题下的信息行与详情页字段。 */

const PRIORITY_TONES: Record<string, string> = {P0: 'P0', P1: 'P1', P2: 'P2'};
const AVATAR_COLORS = ['var(--sb-ai)', 'var(--sb-primary)', 'var(--sb-text-2)'];

export function taskTitle(task: Any): string { return task?.name || task?.title || '未命名待办'; }
export function taskSource(task: Any): string { return task?.source || '我的日报'; }
export function taskOwner(task: Any): string { return task?.ownerName || '我'; }
export function taskPriority(task: Any): string {
  const value = task?.priority;
  return typeof value === 'string' && PRIORITY_TONES[value] ? value : 'P2';
}
/** 关联对象：客户 / 线索 / 商机 的名称，缺失时退回 id */
export function taskRelated(task: Any): string {
  return [
    task?.customerName || task?.customerId,
    task?.entityName || task?.opportunityName || task?.leadName || task?.entityId,
  ].filter(Boolean).join(' · ');
}
function relatedTag(task: Any): string {
  const id = task?.entityId || task?.customerId;
  if (!id) return '';
  const kind = task?.entityType ? typeLabel(task.entityType) : '客户';
  return '关联' + kind + ' ' + id;
}

export function dayOf(value?: string | null) {
  const time = Date.parse(value || '');
  if (!Number.isNaN(time)) return new Date(time + 8 * 3600e3).toISOString().slice(0, 10);
  return '';
}

/** 截止信息：逾期 N 天 / 今天 HH:mm / MM-DD / 已完成 / 未排期 */
export function dueInfo(task: Any): {text: string; tone: 'overdue' | 'today' | 'done' | 'later'; days: number} {
  if (task?.status === 'completed') return {text: '已完成', tone: 'done', days: 0};
  const dueDay = dayOf(task?.dueAt);
  if (!dueDay) return {text: '未排期', tone: 'later', days: 0};
  const today = todayKey();
  if (dueDay < today) {
    const days = Math.max(1, Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(dueDay + 'T00:00:00Z')) / 86400000));
    return {text: '逾期 ' + days + ' 天', tone: 'overdue', days};
  }
  if (dueDay === today) return {text: '今天 ' + clock(task.dueAt), tone: 'today', days: 0};
  return {text: dueDay.slice(5), tone: 'later', days: 0};
}

/** 读全量待办：/my-goals/tasks 默认每组 20 条，按 total 把剩余分页补齐 */
async function loadTasks(api: Any) {
  const first = await api('/my-goals/tasks');
  const groups: Any[] = first?.groups || [];
  const paged = groups.filter((group: Any) => group.total > group.records.length);
  const extra = await Promise.all(paged.flatMap((group: Any) => {
    const size = Math.max(1, group.records.length);
    return Array.from({length: Math.max(0, Math.ceil(group.total / size) - 1)}, (_, index) =>
      api('/my-goals/tasks?group=' + encodeURIComponent(group.key) + '&page=' + (index + 1)));
  }));
  const all = [...groups, ...extra.map((page: Any) => page?.groups?.[0]).filter(Boolean)];
  const tasks = [...new Map(all.flatMap((group: Any) => group.records as Any[]).map((task: Any) => [task.id, task])).values()];
  return {...first, tasks};
}

function useTodoTasks(ctx: Ctx) {
  return useQuery(() => loadTasks(ctx.api), [ctx.user.id]);
}

function useTaskStatus(ctx: Ctx, reload: () => void) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function setStatus(task: Any, status: 'pending' | 'completed') {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    try {
      const result = await ctx.api('/my-tasks/' + encodeURIComponent(task.id) + '/status', {method: 'PATCH', body: {status}});
      reload();
      ctx.toast(status === 'pending'
        ? '待办已恢复'
        : result?.reportSync === 'pending' ? '待办已完成，日报同步待重试' : '待办已完成，已同步今日日报');
      return true;
    } catch (error: Any) {
      ctx.toast(error?.message || '操作失败，请重试');
      return false;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return {busy, setStatus};
}

/* ===== C17.1a 小Cue · 待办（移动端列表） ===== */

/** 日程视图（pen C13.21）：按今天起 7 天分组列出商务活动，空日程给提示 */
function MobileTodoSchedule({ctx}: {ctx: Ctx}) {
  const schedule = useQuery(() => ctx.api('/home-workbench'), [ctx.user.id]);
  const events: Any[] = schedule.data?.schedule || [];
  const days = Array.from({length: 7}, (_, i) => {
    const d = new Date(Date.now() + i * 86400000);
    return d.toISOString().slice(0, 10);
  });
  const byDay = new Map<string, Any[]>();
  for (const e of events) {
    const key = String(e.scheduledAt || '').slice(0, 10);
    byDay.set(key, [...(byDay.get(key) || []), e]);
  }
  return <section className="sb-mtodo-schedule" aria-label="日程">
    {schedule.loading && !schedule.data && <p className="sb-empty">正在读取日程…</p>}
    {days.map(day => {
      const rows = byDay.get(day) || [];
      const label = day === days[0] ? '今天' : day.slice(5);
      return <div key={day} className="sb-mtodo-day">
        <div className="hd"><b>{label}</b><span>{rows.length} 场</span></div>
        {rows.length
          ? rows.map((e: Any) => <div key={e.id} className="ev">
            <time>{clock(e.scheduledAt)}</time>
            <div className="tx"><b>{e.name || e.title}</b><small>{e.description || e.content || e.customerName || ''}</small></div>
          </div>)
          : <p className="none">这天没有安排</p>}
      </div>;
    })}
  </section>;
}

export function MobileTodoList({ctx, onOpen}: {ctx: Ctx; onOpen: (id: string) => void}) {
  const goals = useTodoTasks(ctx);
  const {busy, setStatus} = useTaskStatus(ctx, goals.reload);
  const [tab, setTab] = useState<'todos' | 'schedule'>('todos');
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const counts = goals.data?.counts || {};
  const tasks: Any[] = goals.data?.tasks || [];
  const total = tasks.length;
  const term = search.trim().toLowerCase();
  const rows = tasks.filter((task: Any) => {
    if (filter !== 'all' && task.group !== filter) return false;
    if (!term) return true;
    return [taskTitle(task), taskSource(task), taskOwner(task), taskRelated(task), task.description, task.content, task.entityId, task.customerId]
      .some((value: Any) => typeof value === 'string' && value.toLowerCase().includes(term));
  });
  const filters: [string, string, number][] = [
    ['all', '全部', total],
    ['today', '今天', Number(counts.today) || 0],
    ['overdue', '逾期', Number(counts.overdue) || 0],
    ['completed', '已完成', Number(counts.completed) || 0],
  ];
  return <div className="sb-mcontent sb-mtodo-page">
    <MobileHeader ctx={ctx} title="待办"/>
    {/* Tab 分段控件（pen C13.20 Fyjns）：白卡 r12 pad4 gap4，两段 h30 r9，选中 $crm-primary-light + 主色 11.5/600 */}
    <div className="sb-mtodo-seg" role="tablist" aria-label="待办或日程">
      <button type="button" role="tab" aria-selected={tab === 'todos'} className={tab === 'todos' ? 'on' : ''} onClick={() => setTab('todos')}>待办</button>
      <button type="button" role="tab" aria-selected={tab === 'schedule'} className={tab === 'schedule' ? 'on' : ''} onClick={() => setTab('schedule')}>日程</button>
    </div>
    {tab === 'schedule' ? <MobileTodoSchedule ctx={ctx}/> : <>
    <div className="sb-mtodo-search">
      <Search size={15}/>
      <input type="search" value={search} aria-label="搜索待办" placeholder="搜索待办：标题、客户或商机" onChange={event => setSearch(event.target.value)}/>
    </div>
    <section className="sb-mtodo-card" aria-label="待办清单">
      <div className="sb-mtodo-head">
        <div className="l">
          <ListTodo size={14}/>
          <b>我的待办 · {total} 项</b>
        </div>
        <button type="button" className="new" onClick={() => ctx.toast('新建待办：在小Cue 对话里说一句「记一条待办」即可')}>
          <Plus size={11}/>新建
        </button>
      </div>
      <p className="sb-mtodo-note">与日报联动 · 勾选完成自动写进今日日报</p>
      <div className="sb-mtodo-filters" role="group" aria-label="待办筛选">
        {filters.map(([key, label, count]) => <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}>{label} {count}</button>)}
      </div>
      <div className="sb-mtodo-rows">
        {rows.map((task: Any) => {
          const done = task.status === 'completed';
          const due = done ? {text: '已完成', tone: 'done' as const} : dueInfo(task);
          return <article key={task.id} className="sb-mtodo-row" data-completed={done}>
            <button type="button" className="sb-mtodo-check" aria-pressed={done} aria-label={(done ? '恢复待办：' : '完成待办：') + taskTitle(task)}
              disabled={busy || goals.loading} onClick={() => void setStatus(task, done ? 'pending' : 'completed')}>{done && <Check size={11}/>}</button>
            <button type="button" className="sb-mtodo-open" onClick={() => onOpen(task.id)}>
              <span className="t">
                <b>{taskTitle(task)}</b>
                <small>
                  <span>{taskSource(task)}</span>
                  <i>·</i>
                  <span>{taskOwner(task)}</span>
                  <i>·</i>
                  <em className="sb-mtodo-due" data-due={due.tone}>{due.text}</em>
                </small>
              </span>
              <span className="sb-mtodo-prio" data-priority={taskPriority(task)}>{taskPriority(task)}</span>
              <span className="sb-mtodo-chev"><ChevronRight size={12}/></span>
            </button>
          </article>;
        })}
        {!rows.length && <p className="sb-empty" role="status">
          {goals.error ? <>{goals.error} <button type="button" className="sb-mtodo-retry" onClick={goals.reload}>重试</button></>
            : goals.loading ? '正在读取待办…' : term ? '没有匹配的待办。' : '暂无待办。'}
        </p>}
      </div>
    </section>
    </>}
  </div>;
}

/* ===== C17.1a.1 小Cue · 待办详情（移动端） ===== */
export function MobileTodoDetail({ctx, todoId}: {ctx: Ctx; todoId: string | null}) {
  const goals = useTodoTasks(ctx);
  const {busy, setStatus} = useTaskStatus(ctx, goals.reload);
  const [localStatus, setLocalStatus] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const tasks: Any[] = goals.data?.tasks || [];
  const task = todoId ? tasks.find((item: Any) => item.id === todoId) : null;
  const status = localStatus || task?.status || 'pending';
  const done = status === 'completed';
  const due = task ? dueInfo({...task, status}) : {text: '', tone: 'later' as const, days: 0};
  const related = task ? taskRelated(task) : '';
  const source = task ? taskSource(task) : '';
  const comments: Any[] = Array.isArray(task?.comments) ? task.comments : [];
  const attachment = task?.attachmentName || task?.attachment || '';
  const note = task?.result || task?.description || task?.content || '完成后会自动写进今日日报，并把对应洞察标成「已闭环」。';
  const createdAt = task?.createdAt ? new Date(Date.parse(task.createdAt) + 8 * 3600e3).toISOString().slice(5, 16).replace('T', ' ') : '';

  async function complete() {
    if (!task) return;
    const ok = await setStatus(task, done ? 'pending' : 'completed');
    if (ok) setLocalStatus(done ? 'pending' : 'completed');
  }

  return <div className="sb-mcontent sb-mtodo-page">
    <MobileHeader ctx={ctx} title="待办详情" back="todoList"/>
    {task && <p className="sb-mtodo-sub">{[source, related].filter(Boolean).join(' · ')}</p>}
    {!task && <p className="sb-empty" role="status">
      {goals.error ? <>{goals.error} <button type="button" className="sb-mtodo-retry" onClick={goals.reload}>重试</button></>
        : goals.loading ? '正在读取待办…' : '未找到这条待办。'}
    </p>}
    {task && <>
      <section className="sb-mtodo-card" aria-label="待办信息">
        <div className="sb-mtodo-infohead">
          <button type="button" className="sb-mtodo-check lg" aria-pressed={done} aria-label={done ? '恢复待办' : '完成待办'} disabled={busy} onClick={() => void complete()}>
            {done && <Check size={13}/>}
          </button>
          <div className="col">
            <b>{taskTitle(task)}</b>
            <div className="tags">
              <span className="sb-mtodo-tag" data-tone={done ? 'success' : 'primary'}>{done ? '已完成' : '进行中'}</span>
              {due.tone === 'overdue' && <span className="sb-mtodo-tag" data-tone="danger">逾期 {due.days} 天</span>}
              {relatedTag(task) && <span className="sb-mtodo-tag">{relatedTag(task)}</span>}
            </div>
          </div>
          <span className="sb-mtodo-prio lg" data-priority={taskPriority(task)}>{taskPriority(task)}</span>
          <button type="button" className="sb-mtodo-done" data-done={done} disabled={busy} onClick={() => void complete()}>
            <Check size={13}/>{done ? '已完成' : '完成待办'}
          </button>
        </div>
        <div className="sb-mtodo-fields">
          {[
            {label: '负责人', value: taskOwner(task)},
            {label: '截止时间', value: due.tone === 'overdue' ? [dayOf(task.dueAt), clock(task.dueAt)].filter(Boolean).join(' ') + ' · 已逾期' : task.dueAt ? [dayOf(task.dueAt), clock(task.dueAt)].filter(Boolean).join(' ') : '未设置', tone: due.tone === 'overdue' ? 'danger' : ''},
            {label: '来源', value: source},
            {label: '创建人', value: [task.creatorName || '未记录', createdAt].filter(Boolean).join(' · ')},
          ].map((field: Any) => <div className="sb-mtodo-field" key={field.label}>
            <span>{field.label}</span>
            <b data-tone={field.tone || undefined}>{field.value}</b>
          </div>)}
        </div>
      </section>

      <section className="sb-mtodo-card sb-mtodo-result" aria-label="完成结果">
        <div className="h">
          <b>完成结果</b>
          <span className="sb-mtodo-status" data-tone={done ? 'done' : 'pending'}>{done ? '已完成' : '待完成'}</span>
        </div>
        <div className="note">{note}</div>
        <div className="file">
          <Paperclip size={12}/>
          <span>{attachment || '暂无附件'}</span>
          {attachment && <button type="button" className="preview" onClick={() => ctx.toast('附件预览暂未接入')}>预览</button>}
        </div>
      </section>

      <section className="sb-mtodo-card sb-mtodo-comments" aria-label="评论与动态">
        <div className="sb-mtodo-ctitle">
          <b>评论与动态 · {comments.length}</b>
          <span>最新在前</span>
        </div>
        <div className="sb-mtodo-dyn">
          {comments.map((item: Any, index: number) => {
            const name = item?.authorName || item?.userName || '我';
            return <div className="sb-mtodo-dynrow" key={item?.id || index}>
              <span className="sb-mtodo-avatar" style={{background: avatarTone(name)}}>{(name || '?').trim().charAt(0)}</span>
              <div className="c">
                <div className="m"><b>{name}</b><time>{item?.createdAt ? clock(item.createdAt) : ''}</time></div>
                <p>{item?.content || item?.text || ''}</p>
              </div>
            </div>;
          })}
          {!comments.length && <p className="sb-mtodo-emptydyn">还没有评论，说一句吧。</p>}
        </div>
        <div className="sb-mtodo-compose">
          <div className="box">
            <input value={comment} aria-label="写评论" placeholder="写评论，@ 可提醒同事…" onChange={event => setComment(event.target.value)}/>
            <Mic size={13}/>
          </div>
          <button type="button" className="send" aria-label="发送评论" onClick={() => { if (!comment.trim()) return; setComment(''); ctx.toast('评论功能暂未接入'); }}><ArrowUp size={14}/></button>
        </div>
      </section>
    </>}
  </div>;
}

function avatarTone(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) % 9973;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}
