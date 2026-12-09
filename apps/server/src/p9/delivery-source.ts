import { AppError, type User } from '../../../../packages/contracts/index.ts';
import type { DeliverySource } from '../../../../packages/contracts/delivery-source.ts';
import type { BidDoc, BidItem, BidTask } from '../../../../packages/contracts/p9.ts';
import { validityOf, type Compliance, type TenderParseResult } from '../../../../packages/contracts/tender.ts';
import { db, get, now, put } from '../db.ts';
import { children } from './store.ts';
import { clauseKey } from '../tender/judge.ts';
import { getRequirementComplianceByClause, saveRequirementCompliance, type RequirementCompliance } from '../tender/requirements.ts';
import { syncComplianceClarification, syncRequirementCounts } from './service.ts';
import { demoBidSides } from './seed-delivery-examples.ts';
import { sampleSource, referenceDocument } from '../../../../packages/contracts/delivery-source-examples.ts';
import type { DeliveryTask } from '../../../../packages/contracts/bid-delivery.ts';
type Entry = DeliverySource & {run?:string; file?:string};

function documents(bid:string) {
  return children<BidDoc>(bid,'bid_doc').filter(d=>d.bidId===bid && typeof d.tenderRunId==='string');
}
function runSources(doc: BidDoc, confirmations: Map<string, RequirementCompliance>, ids?: Set<string>): Entry[] {
  const run = get<TenderParseResult>('tender_runs', String(doc.tenderRunId));
  if (!run) return [];
  return run.items.filter(i => !ids || ids.has(i.id)).map(i => {
    const path = !i.clauseKey && i.location && run.files.find(file => file.id === i.fileId)?.path;
    const key = i.clauseKey ?? clauseKey(path ? JSON.stringify([path, i.location, i.text]) : i.text);
    const current = confirmations.get(key) ?? i;
    return {
      id: run.id + ':' + i.id, run: run.id, file: i.fileId, name: i.fileName, version: doc.version,
      section: i.section, page: i.page, text: i.text,
      clauseKey: key, refined: i.refined, manual: i.manual, validity: validityOf(i),
      compliance: current.compliance, deviation: current.deviation, clarification: current.clarification,
      complianceBy: current.complianceBy, complianceAt: current.complianceAt,
    };
  });
}
export function sourceOptions(bid: string) {
  const confirmations = getRequirementComplianceByClause(bid);
  return documents(bid).flatMap(doc => runSources(doc, confirmations));
}
const storageKey = (bid:string,task:string)=>JSON.stringify([bid,task]);
export function linkSource(bid:string,task:string,id:string) {
  if (!sourceOptions(bid).some(s=>s.id===id)) throw new AppError('NOT_FOUND','本项目中没有此条招标要求',404);
  const key=storageKey(bid,task), ids=get<string[]>('delivery_source_links',key) || [];
  if (!ids.includes(id)) put('delivery_source_links',key,[...ids,id]);
}
export function deliverySources(bid:string,task:DeliveryTask):Entry[] {
  const recordId=task.recordId || task.id;
  const todo=children<BidTask>(bid,'bid_task').find(t=>t.id===recordId);
  const item=children<BidItem>(bid,'bid_item').find(i=>i.id===(task.bidItemId || todo?.bidItemId || recordId));
  const docs=documents(bid);
  const doc=docs.find(d=>d.tenderRunId===item?.tenderRunId);
  const confirmations = getRequirementComplianceByClause(bid);
  const parsed=doc && Array.isArray(item?.requirementIds) ? runSources(doc, confirmations, new Set(item.requirementIds.map(String))) : [];
  const manual=get<string[]>('delivery_source_links',storageKey(bid,task.id)) || [];
  const result=manual.length ? [...parsed,...docs.flatMap(d=>runSources(d, confirmations)).filter(s=>manual.includes(s.id))] : parsed;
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
export function pendingDeliveryRequirements(bid: string, task: DeliveryTask): number {
  return new Set(deliverySources(bid, task)
    .filter(source => source.validity === 'valid' && (!source.compliance || source.compliance === 'pending'))
    .map(source => source.clauseKey ?? source.id)).size;
}

export function setDeliveryCompliance(
  user: User, bid: string, task: DeliveryTask, sourceId: string,
  body: { compliance: Compliance; deviation?: string; clarification?: string },
) {
  const source = deliverySources(bid, task).find(entry => entry.id === sourceId);
  const run = source?.run ? get<TenderParseResult>('tender_runs', source.run) : undefined;
  const item = run?.items.find(row => run.id + ':' + row.id === sourceId);
  const key = source?.clauseKey;
  if (!run || !item || !key) throw new AppError('NOT_FOUND', '此交付物未关联该客户需求', 404);
  const confirmation: RequirementCompliance = {
    compliance: body.compliance,
    deviation: body.compliance === 'partial' || body.compliance === 'not_comply' ? body.deviation : undefined,
    clarification: body.compliance === 'clarify' ? body.clarification : undefined,
    complianceBy: user.id,
    complianceAt: now(),
  };
  db.exec('BEGIN IMMEDIATE');
  try {
    saveRequirementCompliance(bid, key, confirmation);
    // Keep the original text and other classification fields intact.
    Object.assign(item, { clauseKey: key, ...confirmation });
    put('tender_runs', run.id, run);
    syncRequirementCounts(bid, key);
    syncComplianceClarification(user, bid, task.roundNo ?? 1, item, confirmation);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return deliverySources(bid, task);
}

export async function deliveryOriginal(bid:string,task:DeliveryTask,id:string) {
  const src=deliverySources(bid,task).find(s=>s.id===id);
  if (!src?.run || !src.file) throw new AppError('NOT_FOUND','此交付物未关联该原文件',404);
  const {readRunFile}=await import('../tender/service.ts');
  return readRunFile(src.run,src.file);
}
