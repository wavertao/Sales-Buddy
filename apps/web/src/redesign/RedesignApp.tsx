import React,{useRef,useState} from 'react';
import {Compass,LayoutGrid,ListTodo,LogOut,MessageCircle,Plus,Search,Settings} from 'lucide-react';
import {adminLinks, WorkspaceSidebar, type WorkspaceSidebarActions} from './WorkspaceSidebar';
import type {Any} from './types';
import {useQuery} from './shared';
import {CueAvatar} from './blocks';

import {useIsMobile,type Ctx} from './context';
import './redesign.css';
import {MobileHome,PcHome} from './HomePages';
import {CalendarPage} from './CalendarPage';
import {MobileCrm,PcCrm} from './CrmPages';
import {MobileGoals,PcGoals} from './GoalPages';
import {ToolboxPage} from './ToolboxPage';
import {ChatListPage,ChatPage} from './ChatPages';
import {NotifyPage,SettingsPage} from './SidePages';

export type {Ctx} from './context';

export function RedesignApp({api, user, token, initialPage, onBack, onLegacy, onRecord, sidebar}: {initialPage: string; onBack: () => void; api: Any; user: Any; token: string; onLegacy: (p: string) => void; onRecord: (r: Any) => void; sidebar: WorkspaceSidebarActions}) {
  const mobile = useIsMobile();
  const [page, setPage] = useState(initialPage);
  const [crmTab, setCrmTab] = useState('customer');
  const [goalTab, setGoalTab] = useState('todos');
  const [chatId, setChatId] = useState<string | null>(null);
  const [chatTitle, setChatTitle] = useState('');
  const [quote, setQuote] = useState<Any>(null);
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState(false);
  const [toastText, setToastText] = useState('');
  const toastTimer = useRef<any>(null);
  const desktopTrail = useRef<string[]>([]);

  function toast(t: string) {
    setToastText(t);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastText(''), 2200);
  }
  function selectPage(target: string, remember = true) {
    if (!mobile && remember && target !== page) desktopTrail.current.push(page);
    if (['home', 'crm', 'goals', 'toolbox'].includes(target)) history.replaceState(null, '', '/' + target);
    setPage(target);
    setDrawer(false);
    setMenu(false);
  }

  function goBack() {
    const previous = desktopTrail.current.pop();
    if (previous || page === 'chat') selectPage(previous || 'chats', false);
    else onBack();
  }

  function openChat(id: string, title = '', q: Any = null) {
    setChatId(id || null);
    setChatTitle(title);
    setQuote(q);
    selectPage('chat');
  }
  function closeChat() { setChatId(null); setPage('chats'); }

  const ctx: Ctx = {
    api, user, token, page, setPage: selectPage, goBack,
    crmTab, setCrmTab, goalTab, setGoalTab,
    openChat, openLegacy: onLegacy, openRecord: onRecord,
    openDrawer: () => setDrawer(true), openMenu: () => setMenu(!menu),
    toast, notify: (t: string) => toast(t),
    chatId, chatTitle, quote, closeChat,
  };

  const nav = [
    {id: 'chats', label: '对话', icon: MessageCircle},
    {id: 'crm', label: '客户经营', icon: Compass},
    {id: 'home', label: '小Cue', cue: true},
    {id: 'goals', label: '待办', icon: ListTodo},
    {id: 'toolbox', label: '工具箱', icon: LayoutGrid},
  ];

  return <div className="sb-root">
    {mobile
      ? <div className="sb-mobile"><MobileShell ctx={ctx} nav={nav} onNewChat={sidebar.onNewChat}/></div>
      : <PcShell ctx={ctx} sidebar={sidebar}/>}
    {drawer && <MobileDrawer ctx={ctx} nav={nav} sidebar={sidebar}/>}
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

function MobileShell({ctx, nav, onNewChat}: {ctx: Ctx; nav: Any[]; onNewChat: () => void}) {
  const active = ctx.page === 'chat' ? 'chats' : ['calendar', 'todos'].includes(ctx.page) ? 'home' : ctx.page;
  const showNav = ['home', 'calendar', 'todos', 'chats', 'chat', 'crm', 'goals', 'toolbox'].includes(ctx.page);
  return <>
    {['home', 'calendar', 'todos'].includes(ctx.page) && <MobileHome ctx={ctx}/>}
    {ctx.page === 'chats' && <ChatListPage ctx={ctx}/>}
    {ctx.page === 'chat' && <ChatPage ctx={ctx}/>}
    {ctx.page === 'crm' && <MobileCrm ctx={ctx}/>}
    {ctx.page === 'goals' && <MobileGoals ctx={ctx}/>}
    {ctx.page === 'toolbox' && <ToolboxPage ctx={ctx}/>}
    {ctx.page === 'notify' && <NotifyPage ctx={ctx}/>}
    {ctx.page === 'settings' && <SettingsPage ctx={ctx}/>}
    {showNav && <nav className="sb-mnav" aria-label="主导航">
      {nav.map(item => <button key={item.id} aria-current={active === item.id ? 'page' : undefined} onClick={item.id === 'chats' ? onNewChat : () => ctx.setPage(item.id)}>
        {item.cue ? <CueAvatar size={24}/> : <item.icon size={17}/>}
        <span>{item.label}</span>
      </button>)}
    </nav>}
  </>;
}

function MobileDrawer({ctx, nav, sidebar}: {ctx: Ctx; nav: Any[]; sidebar: WorkspaceSidebarActions}) {
  const convs = useQuery(() => ctx.api('/conversations'), []);
  const [q, setQ] = useState('');
  const [showAdmin, setShowAdmin] = useState(false);
  const rows = (convs.data || []).filter((c: Any) => !q || (c.title || '').toLowerCase().includes(q.toLowerCase()));
  return <>
    <div className="sb-overlay" onClick={() => ctx.setPage(ctx.page)}/>
    <aside className="sb-drawer" aria-label="侧边栏">
      <div className="brand">小Cue</div>
      <div className="label">选项卡</div>
      {nav.map(item => <div className="navrow" key={item.id}>
        <button className={'in' + (ctx.page === item.id || (ctx.page === 'chat' && item.id === 'chats') ? ' on' : '')} onClick={() => ctx.setPage(item.id)}>
          {item.cue ? <CueAvatar size={20}/> : <item.icon size={20}/>}
          {item.label}
        </button>
      </div>)}
      {ctx.user.role === 'admin' && <>
        <div className="navrow"><button className="in" aria-expanded={showAdmin} onClick={() => setShowAdmin(!showAdmin)}><Settings size={20}/>管理员</button></div>
        {showAdmin && <div className="sb-drawer-admin" role="group" aria-label="管理菜单">{adminLinks.map(link => <button key={link.id} className="sb-sub" onClick={() => sidebar.onNavigate(link.id)}><link.icon size={14}/>{link.label}</button>)}</div>}
      </>}
      <div className="sep" style={{marginTop: 8}}/>
      <div className="label">近期对话</div>
      <button className="sb-drawer-new-chat" onClick={sidebar.onNewChat}><Plus size={16}/>新建对话</button>
      <div className="sessions">
        {rows.slice(0, 8).map((c: Any) => <button key={c.id} className={c.id === ctx.chatId ? 'on' : ''} onClick={() => sidebar.onOpenChat(c)}>{c.title || '新的对话'}</button>)}
        {!rows.length && <p style={{color: 'var(--sb-text-2)', fontSize: 13, padding: '4px 10px'}}>还没有会话</p>}
      </div>
      <div style={{marginTop: 'auto'}}>
        <div className="bottom">
          <button className="sb-icon-btn" aria-label="设置" onClick={() => ctx.setPage('settings')}><Settings size={18}/></button>
          <input className="search" aria-label="搜索会话" placeholder="搜索" value={q} onChange={e => setQ(e.target.value)}/>
          <button className="sb-icon-btn" aria-label="退出" onClick={() => ctx.openLegacy('logout')}><LogOut size={18}/></button>
        </div>
      </div>
    </aside>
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
      {ctx.page === 'toolbox' && <ToolboxPage ctx={ctx}/>}
      {ctx.page === 'notify' && <NotifyPage ctx={ctx}/>}
      {ctx.page === 'settings' && <SettingsPage ctx={ctx}/>}
    </div>
  </div>;
}
