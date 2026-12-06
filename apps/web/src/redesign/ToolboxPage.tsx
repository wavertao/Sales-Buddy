import React, {useEffect, useRef, useState} from 'react';
import {BookOpen,Brain,ChevronLeft,ChevronRight,ClipboardList,Database,Ellipsis,FolderKanban,FolderOpen,Layers,MessagesSquare,Presentation,ScanSearch,Search,Sparkles} from 'lucide-react';
import {type Ctx} from './context';
import {useIsMobile} from './context';
import {ToolCard} from './blocks';
import {MobileHeader} from './chrome';
import './toolbox.css';

export const TOOLS = [
  {id: 'spaces', name: '项目空间', icon: FolderKanban, desc: '以客户项目为单位汇总资料、待办与协同记录', meta: '项目资料 · 待办 · 协同记录'},
  {id: 'advisor', name: '赢单领航员', icon: Sparkles, desc: '定方向、识风险、递资源，围绕单个商机推进', meta: '仅关联具体商机'},
  {id: 'meetings', name: '关键会晤赋能', icon: Presentation, desc: '会前准备、素材匹配与会后纪要', meta: '会前准备 · 会后纪要'},
  {id: 'materials', name: '个人素材库', icon: FolderOpen, desc: '面客 PPT 与资料，按项目复用', meta: '面客 PPT · 资料库'},
  {id: 'knowledge', name: '储能知识库', icon: BookOpen, desc: '销售活动指引、案例与面客资料', meta: '活动指引 · 案例'},
  {id: 'stages', name: '阶段作战手册', icon: Layers, desc: 'S0—S8 的进入条件、关键活动与通过标准', meta: 'S0—S8 全阶段'},
  {id: 'memory', name: '记忆管理', icon: Brain, desc: '客户与项目的长期记忆、版本与校验', meta: '长期记忆 · 版本'},
  {id: 'crmData', name: '客户 360 / CRM 数据', icon: Database, desc: '客户、线索、商机、活动的集中回查', meta: '业务记录集中回查'},
  {id: 'p9', name: '投标全流程', icon: ClipboardList, desc: '投标计划、澄清、评审与提交检查', meta: '计划 · 澄清 · 评审'},
  {id: 'tender', name: '标书解析规则', icon: ScanSearch, desc: '维护审查清单、红线与解析规则', meta: '审查清单 · 规则配置'},
  {id: 'logs', name: '对话日志', icon: MessagesSquare, desc: '历史会话留痕与复盘', meta: '会话留痕 · 复盘'},
];

export function ToolboxPage({ctx}: {ctx: Ctx}) {
  const mobile = useIsMobile();
  const tools = TOOLS.filter(tool => ctx.user.role !== 'admin' || tool.id !== 'tender');
  if (!mobile) return <PcToolbox key={ctx.user.id} ctx={ctx} tools={tools}/>
  return <div className="sb-mcontent">
    <MobileHeader ctx={ctx} title="工具箱"/>
    <div className="sb-tools">
      {tools.map(tool => <ToolCard key={tool.id} tool={tool} onClick={() => ctx.openLegacy(tool.id)}/>)}
    </div>
  </div>;
}

const groups = [
  {id: 'workbench', title: '工作台', detail: '带数据的日常入口', tools: ['spaces', 'crmData', 'p9']},
  {id: 'playbook', title: '方法手册', detail: '按阶段照着做', tools: ['advisor', 'stages', 'meetings']},
  {id: 'library', title: '知识与记忆', detail: '查得到、记得住', tools: ['materials', 'knowledge', 'memory', 'logs', 'tender']},
];

type Tool = (typeof TOOLS)[number];

function readRecent(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function recordToolUsage(userId: string, role: string, page: string) {
  if (!TOOLS.some(tool => tool.id === page) || (page === 'tender' && role === 'admin')) return;
  const key = 'sb-toolbox-recent:' + userId;
  const recent = readRecent(key).filter(id => id !== page);
  try {
    localStorage.setItem(key, JSON.stringify([page, ...recent].slice(0, 4)));
  } catch {
    // The toolbox remains available with storage disabled.
  }
}

function PcToolbox({ctx, tools}: {ctx: Ctx; tools: Tool[]}) {
  const storageKey = 'sb-toolbox-recent:' + ctx.user.id;
  const [recent] = useState(() => readRecent(storageKey));
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const search = useRef<HTMLInputElement>(null);
  const toolById = new Map(tools.map(tool => [tool.id, tool]));
  const recentTools = recent.flatMap(id => toolById.get(id) ?? []);
  const searchTerm = query.trim().toLowerCase();
  const categories = groups.map(group => ({
    ...group,
    items: group.tools.flatMap(id => toolById.get(id) ?? []),
  }));
  const shown = categories
    .filter(group => category === 'all' || group.id === category)
    .map(group => ({
      ...group,
      items: group.items.filter(tool => [tool.name, tool.desc, tool.meta].some(field => field.toLowerCase().includes(searchTerm))),
    }))
    .filter(group => group.items.length);

  useEffect(() => {
    function focusSearch(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        search.current?.focus();
      }
    }
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, []);

  return <>
    <div className="sb-pcheader sb-toolbox-header">
      <div className="l">
        <button type="button" className="sb-icon-btn" aria-label="返回" onClick={() => ctx.setPage('home')}><ChevronLeft size={18}/></button>
        <h1>工具箱</h1>
        <span className="desc">销售工作所需的全部能力 · {tools.length} 个工具</span>
      </div>
      <button type="button" className="sb-icon-btn" aria-label="更多" onClick={ctx.openMenu}><Ellipsis size={18}/></button>
    </div>
    <div className="sb-toolbox-workspace">
      <div className="sb-toolbox-toolbar">
        <label className="sb-toolbox-search">
          <Search size={15}/>
          <input ref={search} type="search" aria-label="搜索工具" aria-keyshortcuts="Control+K Meta+K" placeholder="搜索工具，如「投标」「记忆」「素材」" value={query} onChange={event => {
            setQuery(event.target.value);
            setCategory('all');
          }}/>
          <kbd>⌘ / Ctrl K</kbd>
        </label>
        <div className="sb-toolbox-recent">
          <span>最近使用</span>
          {recentTools.length ? recentTools.map(tool => <button type="button" key={tool.id} onClick={() => ctx.openLegacy(tool.id)}><tool.icon size={12}/>{tool.name}</button>) : <small>暂无使用记录</small>}
        </div>
        <div className="sb-toolbox-categories" aria-label="工具分类" role="group">
          {[{id: 'all', title: '全部', items: tools}, ...categories].map(group => <button type="button" key={group.id} aria-pressed={category === group.id} onClick={() => setCategory(group.id)}>{group.title} {group.items.length}</button>)}
        </div>
      </div>
      {shown.length ? shown.map(group => <section key={group.id} className="sb-toolbox-group" aria-labelledby={'toolbox-' + group.id}>
        <div className="sb-toolbox-group-title">
          <h2 id={'toolbox-' + group.id}>{group.title}</h2><span>{group.items.length} 个 · {group.detail}</span>
        </div>
        <div className={'sb-toolbox-grid sb-toolbox-grid--' + group.id}>
          {group.items.map(tool => <button type="button" className="sb-toolbox-tool" key={tool.id} onClick={() => ctx.openLegacy(tool.id)}>
            <tool.icon className="sb-toolbox-tool-icon" size={group.id === 'workbench' ? 17 : 15}/>
            <b>{tool.name}</b>
            <ChevronRight className="sb-toolbox-tool-arrow" size={15}/>
            <small>{tool.desc}</small>
            {group.id === 'workbench' && <span className="sb-toolbox-tool-meta">
              {tool.meta.split(' · ').map(item => <span key={item}>{item}</span>)}
            </span>}
          </button>)}
        </div>
      </section>) : <p className="sb-toolbox-empty" role="status">没有找到匹配的工具</p>}
    </div>
  </>;
}
