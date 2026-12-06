import { AppError } from '../../../../packages/contracts/index.ts';
import type { DeliverySource } from '../../../../packages/contracts/delivery-source.ts';
import type { BidDoc, BidItem, BidTask } from '../../../../packages/contracts/p9.ts';
import type { TenderParseResult } from '../../../../packages/contracts/tender.ts';
import { get, put } from '../db.ts';
import { children } from './store.ts';
import { demoBidSides } from './seed-delivery-examples.ts';
import { sampleSource, referenceDocument } from '../../../../packages/contracts/delivery-source-examples.ts';
import type { DeliveryTask } from '../../../../packages/contracts/bid-delivery.ts';
type Entry = DeliverySource & {run?:string; file?:string};

function documents(bid:string) {
  return children<BidDoc>(bid,'bid_doc').filter(d=>d.bidId===bid && typeof d.tenderRunId==='string');
}
function runSources(doc:BidDoc, ids?:Set<string>):Entry[] {
  const run = get<TenderParseResult>('tender_runs',String(doc.tenderRunId));
  return (run?.items || []).filter(i=>!ids || ids.has(i.id)).map(i=>({
    id:run!.id+':'+i.id,run:run!.id,file:i.fileId,name:i.fileName,version:doc.version,
    section:i.section,page:i.page,text:i.text,
  }));
}
export function sourceOptions(bid:string) { return documents(bid).flatMap(doc=>runSources(doc)); }
const storageKey = (bid:string,task:string)=>JSON.stringify([bid,task]);
export function linkSource(bid:string,task:string,id:string) {
  if (!sourceOptions(bid).some(s=>s.id===id)) throw new AppError('NOT_FOUND','本项目中没有此条招标要求',404);
  const key=storageKey(bid,task), ids=get<string[]>('delivery_source_links',key) || [];
  if (!ids.includes(id)) put('delivery_source_links',key,[...ids,id]);
}
export function deliverySources(bid:string,task:DeliveryTask):Entry[] {
  const recordId=task.recordId || task.id;
  const todo=children<BidTask>(bid,'bid_task').find(t=>t.id===recordId);
  const item=children<BidItem>(bid,'bid_item').find(i=>i.id===(todo?.bidItemId || recordId));
  const docs=documents(bid);
  const doc=docs.find(d=>d.tenderRunId===item?.tenderRunId);
  const parsed=doc && Array.isArray(item?.requirementIds) ? runSources(doc,new Set(item.requirementIds.map(String))) : [];
  const manual=get<string[]>('delivery_source_links',storageKey(bid,task.id)) || [];
  const result=manual.length ? [...parsed,...docs.flatMap(d=>runSources(d)).filter(s=>manual.includes(s.id))] : parsed;
  if (result.length) return [...new Map(result.map(s=>[s.id,s])).values()];
  const key=task.id.replace(/^(?:AC|DC)-/,'');
  if (demoBidSides.has(bid)) {
    const sampleKey = key.startsWith(bid+'__') ? key.slice(bid.length+2) : key;
    const example=sampleSource(task.side,sampleKey);
    if (example) return [example];
  }
  const template=referenceDocument('template').find(s=>s.anchor===key);
  return template ? [template] : [];
}
export async function deliveryOriginal(bid:string,task:DeliveryTask,id:string) {
  const src=deliverySources(bid,task).find(s=>s.id===id);
  if (!src?.run || !src.file) throw new AppError('NOT_FOUND','此交付物未关联该原文件',404);
  const {readRunFile}=await import('../tender/service.ts');
  return readRunFile(src.run,src.file);
}
