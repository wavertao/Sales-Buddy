import React,{useMemo,useRef,useState} from 'react';
import {Bell,ChevronLeft,ChevronRight,Compass,LayoutGrid,ListTodo,LogOut,MessageCircle,Plus,Search,Settings} from 'lucide-react';
import type {Any} from './types';
import {initials,useQuery} from './shared';
import {CueAvatar} from './blocks';
import {MobileHeader,MobileHomeHeader,MobileStatusBar} from './chrome';
import {useCueActions,useIsMobile,type Ctx} from './context';
import './redesign.css';
import {MobileHome,PcHome} from './HomePages';
import {MobileCrm,PcCrm} from './CrmPages';
import {MobileGoals,PcGoals} from './GoalPages';
import {ToolboxPage,TOOLS} from './ToolboxPage';
import {ChatListPage,ChatPage} from './ChatPages';
import {NotifyPage,SettingsPage} from './SidePages';

export type {Ctx} from './context';

export function RedesignApp({api, user, token, onLegacy, onRecord}: {api: Any; user: Any; token: string; onLegacy: (p: string) => void; onRecord: (r: Any) => void}) {
  const mobile = useIsMobile();
  const [page, setPage] = useState('home');
  const [crmTab, setCrmTab] = useState('customer');
  const [goalTab, setGoalTab] = useState('todos');
  const [chatId, setChatId] = useState<string | null>(null);
  const [chatTitle, setChatTitle] = useState('');
  const [quote, setQuote] = useState<Any>(null);
  const [drawer, setDrawer] = useState(false);
  const [menu, setMenu] = useState(false);
  const [toastText, setToastText] = useState('');
  const toastTimer = useRef<any>(null);

  function toast(t: string) {
    setToastText(t);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastText(''), 2200);
  }
  function openChat(id: string, title = '', q: Any = null) {
    setChatId(id || null);
    setChatTitle(title);
    setQuote(q);
    setPage('chat');
    setDrawer(false);
    setMenu(false);
  }
  function closeChat() { setChatId(null); setPage('chats'); }

  const ctx: Ctx = {
    api, user, token, page, setPage: (p) => { setPage(p); setDrawer(false); setMenu(false); },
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
      ? <div className="sb-mobile"><MobileShell ctx={ctx} nav={nav}/></div>
      : <PcShell ctx={ctx} nav={nav}/>}
    {drawer && <MobileDrawer ctx={ctx} nav={nav}/>}
    {menu && <>
      <div className="sb-overlay" onClick={() => setMenu(false)}/>
      <div className="sb-menu">
        <button onClick={() => { setMenu(false); onLegacy('knowledge'); }}><Search size={15}/>搜索知识库</button>
        <button onClick={() => { setMenu(false); setPage('settings'); }}><Settings size={15}/>设置</button>
        <button className="danger" onClick={() => { setMenu(false); onLegacy('logout'); }}><LogOut size={15}/>退出纵横</button>
      </div>
    </>}
    {toastText && <div className="sb-toast" role="status">{toastText}</div>}
  </div>;
}

function MobileShell({ctx, nav}: {ctx: Ctx; nav: Any[]}) {
  const active = ctx.page === 'chat' ? 'chats' : ctx.page;
  const showNav = ['home', 'chats', 'chat', 'crm', 'goals', 'toolbox'].includes(ctx.page);
  return <>
    <MobileStatusBar/>
    {ctx.page === 'home' && <MobileHome ctx={ctx}/>}
    {ctx.page === 'chats' && <ChatListPage ctx={ctx}/>}
    {ctx.page === 'chat' && <ChatPage ctx={ctx}/>}
    {ctx.page === 'crm' && <MobileCrm ctx={ctx}/>}
    {ctx.page === 'goals' && <MobileGoals ctx={ctx}/>}
    {ctx.page === 'toolbox' && <ToolboxPage ctx={ctx}/>}
    {ctx.page === 'notify' && <NotifyPage ctx={ctx}/>}
    {ctx.page === 'settings' && <SettingsPage ctx={ctx}/>}
    {showNav && <nav className="sb-mnav" aria-label="主导航">
      {nav.map(item => <button key={item.id} aria-current={active === item.id ? 'page' : undefined} onClick={() => ctx.setPage(item.id)}>
        {item.cue ? <CueAvatar size={24}/> : <item.icon size={17}/>}
        <span>{item.label}</span>
      </button>)}
    </nav>}
  </>;
}

function MobileDrawer({ctx, nav}: {ctx: Ctx; nav: Any[]}) {
  const convs = useQuery(() => ctx.api('/conversations'), []);
  const [q, setQ] = useState('');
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
      <div className="sep" style={{marginTop: 8}}/>
      <div className="label">近期对话</div>
      <div className="sessions">
        {rows.slice(0, 8).map((c: Any) => <button key={c.id} className={c.id === ctx.chatId ? 'on' : ''} onClick={() => ctx.openChat(c.id, c.title)}>{c.title || '新的对话'}</button>)}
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

function PcShell({ctx, nav}: {ctx: Ctx; nav: Any[]}) {
  const [collapsed, setCollapsed] = useState(false);
  const convs = useQuery(() => ctx.api('/conversations'), []);
  const tools = TOOLS;
  return <div className="sb-pc">
    <aside className={'sb-pcsb' + (collapsed ? ' collapsed' : '')} aria-label="侧边栏">
      <div className="sb-brand">
        <span className="logo"><span style={{fontSize: 17, fontWeight: 700}}>纵</span></span>
        {!collapsed && <span className="word"><b>纵横</b><span>SALESBUDDY</span></span>}
        <button className="fold" aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'} onClick={() => setCollapsed(!collapsed)}><ChevronLeft size={16} style={{transform: collapsed ? 'rotate(180deg)' : 'none'}}/></button>
      </div>
      {collapsed
        ? <>
          <div className="sb-panel" style={{width: 48, padding: 6}}>
            {nav.map(item => <button key={item.id} aria-label={item.label} className={'sb-feat' + (ctx.page === item.id ? ' on' : '')} style={{justifyContent: 'center', padding: 0, width: 36, height: 36, margin: '0 auto'}} onClick={() => ctx.setPage(item.id)}>
              {item.cue ? <CueAvatar size={18}/> : <item.icon size={18}/>}
            </button>)}
          </div>
          <div className="sb-panel" style={{width: 48, padding: 6}}>
            <button className="sb-feat" style={{justifyContent: 'center', padding: 0, width: 36, height: 36, margin: '0 auto'}} aria-label="新对话" onClick={() => ctx.setPage('chats')}><Plus size={18}/></button>
            <button className="sb-feat" style={{justifyContent: 'center', padding: 0, width: 36, height: 36, margin: '0 auto'}} aria-label="聊天记录" onClick={() => ctx.setPage('chats')}><MessageCircle size={18}/></button>
          </div>
          <div style={{flex: 1}}/>
          <button className="sb-user" style={{width: 44, justifyContent: 'center', padding: 0, margin: '0 auto'}} aria-label={ctx.user.name} onClick={() => ctx.setPage('settings')}>
            <span className="sb-avatar sm" style={{background: 'var(--sb-primary)'}}>{initials(ctx.user.name)}</span>
          </button>
        </>
        : <>
          <div className="sb-panel">
            <div className="sb-panel-head">
              <span className="l"><LayoutGrid size={15}/>功能</span>
              <button className="mini" aria-label="收起"><ChevronRight size={15} style={{transform: 'rotate(-90deg)'}}/></button>
            </div>
            <div className="sb-panel-body">
              {nav.map(item => <button key={item.id} className={'sb-feat' + (ctx.page === item.id ? ' on' : '')} onClick={() => ctx.setPage(item.id)}>
                {item.cue ? <CueAvatar size={18}/> : <item.icon size={16}/>}
                {item.label}
                {item.id === 'toolbox' && <ChevronRight size={14} className="chev"/>}
              </button>)}
              {tools.map(t => <button key={t.id} className="sb-sub" onClick={() => ctx.openLegacy(t.id)}><t.icon size={14}/>{t.name}</button>)}
            </div>
          </div>
          <div className="sb-panel sb-history">
            <div className="sb-panel-head">
              <span className="l"><MessageCircle size={14}/>聊天记录</span>
              <span style={{display: 'flex', gap: 6}}>
                <button className="mini" aria-label="新对话" onClick={() => ctx.setPage('chats')}><Plus size={14}/></button>
                <button className="mini" aria-label="收起"><ChevronRight size={15} style={{transform: 'rotate(-90deg)'}}/></button>
              </span>
            </div>
            <button className="main" onClick={() => ctx.setPage('chats')}><MessageCircle size={14}/>主聊天</button>
            <div className="divider"><i/></div>
            <div className="grouplabel">旁聊</div>
            <div className="list">
              {(convs.data || []).slice(0, 12).map((c: Any) => <button key={c.id} className={c.id === ctx.chatId ? 'on' : ''} onClick={() => ctx.openChat(c.id, c.title)}>
                <span>{c.title || '新的对话'}</span><time>{new Date(c.lastMessageAt || c.createdAt).toLocaleDateString('zh-CN', {month: 'numeric', day: 'numeric'})}</time>
              </button>)}
              {!convs.data?.length && <p style={{fontSize: 12, color: 'var(--sb-text-2)', padding: 8}}>还没有会话</p>}
            </div>
          </div>
          <button className="sb-user" onClick={() => ctx.setPage('settings')}>
            <span className="sb-avatar sm" style={{background: 'var(--sb-primary)'}}>{initials(ctx.user.name)}</span>
            <span className="t"><b>{ctx.user.name}</b><small>{ctx.user.role === 'admin' ? '管理员' : '销售'}</small></span>
            <Settings size={16} style={{marginLeft: 'auto', color: 'var(--sb-text-2)'}}/>
          </button>
        </>}
    </aside>
    <div className="sb-main">
      {ctx.page === 'home' && <PcHome ctx={ctx}/>}
      {ctx.page === 'chat' && <ChatPage ctx={ctx}/>}
      {ctx.page === 'chats' && <ChatListPage ctx={ctx}/>}
      {ctx.page === 'crm' && <PcCrm ctx={ctx}/>}
      {ctx.page === 'goals' && <PcGoals ctx={ctx}/>}
      {ctx.page === 'toolbox' && <ToolboxPage ctx={ctx}/>}
      {ctx.page === 'notify' && <NotifyPage ctx={ctx}/>}
      {ctx.page === 'settings' && <SettingsPage ctx={ctx}/>}
    </div>
  </div>;
}
