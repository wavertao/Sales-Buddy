import {stages} from '../../../packages/contracts';
import React,{useEffect,useState} from 'react';
import {ArchiveRestore,FolderKanban,Blocks,ClipboardList,ScanSearch,BookOpen,Brain,Building2,CalendarDays,ChevronRight,FolderOpen,Layers2,ListTodo,MessagesSquare,Presentation,Search,Sparkles,Users} from 'lucide-react';
import cueImage from '../../../designs/assets/xiao-cue/xiao-cue-v1.png';
import {PcSubpageHeader} from './redesign/chrome';
import {useIsMobile} from './redesign/context';
type Any=any;
export function WorkspaceNavigation({page,onNavigate,mobile=false}:Any){
 const active=page==='spaces'?'spaces':['crmList','crmData','crm'].includes(page)?'crm':page==='home'?'home':'toolbox';
 return <nav className={mobile?'mobile-bottom-nav':'workspace-primary-nav'} aria-label={mobile?'移动端主导航':'主导航'}>{[['home','小Cue',null],['spaces','项目空间',FolderKanban],['crm','客户空间',Building2],['toolbox','工具箱',Blocks]].map(([id,label,Icon]:Any)=><button key={id} aria-current={active===id?'page':undefined} className={active===id?'selected':''} onClick={()=>onNavigate(id)}>{Icon?<Icon size={mobile?21:19}/>:<img src={cueImage} alt=""/>}<span>{label}</span></button>)}</nav>;
}
export function ConversationHub({api,onOpen,onStart,onNew,historyVersion,onArchiveChange,onBack,onNotifications,onMore}:Any){
 const mobile=useIsMobile();
 const [rows,setRows]=useState<Any[]>([]),[objects,setObjects]=useState<Any[]>([]),[query,setQuery]=useState(''),[error,setError]=useState('');
 const [archived,setArchived]=useState(false),[loading,setLoading]=useState(true),[restoring,setRestoring]=useState(false);
 useEffect(()=>{
  let active=true;
  setLoading(true);
  setError('');
  void api(archived?'/conversations?archived=true':'/conversations')
   .then((r:Any[])=>{if(active)setRows(r);})
   .catch((e:Error)=>{if(active){setRows([]);setError(e.message);}})
   .finally(()=>{if(active)setLoading(false);});
  return()=>{active=false;};
 },[archived,historyVersion]);
 useEffect(()=>{let active=true;const t=setTimeout(()=>void api('/objects/search?q='+encodeURIComponent(query)).then((r:Any[])=>{if(active)setObjects(r);}).catch((e:Error)=>{if(active)setError(e.message);}),200);return()=>{active=false;clearTimeout(t);};},[query]);

 async function restore(c:Any){
  setRestoring(true);
  try{
   const updated=await api('/conversations/'+encodeURIComponent(c.id)+'/archive',{method:'PATCH',body:{archived:false}});
   setRows(items=>items.filter(item=>item.id!==c.id));
   onArchiveChange?.({...c,archivedAt:updated.archivedAt});
  }catch(e){setError(e instanceof Error?e.message:'无法取消归档');}
  finally{setRestoring(false);}
 }

 return <div className="workspace-hub">
  {mobile
    ? <div className="cue-page-heading"><h1>对话</h1><button className="cue-soft" onClick={onNew}>新对话</button></div>
    : <PcSubpageHeader title="对话" className="hub-subheader" onBack={onBack} onNotifications={onNotifications} onMore={onMore}
        actions={<button className="cue-soft" onClick={onNew}>新对话</button>}/>}
  <p className="hub-subtitle">普通对话自由交流，赢单领航员聚焦具体商机。</p>
  {error&&<p role="alert">{error}</p>}
  <label className="hub-search"><Search size={18}/><input aria-label="搜索对话关联项目" placeholder="搜索客户、线索或商机" value={query} onChange={e=>setQuery(e.target.value)}/></label>
  {query&&<section aria-label="匹配项目">{objects.map(o=><button className="hub-list-row" key={o.id} onClick={()=>onStart(o)}><span><b>{o.name}</b><small>{o.type==='customer'?'客户':o.type==='lead'?'线索':'商机'} · {o.id}</small></span><ChevronRight size={16}/></button>)}</section>}
  <div className="hub-history-heading">
   <h2>最近会话</h2>
   <select aria-label="会话状态" value={archived?'archived':'active'} disabled={restoring} onChange={e=>{setLoading(true);setArchived(e.target.value==='archived');}}>
    <option value="active">未归档</option><option value="archived">已归档</option>
   </select>
  </div>
  {loading?<p className="hub-empty" role="status">正在读取会话…</p>:rows.length?rows.map(c=>{
   const title=c.title||'新的对话';
   return <div className="hub-history-row" key={c.id}>
    <button className="hub-list-row" onClick={()=>onOpen(c)}><MessagesSquare size={19}/><span><b>{title}</b><small>{c.kind==='navigator'&&<span className="navigator-conversation-badge">赢单领航员</span>}{c.scope?.objectId||'普通对话'} · {new Date(c.lastMessageAt||c.createdAt).toLocaleDateString('zh-CN',{timeZone:'Asia/Shanghai'})}</small>{c.kind==='navigator'&&c.navigatorContext&&<span className="hub-navigator-context"><span>商机：{c.navigatorContext.opportunityName} <i>{c.navigatorContext.opportunityId}</i></span><span>客户：{c.navigatorContext.customerName} <i>{c.navigatorContext.customerId}</i></span></span>}</span><ChevronRight size={16}/></button>
    {archived&&<button className="cue-soft" disabled={restoring} aria-label={'取消归档：'+title} onClick={()=>void restore(c)}><ArchiveRestore size={16}/>取消归档</button>}
   </div>;
  }):!error&&<p className="hub-empty">{archived?'还没有已归档的会话。':'还没有会话，点击“新对话”开始交流。'}</p>}
  {!loading&&!archived&&!query&&!rows.length&&objects.slice(0,4).map(o=><button key={o.id} className="hub-list-row" onClick={()=>onStart(o)}><span>{o.name}</span><ChevronRight size={16}/></button>)}
 </div>;
}
const customerMenus=[['customer','客户',Building2],['lead','线索',Search],['opportunity','商机',Layers2],['activity','商务活动',CalendarDays]] as const;
export function CustomerOperations({onList,onNavigator}:Any){return <div className="workspace-hub customer-operations"><NavigatorFloatingButton onClick={onNavigator}/><h1>客户空间</h1><p className="hub-subtitle">从客户关系到项目推进，查看你的业务记录。</p><div className="workspace-tools customer-operation-menu">{customerMenus.map(([type,label,Icon])=><button key={type} onClick={()=>onList(type)}><Icon size={23}/><span>{label}</span><ChevronRight size={16}/></button>)}</div></div>;}
export function MobileProjects({api,type,onRecord,onOpen,onNavigator,onBack,onSnapshot,reloadKey}:Any){
 const [query,setQuery]=useState(''),[page,setPage]=useState(0),[data,setData]=useState<Any>({records:[],total:0}),[error,setError]=useState(''),[loading,setLoading]=useState(true);const label=customerMenus.find(m=>m[0]===type)?.[1]||'业务';
 useEffect(()=>{
  let active=true;
  setLoading(true);
  setError('');
  onSnapshot?.({kind:'loading',query});
  const timer=setTimeout(()=>void api('/crm/'+type+'?cursor='+page*30+'&q='+encodeURIComponent(query))
   .then((r:Any)=>{if(active){setData(r);onSnapshot?.({kind:'list',query,data:r});}})
   .catch((e:Error)=>{if(active){setError(e.message);onSnapshot?.({kind:'unavailable',query});}})
   .finally(()=>{if(active)setLoading(false);}),200);
  return()=>{active=false;clearTimeout(timer);};
 },[type,query,page,onSnapshot,reloadKey]);
 return <div className="workspace-hub mobile-projects customer-record-list"><NavigatorFloatingButton onClick={onNavigator}/><button className="customer-list-back" aria-label="返回客户空间" onClick={onBack}>← 返回客户空间</button><h1>{label}列表</h1><label className="hub-search"><Search size={18}/><input aria-label={'筛选'+label} placeholder="搜索名称或编号" value={query} onChange={e=>{setQuery(e.target.value);setPage(0);}}/></label>{error&&<p role="alert">{error}</p>}{loading?<p role="status">正在读取{label}…</p>:data.records.map((r:Any)=><article className="mobile-project-card" key={r.id}><button onClick={()=>onRecord(r)}><b>{r.name}</b><small>{r.id}{r.stage?' · '+(stages.find(s=>s.id===r.stage)?r.stage+' - '+stages.find(s=>s.id===r.stage)!.name:r.stage):''}</small><p>{r.description||r.summary||r.content||r.customerId}</p>{type==='activity'&&r.scheduledAt&&<small>{new Date(r.scheduledAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}</small>}</button>{r.type==='opportunity'&&<button className="cue-link" onClick={()=>onOpen(r)}>进入商机领航员 <ChevronRight size={14}/></button>}</article>)}{!loading&&!data.records.length&&!error&&<p className="hub-empty">暂无匹配{label}</p>}<div className="cue-pagination"><button disabled={!page||loading} onClick={()=>setPage(page-1)}>上一页</button><span>{page+1}</span><button disabled={loading||(page+1)*30>=data.total} onClick={()=>setPage(page+1)}>下一页</button></div></div>;
}
export function WorkspaceTools({onNavigate}:Any){return <div className="workspace-hub"><h1>工具箱</h1><p className="hub-subtitle">选择需要的能力，继续推进项目。</p><div className="workspace-tools">{[['conversations','对话',MessagesSquare],['goals','目标',ListTodo],['advisor','赢单领航员',Sparkles],['meetings','关键会晤赋能',Presentation],['materials','个人素材库',FolderOpen],['knowledge','储能知识库',BookOpen],['stages','阶段作战手册',Layers2],['memory','记忆管理',Brain],['crm','客户360 / CRM',Users],['p9','投标全流程',ClipboardList],['tender','标书解析规则',ScanSearch]].map(([id,label,Icon]:Any)=><button key={id} onClick={()=>onNavigate(id)}><Icon size={23}/><span>{label}</span><ChevronRight size={16}/></button>)}</div></div>;}

export function NavigatorFloatingButton({onClick}:Any){return <button className="navigator-floating-button" aria-label="打开赢单领航员" title="赢单领航员" onClick={onClick}><Sparkles size={23}/><span>赢单领航员</span></button>;}
