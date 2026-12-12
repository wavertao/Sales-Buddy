import React, { useEffect, useState } from 'react';
import JSZip from 'jszip';
import type { DeliverySource } from '../../../../../packages/contracts/delivery-source';
import { sourceDocumentHtml } from '../../../../../packages/contracts/delivery-source-examples';
import { delivered, type DeliveryTask } from '../../../../../packages/contracts/bid-delivery';
import { COMPLIANCE_LABEL, COMPLIANCE_OPTIONS, PROGRESS_LABEL, RISK_CRITERIA, complianceNeedsNote, type Compliance, type ComplianceHistory, type ReviewProgress } from '../../../../../packages/contracts/tender';

/** PATCH …/sources/:source/compliance 的请求体。 */
type ComplianceBody = { compliance: Compliance; deviation?: string; clarification?: string; basis?: string; reviewProgress?: ReviewProgress };
const RISK_NAME = { veto: '否决', high: '高', medium: '中', low: '低', none: '无' } as const;
const RISK_TIP = (['veto','high','medium','low'] as const).map(k=>RISK_NAME[k]+'：'+RISK_CRITERIA[k]).join('\n')+'\n\nAI 只判影响；填完能否达成后：满足降一档，不满足至少高，其余不变。';
import './delivery-requirements.css';
import { useP9 } from '../store';
import { canManageBid } from './delivery-assess';

const xmlElements = (node: Document | Element, tag: string) => Array.from(node.getElementsByTagNameNS('*',tag));
async function officeText(blob:Blob, ext:string, sheet?:number) {
  const zip=await JSZip.loadAsync(await blob.arrayBuffer());
  const xml=async (path:string)=>{
    const text=await zip.file(path)?.async('text');
    return text ? new DOMParser().parseFromString(text,'application/xml') : null;
  };
  if (ext==='docx') {
    const doc=await xml('word/document.xml');
    if (!doc) throw new Error('Word 正文不可读取');
    return xmlElements(doc,'p').map(p=>xmlElements(p,'t').map(t=>t.textContent).join('')).join('\n');
  }
  const sst=await xml('xl/sharedStrings.xml');
  const strings=sst ? xmlElements(sst,'si').map(s=>s.textContent || '') : [];
  const paths=Object.keys(zip.files).filter(f=>/^xl\/worksheets\/sheet\d+\.xml$/.test(f)).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
  const sheets:string[]=[];
  for (const [index,path] of paths.entries()) {
    if (sheet && index+1!==sheet) continue;
    const doc=await xml(path);
    if (!doc) continue;
    const rows=xmlElements(doc,'row').map(row=>xmlElements(row,'c').map(cell=>{
      const raw=xmlElements(cell,'v')[0]?.textContent ?? '';
      return cell.getAttribute('t')==='s' ? strings[Number(raw)] : cell.getAttribute('t')==='inlineStr' ? cell.textContent : raw;
    }).filter(Boolean).join(' | '));
    sheets.push('工作表 '+(index+1)+'\n'+rows.join('\n'));
  }
  return sheets.join('\n\n');
}

function locateText(text:string, quote:string) {
  const compact=quote.replace(/\s/g,'');
  if (!compact) return null;
  const normalized=text.replace(/\s/g,'');
  const start=normalized.indexOf(compact);
  if (start<0) return null;
  let count=0,from=0;
  for (let i=0;i<text.length;i++) {
    if (/\s/.test(text[i])) continue;
    if (count===start) from=i;
    if (++count===start+compact.length) return {from,to:i+1};
  }
  return null;
}
function textPositionUrl(text:string, name:string, hit:{from:number;to:number}) {
  const escape=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  const page='<!doctype html><meta charset="utf-8"><title>'+escape(name)+'</title><style>body{margin:2rem auto;padding:0 1rem 60vh;max-width:58rem;font:16px/1.7 system-ui}pre{white-space:pre-wrap;overflow-wrap:anywhere}mark{background:#fff1ae;scroll-margin:3rem}</style><h2>'+escape(name)+'</h2><pre>'+escape(text.slice(0,hit.from))+'<mark id="requirement">'+escape(text.slice(hit.from,hit.to))+'</mark>'+escape(text.slice(hit.to))+'</pre>';
  return URL.createObjectURL(new Blob([page],{type:'text/html;charset=utf-8'}));
}
type Preview = { url:string; jump?:string; text?:string; hit?:{from:number;to:number}; error?:string; kind:'pdf'|'image'|'text'|'download' };
function DocumentView({path,name,source}: {path:string;name:string;source?:DeliverySource}) {
  const [data,setData]=useState<Preview|null>(null);
  useEffect(()=>{
    let active=true;
    const controller=new AbortController(), urls:string[]=[];
    const keep=(url:string)=>{urls.push(url);return url;};
    async function load() {
      const response=await fetch('/api'+path,{headers:{Authorization:'Bearer '+(localStorage.getItem('sb-token') || '')},signal:controller.signal});
      if (!response.ok) throw new Error('文件读取失败（'+response.status+'）');
      const blob=await response.blob();
      if (!active) return;
      const ext=name.toLowerCase().split('.').pop() || '';
      const imageType=({png:'png',jpg:'jpeg',jpeg:'jpeg',gif:'gif',webp:'webp'} as Record<string,string>)[ext];
      const mime=ext==='pdf'?'application/pdf':imageType?'image/'+imageType:'application/octet-stream';
      const url=keep(URL.createObjectURL(blob.slice(0,blob.size,mime)));
      const result:Preview={url,kind:'download'};
      if (ext==='pdf') Object.assign(result,{kind:'pdf',jump:url+'#page='+(source?.page || 1)});
      else if (imageType) result.kind='image';
      else {
        const office=['docx','xlsx','xlsm'].includes(ext);
        try {
          let text:string|undefined;
          if (source?.page && (office || ['doc','txt','md','csv'].includes(ext))) {
            const passage=await fetch('/api'+path.replace(/\/file$/,'/passage'),{headers:{Authorization:'Bearer '+(localStorage.getItem('sb-token') || '')},signal:controller.signal});
            if (passage.ok) text=(await passage.json()).text;
          }
          text ??= office ? await officeText(blob,ext,source?.page) : ['txt','md','csv','json','log'].includes(ext) ? await blob.text() : undefined;
          if (!active) return;
          if (text?.trim()) {
            result.kind='text';
            const hit=source ? locateText(text,source.text) : null;
            result.text=text; result.hit=hit || undefined;
            if (hit) result.jump=keep(textPositionUrl(text,name,hit))+'#requirement';
          }
        } catch { result.error='此文件暂无法生成文字预览，可下载原件查看。'; }
      }
      if (active) setData(result);
    }
    void load().catch(e=>{if(active)setData({url:'',kind:'download',error:e.message});});
    return ()=>{active=false;controller.abort();urls.forEach(u=>URL.revokeObjectURL(u));};
  },[path,name,source]);
  if (!data) return <p>正在读取文件…</p>;
  const {text='',hit}=data;
  return <div className="delivery-file-view">
    {data.kind==='text' && (hit ? <pre>{text.slice(Math.max(0,hit.from-180),hit.from)}<mark>{text.slice(hit.from,hit.to)}</mark>{text.slice(hit.to,hit.to+220)}</pre> : <pre>{text}</pre>)}
    {data.kind==='pdf' && <iframe title={name} src={data.jump}/>}
    {data.kind==='image' && <img alt={name} src={data.url}/>}
    {data.kind==='download' && <p>{data.error || '此格式请下载后用对应应用查看。'}</p>}
    <div className="source-links">{data.jump && <a href={data.jump} target="_blank" rel="noopener noreferrer">{source?'打开原文位置':'打开文件'}</a>}
      {data.url && <a href={data.url} download={name}>下载原文件</a>}</div>
  </div>;
}

function ReferenceLink({source}:{source:DeliverySource}) {
  const [url,setUrl]=useState('');
  useEffect(()=>{
    if (window.location.protocol!=='file:') {
      setUrl('/tender-references/'+encodeURIComponent(source.documentKey!)+'.html#'+encodeURIComponent(source.anchor!));
      return;
    }
    const u=URL.createObjectURL(new Blob([sourceDocumentHtml(source.documentKey!)],{type:'text/html;charset=utf-8'}));
    setUrl(u+'#'+encodeURIComponent(source.anchor!));
    return ()=>URL.revokeObjectURL(u);
  },[source]);
  return url ? <a href={url} target="_blank" rel="noopener noreferrer">打开原文位置 ↗</a> : null;
}
function sourceLocation(s:DeliverySource) {
  const position=!s.page ? '' : /\.pdf$/i.test(s.name) ? '第 '+s.page+' 页' : /\.xls[xm]$/i.test(s.name) ? '第 '+s.page+' 个工作表' : '文本段 '+s.page;
  return [s.version,position,s.section].filter(Boolean).join(' · ');
}
/** 一条客户需求的「能否达成」：交付物主责逐条填。
 * 有条件满足写前提（写在偏差说明里，自动进偏差表）；部分满足 / 不满足写偏差说明；需澄清写澄清问题；
 * 满足 / 有条件满足可以写依据（选填，014 的 basis）。 */
function ComplianceEditor({src,editable,onSave,history}:{src:DeliverySource;editable:boolean;onSave:(body:ComplianceBody)=>Promise<void>;history?:ComplianceHistory[]}) {
  const noteOf=(x:DeliverySource)=>x.deviation || x.clarification || '';
  const [c,setC]=useState<Compliance>(src.compliance || 'pending');
  const [note,setNote]=useState(noteOf(src));
  const [basis,setBasis]=useState(src.basis || '');
  const [progress,setProgress]=useState<ReviewProgress>(src.reviewProgress || 'todo');
  const [busy,setBusy]=useState(false);
  useEffect(()=>{setC(src.compliance || 'pending');setNote(noteOf(src));setBasis(src.basis || '');setProgress(src.reviewProgress || 'todo');},
    [src.id,src.compliance,src.deviation,src.clarification,src.basis,src.reviewProgress]);
  const need=complianceNeedsNote(c);
  const dirty=c!==(src.compliance || 'pending') || note!==noteOf(src) || basis!==(src.basis || '') || progress!==(src.reviewProgress || 'todo');
  const ok=c!=='pending' && (!need || !!note.trim());
  async function save() {
    setBusy(true);
    try { await onSave({compliance:c, deviation:need==='deviation'?note.trim():undefined, clarification:need==='clarification'?note.trim():undefined,
      basis:c==='comply' || c==='conditional' ? basis.trim() || undefined : undefined, reviewProgress:progress}); }
    finally { setBusy(false); }
  }
  const riskChange=src.riskBase && src.riskLevel && src.riskBase!==src.riskLevel;
  const risk=src.riskLevel && src.riskLevel!=='none' ? <span className={'dr-risk is-'+src.riskLevel} title={RISK_TIP}>{'风险 '+RISK_NAME[src.riskLevel]}{riskChange && src.riskBase && ' ← AI 判'+RISK_NAME[src.riskBase]}</span> : null;
  const usable=(history || []).filter(h=>h.compliance==='comply' || h.compliance==='conditional');
  const [showHist,setShowHist]=useState(false);
  if (!editable) return <div className="dr-comply"><span className={'dr-chip is-'+(src.compliance || 'pending')}>{COMPLIANCE_LABEL[src.compliance || 'pending']}</span>
    {risk}
    {src.reviewProgress && src.reviewProgress!=='todo' && <span className="dr-progress">{PROGRESS_LABEL[src.reviewProgress]}</span>}
    {(src.deviation || src.clarification) && <small>{src.compliance==='conditional' ? '前提：'+src.deviation : src.deviation ? '偏差：'+src.deviation : '澄清：'+src.clarification}</small>}
    {src.basis && <small>依据：{src.basis}</small>}</div>;
  return <div className="dr-comply" onClick={e=>e.stopPropagation()}>
    <div className="dr-radio" role="radiogroup" aria-label="能否达成">
      {COMPLIANCE_OPTIONS.map(k=><button type="button" key={k} role="radio" aria-checked={c===k} className={'is-'+k+(c===k?' on':'')} onClick={()=>setC(k)}>{COMPLIANCE_LABEL[k]}</button>)}
    </div>
    {risk}
    {need && <input value={note} maxLength={500} onChange={e=>setNote(e.target.value)}
      placeholder={c==='conditional'?'写明满足的前提或假设（必填），例如按 EPC 提供变压器损耗 ≤x% 计算':need==='deviation'?'偏差说明（必填）：哪里达不到、我司方案是什么':'澄清问题（必填）：要问客户什么'}/>}
    {c==='conditional' && <small className="dr-hint">有条件满足按偏差项算，会自动进偏差表。</small>}
    {c==='unverified' && <small className="dr-hint">我方还在算或在测；验证完再改成满足 / 不满足。</small>}
    {(c==='comply' || c==='conditional') && <div className="dr-evidence">
      <input value={basis} maxLength={500} onChange={e=>setBasis(e.target.value)} placeholder="依据（选填）：技术文件、计算书、认证证书或规格书，例如 型式试验报告 TR-2025-031，RTE 89.1% @ POI"/>
    </div>}
    {usable.length>0 && c!=='not_comply' && <div className="dr-history">
      <span>历史参考：{usable.length} 个过往投标判过{' '}{usable.slice(0,1).map(h=>'「'+h.bidName+'」'+COMPLIANCE_LABEL[h.compliance]+(h.basis?'，依据 '+h.basis:'')).join('')}</span>
      <button type="button" onClick={()=>setShowHist(v=>!v)}>{showHist?'收起':'全部'}</button>
      <button type="button" onClick={()=>{const h=usable[0];setC(h.compliance);setBasis(h.basis||'');if(h.deviation)setNote(h.deviation);}} title="只预填表单，确认后再点保存">参考此结论</button>
    </div>}
    {showHist && <ul className="dr-history-list">{usable.map((h,i)=><li key={i}><b>{h.bidName}</b> · {COMPLIANCE_LABEL[h.compliance]} · {h.refined}{h.basis && <> · 依据：{h.basis}</>}{h.deviation && <> · 前提 / 偏差：{h.deviation}</>}{h.complianceBy && <small> · {h.complianceBy}{h.complianceAt ? ' '+h.complianceAt.slice(0,10) : ''}</small>}
      {' '}<button type="button" onClick={()=>{setC(h.compliance);setBasis(h.basis||'');if(h.deviation)setNote(h.deviation);}}>参考此结论</button></li>)}</ul>}
    <label className="dr-progress-pick"><small>审查进度</small>
      <select value={progress} onChange={e=>setProgress(e.target.value as ReviewProgress)}>
        {(Object.keys(PROGRESS_LABEL) as ReviewProgress[]).map(k=><option key={k} value={k}>{PROGRESS_LABEL[k]}</option>)}
      </select></label>
    {dirty && <button type="button" className="dr-save" disabled={!ok || busy} onClick={()=>void save()}>保存</button>}
  </div>;
}

/** 交付物下需求的填写情况：pending 没填（含待评估），unverified 待验证。提交评估只看 pending，上传送审两者都要清零（014 后端同样拦）。 */
export type ComplianceCounts = { total:number; pending:number; unverified:number; loaded:boolean };
export function DeliveryFiles({task,onCounts}:{task:DeliveryTask;onCounts?:(c:ComplianceCounts)=>void}) {
  const {bid,api,notify,online,user}=useP9();
  const path='/bids/'+encodeURIComponent(bid.id)+'/delivery/'+encodeURIComponent(task.id);
  const [sources,setSources]=useState<DeliverySource[]|null>(null);
  const [error,setError]=useState('');
  const [selected,setSelected]=useState('');
  const [choices,setChoices]=useState<DeliverySource[]|null>(null);
  const [choice,setChoice]=useState('');
  const [busy,setBusy]=useState(false);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let active=true;
    setError('');
    setSources(null);
    api(path+'/sources').then(data=>{if(active)setSources(data);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[api,path,attempt]);
  const reqs=(sources || []).filter(s=>s.clauseKey);
  const validReqs=reqs.filter(s=>s.validity === 'valid');
  const pending=validReqs.filter(s=>!s.compliance || s.compliance==='pending').length;
  const unverified=validReqs.filter(s=>s.compliance==='unverified').length;
  useEffect(()=>{onCounts?.({total:validReqs.length,pending,unverified,loaded:sources !== null});},[validReqs.length,pending,unverified,sources,onCounts]);
  const src=sources?.find(s=>s.id===selected) || sources?.[0];
  async function bind() {
    setBusy(true);
    try {
      if (choices===null) { const list=await api(path+'/source-options');setChoices(list);setChoice(list[0]?.id || ''); }
      else if (choice) {setSources(await api(path+'/sources',{method:'POST',body:{id:choice}}));setSelected(choice);setChoices(null);}
    } catch(e) {notify(e instanceof Error?e.message:String(e));} finally {setBusy(false);}
  }
  /** 后端 012：PATCH …/sources/:source/compliance，交付物主责可改，返回最新需求清单 */
  async function saveCompliance(id:string, body:ComplianceBody) {
    try { setSources(await api(path+'/sources/'+encodeURIComponent(id)+'/compliance',{method:'PATCH',body}));
      notify(body.compliance==='clarify'?'已保存，澄清问题已进「待办与澄清」':'已保存'); }
    catch(e) {notify('保存失败：'+(e instanceof Error?e.message:String(e)));}
  }
  // 负责人填；投标负责人、主管、管理员也能代填（后端 012 同口径放行 admin/manager）
  const editable=online && (task.mine || (task.canReview ?? canManageBid(bid,user))) && !delivered(task) && task.state !== '待审核';
  /** 同一审查项在其他投标中判过满足或有条件满足的历史记录。 */
  const [hist,setHist]=useState<Record<string,ComplianceHistory[]>>({});
  const reviewItems=[...new Set(reqs.map(s=>s.reviewItem).filter((x):x is string=>!!x))].join('|');
  useEffect(()=>{
    if(!editable || bid.deliveryOnly || !reviewItems) return;
    let active=true;
    for (const id of reviewItems.split('|')) api('/tender/history/compliance?reviewItem='+encodeURIComponent(id)+'&exclude='+encodeURIComponent(bid.id))
      .then((list:ComplianceHistory[])=>{if(active && Array.isArray(list))setHist(h=>({...h,[id]:list}));}).catch(()=>undefined);
    return ()=>{active=false;};
  },[api,bid.id,bid.deliveryOnly,editable,reviewItems]);
  const compare=task.state==='待审核' || task.state==='审核驳回';
  return <div className={'delivery-evidence'+(compare?' is-compare':'')}>
    <section className="source-pane"><h5>客户需求 · 招标原文{reqs.length>0 && <span className="dr-count">{reqs.length} 条 · 能否达成已填 {validReqs.length-pending}{unverified ? ` · 待验证 ${unverified}` : ''}</span>}</h5>
      {error ? <p>{error} <button type="button" onClick={()=>setAttempt(n=>n+1)}>重试</button></p> : sources===null ? <p>正在读取来源…</p> : src ? <>
        {sources.length>1 && <ol className="dr-list">{sources.map((s,i)=><li key={s.id} className={s.id===src.id?'on':''} onClick={()=>setSelected(s.id)}>
          <div className="dr-head"><b>{i+1}. {s.refined || s.text.slice(0,80)}</b>{s.manual && <em>人工新增</em>}<small>{s.name} · {sourceLocation(s)}</small></div>
          {s.clauseKey && <ComplianceEditor src={s} editable={editable} onSave={b=>saveCompliance(s.id,b)} history={s.reviewItem?hist[s.reviewItem]:undefined}/>}
        </li>)}</ol>}
        {sources.length===1 && src.clauseKey && <ComplianceEditor src={src} editable={editable} onSave={b=>saveCompliance(src.id,b)} history={src.reviewItem?hist[src.reviewItem]:undefined}/>}
        {pending>0 && editable && <p className="dr-warn">还有 {pending} 条没填能否达成，填完才能提交评估。</p>}
        {!pending && unverified>0 && editable && <p className="dr-warn">有 {unverified} 条「待验证」，验证完改成结论后才能上传送审。</p>}
        <strong>{src.name}</strong><small>{sourceLocation(src)}</small>
        <blockquote>{src.text}</blockquote>
        {!bid.deliveryOnly && (src.documentKey ? <ReferenceLink key={src.id} source={src}/> :
          <DocumentView key={src.id} path={path+'/sources/'+encodeURIComponent(src.id)+'/file'} name={src.name} source={src}/>)}
      </> : <p>这项交付物尚未关联原文条款。</p>}
      {sources && online && !bid.deliveryOnly && task.state !== '待审核' && !delivered(task) && <div className="source-bind">
        {choices && (choices.length ? <select aria-label="要关联的解析条款" value={choice} onChange={e=>setChoice(e.target.value)}>{choices.map(s=><option key={s.id} value={s.id}>{s.name} · {sourceLocation(s)} · {s.text.slice(0,48)}</option>)}</select> : <p>本项目尚无可选条款，请先在「标书拆解」解析文件。</p>)}
        {(choices===null || choices.length>0) && <button disabled={busy} type="button" onClick={()=>void bind()}>{choices===null?'关联已有解析条款':'保存关联'}</button>}
        {choices && <button type="button" onClick={()=>setChoices(null)}>取消</button>}
      </div>}
    </section>
    {compare && <section className="source-pane"><h5>{task.state==='审核驳回'?'被驳回的送审文件':'本次送审文件'}</h5>
      <strong>{task.filename || '未找到附件'}</strong>
      {task.filename && <DocumentView key={task.revision} path={path+'/file?revision='+task.revision} name={task.filename}/>}
    </section>}
  </div>;
}
