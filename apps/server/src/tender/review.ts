import { get, list, now, put } from '../db.ts';
import { AppError } from '../../../../packages/contracts/index.ts';
import { NA_REASON_LABEL } from '../../../../packages/contracts/tender.ts';
import type { ClauseReview, DecompItem, ExcludedClause, TenderFeedback, TenderParseResult, TenderRuleSet, RequirementConfirm } from '../../../../packages/contracts/tender.ts';
import { deadlineOf, itemStats, ownerFields, titleOfClause } from './pipeline.ts';

/**
 * 人工复核：改判、确认、排除和捞回都落成一条 tender_feedback，再应用到解析结果上。
 * 人的结论优先级最高，重传新版时按 clauseKey 重新应用，不会被模型或规则覆盖。
 */
const feedbackId = (bidId: string, key: string) => `${bidId}:${key}`;
export const excludedOf = (runId: string) => get<ExcludedClause[]>('tender_excluded', runId) || [];
export const feedbackForBid = (bidId: string) => list<TenderFeedback>('tender_feedback').filter((f) => f.bidId === bidId);

/** 把一条人工结论应用到结果和已排除列表上，都是原地修改。 */
function applyOne(r: TenderParseResult, excluded: ExcludedClause[], rules: TenderRuleSet, f: TenderFeedback, replay = false) {
  const at = r.items.findIndex((i) => i.clauseKey === f.clauseKey);
  const ex = excluded.findIndex((e) => e.clauseKey === f.clauseKey);
  const confirmation: RequirementConfirm = {
    ...(f.validity === undefined ? {} : {
      validity: f.validity, naReason: f.validity === 'na' ? f.naReason : undefined,
      validityBy: f.validityBy, validityAt: f.validityAt,
    }),
    ...(f.refined === undefined ? {} : { refined: f.refined, refinedBy: f.refinedBy }),
  };
  const human = {
    source: 'human' as const, needsReview: f.validity === 'tbc' || undefined,
    reviewReasons: undefined, reason: f.note || undefined, workItemKey: f.workItemKey,
    ...confirmation,
    ...(f.applicable === undefined ? {} : { applicable: f.applicable }),
  };
  const others = f.party === 'owner' ? '业主的责任' : f.party === 'other' ? '其他承包商的责任' : '';
  if (!f.isRequirement || others || f.validity === 'na') {
    const reason = `人工判定：${f.naReason ? NA_REASON_LABEL[f.naReason] : others || '不是要求'}${f.note ? `（${f.note}）` : ''}`;
    if (at < 0) {
      if (ex >= 0) excluded[ex] = { ...excluded[ex], ...confirmation, party: f.party, reason };
      return;
    }
    const [it] = r.items.splice(at, 1);
    const entry: ExcludedClause = {
      clauseKey: f.clauseKey, text: it.text, fileId: it.fileId, fileName: it.fileName, fileRole: it.fileRole, section: it.section, page: it.page,
      location: it.location, evidence: it.evidence, tags: it.tags, party: f.party,
      reason, score: it.score, amended: it.amended, ruleCategory: it.ruleCategory ?? it.category, ruleStrength: it.ruleStrength ?? it.strength,
      manual: it.manual, refined: it.refined, refinedBy: it.refinedBy, workItemKey: f.workItemKey ?? it.workItemKey, ...confirmation,
    };
    if (ex >= 0) excluded[ex] = entry;
    else excluded.unshift(entry);
    return;
  }
  const category = replay && !rules.modules.some((module) => module.id === f.category) && !r.modules?.some((module) => module.id === f.category)
    && f.category !== 'deviation' ? 'unassigned' : f.category!;
  const reviewItem = rules.items.find((item) => item.id === r.items[at]?.reviewItem && item.moduleId === category);
  const owner = ownerFields(rules, category, deadlineOf(r.fields), reviewItem);
  if (at >= 0) {
    const current = r.items[at];
    const changed = current.category !== category;
    r.items[at] = { ...current, ...human, party: f.party ?? (f.validity === 'valid' || f.validity === 'tbc' ? 'bidder' : current.party), category, strength: f.strength, ...owner,
      ...(changed ? { reviewItem: reviewItem?.id, alsoInvolved: undefined, checks: undefined } : {}),
    };
    return;
  }
  if (ex < 0) return;
  const [e] = excluded.splice(ex, 1);
  const no = Math.max(0, ...r.items.map((i) => i.no)) + 1;
  const item: DecompItem = {
    id: `R${String(no).padStart(4, '0')}`, no, category, title: titleOfClause(e.text), text: e.text, strength: f.strength, risks: [],
    fileId: e.fileId, fileName: e.fileName, fileRole: e.fileRole, section: e.section, page: e.page, ...owner,
    location: e.location, evidence: e.evidence, tags: e.tags, party: f.party ?? 'bidder',
    score: e.score, amended: e.amended, clauseKey: e.clauseKey, ruleCategory: e.ruleCategory, ruleStrength: e.ruleStrength,
    manual: e.manual, refined: e.refined, refinedBy: e.refinedBy, ...human,
  };
  r.items.push(item);
}

export function refreshTenderReview(r: TenderParseResult, excluded = excludedOf(r.id)) {
  const { byCategory, risks, mandatory } = itemStats(r.items, r.modules);
  r.stats = { ...r.stats, items: r.items.length, mandatory, byCategory, risks };
  if (r.judge) r.judge = { ...r.judge, excluded: excluded.length, needsReview: r.items.filter((i) => i.needsReview).length, unverified: r.items.filter((i) => i.source === 'rule').length };
  put('tender_runs', r.id, r);
  put('tender_excluded', r.id, excluded);
}

/** 重传后把这个投标已有的人工结论重新应用到新结果上；条款已不在新版里的就跳过。 */
export function applyFeedback(bidId: string, r: TenderParseResult, rules: TenderRuleSet): TenderParseResult {
  const all = feedbackForBid(bidId);
  if (!all.length) return r;
  const excluded = excludedOf(r.id);
  for (const f of all) applyOne(r, excluded, rules, f, true);
  refreshTenderReview(r, excluded);
  return r;
}

export function reviewClause(by: string, bidId: string, r: TenderParseResult, rules: TenderRuleSet, key: string, body: ClauseReview): TenderParseResult {
  const excluded = excludedOf(r.id);
  const it = r.items.find((i) => i.clauseKey === key);
  const ex = excluded.find((e) => e.clauseKey === key);
  if (!it && !ex) throw new AppError('NOT_FOUND', '这条条款不在本次解析结果里', 404);
  if (body.isRequirement && !body.category) throw new AppError('INVALID_ARGUMENT', '属于要求的条款必须选类别', 400);
  // 同一条再次改判时保留最初的判断，自进化要对比的是机器原本怎么判
  const prior = get<TenderFeedback>('tender_feedback', feedbackId(bidId, key));
  const at = now();
  const excludedByBody = !body.isRequirement || body.applicable === false || body.party === 'owner' || body.party === 'other';
  const validity = excludedByBody ? 'na' : body.validity ?? (ex ? 'valid' : prior?.validity);
  const validityChanged = body.validity !== undefined || excludedByBody || ex !== undefined;
  const implicitNaReason = !body.isRequirement ? 'not_requirement'
    : body.party === 'owner' ? 'owner' : body.party === 'other' ? 'other_contractor' : undefined;
  const applicable = validity === 'na' ? false : validity === 'valid' || validity === 'tbc' ? body.applicable ?? true
    : body.applicable ?? prior?.applicable;
  const party = validity === 'na' && body.naReason === 'owner' ? 'owner'
    : validity === 'na' && body.naReason === 'other_contractor' ? 'other' : body.party;
  const f: TenderFeedback = {
    ...body, applicable, party, validity, naReason: validity === 'na' ? body.naReason ?? implicitNaReason ?? prior?.naReason : undefined,
    validityBy: validityChanged ? by : prior?.validityBy, validityAt: validityChanged ? at : prior?.validityAt,
    refined: body.refined ?? prior?.refined, refinedBy: body.refined !== undefined ? by : prior?.refinedBy,
    workItemKey: body.workItemKey ?? (body.category === it?.category || !!ex ? prior?.workItemKey ?? it?.workItemKey ?? ex?.workItemKey : undefined),
    bidId, clauseKey: key, text: (it || ex)!.text, fileName: (it || ex)!.fileName, section: (it || ex)!.section,
    before: prior?.before || (it ? { isRequirement: true, category: it.category, strength: it.strength, source: it.source } : { isRequirement: false, category: ex!.ruleCategory, strength: ex!.ruleStrength }),
    by, at, ruleVersion: prior?.ruleVersion ?? r.ruleVersion, runId: prior?.runId ?? r.id,
  };
  put('tender_feedback', feedbackId(bidId, key), f);
  applyOne(r, excluded, rules, f);
  refreshTenderReview(r, excluded);
  return r;
}
