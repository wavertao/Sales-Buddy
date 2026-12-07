import React,{useEffect,useRef,useState} from 'react';
import {ArrowDownUp,Bell,Check,ChevronLeft,ChevronRight,MoreHorizontal,Plus,Search,Sparkles,X} from 'lucide-react';
import type {Any} from './types';
import {clock,dueLabel,todayKey,typeLabel,useQuery,weekdayCN} from './shared';
import {TodoRow} from './blocks';
import {type Ctx} from './context';
import {MobileHeader,PcPageHeader} from './chrome';
import {MobileInputBar} from './CrmPages';
import './home-todos.css';

const GROUP_COLOR: Record<string, string> = {overdue: 'var(--sb-danger)', today: 'var(--sb-primary)', week: 'var(--sb-text-2)', later: 'var(--sb-text-2)', completed: 'var(--sb-success)'};

export function MobileGoals({ctx}: {ctx: Ctx}) {
  const {api} = ctx;
  const tab = ctx.goalTab;
  const goals = useQuery(() => api('/my-goals/tasks'), [ctx.user.id]);
  const [filter, setFilter] = useState('all');
  const [day, setDay] = useState(todayKey());
  const schedule = useQuery(() => api('/my-schedule?date=' + day), [day]);
  const counts = goals.data?.counts || {};
  const groups: Any[] = goals.data?.groups || [];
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
      <div className="sb-mchips" role="group" aria-label="待办筛选">
        {[['all', '全部', Object.values(counts).reduce((a: number, b: Any) => a + Number(b || 0), 0)], ['overdue', '逾期', counts.overdue || 0], ['today', '今天到期', counts.today || 0], ['week', '本周', counts.week || 0], ['completed', '已完成', counts.completed || 0]].map(([key, label, n]: Any) =>
          <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(String(key))}>{label} {n}</button>)}
      </div>
      <div className="sb-mtasklist">
        {(goals.data?.groups || []).filter((g: Any) => filter === 'all' || g.key === filter).flatMap((g: Any) => g.records).map((task: Any) => {
          const done = task.status === 'completed';
          const prio = HOME_TASK_PRIORITIES.includes(task.priority) ? task.priority : 'P3';
          return <article key={task.id} className="sb-mtask" data-completed={done}>
            <button type="button" className="sb-mtask-check" aria-pressed={done} aria-label={(done ? '恢复待办：' : '完成待办：') + (task.name || task.title)} onClick={() => void toggle(task)}>{done && <Check size={11}/>}</button>
            <div className="sb-mtask-body">
              <div className="sb-mtask-top"><b>{task.name || task.title}</b><span className="sb-mtask-prio" data-priority={prio}>{prio}</span></div>
              <p className="sb-mtask-desc">{task.description || task.content || ''}</p>
              <small className="sb-mtask-meta">预计完成日期：{dueLabel(task.dueAt)}，发起人：{task.creatorName || '我'}</small>
            </div>
          </article>;
        })}
        {!groups.length && <p className="sb-empty">暂无待办。</p>}
      </div>
      <div className="sb-mhint"><Sparkles size={12}/>勾选完成会自动写进今日日报，并把对应洞察标成「已闭环」。</div>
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

export function PcGoals({ctx, fromHome = false}: {ctx: Ctx; fromHome?: boolean}) {
  return fromHome ? <PcHomeTodos ctx={ctx}/> : <PcSidebarGoals ctx={ctx}/>;
}

function PcSidebarGoals({ctx}: {ctx: Ctx}) {
  const {api} = ctx;
  const tab = ctx.goalTab;
  const taskBusy = useRef(false);
  const goals = useQuery(() => api('/my-goals/tasks'), [ctx.user.id]);
  const [day, setDay] = useState(todayKey());
  const schedule = useQuery(() => tab === 'schedule' ? api('/my-schedule?date=' + day) : Promise.resolve(null), [ctx.user.id, tab, day]);
  const counts = goals.data?.counts || {};
  const groups: Any[] = goals.data?.groups || [];
  async function toggle(task: Any) {
    if (taskBusy.current) return;
    taskBusy.current = true;
    const complete = task.status !== 'completed';
    try {
      await api('/my-tasks/' + task.id + '/status', {method: 'PATCH', body: {status: complete ? 'completed' : 'pending'}});
      goals.reload();
    } catch (error: Any) {
      ctx.toast(error.message || '操作失败，请重试');
    } finally { taskBusy.current = false; }
  }
  const events: Any[] = schedule.data?.records || [];
  return <>
    <PcPageHeader ctx={ctx} title="待办" description="今日到期、逾期与本周安排"/>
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
        {groups.map(group => <section className="sb-group" key={group.key}>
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

type TaskGroup = {key: string; label: string; total: number; records: Any[]};
const HOME_TASK_PRIORITIES = ['P0', 'P1', 'P2', 'P3'];

function taskDue(task: Any, day: string) {
  const due = Date.parse(task.dueAt);
  if (!Number.isFinite(due)) return '未设置';
  const date = new Date(due + 8 * 3600000).toISOString().slice(0, 10);
  return date === day ? '今天 ' + clock(task.dueAt) : date.slice(5);
}

function taskMeta(task: Any) {
  return [
    task.customerName || task.customerId,
    task.entityName || task.opportunityName || task.leadName || task.entityId,
  ].filter(Boolean).join(' · ') || task.description || task.content || task.creatorName || '';
}

function PcHomeTodos({ctx}: {ctx: Ctx}) {
  const {api} = ctx;
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('due');
  const [activeTask, setActiveTask] = useState<Any>(null);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const taskBusy = useRef(false);
  const goalData = useQuery(async () => {
    const first = await api('/my-goals/tasks');
    const groups = await Promise.all((first.groups as TaskGroup[]).map(async group => {
      if (!group.records.length || group.records.length >= group.total) return group;
      const pages = await Promise.all(Array.from({length: Math.ceil(group.total / group.records.length) - 1}, (_, index) =>
        api('/my-goals/tasks?group=' + encodeURIComponent(group.key) + '&page=' + (index + 1))));
      const records = [group, ...pages.map(page => page.groups[0])].flatMap(item => item.records);
      return {...group, records: [...new Map(records.map(task => [task.id, task])).values()]};
    }));
    return {...first, groups};
  }, [ctx.user.id]);
  const notices = useQuery(() => api('/home-workbench'), [ctx.user.id]);
  const noticeCount = notices.data?.cues?.total || 0;
  const searchTerm = search.trim().toLowerCase();
  const objects = useQuery(async () => searchTerm ? {
    term: searchTerm,
    records: await api('/objects/search?q=' + encodeURIComponent(searchTerm)) as Any[],
  } : null, [ctx.user.id, searchTerm]);
  const relatedIds = new Set<string>(objects.data?.term === searchTerm ? objects.data.records.map((object: Any) => object.id) : []);
  const counts = goalData.data?.counts || {};
  const day = goalData.data?.day || todayKey();
  const total = Object.values(counts).reduce<number>((sum, count) => sum + Number(count), 0);
  const groups: TaskGroup[] = (goalData.data?.groups || []).filter((group: TaskGroup) => filter === 'all' || group.key === filter)
    .map((group: TaskGroup) => {
      const records = group.records.filter(task => !searchTerm ||
        [task.name, task.title, task.description, task.customerName, task.customerId, task.entityName, task.entityId, task.opportunityName, task.leadName]
          .some(value => typeof value === 'string' && value.toLowerCase().includes(searchTerm)) ||
        relatedIds.has(task.customerId) || relatedIds.has(task.entityId));
      records.sort((a, b) => {
        const dueA = Date.parse(a.dueAt);
        const dueB = Date.parse(b.dueAt);
        const byDue = (Number.isFinite(dueA) ? dueA : Number.MAX_SAFE_INTEGER) - (Number.isFinite(dueB) ? dueB : Number.MAX_SAFE_INTEGER);
        const byPriority = String(a.priority || 'P3').localeCompare(String(b.priority || 'P3'));
        return sort === 'due' ? byDue || byPriority : byPriority || byDue;
      });
      return {...group, records};
    }).filter((group: TaskGroup) => group.records.length > 0);

  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !creating && !activeTask) {
        event.preventDefault();
        searchInput.current?.focus();
      }
    }
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, [creating, activeTask]);

  async function toggle(task: Any) {
    if (taskBusy.current || busy) return;
    taskBusy.current = true;
    setBusy(true);
    const status = task.status === 'completed' ? 'pending' : 'completed';
    try {
      const result = await api('/my-tasks/' + encodeURIComponent(task.id) + '/status', {method: 'PATCH', body: {status}});
      setActiveTask((current: Any) => current?.id === task.id ? {...current, status} : current);
      goalData.reload();
      ctx.toast(result.reportSync === 'pending' ? '待办已更新，日报同步待重试' : status === 'completed' ? '待办已完成，已同步今日日报' : '待办已恢复');
    } catch (error: Any) {
      ctx.toast(error.message || '操作失败，请重试');
    } finally {
      taskBusy.current = false;
      setBusy(false);
    }
  }

  return <>
    <header className="sb-pcheader sb-pc-subheader sb-home-todos-header">
      <div className="l">
        <button type="button" className="sb-icon-btn" aria-label="返回" onClick={ctx.goBack}><ChevronLeft size={18}/></button>
        <h1>待办</h1><span className="desc">小Cue · 今天与本周要做的事</span>
      </div>
      <div className="r">
        <button type="button" className="sb-icon-btn sb-home-todos-notice" aria-label={noticeCount ? '通知，' + noticeCount + ' 条待处理提醒' : '通知'} onClick={() => ctx.setPage('notify')}>
          <Bell size={18}/>{noticeCount > 0 && <span aria-hidden="true">{noticeCount > 99 ? '99+' : noticeCount}</span>}
        </button>
        <button type="button" className="sb-icon-btn" aria-label="更多" onClick={ctx.openMenu}><MoreHorizontal size={18}/></button>
      </div>
    </header>
    <div className="sb-home-todos-page">
      <section className="sb-home-todos-stats" aria-label="待办统计">
        {[['overdue', '逾期'], ['today', '今天到期'], ['week', '本周要完成'], ['completed', '已完成']].map(([key, label]) =>
          <div key={key} data-group={key}><b>{counts[key] || 0}</b><span>{label}</span></div>)}
      </section>
      <div className="sb-home-todos-tools">
        <div className="sb-home-todo-filters" role="group" aria-label="待办筛选">
          {[['all', '全部', total], ['today', '今天', counts.today || 0], ['week', '本周', counts.week || 0], ['completed', '已完成', counts.completed || 0]].map(([key, label, count]) =>
            <button type="button" key={key} aria-pressed={filter === key} onClick={() => setFilter(String(key))}>{label} {count}</button>)}
        </div>
        <div className="sb-home-todos-actions">
          <label className="sb-home-todos-search">
            <Search size={15}/>
            <input type="search" ref={searchInput} aria-label="搜索待办" value={search} onChange={event => setSearch(event.target.value)} placeholder="搜索待办：标题、客户或商机"/>
            <kbd aria-hidden="true">{/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K'}</kbd>
          </label>
          <button type="button" className="sb-home-todos-create" onClick={() => setCreating(true)}><Plus size={14}/>新建待办</button>
          <button type="button" className="sb-home-todos-sort" onClick={() => setSort(sort === 'due' ? 'priority' : 'due')}>
            <ArrowDownUp size={13}/>{sort === 'due' ? '按截止时间' : '按优先级'}
          </button>
        </div>
      </div>
      <section className="sb-home-todos-card" aria-label="待办清单">
        {groups.map(group => <section key={group.key} aria-label={group.label}>
          <h2>{group.label}<span>{searchTerm ? group.records.length : group.total}</span></h2>
          {group.records.map(task => {
            const done = task.status === 'completed';
            const title = task.name || task.title;
            const priority = HOME_TASK_PRIORITIES.includes(task.priority) ? task.priority : 'P3';
            return <div key={task.id} className="sb-home-todos-row" data-completed={done}>
              <button type="button" className="sb-home-todos-check" aria-pressed={done} aria-label={(done ? '恢复待办：' : '完成待办：') + title} disabled={busy || goalData.loading} onClick={() => void toggle(task)}>{done && <Check size={11}/>}</button>
              <button type="button" className="sb-home-todos-detail" onClick={() => setActiveTask(task)}>
                <span className="sb-home-todos-text"><b>{title}</b><small>{taskMeta(task)}</small></span>
                <span className="sb-home-todos-priority" data-priority={priority}>{priority}</span>
                <span className="sb-home-todos-due">{done ? '已完成' : '截止 ' + taskDue(task, day)}</span>
                <ChevronRight size={14}/>
              </button>
            </div>;
          })}
        </section>)}
        {goalData.error && <p className="sb-empty" role="alert">{goalData.error} <button type="button" className="sb-home-todos-retry" onClick={goalData.reload}>重试</button></p>}
        {!groups.length && !goalData.error && <p className="sb-empty" role="status">{goalData.loading || (searchTerm && objects.loading) ? '正在读取待办…' : '暂无符合筛选条件的待办。'}</p>}
        {objects.error && searchTerm && <p className="sb-empty" role="status">关联客户与商机搜索暂不可用。</p>}
        <div className="sb-home-todos-hint"><Sparkles size={12}/>勾选即完成，会自动写进今日日报；也在小Cue 的对话里可以「转成待办」。</div>
      </section>
    </div>
    {creating && <CreateHomeTodo ctx={ctx} onClose={() => setCreating(false)} onCreated={() => {
      setCreating(false);
      setSearch('');
      setFilter('all');
      goalData.reload();
      ctx.toast('待办已创建');
    }}/>}
    {activeTask && <HomeTodoDialog title="待办详情" onClose={() => setActiveTask(null)}>
      <h3>{activeTask.name || activeTask.title}</h3>
      <p>{activeTask.description || activeTask.content || '暂无描述'}</p>
      <dl>
        <dt>关联</dt><dd>{[activeTask.customerName || activeTask.customerId, activeTask.entityName || activeTask.entityId].filter(Boolean).join(' · ') || '未关联'}</dd>
        <dt>发起人</dt><dd>{activeTask.creatorName || '未记录'}</dd>
        <dt>截止时间</dt><dd>{dueLabel(activeTask.dueAt)}</dd>
        <dt>优先级</dt><dd>{activeTask.priority || 'P3'}</dd>
      </dl>
      <button type="button" className="sb-home-todos-create" disabled={busy || goalData.loading} onClick={() => void toggle(activeTask)}>{activeTask.status === 'completed' ? '恢复待办' : '完成待办'}</button>
    </HomeTodoDialog>}
  </>;
}

function HomeTodoDialog({title, onClose, busy = false, children}: {title: string; onClose: () => void; busy?: boolean; children: React.ReactNode}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="sb-home-todos-dialog" aria-label={title} onCancel={event => {
    event.preventDefault();
    if (!busy) onClose();
  }}>
    <header><h2>{title}</h2><button type="button" className="sb-icon-btn" aria-label="关闭" disabled={busy} onClick={onClose}><X size={17}/></button></header>
    {children}
  </dialog>;
}

function CreateHomeTodo({ctx, onClose, onCreated}: {ctx: Ctx; onClose: () => void; onCreated: () => void}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Any>(null);
  const [values, setValues] = useState({title: '', description: '', dueAt: '', priority: 'P2'});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const requestId = useRef('');
  const submitting = useRef(false);
  const objects = useQuery(() => ctx.api('/objects/search?q=' + encodeURIComponent(query.trim())), [ctx.user.id, query]);

  function update(field: keyof typeof values, value: string) {
    requestId.current = '';
    setValues(previous => ({...previous, [field]: value}));
  }
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || !selected || !values.title.trim() || !values.description.trim() || !values.dueAt) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      requestId.current ||= crypto.randomUUID();
      await ctx.api('/my-tasks', {method: 'POST', body: {
        requestId: requestId.current,
        scope: {objectType: selected.type, objectId: selected.id, customerId: selected.customerId},
        fields: {...values, title: values.title.trim(), description: values.description.trim(), dueAt: new Date(values.dueAt + '+08:00').toISOString()},
      }});
      onCreated();
    } catch (failure: Any) {
      setError(failure.message || '创建失败，请重试');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <HomeTodoDialog title="新建待办" onClose={onClose} busy={busy}>
    <form onSubmit={save}>
      <fieldset disabled={busy}>
        <label>标题<input required maxLength={200} value={values.title} onChange={event => update('title', event.target.value)}/></label>
        <label>搜索关联对象<input type="search" placeholder="搜索客户、线索或商机" value={query} onChange={event => setQuery(event.target.value)}/></label>
        <label>关联对象<select required value={selected?.id || ''} onChange={event => {
          requestId.current = '';
          setSelected(objects.data?.find((object: Any) => object.id === event.target.value) || null);
        }}>
          <option value="">{objects.loading ? '正在读取关联对象…' : '请选择关联对象'}</option>
          {selected && !objects.data?.some((object: Any) => object.id === selected.id) && <option value={selected.id}>{typeLabel(selected.type)} · {selected.name}</option>}
          {(objects.data || []).map((object: Any) => <option key={object.id} value={object.id}>{typeLabel(object.type)} · {object.name}</option>)}
        </select></label>
        {objects.error && <p role="alert">{objects.error} <button type="button" className="sb-home-todos-retry" onClick={objects.reload}>重试</button></p>}
        <label>待办说明<textarea required rows={3} value={values.description} onChange={event => update('description', event.target.value)}/></label>
        <label>截止时间（北京时间）<input required type="datetime-local" value={values.dueAt} onChange={event => update('dueAt', event.target.value)}/></label>
        <label>优先级<select value={values.priority} onChange={event => update('priority', event.target.value)}>{HOME_TASK_PRIORITIES.slice(1).map(priority => <option key={priority}>{priority}</option>)}</select></label>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <button type="submit" className="sb-home-todos-create" disabled={busy || !selected || !values.title.trim() || !values.description.trim() || !values.dueAt}>{busy ? '正在创建…' : '确认创建'}</button>
    </form>
  </HomeTodoDialog>;
}
