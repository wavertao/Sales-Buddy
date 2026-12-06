import React, {useState} from 'react';
import {Activity, Archive, ArchiveRestore, X, BookOpen, ChevronDown, ChevronRight, Compass, LayoutGrid, ListTodo, MessageCircle, PanelLeft, Plus, ScanSearch, Settings, Shield, ShieldCheck, SlidersHorizontal} from 'lucide-react';
import {CueAvatar} from './blocks';
import {initials, useQuery} from './shared';
import {TOOLS} from './ToolboxPage';
import type {Any} from './types';

const nav = [
  {id: 'home', label: '小Cue'},
  {id: 'crm', label: '客户经营', icon: Compass},
  {id: 'goals', label: '待办', icon: ListTodo},
  {id: 'toolbox', label: '工具箱', icon: LayoutGrid},
];

export const adminLinks = [
  {id: 'navigatorKnowledge', label: '赢单领航员知识库', icon: BookOpen},
  {id: 'tender', label: '标书解析规则', icon: ScanSearch},
  {id: 'settings', label: '管理员设置', icon: Settings},
  {id: 'runs', label: '执行与MCP日志', icon: Activity},
  {id: 'scenarios', label: '场景控制台', icon: SlidersHorizontal},
  {id: 'evaluations', label: '验收用例', icon: ShieldCheck},
];

const collapseKey = 'sb-sidebar-collapsed';

export type WorkspaceSidebarActions = {
  onNavigate: (page: string) => void;
  onNewChat: () => void;
  onOpenChat: (conversation: Any) => void;
  onArchiveChange?: (conversation: Any) => void;
  extras?: React.ReactNode;
};

export function WorkspaceSidebar({api, user, page, chatId, historyVersion, onNavigate, onNewChat, onOpenChat, onArchiveChange, extras}: WorkspaceSidebarActions & {
  api: (path: string, options?: Any) => Promise<Any>;
  user: Any;
  page: string;
  chatId?: string;
  historyVersion?: number;
}) {
  const admin = user.role === 'admin';
  const tools = TOOLS.filter(tool => !admin || tool.id !== 'tender');
  const [collapsed, setCollapsed] = useState(() => sessionStorage.getItem(collapseKey) === 'true');
  const [showFeatures, setShowFeatures] = useState(true);
  const [showTools, setShowTools] = useState(false);
  const [showAdmin, setShowAdmin] = useState(true);
  const [showHistory, setShowHistory] = useState(true);
  const convs = useQuery<Any[]>(() => api('/conversations'), [user.id, page, chatId, historyVersion]);
  const [showArchived, setShowArchived] = useState(false);
  const [archiveNotice, setArchiveNotice] = useState<Any>(null);
  const [archiveError, setArchiveError] = useState('');
  const [archiveBusy, setArchiveBusy] = useState(false);
  const archived = useQuery<Any[]>(() => showArchived ? api('/conversations?archived=true') : Promise.resolve([]), [user.id, showArchived]);
  const inChat = ['conversations', 'generalChat', 'chats', 'chat'].includes(page);
  const toolboxActive = page === 'toolbox' || tools.some(tool => tool.id === page);
  const adminActive = adminLinks.some(link => link.id === page);

  function changeCollapse(next: boolean) {
    setCollapsed(next);
    sessionStorage.setItem(collapseKey, String(next));
  }

  async function changeArchive(conversation: Any, archive: boolean) {
    setArchiveBusy(true);
    setArchiveError('');
    try {
      const updated = await api('/conversations/' + encodeURIComponent(conversation.id) + '/archive', {
        method: 'PATCH',
        body: {archived: archive},
      });
      const row = {...conversation, archivedAt: updated.archivedAt};
      convs.setData((items: Any[] | null) => archive
        ? (items || []).filter(item => item.id !== row.id)
        : [...(items || []).filter(item => item.id !== row.id), row].sort((a, b) => Date.parse(b.lastMessageAt || b.createdAt) - Date.parse(a.lastMessageAt || a.createdAt)));
      archived.setData((items: Any[] | null) => archive
        ? [row, ...(items || []).filter(item => item.id !== row.id)]
        : (items || []).filter(item => item.id !== row.id));
      convs.reload();
      archived.reload();
      onArchiveChange?.(row);
      setArchiveNotice(archive ? row : null);
    } catch (error) {
      setArchiveError(error instanceof Error ? error.message : '无法更新归档状态');
    } finally {
      setArchiveBusy(false);
    }
  }

  function historyRow(conversation: Any, isArchived: boolean) {
    const title = conversation.title || '新的对话';
    const action = isArchived ? '取消归档' : '归档会话';
    return <div key={conversation.id} className={'sb-history-row' + (conversation.id === chatId ? ' on' : '')}>
      <button className="sb-history-open" onClick={() => onOpenChat(conversation)}>
        <span>{title}</span><time>{new Date(conversation.lastMessageAt || conversation.createdAt).toLocaleDateString('zh-CN', {month: 'numeric', day: 'numeric'})}</time>
      </button>
      <button className="sb-history-archive" aria-label={action + '：' + title} title={action} disabled={archiveBusy} onClick={() => void changeArchive(conversation, !isArchived)}>
        {isArchived ? <ArchiveRestore size={14}/> : <Archive size={14}/>}
      </button>
    </div>;
  }

  return <aside className={'sb-root sb-pcsb' + (collapsed ? ' collapsed' : '')} aria-label="侧边栏">
    <div className="sb-brand">
      <img className="sb-brand-mark" src="/sales-buddy-mark.svg" alt={collapsed ? '纵横' : ''}/>
      {!collapsed && <span className="word"><b>纵横</b><span>SALESBUDDY</span></span>}
      <button className="fold" aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'} aria-expanded={!collapsed} onClick={() => changeCollapse(!collapsed)}>
        <PanelLeft size={16}/>
      </button>
    </div>
    {collapsed
      ? <>
        <nav className="sb-panel sb-rail" aria-label="主导航">
          {nav.map(item => <button key={item.id} aria-label={item.label} data-tooltip={item.label} className={'sb-feat' + (page === item.id || item.id === 'toolbox' && toolboxActive ? ' on' : '')} onClick={() => onNavigate(item.id)}>
            {item.icon ? <item.icon size={18}/> : <CueAvatar size={18}/>}
          </button>)}
          {admin && <button className={'sb-feat' + (adminActive ? ' on' : '')} aria-label="管理员" data-tooltip="管理员" onClick={() => {setShowFeatures(true); setShowAdmin(true); changeCollapse(false);}}><Shield size={18}/></button>}
        </nav>
        <div className="sb-panel sb-rail">
          <button className={'sb-feat' + (inChat ? ' on' : '')} aria-label="聊天记录" data-tooltip="聊天记录" onClick={() => onNavigate('conversations')}><MessageCircle size={18}/></button>
          <button className="sb-feat" aria-label="新建普通对话" data-tooltip="新建对话" onClick={onNewChat}><Plus size={18}/></button>
        </div>
        <button className="sb-user" aria-label={user.name} data-tooltip={user.name} onClick={() => onNavigate('preferences')}>
          <span className="sb-avatar sm">{initials(user.name)}</span>
        </button>
      </>
      : <>
        <div className="sb-panel">
          <div className="sb-panel-head">
            <span className="l"><LayoutGrid size={15}/>功能</span>
            <button className="mini" aria-label={showFeatures ? '收起功能' : '展开功能'} aria-expanded={showFeatures} onClick={() => setShowFeatures(!showFeatures)}>{showFeatures ? <ChevronDown size={15}/> : <ChevronRight size={15}/>}</button>
          </div>
          <nav hidden={!showFeatures} className="sb-panel-body" aria-label="主导航">
            {nav.map(item => item.id === 'toolbox'
              ? <div key={item.id} className={'sb-toolbox-row' + (page === item.id ? ' on' : '')}>
                <button className="sb-feat" aria-current={page === item.id ? 'page' : undefined} onClick={() => onNavigate(item.id)}><LayoutGrid size={16}/>{item.label}</button>
                <button className="sb-disclose" aria-label={showTools ? '收起工具箱菜单' : '展开工具箱菜单'} aria-expanded={showTools} onClick={() => setShowTools(!showTools)}>{showTools ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}</button>
                </div>
              : <button key={item.id} className={'sb-feat' + (page === item.id ? ' on' : '')} aria-current={page === item.id ? 'page' : undefined} onClick={() => onNavigate(item.id)}>
                {item.icon ? <item.icon size={16}/> : <CueAvatar size={18}/>}
                {item.label}
                </button>)}
            {showTools && tools.map(tool => <button key={tool.id} className={'sb-sub' + (page === tool.id ? ' on' : '')} aria-current={page === tool.id ? 'page' : undefined} onClick={() => onNavigate(tool.id)}><tool.icon size={14}/>{tool.name}</button>)}
            {admin && <>
              <button className="sb-feat" aria-expanded={showAdmin} onClick={() => setShowAdmin(!showAdmin)}><Shield size={16}/>管理员{showAdmin ? <ChevronDown size={14} className="chev"/> : <ChevronRight size={14} className="chev"/>}</button>
              {showAdmin && <div className="sb-admin-links" role="group" aria-label="管理菜单">{adminLinks.map(link => <button key={link.id} className={'sb-sub' + (page === link.id ? ' on' : '')} aria-current={page === link.id ? 'page' : undefined} onClick={() => onNavigate(link.id)}><link.icon size={14}/>{link.label}</button>)}</div>}
            </>}
          </nav>
        </div>
        <div className={'sb-panel sb-history' + (showHistory ? '' : ' is-folded')}>
          <div className="sb-panel-head">
            <span className="l"><MessageCircle size={14}/>聊天记录</span>
            <span className="sb-history-actions">
              <button className="mini sb-new-chat" aria-label="新建普通对话" title="新建对话" onClick={onNewChat}><Plus size={14}/></button>
              <button className="mini" aria-label={showHistory ? '收起聊天记录' : '展开聊天记录'} aria-expanded={showHistory} onClick={() => setShowHistory(!showHistory)}>{showHistory ? <ChevronDown size={15}/> : <ChevronRight size={15}/>}</button>
            </span>
          </div>
          {showHistory && <>
            <button className={'main' + (inChat && !chatId ? ' on' : '')} onClick={() => onNavigate('conversations')}><MessageCircle size={14}/>主聊天</button>
            <div className="divider"><i/></div>
            <div className="grouplabel">旁聊</div>
            <div className="list">
              {(convs.data || []).slice(0, 12).map((c: Any) => historyRow(c, false))}
              {!convs.data?.length && <p className="sb-history-state">{convs.error ? '无法读取聊天记录' : convs.loading ? '正在读取聊天记录…' : '还没有会话'}</p>}
            </div>
            <button className="main sb-archive-toggle" aria-expanded={showArchived} onClick={() => setShowArchived(!showArchived)}>
              <Archive size={14}/>归档{showArchived ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
            </button>
            {showArchived && <div className="list sb-archived-list">
              {(archived.data || []).map((c: Any) => historyRow(c, true))}
              {!archived.data?.length && <p className="sb-history-state">{archived.error ? '无法读取归档' : archived.loading ? '正在读取归档…' : '还没有归档会话'}</p>}
            </div>}
          </>}
        </div>
        {extras}
        <button className="sb-user" onClick={() => onNavigate('preferences')}>
          <span className="sb-avatar sm">{initials(user.name)}</span>
          <span className="t"><b>{user.name}</b></span>
          <Settings size={16} className="sb-user-settings"/>
        </button>
      </>}
    {archiveError && <p role="alert" className="sb-archive-notice">{archiveError}<button aria-label="关闭提示" onClick={() => setArchiveError('')}><X size={15}/></button></p>}
    {archiveNotice && !archiveError && <div className="sb-archive-notice">
      <Archive size={18}/>
      <div role="status"><strong>已归档「{archiveNotice.title || '新的对话'}」</strong><small>已从会话列表移入「归档」，可随时找回</small></div>
      <button disabled={archiveBusy} onClick={() => void changeArchive(archiveNotice, false)}>取消归档</button>
      <button aria-label="关闭提示" onClick={() => setArchiveNotice(null)}><X size={15}/></button>
    </div>}
  </aside>;
}
