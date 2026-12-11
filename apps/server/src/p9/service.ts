import { board, deliveryFileRows, readDeliveryFile } from './deliveries.ts';
import { settingsForBid, currentDraft, persistSchedule } from './milestone-plan.ts';
import { safeName } from '../../../../packages/contracts/delivery-folders.ts';
import { inheritTenderPlan } from '../../../../packages/contracts/tender-milestones.ts';
import { applyPublication } from '../../../../packages/contracts/tender-publication.ts';
import { AppError } from '../../../../packages/contracts/index.ts';
import type { User } from '../../../../packages/contracts/index.ts';
import { BAFO_FIELDS, CHECKLIST_TEMPLATES, PIPELINE_LABEL, nodeDisplay, nodeName } from '../../../../packages/contracts/p9.ts';
import type { BidItem, BidMeeting, BidRound, BidTask, ChecklistItem, Clarification, NodeOperation, P9Bid, QuoteVersion, BidDoc, CreateRound, PatchRound, RollbackRound } from '../../../../packages/contracts/p9.ts';
import { aiDecompose, aiPlan, aiStrategyDirection, assistantReply, isTestMode, DEFAULT_CHAPTERS } from './ai.ts';
import { computeHealth, escalationFor, isOverdue, runChecks } from './checks.ts';
import { dateOnly, fmt, parseDate, validateReschedule } from './plan.ts';
import { tryAdvance } from './state-machine.ts';
import { allocateBidNumber, assertRoundWritable, canViewQuote, childById, children, collections, defaultRoundName, loadBid, loadChild, newId, requireQuoteAccess, roundsForBid, saveBid, saveChild, stamp } from './store.ts';
import { allowedRecord, canAccess } from '../crm.ts';
import { allRecords, db, get, put, record } from '../db.ts';
import { tenderCategoryLabel, validityOf } from '../../../../packages/contracts/tender.ts';
import type { ChecklistModule, ClauseReview, DecompItem, ManualRequirement, ReviewItem, TenderParseResult, TenderProgress, TenderProjectType, TenderWorkItem } from '../../../../packages/contracts/tender.ts';
import { getRun, parseSample, parseUpload, previousClauseSources, readRunFile, runningJobForBid, startJob } from '../tender/service.ts';
import { getRules } from '../tender/rules.ts';
import { applyFeedback, excludedOf, refreshTenderReview, reviewClause } from '../tender/review.ts';
import { appendManualRequirements, applyRequirementCompliance, requirementCounts, saveManualRequirement, type RequirementCompliance } from '../tender/requirements.ts';
import { fallbackGroups, makeGrouper, resolveWorkItemOwner, strongestOf, submissionWorkItems, type Grouper } from '../tender/workitems.ts';
import { modelStatus } from '../model.ts';
import { finalizeParseStats, measureParsePhase, runInParseStats, startParsePhase } from '../parse-stats.ts';
import type { SourceFile } from '../tender/extract.ts';

/** 业务时钟日期（db.now() 的日期部分，仓库约定；绝不硬编码 2026-10-24，演示时钟由 BUSINESS_CLOCK 控制）。 */
export const todayStr = () => dateOnly(stamp());
const addDays = (date: string, n: number) => fmt(new Date(parseDate(date).getTime() + n * 86400000));

/** ATB 检查字段（后端实测字段口径；原型 43 项为种子口径，不在此硬抄）。 */
const ATB_FIELDS: { key: string; label: string }[] = [
  { key: 'location', label: '项目地点' }, { key: 'supplyScope', label: '供货范围' },
  { key: 'deposit', label: '投标保证金' }, { key: 'tenderTarget', label: '招标对象' },
  { key: 'tenderForm', label: '招标形式' }, { key: 'customerRole', label: '客户角色' },
  { key: 'warrantyYears', label: '质保年限' }, { key: 'warrantyScope', label: '质保范围' },
  { key: 'paymentTerms', label: '付款节点' }, { key: 'currency', label: '报价币种' },
  { key: 'gridDate', label: '并网时间' }, { key: 'bidOpenAt', label: '开标时间' },
  { key: 'acdc', label: 'AC/DC' }, { key: 'productStandard', label: '产品标准响应要求' },
  { key: 'afterSalesYears', label: '售后服务年限' }, { key: 'afterSalesTraining', label: '售后培训需求' },
  { key: 'availability', label: '可利用率需求' }, { key: 'liability', label: '违约责任及比例' },
];
function atbFromOpp(opp: Record<string, unknown> | null) {
  const gaps = ATB_FIELDS.filter((f) => opp == null || opp[f.key] == null || opp[f.key] === '').map((f) => f.label);
  return { total: ATB_FIELDS.length, filled: ATB_FIELDS.length - gaps.length, gaps };
}
const ROUND_CHILD_TYPES = new Set(['bid_task', 'clarification', 'bid_meeting', 'bid_doc', 'bid_item']);
function currentRoundForBid(bidId: string) {
  return roundsForBid(bidId).find((round) => round.status === 'current');
}
function requestedRound(bidId: string, roundNo: unknown): number | undefined {
  if (roundNo === undefined) return undefined;
  const rounds = roundsForBid(bidId);
  if (!rounds.some((r) => r.roundNo === roundNo && r.status !== 'cancelled') && !(rounds.length === 0 && roundNo === 1)) {
    throw new AppError('INVALID_ARGUMENT', '指定的投标轮次不存在或已撤销', 400);
  }
  return roundNo as number;
}
function childBase<T extends string>(bid: P9Bid, id: string, type: T, name: string, roundNo?: number) {
  const round = ROUND_CHILD_TYPES.has(type) ? { roundNo: roundNo ?? currentRoundForBid(bid.id)?.roundNo ?? 1 } : {};
  return { id, type, bidId: bid.id, customerId: bid.customerId, entityType: 'bid', entityId: bid.id, name, ...round, createdAt: stamp(), updatedAt: stamp() };
}
function allDone(tasks: BidTask[]) {
  return tasks.length > 0 && tasks.every((t) => t.status === 'done' || t.status === 'cancelled');
}
function persistEscalations(bid: P9Bid, tasks: BidTask[]) {
  const today = todayStr();
  const readOnly = new Set(roundsForBid(bid.id).filter((r) => r.locked || r.status === 'cancelled').map((r) => r.roundNo));
  for (const t of tasks) {
    if (readOnly.has(t.roundNo ?? 1)) continue;
    const level = escalationFor(t, today);
    if (level !== t.escalationLevel) saveChild({ ...t, escalationLevel: level, updatedAt: stamp() });
  }
}
function createGapTasks(bid: P9Bid, gaps: string[]): BidTask[] {
  // 按标题全局去重（已完成也不重建，避免“完成缺口→检查仍不过→重建同一缺口”循环增殖）
  const existing = new Set(children<BidTask>(bid.id, 'bid_task').filter((t) => t.status !== 'cancelled').map((t) => t.title));
  const out: BidTask[] = [];
  for (const gap of gaps) {
    const title = `缺口：${gap}`.slice(0, 200);
    if (existing.has(title)) continue;
    const task: BidTask = {
      ...childBase(bid, newId('BT'), 'bid_task', title), title, bidItemId: null, node: bid.currentNode,
      assigneeId: null, assigneeRole: '', dueAt: dateOnly(bid.deadlineAt), priority: 'P0', status: 'todo',
      source: 'ai-check-gap', comments: [], result: null, completedAt: null, escalationLevel: null,
    };
    saveChild(task); out.push(task);
  }
  return out;
}
/** 单步条件推进（澄清并行节点为直通，不阻塞；门禁不通过则保持原节点）。 */
function nudge(bid: P9Bid): P9Bid {
  const r = tryAdvance(bid);
  return r.advanced ? saveBid(r.bid) : bid;
}

// ---- 列表 / 详情 -------------------------------------------------------------
export function listBids(user: User, q: Record<string, string>) {
  let rows = (allRecords('bid') as P9Bid[]).filter((b) => canAccess(user, b.customerId));
  if (q.status) rows = rows.filter((b) => b.status === q.status);
  if (q.node !== undefined && q.node !== '') rows = rows.filter((b) => String(b.currentNode) === q.node);
  if (q.ownerId) rows = rows.filter((b) => b.ownerId === q.ownerId);
  if (q.q) {
    const k = q.q.toLowerCase();
    rows = rows.filter((b) => [b.number, b.customerName, b.projectName, b.name].some((s) => (s || '').toLowerCase().includes(k)));
  }
  rows.sort((a, b) => (a.deadlineAt < b.deadlineAt ? -1 : 1));
  const limit = Math.min(50, Math.max(1, Number(q.limit) || 20));
  const cursor = Math.max(0, Number(q.cursor) || 0);
  const records = rows.slice(cursor, cursor + limit).map((bid) => {
    const { roundNo, name } = currentRoundForBid(bid.id) ?? { roundNo: 1, name: defaultRoundName(1) };
    return { ...bid, currentRound: { roundNo, name } };
  });
  return { records, total: rows.length, nextCursor: cursor + limit < rows.length ? cursor + limit : null, today: todayStr() };
}
export function bidDetail(user: User, id: string) {
  const bid = loadBid(user, id);
  const c = collections(id);
  const today = todayStr();
  const health = computeHealth(c.tasks, c.clarifications, c.checklist, today);
  const overdue = c.tasks.filter((t) => isOverdue(t, today));
  return {
    bid, rounds: c.rounds,
    health, blockers: health.blockers, overdueTasks: overdue,
    counts: {
      items: c.items.length, tasks: c.tasks.length, openTasks: c.tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled').length,
      clarifications: c.clarifications.length, unclosedClarifications: c.clarifications.filter((x) => x.status !== 'closed').length,
      checklist: c.checklist.length, checklistDone: c.checklist.filter((x) => x.status === 'done').length,
      meetings: c.meetings.length, docs: c.docs.length,
    },
    node: { current: bid.currentNode, name: nodeName(bid.currentNode), display: nodeDisplay(bid.currentNode) },
    today,
  };
}

// ---- 创建（自动启动 AI 协管：创建后即排计划；失败不阻断创建）-------------------
export async function createBid(user: User, body: Record<string, unknown>) {
  let opp: Record<string, unknown> | null = null;
  let customerId = String(body.customerId || '');
  let customerName = String(body.customerName || '');
  let projectName = String(body.projectName || '');
  if (body.opportunityId) {
    opp = allowedRecord(user, String(body.opportunityId), 'opportunity') as unknown as Record<string, unknown>;
    customerId = String(opp.customerId);
    const customer = record(customerId) as Record<string, unknown> | undefined;
    customerName = String(customer?.name || '');
    projectName = String(opp.name || projectName || '');
  } else {
    if (!customerId) throw new AppError('INVALID_ARGUMENT', '须提供 opportunityId 或 customerId', 400);
    const customer = allowedRecord(user, customerId, 'customer') as unknown as Record<string, unknown>;
    customerName = String(customer?.name || customerName || '');
    if (!projectName) projectName = '未命名项目';
  }
  const milestoneSettings = inheritTenderPlan(undefined,opp);
  if ((body.tenderSide === 'AC' || body.tenderSide === 'DC') && body.tenderSide !== milestoneSettings.selectedSide) {
    milestoneSettings.selectedSide=body.tenderSide;
    milestoneSettings.sideSource='手动选择';
  }
  const deadlineAt = String(body.deadlineAt || milestoneSettings.dates?.deadline || `${addDays(todayStr(), 20)}T14:00:00+08:00`);
  const number = allocateBidNumber();
  let bid: P9Bid = {
    id: newId('BID'), type: 'bid', number, customerId,
    opportunityId: body.opportunityId ? String(body.opportunityId) : null,
    customerName, projectName, name: `${customerName} · ${projectName}`,
    status: 'in_progress', currentNode: 1, ownerId: String(body.ownerId || user.id),
    sppTeam: String(body.sppTeam || ''), pricingTeam: (body.pricingTeam as string[]) || [],
    deadlineAt, milestoneSettings, createdAt: stamp(), updatedAt: stamp(), atb: atbFromOpp(opp),
    strategy: { scope: '', customer: '', competition: '', status: 'draft', updatedAt: stamp() },
    strategyHistory: [], aiPipeline: 'idle', aiDraft: null, aiLastError: null,
    reviewStatus: 'none', submission: null, award: null, groupUrl: null,
    customerRequirements: ((body.customerRequirements as { requirement: string; status?: string }[]) || []).map((r, i) => ({
      id: `REQ-${i + 1}`, requirement: r.requirement, status: (r.status as 'met' | 'deviation' | 'pending') || 'pending',
    })),
    approvalNo: null, approvalStatus: null,
  };
  bid = saveBid(bid); // 与 allocate 同步相邻，无 await 间隙
  for (const t of CHECKLIST_TEMPLATES) {
    saveChild({ ...childBase(bid, newId('CI'), 'checklist_item', t.title), templateId: t.id, title: t.title, category: t.category, required: t.required, status: 'pending', evidence: '' } as ChecklistItem);
  }
  saveChild(newRound(bid, 1, { name: defaultRoundName(1), reason: '首轮' }));
  // R1 初始报价版本（原型口径：质保 5 年 / 付款 3-4-3 / 备件不含 / 整机质保；仅商业条款，不含金额）
  saveChild({ ...childBase(bid, newId('QV'), 'quote_version', '报价单 v1'), roundNo: 1, version: 'v1',
    fields: { warrantyYears: '5 年', warrantyScope: '整机质保', paymentTerms: '3-4-3', spareParts: '不含备件', deliveryTerms: '', validity: '' }, status: 'confirmed' } as QuoteVersion);
  // 商机缺口转待澄清（不阻断发起，见原型 §5.7）
  for (const gap of bid.atb.gaps) {
    saveChild({ ...childBase(bid, newId('CL'), 'clarification', gap), phase: 'pre-bid', clarType: 'business', question: `ATB 缺口待补：${gap}`, answer: '', ownerId: null, dueAt: null, status: 'open', incorporated: false, source: 'atb-gap' } as Clarification);
  }
  // 自动启动：投标创建后 AI 即排计划（§8 触发点 1）；先落库 planning 再调 AI
  bid = saveBid({ ...bid, aiPipeline: 'planning' });
  try {
    const draft = await aiPlan(bid);
    bid = saveBid({ ...bid, aiDraft: draft, aiPipeline: 'plan_draft', aiLastError: null });
  } catch (e) {
    bid = saveBid({ ...bid, aiPipeline: 'planning', aiLastError: e instanceof Error ? e.message : String(e) });
  }
  return bid;
}

// ---- 策略 --------------------------------------------------------------------
export function getStrategy(user: User, id: string) {
  const bid = loadBid(user, id);
  return { currentNode: bid.currentNode, strategy: bid.strategy, history: bid.strategyHistory, pendingVersion: bid.strategyHistory.find((v) => v.status === 'draft') || null, currentRound: currentRoundLabel(id) };
}
export function putStrategy(user: User, id: string, body: Record<string, unknown>) {
  let bid = loadBid(user, id);
  if (typeof body.confirmVersion === 'number' && !bid.strategyHistory.some((x) => x.version === body.confirmVersion && x.status === 'draft')) {
    throw new AppError('NOT_FOUND', '待确认的策略版本不存在', 404);
  }
  const s = { ...bid.strategy };
  if (body.text !== undefined) s.text = String(body.text);
  if (body.scope !== undefined) s.scope = String(body.scope);
  if (body.customer !== undefined) s.customer = String(body.customer);
  if (body.competition !== undefined) s.competition = String(body.competition);
  if (body.status !== undefined) s.status = body.status as P9Bid['strategy']['status'];
  s.updatedAt = stamp();
  bid = { ...bid, strategy: s };
  if (typeof body.confirmVersion === 'number') {
    const v = bid.strategyHistory.find((x) => x.version === body.confirmVersion && x.status === 'draft');
    if (!v) throw new AppError('NOT_FOUND', '待确认的策略版本不存在', 404);
    v.status = 'confirmed';
    bid.strategy = { ...bid.strategy, aiDirection: v.direction, status: 'saved', updatedAt: stamp() };
  }
  bid = saveBid(bid);
  // 节点推进：开始填策略即完成商机判断（0→1）；归档即完成策略（1→2，门禁三段填满）
  if (bid.currentNode === 0) bid = nudge(bid);
  if (bid.strategy.status === 'archived' && bid.currentNode === 1) bid = nudge(bid);
  return getStrategy(user, id);
}
export async function regenerateStrategy(user: User, id: string, body: Record<string, unknown>) {
  let bid = loadBid(user, id);
  if (body.scope !== undefined || body.customer !== undefined || body.competition !== undefined) {
    bid = saveBid({ ...bid, strategy: { ...bid.strategy,
      ...(body.scope !== undefined ? { scope: String(body.scope) } : {}),
      ...(body.customer !== undefined ? { customer: String(body.customer) } : {}),
      ...(body.competition !== undefined ? { competition: String(body.competition) } : {}),
      updatedAt: stamp() } });
  }
  const { direction, source } = await aiStrategyDirection(bid, String(body.trigger || '执行中再评估'));
  const version = bid.strategyHistory.length + 1;
  const entry = {
    version, direction, changes: `触发：${String(body.trigger || '执行中再评估')}；新版方向待用户确认后生效。`,
    trigger: String(body.trigger || '执行中再评估'), bafoRound: currentRoundLabel(id),
    status: 'draft' as const, createdAt: stamp(), createdBy: user.id,
  };
  bid = saveBid({ ...bid, strategyHistory: [...bid.strategyHistory, entry] });
  return { version: entry, source, note: '策略版本为草稿，须经 PUT strategy 确认（confirmVersion）后闭环生效' };
}
function currentRoundLabel(bidId: string): string {
  return currentRoundForBid(bidId)?.label || 'R1';
}

// ---- 计划 / 甘特 ---------------------------------------------------------------
export function getPlan(user: User, id: string) {
  const bid = loadBid(user, id);
  const all = collections(id);
  // 标书拆解里要求全被改走、没开始的条目只留痕，不进计划（和分解表一致）
  const c = { ...all, items: all.items.filter((it) => !(it.tenderKey && !Number(it.requirementCount) && it.status === 'pending')) };
  const settings = settingsForBid(bid);
  const draft = bid.aiDraft && currentDraft(bid,settings);
  c.items = c.items.filter(it => {const side=it.tenderSide || it.title.match(/^(DC|AC)侧/)?.[1]; return !side || side===settings.selectedSide;});
  const gantt = [
    ...(draft?.items || []).map((it) => ({ kind: 'draft', ...it })),
    ...c.items.map((it) => ({ kind: 'item', id: it.id, title: it.title, node: it.node, assigneeRole: it.assigneeRole, assigneeId: it.assigneeId, start: it.start, end: it.end, status: it.status })),
  ];
  const today = todayStr();
  const workingLeft = workingDaysBetween(today, dateOnly(bid.deadlineAt));
  return { bidId: id, deadlineAt: bid.deadlineAt, draft, items: c.items, gantt, remainingWorkingDays: workingLeft, pipeline: bid.aiPipeline };
}
function workingDaysBetween(from: string, to: string): number {
  if (to < from) return 0;
  let n = 0; let d = parseDate(from);
  const end = parseDate(to);
  while (d <= end) { const day = d.getDay(); if (day !== 0 && day !== 6) n++; d = new Date(d.getTime() + 86400000); }
  return n;
}
export function addPlanItem(user: User, id: string, body: Record<string, unknown>) {
  const bid = loadBid(user, id);
  const today = todayStr();
  const item: BidItem = {
    ...childBase(bid, newId('BI'), 'bid_item', String(body.title), requestedRound(id, body.roundNo)), title: String(body.title),
    category: String(body.category || '技术'), sourceClause: String(body.sourceClause || ''),
    node: (body.node as BidItem['node']) ?? bid.currentNode,
    assigneeId: (body.assigneeId as string | null) ?? null, assigneeRole: String(body.assigneeRole || ''),
    start: String(body.start || today), end: String(body.end || dateOnly(bid.deadlineAt)),
    status: 'pending', deliverable: String(body.deliverable || ''),
    dependsOn: (body.dependsOn as string[]) || [],
  };
  saveChild(item);
  return item;
}
export function reschedulePlanItem(user: User, bidId: string, itemId: string, body: { start: string; end: string }) {
  const bid = loadBid(user, bidId);
  const item = loadChild<BidItem>(user, bid, itemId, 'bid_item');
  assertRoundWritable(bidId, item.roundNo);
  const all = children<BidItem>(bidId, 'bid_item');
  const deps = all.filter((x) => (item.dependsOn as string[] || []).includes(x.id));
  const v = validateReschedule(item, body, bid.deadlineAt, deps, bid.currentNode);
  if (!v.ok) throw new AppError('CONFLICT', v.reason, 409);
  const next = saveChild({ ...item, start: body.start, end: body.end, updatedAt: stamp() });
  // 联动回写：已派发任务的截止同步改期（已完成任务不回写）
  const task = children<BidTask>(bidId, 'bid_task').find((t) => t.bidItemId === item.id && (t.roundNo ?? 1) === (item.roundNo ?? 1) && t.status !== 'done' && t.status !== 'cancelled');
  if (task) saveChild({ ...task, dueAt: body.end, updatedAt: stamp() });
  return next;
}
export function reopenPlanItem(user: User, bidId: string, itemId: string) {
  const bid = loadBid(user, bidId);
  const item = loadChild<BidItem>(user, bid, itemId, 'bid_item');
  assertRoundWritable(bidId, item.roundNo);
  const next = saveChild({ ...item, status: 'pending', updatedAt: stamp() });
  const task = children<BidTask>(bidId, 'bid_task').find((t) => t.bidItemId === item.id && (t.roundNo ?? 1) === (item.roundNo ?? 1) && (t.status === 'done' || t.status === 'cancelled'));
  if (task) reopenTaskRecord(bid, task, user);
  return next;
}
export function patchDeliverableNaming(user: User, bidId: string, itemId: string, patch: { customerFolder?: string; customerFileName?: string }) {
  const bid = loadBid(user, bidId);
  const item = loadChild<BidItem>(user, bid, itemId, 'bid_item');
  assertRoundWritable(bidId, item.roundNo);
  const override = { ...item.customerNamingOverride };
  const updated: BidItem = { ...item, customerNamingOverride: override };
  if (patch.customerFolder !== undefined) {
    const parts = patch.customerFolder.split('/').map((part) => part.trim()).filter(Boolean);
    if (patch.customerFolder.trim().startsWith('/') || parts.some((part) => part === '.' || part === '..' || /[\\:\u0000-\u001f]/.test(part))) {
      throw new AppError('INVALID_ARGUMENT', '客户目录必须为投标文件下的相对路径', 400);
    }
    updated.customerFolder = parts.length ? parts.map(safeName).join('/') : undefined;
    override.folder = true;
  }
  if (patch.customerFileName !== undefined) {
    const name = patch.customerFileName.trim();
    if (name && (name === '.' || name === '..' || /[\\/:\u0000-\u001f]/.test(name))) {
      throw new AppError('INVALID_ARGUMENT', '请输入单一客户文件名', 400);
    }
    updated.customerFileName = name ? safeName(name) : undefined;
    override.fileName = true;
  }
  return saveChild(updated);
}
function reopenTaskRecord(bid: P9Bid, task: BidTask, user: User): BidTask {
  return saveChild({ ...task, status: 'todo', completedAt: null, updatedAt: stamp(),
    comments: [...task.comments, { id: newId('CM'), author: '系统', text: `由 ${user.name} 重新打开`, at: stamp() }] });
}

// ---- 文档 / 会议 / 文件 ---------------------------------------------------------
/**
 * 文件列表：招标文件解析不再只登记一条「整包」记录，而是把最新一次解析里的每个文件列进「招标文件原件」，可以点开原文件。
 * 这些行由解析记录现算，不单独落库；重传新版后自动换成新版的文件。
 */
const KB = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
function tenderDocRows(doc: BidDoc, historical: boolean) {
  let run: TenderParseResult;
  try { run = getRun(String(doc.tenderRunId)); } catch { return [doc]; }
  return run.files.map((f) => ({
    ...doc, id: `${doc.id}-${f.id}`, filename: f.name, size: KB(f.size), status: '进行中',
    tenderFileId: historical ? `bid-doc:${doc.id}:${f.id}` : f.id, tenderPath: f.path,
    fileRole: f.role, parseNote: f.status === 'ok' ? '' : f.note || f.status,
  }));
}
export function listDocs(user: User, id: string) {
  loadBid(user, id);
  const docs = children<BidDoc>(id, 'bid_doc');
  const pkg = latestTenderDoc(id);
  return pkg ? [...docs.filter((d) => !d.tenderRunId), ...tenderDocRows(pkg, false)] : docs;
}

export function listFiles(user: User, id: string) {
  loadBid(user, id);
  const docs = children<BidDoc>(id, 'bid_doc');
  return [...docs.flatMap((doc) => doc.tenderRunId ? tenderDocRows(doc, true) : [doc]), ...deliveryFileRows(user, id)];
}

/** 打开一次解析里的原文件，或已上传的交付物。 */
export async function tenderFile(user: User, bidId: string, fileId: string) {
  const bid = loadBid(user, bidId);
  if (fileId.startsWith('delivery:')) {
    const file = readDeliveryFile(user, bidId, fileId.slice('delivery:'.length));
    return { ...file, mime: 'application/octet-stream', inline: false };
  }
  if (fileId.startsWith('bid-doc:')) {
    const [, docId, ...parts] = fileId.split(':');
    const doc = loadChild<BidDoc>(user, bid, docId, 'bid_doc');
    if (!doc.tenderRunId || !parts.length) throw new AppError('NOT_FOUND', '招标文件不存在', 404);
    return readRunFile(String(doc.tenderRunId), parts.join(':'));
  }
  const separator = fileId.indexOf(':');
  if (separator < 0) return readRunFile(latestRun(bidId).id, fileId);
  const runId = fileId.slice(0, separator);
  const historicalFileId = fileId.slice(separator + 1);
  const approved = children<BidDoc>(bidId, 'bid_doc').some((doc) =>
    doc.bidId === bidId && doc.tenderRunId === runId && (doc.bsd as BsdState | undefined)?.status === 'approved');
  if (!approved || !historicalFileId) throw new AppError('NOT_FOUND', '这份文件不在此投标已审核的标书中', 404);
  return readRunFile(runId, historicalFileId);
}
export function addDoc(user: User, id: string, body: Record<string, unknown>) {
  const bid = loadBid(user, id);
  const doc: BidDoc = {
    ...childBase(bid, newId('DOC'), 'bid_doc', String(body.filename), requestedRound(id, body.roundNo)), filename: String(body.filename),
    category: String(body.category || '招标文件原件'), version: String(body.version || 'v1'),
    size: String(body.size || ''), uploader: user.id, status: 'uploaded',
    chapters: (body.chapters as BidDoc['chapters']) || [], parseStatus: 'pending', parseError: null,
  };
  saveChild(doc);
  return doc;
}
async function decomposeIntoBid(bid: P9Bid, chapters: BidDoc['chapters'], roundNo: number): Promise<{ items: BidItem[]; source: string }> {
  const { items, source } = await aiDecompose(bid, chapters);
  assertRoundWritable(bid.id, roundNo);
  const existing = new Set(children<BidItem>(bid.id, 'bid_item')
    .filter((x) => (x.roundNo ?? 1) === roundNo && x.status !== 'cancelled').map((x) => `${x.title}|${x.sourceClause}`));
  const out: BidItem[] = [];
  const today = todayStr();
  for (const it of items) {
    if (existing.has(`${it.title}|${it.sourceClause}`)) continue;
    const rec: BidItem = {
      ...childBase(bid, newId('BI'), 'bid_item', it.title, roundNo), title: it.title, category: it.category,
      sourceClause: it.sourceClause, node: it.node as BidItem['node'], assigneeId: null, assigneeRole: it.role,
      start: today, end: dateOnly(bid.deadlineAt), status: 'pending', deliverable: '', dependsOn: [],
    };
    saveChild(rec); out.push(rec);
  }
  return { items: out, source };
}
export async function parseDoc(user: User, bidId: string, docId: string) {
  const bid = loadBid(user, bidId);
  const doc = loadChild<BidDoc>(user, bid, docId, 'bid_doc');
  assertRoundWritable(bidId, doc.roundNo);
  let chapters = doc.chapters;
  if (!chapters.length) {
    if (!isTestMode()) throw new AppError('CONFLICT', '该文档无章节内容可解析（后端仅存元数据，文件内容解析由数据组/前端传入章节后重试）', 409);
    chapters = DEFAULT_CHAPTERS;
  }
  saveChild({ ...doc, parseStatus: 'parsing', updatedAt: stamp() });
  try {
    const { items, source } = await decomposeIntoBid(bid, chapters, doc.roundNo ?? 1);
    const parsed = saveChild({ ...doc, chapters, parseStatus: 'parsed', status: 'parsed', parseError: null, updatedAt: stamp() });
    // 解析完成即自动启动拆标书（§8 触发点 1）：未下发前流水线进入 decomposing（草稿已更新，待一次确认）
    let next = loadBid(user, bidId);
    if (['idle', 'planning', 'plan_draft', 'decomposing'].includes(next.aiPipeline)) {
      next = saveBid({ ...next, aiPipeline: 'decomposing', aiLastError: null });
    } else if (['dispatched', 'executing'].includes(next.aiPipeline)) {
      // 已下发后新增拆解项直接成任务，不卡死已执行流程
      for (const it of items) {
        saveChild({ ...childBase(next, newId('BT'), 'bid_task', it.title, it.roundNo), title: it.title, bidItemId: it.id, node: it.node, assigneeId: null, assigneeRole: it.assigneeRole, dueAt: it.end, priority: 'P1', status: 'todo', source: 'decompose-after-dispatch', comments: [], result: null, completedAt: null, escalationLevel: null } as BidTask);
      }
    }
    return { doc: parsed, decomposed: items, source, pipeline: next.aiPipeline };
  } catch (e) {
    saveChild({ ...doc, parseStatus: 'failed', parseError: e instanceof Error ? e.message : String(e), updatedAt: stamp() });
    throw e;
  }
}
export function listMeetings(user: User, id: string) {
  loadBid(user, id);
  return children<BidMeeting>(id, 'bid_meeting');
}
export function addMeeting(user: User, id: string, body: Record<string, unknown>) {
  let bid = loadBid(user, id);
  const m: BidMeeting = {
    ...childBase(bid, newId('MT'), 'bid_meeting', String(body.title), requestedRound(id, body.roundNo)), title: String(body.title),
    meetingType: String(body.meetingType || '内部会'), startsAt: String(body.startsAt),
    endsAt: body.endsAt ? String(body.endsAt) : null, participants: (body.participants as string[]) || [],
    organizer: user.id, status: 'scheduled', minutes: String(body.minutes || ''), recording: String(body.recording || ''),
  };
  saveChild(m);
  if (bid.currentNode === 3) bid = nudge(bid); // 开工会召开 → 进入澄清跟进（并行节点直通）
  return m;
}

// ---- 待办 ----------------------------------------------------------------------
export function listTodos(user: User, id: string, q: Record<string, string>) {
  loadBid(user, id);
  let rows = children<BidTask>(id, 'bid_task');
  if (q.assignee === 'me') rows = rows.filter((t) => t.assigneeId === user.id);
  if (q.status) rows = rows.filter((t) => t.status === q.status);
  if (q.overdue === 'true') { const today = todayStr(); rows = rows.filter((t) => isOverdue(t, today)); }
  rows.sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1));
  return rows;
}
export function addTodo(user: User, id: string, body: Record<string, unknown>) {
  let bid = loadBid(user, id);
  const task: BidTask = {
    ...childBase(bid, newId('BT'), 'bid_task', String(body.title), requestedRound(id, body.roundNo)), title: String(body.title),
    bidItemId: null, node: (body.node as BidTask['node']) ?? bid.currentNode,
    assigneeId: (body.assigneeId as string | null) ?? null, assigneeRole: String(body.assigneeRole || ''),
    dueAt: String(body.dueAt || dateOnly(bid.deadlineAt)), priority: (body.priority as BidTask['priority']) || 'P1',
    status: 'todo', source: String(body.source || 'manual'), comments: [], result: null, completedAt: null, escalationLevel: null,
  };
  saveChild(task);
  if (bid.aiPipeline === 'dispatched') saveBid({ ...bid, aiPipeline: 'executing' });
  return task;
}
export function completeTodo(user: User, bidId: string, taskId: string, body: { outcome: string; note: string }) {
  let bid = loadBid(user, bidId);
  const task = loadChild<BidTask>(user, bid, taskId, 'bid_task');
  assertRoundWritable(bidId, task.roundNo);
  const statusMap: Record<string, BidTask['status']> = { completed: 'done', partial: 'partial', cancelled: 'cancelled', delayed: 'delayed' };
  const status = statusMap[body.outcome] || 'done';
  const next = saveChild({ ...task, status, completedAt: status === 'done' ? stamp() : null, updatedAt: stamp(),
    result: { outcome: body.outcome, note: body.note, at: stamp(), by: user.id },
    comments: [...task.comments, { id: newId('CM'), author: user.name, text: body.note, at: stamp() }] });
  // 完成即检查（§8 链路 6）：全部任务完成时自动跑四源体检
  let autoCheck: ReturnType<typeof runChecks> | null = null;
  let gapTasks: BidTask[] = [];
  const tasks = children<BidTask>(bidId, 'bid_task');
  if (bid.aiPipeline === 'dispatched') bid = saveBid({ ...bid, aiPipeline: 'executing' });
  if (allDone(tasks) && (bid.aiPipeline === 'executing' || bid.aiPipeline === 'dispatched')) {
    const c = collections(bidId);
    persistEscalations(bid, c.tasks);
    autoCheck = runChecks(c.tasks, c.clarifications, c.checklist, bid.customerRequirements, todayStr());
    if (autoCheck.passed) {
      bid = saveBid({ ...bid, aiPipeline: 'review', reviewStatus: 'pending' });
    } else {
      gapTasks = createGapTasks(bid, autoCheck.gaps);
      bid = saveBid({ ...bid, aiPipeline: 'executing' });
    }
  }
  if (bid.currentNode === 4 || bid.currentNode === 7) bid = nudge(bid);
  return { task: next, autoCheck, gapTasks, pipeline: bid.aiPipeline };
}
export function commentTodo(user: User, bidId: string, taskId: string, text: string) {
  const bid = loadBid(user, bidId);
  const task = loadChild<BidTask>(user, bid, taskId, 'bid_task');
  return saveChild({ ...task, comments: [...task.comments, { id: newId('CM'), author: user.name, text, at: stamp() }], updatedAt: stamp() });
}
export function reopenTodo(user: User, bidId: string, taskId: string) {
  const bid = loadBid(user, bidId);
  const task = loadChild<BidTask>(user, bid, taskId, 'bid_task');
  assertRoundWritable(bidId, task.roundNo);
  if (task.status === 'todo' || task.status === 'in_progress') throw new AppError('CONFLICT', '该待办尚未完成，无需重新打开', 409);
  return reopenTaskRecord(bid, task, user);
}

// ---- 澄清（两态过滤：未闭环 / 已进标书）-------------------------------------------
export function listClarifications(user: User, id: string, q: Record<string, string>) {
  loadBid(user, id);
  let rows = children<Clarification>(id, 'clarification').filter((c) => q.status === 'cancelled' || c.status !== 'cancelled');
  if (q.filter === 'unclosed') rows = rows.filter((c) => c.status !== 'closed');
  else if (q.filter === 'in-bid') rows = rows.filter((c) => c.incorporated);
  else if (q.status) rows = rows.filter((c) => c.status === q.status);
  rows.sort((a, b) => (a.dueAt || '9999') < (b.dueAt || '9999') ? -1 : 1);
  return rows;
}
export function addClarification(user: User, id: string, body: Record<string, unknown>) {
  const bid = loadBid(user, id);
  const c: Clarification = {
    ...childBase(bid, newId('CL'), 'clarification', String(body.question).slice(0, 200), requestedRound(id, body.roundNo)), phase: (body.phase as Clarification['phase']) || 'pre-bid',
    clarType: (body.clarType as Clarification['clarType']) || 'technical', question: String(body.question),
    answer: String(body.answer || ''), ownerId: (body.ownerId as string | null) ?? null,
    dueAt: (body.dueAt as string | null) ?? null, status: body.answer ? 'answered' : 'open',
    incorporated: body.incorporated === true, source: String(body.source || 'manual'),
  };
  saveChild(c);
  return c;
}
export function syncComplianceClarification(
  user: User, bidId: string, roundNo: number, source: Pick<DecompItem, 'clauseKey' | 'text' | 'refined'>, confirmation: RequirementCompliance,
) {
  if (!source.clauseKey) return;
  const existing = children<Clarification>(bidId, 'clarification')
    .find((c) => c.source === 'compliance' && c.clauseKey === source.clauseKey);
  const sent = existing && (existing.sentAt || existing.incorporated || existing.answer || ['answered', 'closed'].includes(existing.status));
  if (confirmation.compliance !== 'clarify') {
    if (existing?.status === 'open' && !sent) saveChild({ ...existing, status: 'cancelled' });
    return;
  }
  const question = `${confirmation.clarification}\n需求要点：${(source.refined || source.text).slice(0, 800)}`;
  if (existing) {
    saveChild({ ...existing, name: question.slice(0, 200), question, status: existing.status === 'cancelled' ? 'open' : existing.status });
    return;
  }
  const bid = loadBid(user, bidId);
  saveChild({
    ...childBase(bid, newId('CL'), 'clarification', question.slice(0, 200), roundNo),
    phase: 'pre-bid', clarType: 'technical', question, answer: '', ownerId: user.id,
    dueAt: null, status: 'open', incorporated: false, source: 'compliance', clauseKey: source.clauseKey,
  } satisfies Clarification);
}

/** 契约外补充（见汇报）：澄清状态流转（答复/关闭/进标书/重开）——§3 只列 GET/POST，无状态变更口。 */
export function updateClarification(user: User, bidId: string, clarId: string, body: Record<string, unknown>) {
  let bid = loadBid(user, bidId);
  const c = loadChild<Clarification>(user, bid, clarId, 'clarification');
  const next = saveChild({ ...c,
    ...(body.status !== undefined ? { status: body.status as Clarification['status'] } : {}),
    ...(body.incorporated !== undefined ? { incorporated: body.incorporated === true } : {}),
    ...(body.answer !== undefined ? { answer: String(body.answer) } : {}),
    updatedAt: stamp() });
  if (next.status === 'closed' && (bid.currentNode === 4 || bid.currentNode === 7)) bid = nudge(bid);
  return next;
}

/** 契约外补充（见汇报）：checklist 实例完成口——§3 只列 GET checks，无实例完成口，检查无法闭环。 */
export function completeChecklistItem(user: User, bidId: string, itemId: string, evidence?: string) {
  const bid = loadBid(user, bidId);
  const item = loadChild<ChecklistItem>(user, bid, itemId, 'checklist_item');
  return saveChild({ ...item, status: 'done', evidence: evidence || item.evidence || '', updatedAt: stamp() });
}

// ---- 检查 / 复查 / 交标 -----------------------------------------------------------
export function getChecks(user: User, id: string) {
  const bid = loadBid(user, id);
  const c = collections(id);
  return { bidId: id, pipeline: bid.aiPipeline, reviewStatus: bid.reviewStatus, report: runChecks(c.tasks, c.clarifications, c.checklist, bid.customerRequirements, todayStr()), checklist: c.checklist };
}
export function submitReview(user: User, id: string, body: { decision: string; reviewer?: string; notes?: string }) {
  let bid = loadBid(user, id);
  const c = collections(id);
  const report = runChecks(c.tasks, c.clarifications, c.checklist, bid.customerRequirements, todayStr());
  if (body.decision === 'approved' && !report.passed) {
    throw new AppError('CONFLICT', `人工复查门禁未通过：${report.gaps.join('；')}`, 409);
  }
  if (body.decision === 'approved') {
    bid = saveBid({ ...bid, reviewStatus: 'approved', aiPipeline: 'review' });
    if (bid.currentNode === 5) bid = nudge(bid); // 复查批准 → 进入交标节点
  } else {
    bid = saveBid({ ...bid, reviewStatus: 'rejected', aiPipeline: 'executing' });
  }
  return { bid, report, reviewer: body.reviewer || user.name, notes: body.notes || '' };
}
export function submitBid(user: User, id: string, body: Record<string, unknown>) {
  let bid = loadBid(user, id);
  if (bid.reviewStatus !== 'approved') throw new AppError('CONFLICT', '交标前须先通过人工复查（POST submit-review 批准）', 409);
  for (const f of ['submittedAt']) if (!body[f]) throw new AppError('INVALID_ARGUMENT', `交标记录缺少 ${f}`, 400);
  bid = saveBid({ ...bid,
    submission: { submittedAt: String(body.submittedAt), deposit: String(body.deposit || ''), method: String(body.method || ''), copies: String(body.copies || ''), credential: String(body.credential || '') },
    status: 'submitted', aiPipeline: 'submitted' });
  // 节点链：5→6（复查已批准）→7（交标记录齐备），门禁不通过则停在原节点
  while (bid.currentNode < 7) { const r = tryAdvance(bid); if (!r.advanced) break; bid = r.bid; }
  bid = saveBid(bid);
  return bid;
}

// ---- BAFO（只做差异呈现，不做优劣判断、不评分、不排序、不给价格建议）----------------
export function diffQuoteVersions(prev: QuoteVersion | undefined, curr: QuoteVersion | undefined) {
  if (!prev || !curr) return [];
  return BAFO_FIELDS.filter((f) => (prev.fields[f.key] || '') !== (curr.fields[f.key] || '')).map((f) => ({
    field: f.key, label: f.label, oldValue: prev.fields[f.key] || '', newValue: curr.fields[f.key] || '',
    status: curr.status === 'confirmed' ? 'confirmed' : 'pending',
  }));
}
function latestQuoteForRound(quotes: QuoteVersion[], roundNo: number) {
  return quotes.filter((quote) => (quote.roundNo ?? 1) === roundNo)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)
      || b.version.localeCompare(a.version, undefined, { numeric: true }))[0];
}
export function getBafo(user: User, id: string) {
  loadBid(user, id);
  const { rounds, quotes } = collections(id);
  const versions = rounds.map((r) => ({ round: r.label, quote: latestQuoteForRound(quotes, r.roundNo) || null }));
  const diffs: Record<string, ReturnType<typeof diffQuoteVersions>> = {};
  for (let i = 1; i < versions.length; i++) {
    const [prev, curr] = [versions[i - 1], versions[i]];
    diffs[`${prev.round}→${curr.round}`] = diffQuoteVersions(prev.quote ?? undefined, curr.quote ?? undefined);
  }
  const current = rounds.find((r) => r.status === 'current');
  const currentQuote = current && latestQuoteForRound(quotes, current.roundNo);
  return {
    bidId: id, currentRound: current?.label || 'R1', rounds, versions, diffs,
    finalDefinition: currentQuote ? `最终版 = 最新技术方案 + 报价单 ${currentQuote.version}（${current.label} · ${current.name}，严格权限）` : '暂无报价版本',
  };
}

function newRound(bid: P9Bid, roundNo: number, body: CreateRound): BidRound {
  const label = `R${roundNo}`;
  return {
    ...childBase(bid, newId('BR'), 'bid_round', body.name), roundNo, label, status: 'current',
    startedAt: stamp(), dueAt: body.dueAt || null, final: body.final ?? false, locked: false, summary: body.reason || '',
  };
}
type RoundOperation =
  | { type: 'advance'; fromRoundNo: number; toRoundNo: number; reason: string; locked: boolean; carriedFrom: string[] }
  | { type: 'rollback'; fromRoundNo: number; toRoundNo: number; reason: string; cancelledTaskIds: string[]; cancelledItemIds: string[] };
function logRoundOperation(user: User, bid: P9Bid, operation: RoundOperation) {
  const { id } = bid;
  put('p9_round_history', newId('RH'), { bidId: id, by: user.id, author: user.name, at: stamp(), ...operation }, user.id, id);
  saveBid(bid);
}
function bidTransaction<T>(apply: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = apply();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
export function transitionBidNode(user: User, id: string, operation: NodeOperation) {
  return bidTransaction(() => {
    const bid = loadBid(user, id);
    if (bid.currentNode !== operation.fromNode) {
      throw new AppError('CONFLICT', '当前节点已变化，请确认最新节点后重新操作', 409);
    }
    if (bid.status === 'voided' || bid.status === 'awarded' || bid.status === 'lost' || bid.currentNode === 9) {
      throw new AppError('CONFLICT', '投标已结束，不能再调整节点', 409);
    }
    let next: P9Bid;
    if (operation.action === 'advance') {
      const result = tryAdvance(bid);
      if (!result.advanced) throw new AppError('NODE_GATE', result.reason, 409);
      if (bid.currentNode === 3) {
        const roundNo = currentRoundForBid(id)?.roundNo ?? 1;
        const hasMeeting = children<BidMeeting>(id, 'bid_meeting').some(meeting => (meeting.roundNo ?? 1) === roundNo);
        if (!hasMeeting) throw new AppError('NODE_GATE', '当前轮次尚无开工会记录', 409);
      }
      next = result.bid;
    } else {
      if (operation.toNode >= bid.currentNode) {
        throw new AppError('INVALID_ARGUMENT', '请选择已通过的节点作为回退目标', 400);
      }
      next = { ...bid, currentNode: operation.toNode };
    }
    const logId = newId('NH');
    put('p9_node_history', logId, {
      id: logId, bidId: id, by: user.id, author: user.name, at: stamp(),
      action: operation.action, fromNode: bid.currentNode, toNode: next.currentNode, reason: operation.reason,
    }, user.id, id);
    return { currentNode: saveBid(next).currentNode };
  });
}
function advanceRound(user: User, id: string, body: Omit<CreateRound, 'name'> & { name?: string }, fields?: Record<string, string>) {
  return bidTransaction(() => {
    const bid = loadBid(user, id);
    const { rounds, quotes, items, tasks } = collections(id);
    const previous = rounds.find((r) => r.status === 'current') ?? newRound(bid, 1, { name: defaultRoundName(1), reason: '首轮' });
    const nextNo = (rounds.at(-1)?.roundNo ?? previous.roundNo) + 1;
    const round = newRound(bid, nextNo, { ...body, name: body.name ?? defaultRoundName(nextNo) });
    const prevQuote = latestQuoteForRound(quotes, previous.roundNo);
    const quote: QuoteVersion = {
      ...childBase(bid, newId('QV'), 'quote_version', `报价单 v${nextNo}`), roundNo: nextNo, version: `v${nextNo}`,
      fields: { ...prevQuote?.fields, ...fields }, status: 'pending',
    };
    const ids = [...new Set(body.carryDeliveryTaskIds ?? [])];
    const candidates = ids.length ? new Map(board(user, id).stages.flatMap((stage) => stage.tasks).map((t) => [t.id, t])) : new Map();
    const copiedTasks: BidTask[] = [];
    const missingTaskIds: string[] = [];
    for (const key of ids) {
      const task = candidates.get(key);
      if (!task) {
        missingTaskIds.push(key);
        continue;
      }
      const source = tasks.find((t) => t.id === task.recordId);
      const bidItemId = source?.bidItemId ?? task.bidItemId ?? null;
      const item = items.find((i) => i.id === bidItemId);
      const title = task.output || task.title;
      copiedTasks.push(saveChild({
        ...childBase(bid, newId('BT'), 'bid_task', title, nextNo), title, bidItemId, node: task.node as BidTask['node'],
        assigneeId: source?.assigneeId ?? item?.assigneeId ?? (!task.recordId && task.assigned ? bid.ownerId : null),
        assigneeRole: source?.assigneeRole ?? item?.assigneeRole ?? '', dueAt: round.dueAt || task.due,
        assigneeName: source?.assigneeName ?? item?.assigneeName, tenderSide: task.side,
        priority: source?.priority ?? 'P1', status: 'todo', source: 'round-carry', carriedFrom: key,
        comments: [], result: null, completedAt: null, escalationLevel: null,
      }));
    }
    const locked = body.lockPrevious ?? false;
    saveChild({ ...previous, status: 'done', locked });
    const created = saveChild(round);
    const quoteVersion = saveChild(quote);
    logRoundOperation(user, bid, { type: 'advance', fromRoundNo: previous.roundNo, toRoundNo: nextNo, reason: round.summary, locked, carriedFrom: copiedTasks.map((t) => t.carriedFrom!) });
    return { round: created, rounds: roundsForBid(id), quoteVersion, copiedTasks, missingTaskIds, diffsVsPrevious: diffQuoteVersions(prevQuote, quoteVersion) };
  });
}
export function createRound(user: User, id: string, body: CreateRound) {
  const { diffsVsPrevious: _legacyDiffs, ...result } = advanceRound(user, id, body);
  return result;
}
export function createBafoRound(user: User, id: string, body: { summary?: string; fields?: Record<string, string> }) {
  const { round, quoteVersion, diffsVsPrevious } = advanceRound(user, id, { reason: body.summary }, body.fields);
  return { round, quoteVersion, diffsVsPrevious };
}
export function patchRound(user: User, id: string, roundNo: number, body: PatchRound) {
  return bidTransaction(() => {
    loadBid(user, id);
    const round = roundsForBid(id).find((r) => r.roundNo === roundNo);
    if (!round) throw new AppError('NOT_FOUND', '投标轮次不存在', 404);
    if (round.status === 'cancelled') throw new AppError('CONFLICT', '已撤销的轮次不能修改', 409);
    if (body.locked !== undefined && round.status !== 'done') {
      throw new AppError('INVALID_ARGUMENT', '只有已结束的轮次可以修改锁定状态', 400);
    }
    const updated = saveChild({
      ...round, ...body,
      dueAt: body.dueAt === undefined ? round.dueAt : body.dueAt || null,
    });
    return { round: updated, rounds: roundsForBid(id) };
  });
}
export function rollbackRound(user: User, id: string, { toRoundNo, reason }: RollbackRound) {
  return bidTransaction(() => {
    const bid = loadBid(user, id);
    const { rounds, tasks, items } = collections(id);
    const target = rounds.find((r) => r.roundNo === toRoundNo);
    if (target?.status !== 'done') throw new AppError('INVALID_ARGUMENT', '请选择一个已结束的轮次作为回退目标', 400);
    if (!reason.trim()) throw new AppError('INVALID_ARGUMENT', '请填写回退原因', 400);
    const now = stamp();
    const note = `轮次回退到 R${toRoundNo}：${reason}`;
    for (const round of rounds) {
      if (round.roundNo > toRoundNo && round.status !== 'cancelled') {
        saveChild({ ...round, status: 'cancelled', cancelledReason: reason });
      }
    }
    saveChild({ ...target, status: 'current', locked: false });
    const cancelledTaskIds: string[] = [];
    for (const task of tasks) {
      if ((task.roundNo ?? 1) <= toRoundNo || task.status === 'done' || task.status === 'cancelled') continue;
      saveChild({
        ...task, status: 'cancelled', result: { outcome: 'cancelled', note, at: now, by: user.id },
        comments: [...(task.comments ?? []), { id: newId('CM'), author: '系统', text: note, at: now }],
      });
      cancelledTaskIds.push(task.id);
    }
    const cancelledItemIds: string[] = [];
    for (const item of items) {
      if ((item.roundNo ?? 1) <= toRoundNo || ['done', 'completed', 'archived', '已完成', '已归档', 'cancelled', '已取消'].includes(item.status)) continue;
      saveChild({ ...item, status: 'cancelled' });
      cancelledItemIds.push(item.id);
    }
    logRoundOperation(user, bid, {
      type: 'rollback', fromRoundNo: rounds.find((r) => r.status === 'current')!.roundNo, toRoundNo, reason,
      cancelledTaskIds, cancelledItemIds,
    });
    return { rounds: roundsForBid(id), cancelledTaskIds, cancelledItemIds };
  });
}
export function listQuoteVersions(user: User, id: string) {
  const bid = loadBid(user, id);
  requireQuoteAccess(user, bid);
  return children<QuoteVersion>(id, 'quote_version').sort((a, b) => a.roundNo - b.roundNo);
}
export function quoteVisibility(user: User, id: string) {
  const bid = loadBid(user, id);
  return { visible: canViewQuote(user, bid), placeholder: canViewQuote(user, bid) ? null : '已报价（金额不可见，须 admin 或 pricingTeam 成员查看）' };
}

// ---- 定标 / 建群 / 助理 --------------------------------------------------------------
export function closeBid(user: User, id: string, body: { result: 'won' | 'lost'; reason?: string; lessons?: string[] }) {
  let bid = loadBid(user, id);
  bid = saveBid({ ...bid,
    award: { result: body.result, reason: body.reason || '', lessons: body.lessons || [], closedAt: stamp() },
    status: body.result === 'won' ? 'awarded' : 'lost' });
  while (bid.currentNode < 9) { const r = tryAdvance(bid); if (!r.advanced) break; bid = r.bid; }
  bid = saveBid(bid);
  return bid;
}
export function createGroup(user: User, id: string) {
  let bid = loadBid(user, id);
  if (bid.groupUrl) return { groupUrl: bid.groupUrl, members: groupMembers(id), existing: true };
  const groupUrl = `https://group.placeholder.sales-buddy/bid/${bid.number}`;
  bid = saveBid({ ...bid, groupUrl });
  return { groupUrl, members: groupMembers(id), existing: false };
}
function groupMembers(bidId: string): string[] {
  const bid = childById<P9Bid>(bidId, 'bid');
  const tasks = children<BidTask>(bidId, 'bid_task');
  const set = new Set<string>();
  if (bid?.ownerId) set.add(bid.ownerId);
  for (const p of bid?.pricingTeam || []) set.add(p);
  for (const t of tasks) if (t.assigneeId) set.add(t.assigneeId);
  return [...set];
}
export async function assistantChat(user: User, id: string, question: string) {
  const bid = loadBid(user, id);
  const c = collections(id);
  const today = todayStr();
  const open = c.tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled');
  const health = computeHealth(c.tasks, c.clarifications, c.checklist, today);
  const r = await assistantReply(bid, question, {
    openTasks: open.length, overdue: c.tasks.filter((t) => isOverdue(t, today)).length,
    unclosedClars: c.clarifications.filter((x) => x.status !== 'closed').length, health: health.score,
  });
  return { bidId: id, ...r, footer: 'AI 会引用本标数据回答 · 结论仅供内部参考' };
}

// ---- AI 协管主链路（§8）----------------------------------------------------------------
export async function aiPlanRoute(user: User, id: string) {
  let bid = loadBid(user, id);
  bid = saveBid({ ...bid, aiPipeline: 'planning', aiLastError: null });
  try {
    const draft = await aiPlan(bid);
    bid = saveBid({ ...bid, aiDraft: draft, aiPipeline: 'plan_draft', aiLastError: null });
    return { pipeline: bid.aiPipeline, draft, source: draft.source };
  } catch (e) {
    bid = saveBid({ ...bid, aiPipeline: 'planning', aiLastError: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}
export async function aiDecomposeRoute(user: User, id: string, documentId?: string) {
  const bid = loadBid(user, id);
  const docs = children<BidDoc>(id, 'bid_doc');
  const doc = documentId ? docs.find((d) => d.id === documentId) : docs[docs.length - 1];
  if (!doc) throw new AppError('CONFLICT', '尚无招标文件可拆解，须先上传文档', 409);
  const { items, source } = await decomposeIntoBid(bid, doc.chapters.length ? doc.chapters : DEFAULT_CHAPTERS, doc.roundNo ?? 1);
  let next = loadBid(user, id);
  if (['idle', 'planning', 'plan_draft', 'decomposing'].includes(next.aiPipeline)) {
    next = saveBid({ ...next, aiPipeline: 'decomposing', aiLastError: null });
  } else if (['dispatched', 'executing'].includes(next.aiPipeline)) {
    for (const it of items) {
      saveChild({ ...childBase(next, newId('BT'), 'bid_task', it.title, it.roundNo), title: it.title, bidItemId: it.id, node: it.node, assigneeId: null, assigneeRole: it.assigneeRole, dueAt: it.end, priority: 'P1', status: 'todo', source: 'decompose-after-dispatch', comments: [], result: null, completedAt: null, escalationLevel: null } as BidTask);
    }
  }
  return { pipeline: next.aiPipeline, decomposed: items, source, note: '拆解已更新计划；下发前须用户一次确认（POST ai/dispatch）' };
}
/** 确认即下发（唯一必需人工动作）：草稿落库 → 生成任务/待办 → 按 RACI 分派提醒。 */
export function aiDispatch(user: User, id: string) {
  let bid = loadBid(user, id);
  if (!bid.aiDraft || !['plan_draft', 'decomposing', 'planning'].includes(bid.aiPipeline)) {
    throw new AppError('CONFLICT', '尚无可下发的 AI 计划草稿，须先生成计划（POST ai/plan）', 409);
  }
  const settings = settingsForBid(bid);
  if (!settings.selectedSide) throw new AppError('CONFLICT','请在计划页选择本标书的标侧',409);
  const draft = currentDraft(bid,settings);
  const roundNo = currentRoundForBid(id)?.roundNo ?? 1;
  const existingItems = children<BidItem>(id, 'bid_item').filter((item) => (item.roundNo ?? 1) === roundNo && item.status !== 'cancelled');
  const byTitle = new Map(existingItems.map((x) => [x.title, x]));
  const tasks: BidTask[] = [];
  const mkTask = (title: string, bidItemId: string | null, node: number, assigneeId: string | null, role: string, dueAt: string): BidTask => {
    const t: BidTask = { ...childBase(bid, newId('BT'), 'bid_task', title), title, bidItemId, node: node as BidTask['node'], assigneeId, assigneeRole: role, dueAt, priority: 'P1', status: 'todo', source: 'ai-dispatch', comments: [], result: null, completedAt: null, escalationLevel: null };
    saveChild(t); tasks.push(t); return t;
  };
  for (const it of draft.items) {
    let item = byTitle.get(it.title);
    if (!item) {
      item = { ...childBase(bid, newId('BI'), 'bid_item', it.title), title: it.title, category: '计划', sourceClause: '', node: it.node, assigneeId: it.assigneeId, assigneeRole: it.assigneeRole, start: it.start, end: it.end, status: 'dispatched', deliverable: '', dependsOn: it.dependsOn };
      saveChild(item);
    } else {
      saveChild({ ...item, status: 'dispatched', start: it.start, end: it.end, assigneeId: item.assigneeId ?? it.assigneeId, updatedAt: stamp() });
    }
    mkTask(it.title, item.id, it.node, it.assigneeId, it.assigneeRole, it.end);
  }
  for (const it of existingItems) {
    const hasTask = children<BidTask>(id, 'bid_task').some((t) => t.bidItemId === it.id);
    if (!hasTask) mkTask(it.title, it.id, it.node, it.assigneeId, it.assigneeRole, it.end);
  }
  bid = saveBid({ ...bid, aiPipeline: 'dispatched' });
  if (bid.currentNode === 2) bid = nudge(bid); // 下发 → 进入开工会节点
  const reminders = tasks.filter((t) => t.assigneeId).map((t) => ({ taskId: t.id, assigneeId: t.assigneeId, kind: 'assigned', message: `已分派：${t.title}，截止 ${t.dueAt}` }));
  return { pipeline: bid.aiPipeline, tasksCreated: tasks.length, reminders, note: '已按 RACI 分派；到期前与逾期提醒由检查/状态计算给出（L2/L3、逾期超 72h 自动进 BPM）' };
}
export function aiStatus(user: User, id: string) {
  const bid = loadBid(user, id);
  const c = collections(id);
  const today = todayStr();
  const open = c.tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled');
  const nextAction: Record<string, string> = {
    idle: '等待 AI 启动排计划', planning: 'AI 正在排计划', plan_draft: '确认并下发 AI 计划草稿',
    decomposing: '确认并下发 AI 计划草稿（已含拆解更新）', dispatched: '开始执行已下发任务',
    executing: '推进任务，全部完成自动检查', checking: '等待检查结果', review: '人工复查签字后交标', submitted: '已交标',
  };
  return {
    bidId: id, number: bid.number, pipeline: bid.aiPipeline, pipelineLabel: PIPELINE_LABEL[bid.aiPipeline],
    currentNode: bid.currentNode, nodeDisplay: nodeDisplay(bid.currentNode),
    draftItems: bid.aiDraft?.items.length || 0, hasDraft: !!bid.aiDraft,
    tasksTotal: c.tasks.length, tasksDone: c.tasks.filter((t) => t.status === 'done').length,
    tasksOpen: open.length, tasksOverdue: c.tasks.filter((t) => isOverdue(t, today)).length,
    unclosedClarifications: c.clarifications.filter((x) => x.status !== 'closed').length,
    reviewStatus: bid.reviewStatus, lastError: bid.aiLastError, nextAction: nextAction[bid.aiPipeline] || '',
  };
}
/** 全部完成时自动触发，也可手动触发；手动触发未全部完成时只出报告、不推流水线。 */
export function aiCheck(user: User, id: string) {
  let bid = loadBid(user, id);
  const c = collections(id);
  persistEscalations(bid, c.tasks);
  const report = runChecks(c.tasks, c.clarifications, c.checklist, bid.customerRequirements, todayStr());
  let gapTasks: BidTask[] = [];
  if (allDone(c.tasks)) {
    if (report.passed) {
      bid = saveBid({ ...bid, aiPipeline: 'review', reviewStatus: 'pending' });
    } else {
      gapTasks = createGapTasks(bid, report.gaps);
      bid = saveBid({ ...bid, aiPipeline: 'executing' });
    }
  }
  return { pipeline: bid.aiPipeline, report, gapTasks, allTasksDone: allDone(c.tasks) };
}

// ---- 招标文件解析（接标书解析流水线） -----------------------------------------
/**
 * 在投标下解析招标整包：跑 tender 流水线 → 记一份 bid_doc（带 tenderRunId）→ 把要求按「类别 + 文件」
 * 合并成拆标分解条目写回 bid_item（node 3 标书分解），计划 / 待办沿用原有逻辑往下走。
 * 同一类别同一文件的条目按 tenderKey 覆盖更新（仅限未开始的），重传新版不会重复生成。
 */
type TenderParseInput = { sample?: string; projectType?: TenderProjectType; roundNo?: number; upload?: { name: string; files: SourceFile[] } };
export async function parseTenderForBid(user: User, bidId: string, input: TenderParseInput, onProgress?: (p: TenderProgress) => void, deps: { grouper?: Grouper } = {}) {
  return runInParseStats(async () => {
    const bid = loadBid(user, bidId);
    const roundNo = requestedRound(bidId, input.roundNo) ?? currentRoundForBid(bidId)?.roundNo ?? 1;
    assertRoundWritable(bidId, roundNo);
    const rules = getRules();
    const priorDocs = children<BidDoc>(bid.id, 'bid_doc').filter((doc) => doc.tenderRunId)
      .sort((a, b) => Number(a.version.slice(1)) - Number(b.version.slice(1)));
    const clauseSources = previousClauseSources(priorDocs.map((doc) => String(doc.tenderRunId)));
    const result = input.sample
      ? await parseSample(user.name, input.sample, onProgress, input.projectType, clauseSources)
      : await parseUpload(user.name, input.upload?.name || '', input.upload?.files || [], onProgress, input.projectType, clauseSources);
    const doc: BidDoc = {
      ...childBase(bid, newId('DOC'), 'bid_doc', result.packageName, roundNo), filename: result.packageName,
      category: '招标文件原件', version: 'v' + (children<BidDoc>(bid.id, 'bid_doc').filter((d) => d.tenderRunId).length + 1),
      size: `${result.stats.files} 个文件 · ${result.stats.pages} 页`, uploader: user.id, status: 'parsed',
      chapters: [], parseStatus: 'parsed', parseError: null, tenderRunId: result.id,
    };
    appendManualRequirements(bid.id, result, rules);
    applyFeedback(bid.id, result, rules);
    // 模型判断过的结果再归纳成工作项；没配模型或判断没走模型时按「类别 + 文件」分组
    const grouper = deps.grouper ?? (result.judge?.mode === 'model' && rules.judge.enabled && modelStatus().configured ? makeGrouper() : undefined);
    const applicableItems = result.items.filter((item) => validityOf(item) !== 'na' && !item.manual);
    if (grouper && applicableItems.length) {
      try {
        const catalog = result.submission ? [
          ...result.submission.folders.map((folder) => folder.split('/').at(-1)!),
          ...result.submission.templates.map(({ fileName }) => fileName),
        ] : [];
        result.workItems = await measureParsePhase('group', () => grouper(applicableItems, catalog, onProgress || (() => undefined), rules.modules, rules.roles));
      }
      catch { result.workItems = undefined; }
    }
    if (result.submission) {
      result.workItems = submissionWorkItems(result.submission, applicableItems, result.workItems || [], rules.modules);
    }
    assertRoundWritable(bidId, roundNo);
    saveChild(doc);
    applyRequirementCompliance(bid.id, result);
    refreshTenderReview(result);
    const out = syncTenderItems(bid, result, rules.modules, rules.items, roundNo);
    let next = loadBid(user, bidId);
    if (['idle', 'planning', 'plan_draft', 'decomposing'].includes(next.aiPipeline)) next = saveBid({ ...next, aiPipeline: 'decomposing', aiLastError: null });
    next = persistSchedule(next, applyPublication(settingsForBid(next), result.fields.find((field) => field.key === 'published')));
    finalizeParseStats(result);
    put('tender_runs', result.id, result);
    const index = get<Record<string, unknown>>('tender_run_index', result.id);
    if (index) put('tender_run_index', result.id, { ...index, durationMs: result.durationMs });
    return { doc, result, items: out, pipeline: next.aiPipeline };
  });
}
const customerSlot = (work: TenderWorkItem) => /^customer-(folder|template)\|/.test(work.key);

function planTenderItems(result: TenderParseResult, modules: ChecklistModule[]) {
  const applicableItems = result.items.filter((item) => validityOf(item) !== 'na');
  const byKey = new Map(applicableItems.map((i) => [i.clauseKey || i.id, i]));
  const placed = new Set<string>();
  const plan: { w: TenderWorkItem; its: DecompItem[] }[] = [];
  for (const w of result.workItems || []) {
    const its = w.requirementKeys.map((k) => byKey.get(k)).filter((i): i is DecompItem => !!i && (i.category === w.category || customerSlot(w) || w.key === 'manual-unassigned') && !placed.has(i.clauseKey || i.id));
    its.forEach((i) => placed.add(i.clauseKey || i.id));
    plan.push({ w, its });
  }
  for (const w of fallbackGroups(applicableItems.filter((i) => !placed.has(i.clauseKey || i.id) && !(i.manual && result.submission)), modules)) {
    const prev = plan.find((p) => p.w.key === w.key);
    const its = w.requirementKeys.map((k) => byKey.get(k)!);
    if (prev) prev.its.push(...its); else plan.push({ w, its });
  }
  for (const it of applicableItems.filter((i) => i.workItemKey || (i.manual && result.submission))) {
    const from = plan.find((p) => p.its.includes(it));
    let to = plan.find((p) => p.w.key === it.workItemKey);
    if (!to && it.manual && result.submission) {
      to = plan.find((p) => p.w.category === it.category && (p.its.length || customerSlot(p.w)));
      if (!to) {
        to = plan.find((p) => p.w.key === 'manual-unassigned');
        if (!to) {
          to = { w: { key: 'manual-unassigned', category: 'unassigned', title: '未归类', deliverable: '', requirementKeys: [], source: 'fallback' }, its: [] };
          plan.push(to);
        }
      }
    }
    if (!to || to === from) continue;
    if (!it.manual && to.w.category !== it.category && (to.w.category === 'unassigned' || it.category === 'unassigned')) continue;
    if (from) from.its.splice(from.its.indexOf(it), 1);
    to.its.push(it);
  }
  return plan.filter((p) => p.its.length || customerSlot(p.w));
}

/** 写回当前分组。已开始的条目不动，已移空的待办条目清零留痕。 */
function syncTenderItems(bid: P9Bid, result: TenderParseResult, modules: ChecklistModule[], reviewItems: ReviewItem[], roundNo: number) {
  const stopGrouping = startParsePhase('group');
  const plan = planTenderItems(result, modules);
  result.workItems = plan.map(({ w, its }) => ({ ...w, requirementKeys: its.map((i) => i.clauseKey || i.id) }));
  const reviewById = new Map(reviewItems.filter(({ enabled }) => enabled).map((item) => [item.id, item]));

  stopGrouping();
  const existing = new Map(children<BidItem>(bid.id, 'bid_item').filter((x) => x.tenderKey && (x.roundNo ?? 1) === roundNo).map((x) => [String(x.tenderKey), x]));
  const today = todayStr();
  const fallbackEnd = dateOnly(bid.deadlineAt);
  const out: BidItem[] = [];
  for (const { w, its } of plan) {
    const key = w.key;
    const first = its[0];
    const prev = existing.get(key);
    const mandatory = its.filter((i) => i.strength === 'mandatory' || i.strength === 'prohibited').length;
    const risky = its.filter((i) => i.risks.length).length;
    const reviewCount = its.filter((i) => validityOf(i) === 'tbc').length;
    const dues = its.map((i) => i.dueDate).filter(Boolean).sort() as string[];
    Object.assign(w, resolveWorkItemOwner(w, its, reviewById, modules));
    const files = [...new Set(its.map((i) => i.fileName))];
    const fields = {
      title: w.title,
      category: tenderCategoryLabel(w.category, modules),
      sourceClause: files.length ? `${files.length > 1 ? `${files.length} 个文件` : files[0]} · ${its.length} 条要求${mandatory ? ` · 强制 ${mandatory}` : ''}${risky ? ` · 风险 ${risky}` : ''}` : '客户约定的递交目录或模板',
      deliverable: w.deliverable || '', strength: strongestOf(its) || null, grouping: w.source,
      assigneeRole: w.owner || first?.owner || 'SLS', ownerReason: w.ownerReason, reviewerRole: first?.reviewer || 'BSPD', end: dues[0] || fallbackEnd,
      submissionSlot: customerSlot(w) || undefined,
      customerFolder: prev?.customerNamingOverride?.folder ? prev.customerFolder : w.customerFolder,
      customerFileName: prev?.customerNamingOverride?.fileName ? prev.customerFileName : w.customerFileName,
      tenderKey: key, tenderRunId: result.id, requirementIds: its.map((i) => i.id),
      requirementCount: its.length, ...requirementCounts(its), mandatoryCount: mandatory, riskCount: risky, reviewCount, amended: its.some((i) => i.amended),
    };
    if (prev && prev.status !== 'pending') continue;
    const rec: BidItem = prev
      ? { ...prev, ...fields, updatedAt: stamp() }
      : { ...childBase(bid, newId('BI'), 'bid_item', fields.title, roundNo), ...fields, node: 3 as BidItem['node'], assigneeId: null, start: today, status: 'pending', dependsOn: [] };
    out.push(saveChild(rec));
  }
  const activeKeys = new Set(plan.map(({ w }) => w.key));
  for (const [key, prev] of existing) {
    if (activeKeys.has(key) || prev.status !== 'pending' || (!prev.requirementCount && !prev.submissionSlot)) continue;
    saveChild({ ...prev, tenderRunId: result.id, submissionSlot: undefined, requirementIds: [], requirementCount: 0, ...requirementCounts([]), mandatoryCount: 0, riskCount: 0, reviewCount: 0, sourceClause: `${String(prev.sourceClause).split(' · ')[0]} · 要求已全部改走`, updatedAt: stamp() });
  }
  return out;
}
const canBsd = (user: User) => user.role === 'admin' || user.role === 'manager';
const reviewer = (user: User) => {
  if (!canBsd(user)) throw new AppError('FORBIDDEN', '只有主管或管理员可以改判', 403);
  return user;
};
const latestRun = (bidId: string) => {
  const doc = latestTenderDoc(bidId);
  if (!doc) throw new AppError('NOT_FOUND', '这个投标还没有解析结果', 404);
  return applyRequirementCompliance(bidId, getRun(String(doc.tenderRunId)));
};
/** 人工改判、确认、排除或捞回一条条款，然后同步分解条目。解析进行中不能改，否则结果会被覆盖。 */
export function reviewTenderClause(user: User, bidId: string, key: string, body: ClauseReview) {
  const bid = loadBid(user, bidId);
  reviewer(user);
  if (runningJobForBid(bidId)) throw new AppError('CONFLICT', '正在解析，请等解析完成后再改判', 409);
  assertEditable(bidId);
  const doc = latestTenderDoc(bidId);
  assertRoundWritable(bidId, doc?.roundNo);
  const run = latestRun(bidId);
  const rules = getRules();
  const category = body.category;
  if (category && category !== 'deviation' && category !== 'unassigned'
    && !run.modules?.some((module) => module.id === category) && !rules.modules.some((module) => module.id === category)
    && !run.items.some((item) => item.category === category) && !excludedOf(run.id).some((item) => item.ruleCategory === category)) {
    throw new AppError('INVALID_ARGUMENT', '这个类别不在当前审查清单或解析结果中，请重新选择。', 400);
  }
  if (body.isRequirement && category && body.workItemKey && body.party !== 'owner' && body.party !== 'other') {
    const current = run.items.find((item) => item.clauseKey === key);
    const target = planTenderItems(run, rules.modules).find(({ w }) => w.key === body.workItemKey);
    if (!target || (category !== current?.category && target.w.category !== category)) {
      throw new AppError('INVALID_ARGUMENT', '这个工作项不在当前分解结果中或不属于所选类别，请重新选择。', 400);
    }
  }
  return bidTransaction(() => {
    const result = reviewClause(user.name, bidId, run, rules, key, body);
    syncTenderItems(bid, result, rules.modules, rules.items, doc?.roundNo ?? 1);
    put('tender_runs', result.id, result);
    return tenderForBid(user, bidId);
  });
}

export function addManualRequirement(user: User, bidId: string, body: ManualRequirement) {
  const bid = loadBid(user, bidId);
  reviewer(user);
  if (runningJobForBid(bidId)) throw new AppError('CONFLICT', '正在解析，请等解析完成后再新增需求', 409);
  assertEditable(bidId);
  const doc = latestTenderDoc(bidId);
  assertRoundWritable(bidId, doc?.roundNo);
  const run = latestRun(bidId);
  const rules = getRules();
  const target = planTenderItems(run, rules.modules).find(({ w }) => w.key === body.workItemKey);
  if (!target) throw new AppError('INVALID_ARGUMENT', '这个交付物已不在当前分解结果中，请重新选择', 400);
  return bidTransaction(() => {
    saveManualRequirement(bidId, body, target.w.category, user.name);
    const excluded = excludedOf(run.id);
    appendManualRequirements(bidId, run, rules, excluded.map(({ clauseKey }) => clauseKey));
    syncTenderItems(bid, run, rules.modules, rules.items, doc?.roundNo ?? 1);
    refreshTenderReview(run, excluded);
    return tenderForBid(user, bidId);
  });
}

export function syncRequirementCounts(bidId: string, clauseKey: string): void {
  const runs = new Map<string, TenderParseResult>();
  for (const item of children<BidItem>(bidId, 'bid_item')) {
    if (!item.tenderRunId || !Array.isArray(item.requirementIds)) continue;
    const id = String(item.tenderRunId);
    let run = runs.get(id);
    if (!run) {
      const stored = get<TenderParseResult>('tender_runs', id);
      if (!stored) continue;
      run = applyRequirementCompliance(bidId, stored);
      runs.set(id, run);
    }
    const ids = new Set(item.requirementIds);
    const requirements = run.items.filter((requirement) => ids.has(requirement.id));
    if (requirements.some((requirement) => requirement.clauseKey === clauseKey)) {
      saveChild({ ...item, ...requirementCounts(requirements) });
    }
  }
}
/**
 * BSD 审核：拆标分解表定稿的唯一人工关口。
 * 提交：锁定当前版本（不能再改判或重新解析），给 BSD 发一条审核待办。
 * 通过：把这一版的分解条目下发成任务（按条目的主责角色和截止日），流水线进入「已下发」，节点推进到开工会。
 * 退回：解锁，给 PM 发一条「按 BSD 意见修改」待办，改完可以再提交。
 * 审核人是主管或管理员（演示环境里没有单独的 BSD 账号）。
 */
export type BsdState = { status: 'pending' | 'approved' | 'rejected'; version: string; submittedBy: string; submittedAt: string; reviewedBy?: string; reviewedAt?: string; notes?: string; dispatched?: number };
const latestTenderDoc = (bidId: string, roundNo?: number) => {
  const ver = (d: BidDoc) => Number(String(d.version).replace(/\D/g, '')) || 0;
  const cancelled = new Set(roundsForBid(bidId).filter((r) => r.status === 'cancelled').map((r) => r.roundNo));
  return children<BidDoc>(bidId, 'bid_doc')
    .filter((d) => d.tenderRunId && !cancelled.has(d.roundNo ?? 1) && (roundNo === undefined || (d.roundNo ?? 1) === roundNo))
    .sort((a, b) => ver(b) - ver(a))[0];
};
const bsdOf = (bidId: string) => (latestTenderDoc(bidId)?.bsd as BsdState | undefined) || null;
/** 已提交或已通过时不能再改分解结果 */
const assertEditable = (bidId: string) => {
  const b = bsdOf(bidId);
  if (b?.status === 'pending') throw new AppError('CONFLICT', '拆标分解表正在 BSD 审核，审核完成前不能修改', 409);
  if (b?.status === 'approved') throw new AppError('CONFLICT', '拆标分解表已通过 BSD 审核并下发，如需修改请上传新版', 409);
};
const tenderItems = (bidId: string, roundNo: number) => children<BidItem>(bidId, 'bid_item')
  .filter((x) => (x.roundNo ?? 1) === roundNo && x.tenderKey && x.status !== 'cancelled' && (x.requirementCount || x.submissionSlot || x.status !== 'pending'));
export function submitTenderBsd(user: User, bidId: string, notes?: string) {
  const bid = loadBid(user, bidId);
  if (runningJobForBid(bidId)) throw new AppError('CONFLICT', '正在解析，请等解析完成后再提交', 409);
  const doc = latestTenderDoc(bidId);
  if (!doc) throw new AppError('CONFLICT', '还没有拆标分解表可提交', 409);
  assertRoundWritable(bidId, doc.roundNo);
  const cur = doc.bsd as BsdState | undefined;
  if (cur?.status === 'pending') throw new AppError('CONFLICT', '已经提交 BSD 审核，请等审核结果', 409);
  if (cur?.status === 'approved') throw new AppError('CONFLICT', '这一版已通过 BSD 审核', 409);
  const items = tenderItems(bidId, doc.roundNo ?? 1);
  if (!items.length) throw new AppError('CONFLICT', '拆标分解表是空的，不能提交', 409);
  const review = items.reduce((n, x) => n + Number(x.reviewCount || 0), 0);
  const bsd: BsdState = { status: 'pending', version: doc.version, submittedBy: user.name, submittedAt: stamp(), notes: notes || '' };
  saveChild({ ...doc, bsd, updatedAt: stamp() });
  saveChild({ ...childBase(bid, newId('BT'), 'bid_task', `审核拆标分解表 ${doc.version}`, doc.roundNo ?? 1), title: `审核拆标分解表 ${doc.version}（${items.length} 个工作项${review ? `，${review} 条待确认` : ''}）`, bidItemId: null, node: 2, assigneeId: null, assigneeRole: 'BSD', dueAt: addDays(todayStr(), 1), priority: 'P0', status: 'todo', source: 'tender-bsd', comments: [], result: null, completedAt: null, escalationLevel: null } as BidTask);
  return tenderForBid(user, bidId);
}
export function reviewTenderBsd(user: User, bidId: string, body: { decision: 'approve' | 'reject'; notes?: string }) {
  let bid = loadBid(user, bidId);
  if (!canBsd(user)) throw new AppError('FORBIDDEN', '只有 BSD（主管或管理员）可以审核', 403);
  const doc = latestTenderDoc(bidId);
  const cur = doc?.bsd as BsdState | undefined;
  if (!doc || cur?.status !== 'pending') throw new AppError('CONFLICT', '没有待审核的拆标分解表', 409);
  assertRoundWritable(bidId, doc.roundNo);
  if (body.decision === 'reject' && !body.notes?.trim()) throw new AppError('INVALID_ARGUMENT', '退回时请写明修改意见', 400);
  const now = stamp();
  // 关掉这一版的审核待办
  for (const t of children<BidTask>(bidId, 'bid_task').filter((t) => t.source === 'tender-bsd' && (t.roundNo ?? 1) === (doc.roundNo ?? 1) && t.status !== 'done' && t.status !== 'cancelled')) {
    saveChild({ ...t, status: 'done', completedAt: now, result: { outcome: body.decision === 'approve' ? '通过' : '退回', note: body.notes || '', at: now, by: user.name }, updatedAt: now });
  }
  if (body.decision === 'reject') {
    saveChild({ ...doc, bsd: { ...cur, status: 'rejected', reviewedBy: user.name, reviewedAt: now, notes: body.notes }, updatedAt: now });
    saveChild({ ...childBase(bid, newId('BT'), 'bid_task', '按 BSD 意见修改拆标分解表', doc.roundNo ?? 1), title: `按 BSD 意见修改拆标分解表 ${doc.version}：${body.notes!.slice(0, 60)}`, bidItemId: null, node: 2, assigneeId: null, assigneeRole: 'PM', dueAt: addDays(todayStr(), 1), priority: 'P0', status: 'todo', source: 'tender-bsd-rework', comments: [], result: null, completedAt: null, escalationLevel: null } as BidTask);
    return tenderForBid(user, bidId);
  }
  // 通过：没开始的分解条目下发成任务；已有任务的不重复建
  const tasks = children<BidTask>(bidId, 'bid_task');
  let dispatched = 0;
  for (const it of tenderItems(bidId, doc.roundNo ?? 1)) {
    if (!Number(it.requirementCount) && !it.submissionSlot) continue;
    if (it.status === 'pending') saveChild({ ...it, status: 'dispatched', updatedAt: now });
    if (tasks.some((t) => t.bidItemId === it.id && t.status !== 'cancelled')) continue;
    const review = Number(it.reviewCount || 0);
    saveChild({ ...childBase(bid, newId('BT'), 'bid_task', it.title, it.roundNo ?? 1), title: it.title, bidItemId: it.id, node: it.node, assigneeId: it.assigneeId, assigneeRole: it.assigneeRole, dueAt: it.end, priority: Number(it.mandatoryCount) ? 'P0' : 'P1', status: 'todo', source: 'tender-dispatch', comments: review ? [{ id: newId('CM'), author: 'BSD', text: `有 ${review} 条要求待确认，处理时先核对`, at: now }] : [], result: null, completedAt: null, escalationLevel: null } as BidTask);
    dispatched++;
  }
  saveChild({ ...doc, bsd: { ...cur, status: 'approved', reviewedBy: user.name, reviewedAt: now, notes: body.notes || '', dispatched }, updatedAt: now });
  if (['idle', 'planning', 'plan_draft', 'decomposing'].includes(bid.aiPipeline)) bid = saveBid({ ...bid, aiPipeline: 'dispatched', aiLastError: null });
  if (bid.currentNode === 2) nudge(bid);
  return tenderForBid(user, bidId);
}
export function tenderExcluded(user: User, bidId: string) {
  loadBid(user, bidId);
  return excludedOf(latestRun(bidId).id);
}
/** 后台跑解析：立即返回任务，前端轮询 /tender/jobs/:id。同一个投标同时只跑一个。 */
export function startTenderJobForBid(user: User, bidId: string, input: TenderParseInput) {
  loadBid(user, bidId);
  if (runningJobForBid(bidId)) throw new AppError('CONFLICT', '这个投标正在解析，请等当前解析完成', 409);
  const roundNo = requestedRound(bidId, input.roundNo) ?? currentRoundForBid(bidId)?.roundNo ?? 1;
  assertRoundWritable(bidId, roundNo);
  const doc = latestTenderDoc(bidId, roundNo);
  if ((doc?.bsd as BsdState | undefined)?.status === 'pending') throw new AppError('CONFLICT', '拆标分解表正在 BSD 审核，审核完成前不能重新解析', 409);
  const name = input.upload?.name || input.sample?.split('/').pop() || '招标文件';
  return startJob(user.name, name, bidId, async (onProgress) => ({ runId: (await parseTenderForBid(user, bidId, { ...input, roundNo }, onProgress)).result.id }));
}
/** 投标最近一次招标文件解析：文档 + 解析结果 + 由它生成的分解条目；没有则 result 为 null。job 是正在跑的解析任务。 */
export function tenderForBid(user: User, bidId: string) {
  loadBid(user, bidId);
  const job = runningJobForBid(bidId) || null;
  // 业务时钟可能固定，createdAt 会相同，按版本号取最新
  const doc = latestTenderDoc(bidId);
  const canReview = canBsd(user);
  if (!doc) return { doc: null, result: null, items: [], job, canReview, bsd: null };
  const bsd = (doc.bsd as BsdState | undefined) || null;
  const items = tenderItems(bidId, doc.roundNo ?? 1);
  // 提交或通过后分解表只读
  return { doc, result: applyRequirementCompliance(bidId, getRun(String(doc.tenderRunId))), items, job, canReview: canReview && !['pending', 'approved'].includes(String(bsd?.status)), canBsd: canReview, bsd };
}
