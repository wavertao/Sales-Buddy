import { AppError, type User } from '../../../../packages/contracts/index.ts';
import type { DeliverySource } from '../../../../packages/contracts/delivery-source.ts';
import type { BidDoc, BidItem, BidTask } from '../../../../packages/contracts/p9.ts';
import { complianceNeedsNote, validityOf, type RequirementConfirm, type StandardEntry, type TenderParseResult } from '../../../../packages/contracts/tender.ts';
import { db, get, now, put } from '../db.ts';
import { children } from './store.ts';
import { matchingStandards } from '../tender/checks.ts';
import { getRules } from '../tender/rules.ts';
import { getRequirementComplianceByClause, requirementClauseKey, requirementRisk, riskDefaults, saveRequirementCompliance, type RequirementCompliance } from '../tender/requirements.ts';
import { syncComplianceClarification, syncRequirementCounts } from './service.ts';
import { demoBidSides } from './seed-delivery-examples.ts';
import { sampleSource, referenceDocument } from '../../../../packages/contracts/delivery-source-examples.ts';
import type { DeliveryTask } from '../../../../packages/contracts/bid-delivery.ts';
type Entry = DeliverySource & {run?:string; file?:string};

function documents(bid:string) {
  return children<BidDoc>(bid,'bid_doc').filter(d=>d.bidId===bid && typeof d.tenderRunId==='string');
}
function runSources(doc: BidDoc, confirmations: Map<string, RequirementCompliance>, standards: StandardEntry[], ids?: Set<string>): Entry[] {
  const run = get<TenderParseResult>('tender_runs', String(doc.tenderRunId));
  if (!run) return [];
  const defaults = riskDefaults(run);
  return run.items.filter(i => !ids || ids.has(i.id)).map(i => {
    const key = requirementClauseKey(run, i);
    const current = confirmations.get(key) ?? i;
    return {
      id: run.id + ':' + i.id, run: run.id, file: i.fileId, name: i.fileName, version: doc.version,
      section: i.section, page: i.page, text: i.text,
      clauseKey: key, refined: i.refined, manual: i.manual, validity: validityOf(i),
      compliance: current.compliance, deviation: current.deviation, clarification: current.clarification,
      complianceBy: current.complianceBy, complianceAt: current.complianceAt,
      basis: current.basis, reviewProgress: current.reviewProgress ?? 'todo',
      ...requirementRisk(doc.bidId, { ...i, clauseKey: key, compliance: current.compliance }, defaults),
      reviewItem: i.reviewItem, firstRound: i.firstRound, missingPoints: i.missingPoints,
      standards: matchingStandards(i.text, standards),
    };
  });
}
export function sourceOptions(bid: string) {
  const confirmations = getRequirementComplianceByClause(bid);
  const standards = (getRules().guards?.standards ?? []);
  return documents(bid).flatMap(doc => runSources(doc, confirmations, standards));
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
  const manual=get<string[]>('delivery_source_links',storageKey(bid,task.id)) || [];
  const standards = doc || manual.length ? (getRules().guards?.standards ?? []) : [];
  const parsed=doc && Array.isArray(item?.requirementIds) ? runSources(doc, confirmations, standards, new Set(item.requirementIds.map(String))) : [];
  const result=manual.length ? [...parsed,...docs.flatMap(d=>runSources(d, confirmations, standards)).filter(s=>manual.includes(s.id))] : parsed;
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
    .filter(source => source.validity === 'valid' && (!source.compliance || source.compliance === 'pending' || source.compliance === 'unverified'))
    .map(source => source.clauseKey ?? source.id)).size;
}

export function setDeliveryCompliance(
  user: User, bid: string, task: DeliveryTask, sourceId: string,
  body: Pick<RequirementCompliance, 'compliance'> & Pick<RequirementConfirm, 'deviation' | 'clarification' | 'basis' | 'reviewProgress'>,
) {
  const source = deliverySources(bid, task).find(entry => entry.id === sourceId);
  const run = source?.run ? get<TenderParseResult>('tender_runs', source.run) : undefined;
  const item = run?.items.find(row => run.id + ':' + row.id === sourceId);
  const key = source?.clauseKey;
  if (!run || !item || !key) throw new AppError('NOT_FOUND', '此交付物未关联该客户需求', 404);
  const note = complianceNeedsNote(body.compliance);
  const unchanged = source.compliance === body.compliance;
  const deviation = note === 'deviation' ? body.deviation ?? (unchanged ? source.deviation : undefined) : undefined;
  const clarification = note === 'clarification' ? body.clarification ?? (unchanged ? source.clarification : undefined) : undefined;
  if (note === 'deviation' && !deviation) {
    throw new AppError('INVALID_ARGUMENT', body.compliance === 'conditional' ? '请写明满足的前提或假设' : '请填写偏差说明', 400);
  }
  if (note === 'clarification' && !clarification) throw new AppError('INVALID_ARGUMENT', '请填写澄清问题', 400);
  const basis = body.compliance === 'comply' || body.compliance === 'conditional'
    ? (body.basis ?? (unchanged ? source.basis : undefined)) || undefined
    : undefined;
  const decisionChanged = !unchanged || deviation !== source.deviation || clarification !== source.clarification || basis !== source.basis;
  const confirmation: RequirementCompliance = {
    compliance: body.compliance,
    deviation,
    clarification,
    basis,
    reviewProgress: body.reviewProgress ?? source.reviewProgress,
    complianceBy: decisionChanged ? user.id : source.complianceBy ?? user.id,
    complianceAt: decisionChanged ? now() : source.complianceAt ?? now(),
  };
  db.exec('BEGIN IMMEDIATE');
  try {
    saveRequirementCompliance(bid, key, confirmation);
    // Keep the original text and other classification fields intact.
    Object.assign(item, { clauseKey: key, ...confirmation });
    put('tender_runs', run.id, run);
    syncRequirementCounts(bid, key);
    if (decisionChanged) syncComplianceClarification(user, bid, task.roundNo ?? 1, item, confirmation);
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
