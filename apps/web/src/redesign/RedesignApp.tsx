import React,{useRef,useState} from 'react';
import {Compass,LayoutGrid,ListTodo,LogOut,MessageCircle,Plus,Search,Settings} from 'lucide-react';
import {WorkspaceSidebar, type WorkspaceSidebarActions} from './WorkspaceSidebar';
import type {Any} from './types';
import {CueAvatar} from './blocks';
import {SbSearch} from './SearchField';
import {MobileDrawer} from './MobileDrawer';

import {useIsMobile,type Ctx} from './context';
import './redesign.css';
import './search.css';
import {MobileHome,PcHome} from './HomePages';
import {CalendarPage} from './CalendarPage';
import {MobileCrm,PcCrm} from './CrmPages';
import {PcGoals} from './GoalPages';
import {MobileTodoDetail,MobileTodoList} from './MobileTodoPages';
import {ToolboxPage} from './ToolboxPage';
import {ChatListPage,ChatPage} from './ChatPages';
import {NotifyPage,SettingsPage} from './SidePages';

export type {Ctx} from './context';

export function RedesignApp({api, user, token, initialPage, onBack, onLegacy, onRecord, sidebar}: {initialPage: string; onBack: () => void; api: Any; user: Any; token: string; onLegacy: (p: string) => void; onRecord: (r: Any) => void; sidebar: WorkspaceSidebarActions}) {
  const onOpenChat = sidebar.onOpenChat;
  const mobile = useIsMobile();
  const [page, setPage] = useState(initialPage);
  const [crmTab, setCrmTab] = useState('customer');
  const [goalTab, setGoalTab] = useState('todos');
  const [chatId, setChatId] = useState<string | null>(null);
  /* 移动端待办详情选中的待办 id：只在本模块里存，不扩 context 类型 */
  const [todoId, setTodoId] = useState<string | null>(null);
  /* 「新建会话」不再交给外部（外部会跳到老的 GeneralConversation 页面）：在本模块里建会话并进入 C01.30 新对话页 */
  const [created, setCreated] = useState<Any>(null);
  const [chatTitle, setChatTitle] = useState('');
  const [quote, setQuote] = useState<Any>(null);
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState(false);
  const [toastText, setToastText] = useState('');
  const toastTimer = useRef<any>(null);
  const desktopTrail = useRef<string[]>([]);
  /* 上一次会话缓存：点「对话」/「新建会话」都直接回到这次缓存，不落在对话列表 */
  const lastKey = 'sb-last-conversation:' + (user?.id || '');
  const remembered = useRef<Any>(readLast());
  function readLast() {
    try { const raw = sessionStorage.getItem(lastKey); return raw ? JSON.parse(raw) : null; } catch { return null; }
  }
  function remember(conversation: Any, title: string) {
    if (!conversation?.id) return;
    const next = {id: conversation.id, title: title || '新对话'};
    remembered.current = next;
    if (!conversation.id.startsWith('draft-')) {
      try { sessionStorage.setItem(lastKey, JSON.stringify(next)); } catch { /* 隐私模式忽略 */ }
    }
  }

  function toast(t: string) {
    setToastText(t);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastText(''), 2200);
  }
  /** 回到上次会话：有缓存直接进对话页；一条会话都没有才进列表 */
  async function openLast() {
    const last = remembered.current;
    if (last?.id && !String(last.id).startsWith('draft-')) {
      setCreated(null); setChatId(last.id); setChatTitle(last.title || '新对话'); setQuote(null);
      setPage('chat'); setDrawer(false); setMenu(false);
      history.replaceState(null, '', '/chat');
      return;
    }
    if (last?.draft) { newDraft(); return; }
    /* 首次使用还没有缓存：按最近一次会话兜底 */
    try {
      const list = await api('/conversations');
      const recent = (list || [])[0];
      if (recent) { remember(recent, recent.title); setCreated(null); setChatId(recent.id); setChatTitle(recent.title || '新对话'); setPage('chat'); setDrawer(false); history.replaceState(null, '', '/chat'); return; }
    } catch { /* 读取失败时进列表 */ }
    selectPage('chats');
  }

  /** 新建会话只在本地起一个草稿，不落库：发第一条消息时才创建，避免产生空「新的对话」 */
  function newDraft() {
    const id = 'draft-' + Date.now().toString(36);
    remembered.current = {id, title: '新对话', draft: true};
    setCreated(null); setChatId(id); setChatTitle('新对话'); setQuote(null);
    setPage('chat'); setDrawer(false); setMenu(false);
    history.replaceState(null, '', '/chat');
  }

  function selectPage(target: string, remember = true) {
    if (target === 'chats') { void openLast(); return; }
    if (!mobile && remember && target !== page) desktopTrail.current.push(page);
    if (['home', 'crm', 'goals', 'toolbox'].includes(target)) history.replaceState(null, '', '/' + target);
    setPage(target);
    setDrawer(false);
    setMenu(false);
  }

  function goBack() {
    /* 对话页的返回：有桌面端历史就回上一个 tab，否则回到最近会话所在的位置 */
    if (page === 'chat') { const prev = desktopTrail.current.pop(); if (prev) { selectPage(prev, false); return; } void openLast(); return; }
    const previous = desktopTrail.current.pop();
    if (previous) selectPage(previous, false);
    else onBack();
  }

  /** 新建会话：先在本地落一条会话，再进新对话页（C01.30），不跳外部路由 */
  function newChat() { newDraft(); }

  function openChat(id: string, title = '', q: Any = null) {
    if (id) remember({id}, title || '新对话');
    setChatId(id || null);
    setChatTitle(title);
    setQuote(q);
    selectPage('chat');
  }
  function closeChat() { setChatId(null); selectPage('chats'); }

  /* 侧边栏的「新建会话 / 打开会话」都走本地导航：
   * 外部 main.tsx 的实现会调 openGeneral/openObject，把整页换成老的 GeneralConversation（顺带没有底部导航），
   * 所以这里统一拦下来，仍在移动端骨架里打开 C01.30 对话页 */
  const localSidebar: WorkspaceSidebarActions = {
    ...sidebar,
    onNewChat: () => void newChat(),
    onOpenChat: (conversation: Any) => {
      if (conversation?.scope) { onOpenChat?.(conversation); return; }
      setCreated(null);
      setChatId(conversation?.id || null);
      setChatTitle(conversation?.title || '新对话');
      setQuote(null);
      selectPage('chat');
    },
  };

  const ctx: Ctx = {
    api, user, token, page, setPage: selectPage, goBack,
    crmTab, setCrmTab, goalTab, setGoalTab,
    openChat, openLegacy: onLegacy, openRecord: onRecord,
    openDrawer: () => setDrawer(true), openMenu: () => setMenu(!menu),
    toast, notify: (t: string) => toast(t),
    chatId, chatTitle, quote, closeChat,
  };

  /* 移动端底部导航 4 项：对话 / 客户经营 / 小Cue / 工具箱（待办、日程不再有 tab 入口） */
  const nav = [
    {id: 'chats', label: '对话', icon: MessageCircle},
    {id: 'crm', label: '客户经营', icon: Compass},
    {id: 'home', label: '小Cue', cue: true},
    {id: 'todoList', label: '待办', icon: ListTodo},
    {id: 'toolbox', label: '工具箱', icon: LayoutGrid},
  ];

  return <div className="sb-root" data-sb-readable-page={page}>
    {mobile
      ? <div className="sb-mobile"><MobileShell ctx={ctx} nav={nav} onNewChat={() => void newChat()} created={created} todoId={todoId} onSelectTodo={setTodoId}/></div>
      : <PcShell ctx={ctx} sidebar={localSidebar}/>}
    {drawer && <MobileDrawer ctx={ctx} sidebar={localSidebar}/>}
    {menu && <>
      <div className="sb-overlay" onClick={() => setMenu(false)}/>
      <div className={mobile ? "sb-menu" : "sb-menu sb-desktop-menu"}>
        <button onClick={() => { setMenu(false); onLegacy('knowledge'); }}><Search size={15}/>搜索知识库</button>
        <button onClick={() => { selectPage('settings'); }}><Settings size={15}/>设置</button>
        <button className="danger" onClick={() => { setMenu(false); onLegacy('logout'); }}><LogOut size={15}/>退出纵横</button>
      </div>
    </>}
    {toastText && <div className="sb-toast" role="status">{toastText}</div>}
  </div>;
}

function MobileShell({ctx, nav, onNewChat, created, todoId, onSelectTodo}: {
  ctx: Ctx; nav: Any[]; onNewChat: () => void; created: Any; todoId: string | null; onSelectTodo: (id: string) => void;
}) {
  /* 移动端不再有「待办 / 日程」页：goals 一律回首页 */
  const page = ctx.page === 'goals' ? 'home' : ctx.page;
  /* 底部导航里的「待办」= todoList（页内用分段控件切「待办 / 日程」，对应 pen C13.20 / C13.21） */
  const active = page === 'chat' ? 'chats' : page;
  const showNav = ['home', 'chats', 'chat', 'crm', 'toolbox', 'todoList'].includes(page);
  return <>
    {['home', 'calendar', 'todos'].includes(page) && <MobileHome ctx={ctx}/>}
    {page === 'chats' && <ChatListPage ctx={ctx}/>}
    {page === 'chat' && <ChatPage ctx={ctx} conversation={created}/>}
    {page === 'crm' && <MobileCrm ctx={ctx}/>}
    {page === 'toolbox' && <ToolboxPage ctx={ctx}/>}
    {page === 'todoList' && <MobileTodoList ctx={ctx} onOpen={(id: string) => { onSelectTodo(id); ctx.setPage('todoDetail'); }}/>}
    {page === 'todoDetail' && <MobileTodoDetail ctx={ctx} todoId={todoId}/>}
    {page === 'notify' && <NotifyPage ctx={ctx}/>}
    {page === 'settings' && <SettingsPage ctx={ctx}/>}
    {showNav && <nav className="sb-mnav" aria-label="主导航">
      {nav.map(item => <button key={item.id} aria-current={active === item.id ? 'page' : undefined} onClick={() => ctx.setPage(item.id)}>
        {item.cue ? <CueAvatar size={24}/> : <item.icon size={17}/>}
        <span>{item.label}</span>
      </button>)}
    </nav>}
  </>;
}

function PcShell({ctx, sidebar}: {ctx: Ctx; sidebar: WorkspaceSidebarActions}) {
  const [scheduleDay, setScheduleDay] = useState('');
  const [calendar, setCalendar] = useState({today: '', day: ''});
  function openSchedule(today: string, day: string) {
    setCalendar({today, day});
    ctx.setPage('calendar');
  }
  return <div className="sb-pc">
    <WorkspaceSidebar api={ctx.api} user={ctx.user} page={['calendar', 'todos'].includes(ctx.page) ? 'home' : ctx.page} {...sidebar} onNavigate={page => {
      if (['calendar', 'todos'].includes(ctx.page) && page === 'home') ctx.goBack();
      else sidebar.onNavigate(page);
    }}/>
    <div className="sb-main">
      {ctx.page === 'home' && <PcHome ctx={ctx} scheduleDay={scheduleDay} onScheduleDay={setScheduleDay} onOpenSchedule={openSchedule}/>}
      {ctx.page === 'calendar' && <CalendarPage ctx={ctx} today={calendar.today} initialDay={calendar.day}/>}
      {ctx.page === 'chat' && <ChatPage ctx={ctx}/>}
      {ctx.page === 'chats' && <ChatListPage ctx={ctx}/>}
      {ctx.page === 'crm' && <PcCrm ctx={ctx} onNewChat={sidebar.onNewChat}/>}
      {ctx.page === 'goals' && <PcGoals ctx={ctx}/>}
      {ctx.page === 'todos' && <PcGoals ctx={ctx} fromHome/>}
      {/* 移动端待办页在 PC 宽度下（例如中途拉宽窗口）回落到 PC 待办列表，避免空白 */}
      {['todoList', 'todoDetail'].includes(ctx.page) && <PcGoals ctx={ctx} fromHome/>}
      {ctx.page === 'toolbox' && <ToolboxPage ctx={ctx}/>}
      {ctx.page === 'notify' && <NotifyPage ctx={ctx}/>}
      {ctx.page === 'settings' && <SettingsPage ctx={ctx}/>}
    </div>
  </div>;
}
