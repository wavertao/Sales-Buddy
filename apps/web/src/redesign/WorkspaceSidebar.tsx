import React, {useState} from 'react';
import {Activity, Archive, X, BookOpen, ChevronDown, ChevronRight, ChevronUp, Compass, FolderKanban, LayoutGrid, MessageCircle, MessageSquare, PanelLeft, Plus, ScanSearch, Search, Settings, Shield, ShieldCheck, SlidersHorizontal} from 'lucide-react';
import {CueAvatar} from './blocks';
import {initials, useQuery} from './shared';
import {TOOLS} from './ToolboxPage';
import type {Any} from './types';

/** PC 功能栏（pen C17.13/14/1a 的 Feature Body）：小Cue / 对话 / 客户经营 / 项目空间 / 工具箱，去掉「待办」入口 */
const pcNav = [
  {id: 'home', label: '小Cue'},
  {id: 'chats', label: '对话', icon: MessageCircle},
  {id: 'crm', label: '客户经营', icon: Compass},
  {id: 'spaces', label: '项目空间', icon: FolderKanban},
  {id: 'toolbox', label: '工具箱', icon: LayoutGrid},
];

/** 缩略时间：今天显示时间、昨天显示「昨天」、更早显示 MM-DD */
function shortTime(v?: string) {
  if (!v) return '';
  const t = Date.parse(v);
  if (Number.isNaN(t)) return '';
  const now = new Date();
  const day = new Date(t);
  const sameDay = day.toDateString() === now.toDateString();
  if (sameDay) return String(day.getHours()).padStart(2, '0') + ':' + String(day.getMinutes()).padStart(2, '0');
  const yesterday = new Date(now.getTime() - 86400000);
  if (day.toDateString() === yesterday.toDateString()) return '昨天';
  return String(day.getMonth() + 1).padStart(2, '0') + '-' + String(day.getDate()).padStart(2, '0');
}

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
  const [showAdmin, setShowAdmin] = useState(true);
  const [showHistory, setShowHistory] = useState(true);
  const convs = useQuery<Any[]>(() => api('/conversations'), [user.id, page, chatId, historyVersion]);
  const [archiveNotice, setArchiveNotice] = useState<Any>(null);
  const [archiveError, setArchiveError] = useState('');
  const [archiveBusy, setArchiveBusy] = useState(false);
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
      convs.reload();
      onArchiveChange?.(row);
      setArchiveNotice(archive ? row : null);
    } catch (error) {
      setArchiveError(error instanceof Error ? error.message : '无法更新归档状态');
    } finally {
      setArchiveBusy(false);
    }
  }

  /** 聊天记录行（pen RguR4）：34 高 r8 pad[0,8] gap8，图标 14、标题 12.5、时间 9.5 */
  function historyRow(conversation: Any) {
    const title = conversation.title || '新的对话';
    const when = conversation.lastMessageAt || conversation.createdAt;
    const on = conversation.id === chatId;
    return <div key={conversation.id} className={'sb-history-row' + (on ? ' on' : '')}>
      <button type="button" className="sb-history-open" onClick={() => onOpenChat(conversation)}>
        <MessageSquare size={14}/>
        <span className="t">{title}</span>
        <time>{shortTime(when)}</time>
      </button>
      <button type="button" className="sb-history-archive" aria-label={'归档会话：' + title} title="归档会话" disabled={archiveBusy} onClick={() => void changeArchive(conversation, true)}>
        <Archive size={13}/>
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
          {pcNav.filter(item => item.id !== 'toolbox').map(item => <button key={item.id} aria-label={item.label} data-tooltip={item.label} className={'sb-feat' + (page === item.id ? ' on' : '')} onClick={() => onNavigate(item.id)}>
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
        {/* Feature Panel（pen Syu2z）：白卡 r14 1px 描边，header 40 高；本版按 pen 去掉「待办」入口 */}
        <div className={'sb-panel sb-panel--feature' + (showFeatures ? '' : ' is-folded')}>
          <div className="sb-panel-head">
            <span className="l"><LayoutGrid size={15}/>功能</span>
            <span className="sb-head-actions">
              <button className="mini" aria-label={showFeatures ? '收起功能' : '展开功能'} aria-expanded={showFeatures} onClick={() => setShowFeatures(!showFeatures)}>{showFeatures ? <ChevronDown size={15}/> : <ChevronRight size={15}/>}</button>
            </span>
          </div>
          {showFeatures && <nav className="sb-panel-body" aria-label="主导航">
            {pcNav.map(item => <button key={item.id} type="button" className={'sb-feat' + (page === item.id ? ' on' : '')} aria-current={page === item.id ? 'page' : undefined} onClick={() => onNavigate(item.id)}>
              {item.icon ? <item.icon size={16}/> : <CueAvatar size={18}/>}
              <span className="label">{item.label}</span>
            </button>)}
            {admin && <>
              <button type="button" className="sb-feat sb-feat--group" aria-expanded={showAdmin} onClick={() => setShowAdmin(!showAdmin)}><Shield size={16}/><span className="label">管理员</span>{showAdmin ? <ChevronDown size={14} className="chev"/> : <ChevronRight size={14} className="chev"/>}</button>
              {showAdmin && <div className="sb-admin-links" role="group" aria-label="管理菜单">{adminLinks.map(link => <button key={link.id} type="button" className={'sb-sub' + (page === link.id ? ' on' : '')} aria-current={page === link.id ? 'page' : undefined} onClick={() => onNavigate(link.id)}><link.icon size={14}/>{link.label}</button>)}</div>}
            </>}
          </nav>}
        </div>

        {/* History Panel（pen W3zp5）：白卡 r14；header 44 高，右侧 搜索 / 新建 / 收起 三枚 26 方钮 */}
        <div className={'sb-panel sb-history sb-panel--history' + (showHistory ? '' : ' is-folded')}>
          <div className="sb-panel-head">
            <span className="l"><MessageCircle size={14}/>聊天记录</span>
            <span className="sb-head-actions">
              <button type="button" className="mini keyed" aria-label="搜索聊天记录" title="搜索聊天记录" onClick={() => onNavigate('conversations')}><Search size={14}/></button>
              <button type="button" className="mini keyed primary" aria-label="新建普通对话" title="新建对话" onClick={onNewChat}><Plus size={14}/></button>
              <button type="button" className="mini keyed" aria-label={showHistory ? '收起聊天记录' : '展开聊天记录'} aria-expanded={showHistory} onClick={() => setShowHistory(!showHistory)}>{showHistory ? <ChevronUp size={15}/> : <ChevronDown size={15}/>}</button>
            </span>
          </div>
          {showHistory && <div className="list" role="navigation" aria-label="聊天记录">
            {(convs.data || []).slice(0, 12).map(historyRow)}
            {!convs.data?.length && <p className="sb-history-state">{convs.error ? '无法读取聊天记录' : convs.loading ? '正在读取聊天记录…' : '还没有会话'}</p>}
          </div>}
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
      <div role="status"><strong>已归档「{archiveNotice.title || '新的对话'}」</strong><small>可在聊天记录中筛选「已归档」找回</small></div>
      <button disabled={archiveBusy} onClick={() => void changeArchive(archiveNotice, false)}>取消归档</button>
      <button aria-label="关闭提示" onClick={() => setArchiveNotice(null)}><X size={15}/></button>
    </div>}
  </aside>;
}
