import React, {useEffect, useRef, useState} from 'react';
import {SbSearch} from './SearchField';
import {BookOpen,Brain,ChevronRight,ClipboardList,Compass,FolderKanban,FolderOpen,Map as MapIcon,MessagesSquare,Mic,Presentation,ScanSearch,Search,UsersRound} from 'lucide-react';
import {type Ctx} from './context';
import {useIsMobile} from './context';
import {ToolCard} from './blocks';
import {MobileHeader,PcPageHeader} from './chrome';
import './toolbox.css';

export const TOOLS = [
  {id: 'spaces', name: '项目空间', icon: FolderKanban, desc: '以客户项目为单位汇总资料、待办与协同记录', meta: '项目资料 · 待办 · 协同记录'},
  {id: 'advisor', name: '赢单领航员', icon: Compass, desc: '定方向、识风险、递资源，围绕单个商机推进', meta: '仅关联具体商机'},
  {id: 'meetings', name: '关键会晤赋能', icon: Presentation, desc: '会前准备、素材匹配与会后纪要', meta: '会前准备 · 会后纪要'},
  {id: 'materials', name: '个人素材库', icon: FolderOpen, desc: '面客 PPT 与资料，按项目复用', meta: '面客 PPT · 资料库'},
  {id: 'knowledge', name: '储能知识库', icon: BookOpen, desc: '销售活动指引、案例与面客资料', meta: '活动指引 · 案例'},
  {id: 'stages', name: '阶段作战手册', icon: MapIcon, desc: 'S0—S8 的进入条件、关键活动与通过标准', meta: 'S0—S8 全阶段'},
  {id: 'memory', name: '记忆管理', icon: Brain, desc: '客户与项目的长期记忆、版本与校验', meta: '长期记忆 · 版本'},
  {id: 'crmData', name: '客户 360 数据', icon: UsersRound, desc: '客户、线索、商机、活动的集中回查', meta: '业务记录集中回查'},
  {id: 'p9', name: '投标全流程', icon: ClipboardList, desc: '投标计划、澄清、评审与提交检查', meta: '计划 · 澄清 · 评审'},
  {id: 'tender', name: '标书解析规则', icon: ScanSearch, desc: '维护审查清单、红线与解析规则', meta: '审查清单 · 规则配置'},
  {id: 'logs', name: '对话日志', icon: MessagesSquare, desc: '历史会话留痕与复盘', meta: '会话留痕 · 复盘'},
];

export function ToolboxPage({ctx}: {ctx: Ctx}) {
  const mobile = useIsMobile();
  const tools = TOOLS.filter(tool => ctx.user.role !== 'admin' || tool.id !== 'tender');
  if (!mobile) return <PcToolbox key={ctx.user.id} ctx={ctx} tools={tools}/>
  return <MobileToolbox ctx={ctx} tools={tools}/>;
}

/** C13.5 工具箱（a1KOb）：标题 / 搜索框（带麦克风）/ 最近使用 / 分类 chips / 三组工具卡 */
function MobileToolbox({ctx, tools}: {ctx: Ctx; tools: Tool[]}) {
  const storageKey = 'sb-toolbox-recent:' + ctx.user.id;
  const [recent] = useState(() => readRecent(storageKey));
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const toolById = new Map(tools.map(tool => [tool.id, tool]));
  const recentTools = recent.flatMap(id => toolById.get(id) ?? []).slice(0, 3);
  const term = query.trim().toLowerCase();
  const matches = (tool: Tool) => !term || (tool.name + tool.desc).toLowerCase().includes(term);
  const sections = groups
    .map(group => ({...group, items: group.tools.flatMap(id => toolById.get(id) ?? []).filter(matches)}))
    .filter(group => (category === 'all' || group.id === category) && group.items.length);
  const open = (tool: Tool) => ctx.openLegacy(tool.id);
  const total = tools.filter(matches).length;

  /* 工作台用大卡（带摘要胶囊）；方法手册用中卡（箭头在标题行）；知识与记忆用扁条目 */
  function card(group: (typeof groups)[number], tool: Tool) {
    if (group.id === 'workbench') {
      return <button key={tool.id} type="button" className="tbx-card tbx-card--lg" onClick={() => open(tool)}>
        <span className="tbx-card__head"><tool.icon size={17}/><b>{tool.name}</b><ChevronRight size={14}/></span>
        <span className="tbx-card__desc">{tool.desc}</span>
        <span className="tbx-card__meta">{tool.meta.split(' · ').map((item, index) => <span key={item} className={index === 0 ? 'on' : ''}>{item}</span>)}</span>
      </button>;
    }
    if (group.id === 'library') {
      return <button key={tool.id} type="button" className="tbx-item" onClick={() => open(tool)}>
        <tool.icon size={16}/>
        <span className="tbx-item__txt"><b>{tool.name}</b><small>{tool.desc}</small></span>
        <ChevronRight size={13}/>
      </button>;
    }
    return <button key={tool.id} type="button" className="tbx-card tbx-card--md" onClick={() => open(tool)}>
      <span className="tbx-card__head"><tool.icon size={16}/><b>{tool.name}</b><ChevronRight size={13}/></span>
      <span className="tbx-card__desc">{tool.desc}</span>
    </button>;
  }

  return <div className="sb-mcontent sb-toolbox-m">
    <MobileHeader ctx={ctx} title="工具箱"/>

    {/* 搜索框 XdYzk：40 高 r10 $crm-card 1px 描边 pad[0,12] gap8，左 search 15 / 右 mic 14 */}
    <div className="tbx-search">
      <Search size={15}/>
      <input aria-label="搜索工具" placeholder="搜索工具，如「投标」「记忆」" value={query} onChange={e => setQuery(e.target.value)}/>
      <button type="button" className="tbx-search__mic" aria-label="语音搜索" onClick={() => ctx.toast('语音搜索即将开放')}><Mic size={14}/></button>
    </div>

    {/* 最近使用 ESyhn：26 高胶囊，r999 1px 描边 pad[0,9] gap4，图标 12 / 文字 10.5 */}
    {recentTools.length > 0 && <div className="tbx-recent" aria-label="最近使用">
      {recentTools.map(tool => <button key={tool.id} type="button" className="tbx-recent__chip" onClick={() => open(tool)}>
        <tool.icon size={12}/><span>{tool.name}</span>
      </button>)}
    </div>}

    {/* 分类 v1shfX：28 高胶囊 pad[0,10]，选中 $crm-primary-light + 主色 600 */}
    <div className="tbx-cats" role="group" aria-label="工具分类">
      {[{id: 'all', title: '全部', count: total}, ...groups.map(group => ({id: group.id, title: group.title, count: group.tools.flatMap(id => toolById.get(id) ?? []).filter(matches).length}))]
        .map(item => <button key={item.id} type="button" aria-pressed={category === item.id} className={'tbx-cat' + (category === item.id ? ' on' : '')} onClick={() => setCategory(item.id)}>
          {item.title}{item.id === 'all' ? ' ' + item.count : ''}
        </button>)}
    </div>

    {sections.map(group => <section key={group.id} className="tbx-group" aria-labelledby={'m-toolbox-' + group.id}>
      <div className="tbx-group__head">
        <h2 id={'m-toolbox-' + group.id}>{group.title}</h2>
        <span>{group.items.length} 个 · {group.detail}</span>
      </div>
      <div className={'tbx-group__body tbx-group__body--' + group.id}>{group.items.map(tool => card(group, tool))}</div>
    </section>)}
    {!sections.length && <p className="sb-empty" role="status">没有找到匹配的工具</p>}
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
    <PcPageHeader ctx={ctx} title="工具箱" description={`销售工作所需的全部能力 · ${tools.length} 个工具`} className="sb-toolbox-header"/>
    <div className="sb-toolbox-workspace">
      <div className="sb-toolbox-toolbar">
        <SbSearch fieldClassName="sb-toolbox-search" label="搜索工具" value={query} placeholder="搜索工具，如「投标」「记忆」「素材」" inputRef={search}
          onChange={value => { setQuery(value); setCategory('all'); }}/>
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
