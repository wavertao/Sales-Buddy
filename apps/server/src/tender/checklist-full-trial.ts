import { AppError, type User } from '../../../../packages/contracts/index.ts';
import type { DecompItem, ExcludedClause, FullTrialJob, FullTrialScope, FullTrialSummary, ReviewItem, TenderParseResult, TrialBid, TrialReport, TrialRow } from '../../../../packages/contracts/tender.ts';
import { canAccess } from '../crm.ts';
import { db, get, list, now, put, record, uid } from '../db.ts';
import { modelStatus } from '../model.ts';
import { checklistItemHash } from './checklist-redlines.ts';
import { classifyTrialRow, clauseExcerpt, indexTrialAnswers, listTrialBids, reference, riskOutcome, trialHistory, type TrialAnswersByItem } from './checklist-trial.ts';
import { callJudgeModel, isExactSourceFragment, makeJudge, type ModelCall } from './judge.ts';
import { parsePackage } from './pipeline.ts';
import { checklistLegacyTrialItemIds, getChecklistDraft, getRules } from './rules.ts';
import { getRun, loadRunSources } from './service.ts';

const jobs = 'tender_full_trials';
const trials = 'tender_item_trials';
type StoredJob = FullTrialJob & { bidIds: string[]; startedAt: number };
type Sample = { id: string; name: string; run: TenderParseResult };
type Completed = { sample: Sample; comparisons: Map<string, TrialBid> };
let active: { job: StoredJob; controller: AbortController } | undefined;

function indexItems(items: DecompItem[]) {
  const index = new Map<string, Map<string, DecompItem>>();
  for (const clause of items) {
    if (!clause.clauseKey || clause.applicable === false) continue;
    for (const id of new Set([clause.reviewItem, ...(clause.alsoInvolved ?? [])])) {
      if (!id) continue;
      const clauses = index.get(id) ?? new Map<string, DecompItem>();
      index.set(id, clauses);
      if (!clauses.has(clause.clauseKey) || (clause.reviewItem === id && clauses.get(clause.clauseKey)?.reviewItem !== id)) {
        clauses.set(clause.clauseKey, clause);
      }
    }
  }
  return index;
}

const parentKey = (key: string) => key.split(/:(?:req|rule):/u, 1)[0];

function sameSource(historical: DecompItem | ExcludedClause, current: DecompItem, oldFileId: string | undefined) {
  return historical.fileId === oldFileId && historical.page === current.page &&
    historical.section === current.section && historical.location === current.location;
}

function compareBid(sample: Sample, current: TenderParseResult, items: ReviewItem[],
  history: ReturnType<typeof trialHistory>, answers: TrialAnswersByItem | undefined) {
  const gold = indexItems(sample.run.items);
  const recent = indexItems(current.items);
  const oldFiles = new Map(sample.run.files.map((file) => [file.path || file.name, file.id]));
  const fileIds = new Map(current.files.map((file) => [file.id, oldFiles.get(file.path || file.name)]));
  const result = new Map<string, TrialBid>();
  for (const { id } of items) {
    const expected = gold.get(id);
    const actual = recent.get(id);
    const marked = answers?.get(id);
    const rows: TrialRow[] = [];
    const counts = { same: 0, extra: 0, missing: 0, wrong: 0 };
    const labeledKeys = [...(marked?.keys() ?? [])].filter((key) => history.pieces.has(key));
    const historicalKeys = new Set([...(expected?.keys() ?? []), ...labeledKeys]);
    const historicalByParent = new Map<string, string[]>();
    for (const key of historicalKeys) {
      const parent = parentKey(key);
      const keys = historicalByParent.get(parent) ?? [];
      keys.push(key);
      historicalByParent.set(parent, keys);
    }
    const priorClause = (key: string) => expected?.get(key) ?? history.pieces.get(key);
    const matched = new Set<string>();
    const pairs: { key: string; previousKey: string; next?: DecompItem }[] = [];
    for (const [key, next] of actual ?? []) {
      if (!priorClause(key)) continue;
      matched.add(key);
      pairs.push({ key, previousKey: key, next });
    }
    for (const [key, next] of actual ?? []) {
      if (priorClause(key)) continue;
      const parent = parentKey(key);
      const candidates = (historicalByParent.get(parent) ?? []).filter((previousKey) =>
        sameSource(priorClause(previousKey)!, next, fileIds.get(next.fileId)));
      const exact = candidates.filter((previousKey) => !matched.has(previousKey) && priorClause(previousKey)!.text === next.text);
      // A historical parent can cover several children. An exact historical child is used once.
      const previousKey = (exact.length === 1 ? exact[0] : undefined) ??
        (key !== parent && candidates.includes(parent) && isExactSourceFragment(next.text, priorClause(parent)!.text) ? parent : undefined);
      if (previousKey) matched.add(previousKey);
      pairs.push({ key, previousKey: previousKey ?? key, next });
    }
    for (const key of historicalKeys) {
      if (!matched.has(key)) pairs.push({ key, previousKey: key });
    }
    for (const { key, previousKey, next } of pairs) {
      const historical = priorClause(previousKey);
      const source = key === previousKey ? historical ?? next! : next!;
      const goldLevel = historical ? history.resolve(id, previousKey, historical, marked?.get(previousKey)).gold : 'none';
      // A cross-reference alone does not add a requirement without positive historical evidence.
      const relatedOnly = Boolean(next && next.reviewItem !== id && goldLevel === 'none');
      const currentLevel = next && !relatedOnly ? riskOutcome(next.strength, next.risks) : 'none';
      const kind = classifyTrialRow(goldLevel, currentLevel);
      counts[kind]++;
      const reason = { same: relatedOnly ? '本次条款也涉及此审查项' : undefined, extra: '这次判断条款归这个审查项，历史记录没有归入', missing: '这次判断没有将条款归入这个审查项', wrong: '这次判出的风险等级和历史不同' }[kind];
      const fileId = historical?.fileId ?? fileIds.get(source.fileId);
      rows.push({ kind, clauseKey: key, ref: reference(source), excerpt: clauseExcerpt(source, next?.summary),
        fileId: fileId ? sample.run.id + ':' + fileId : '', page: source.page, gold: goldLevel, now: currentLevel, reason });
    }
    const diffs = counts.extra + counts.missing + counts.wrong;
    result.set(id, { bidId: sample.id, name: sample.name, counts,
      summary: !rows.length ? '这份标书没有相关条款' : diffs ? '有 ' + diffs + ' 处和历史不一样' : '和历史完全一致',
      rows: [...rows.filter((row) => row.kind !== 'same'), ...rows.filter((row) => row.kind === 'same')] });
  }
  return result;
}

function assertOperator(user: User) {
  if (user.role !== 'admin' && user.role !== 'manager') throw new AppError('FORBIDDEN', '只有管理员和经理可以全量试跑', 403);
}

function canRead(user: User, job: StoredJob) {
  return job.bidIds.every((id) => {
    const bid = record(id);
    return bid && canAccess(user, bid.customerId);
  });
}

function present(job: StoredJob): FullTrialJob {
  const { bidIds: _bids, startedAt: _start, ...result } = job;
  if (result.status === 'running' && active?.job.id !== result.id) {
    return { ...result, status: 'failed', error: '服务重启，全量试跑中断，请重新试跑' };
  }
  return result;
}

export function getFullTrial(user: User, jobId: string): FullTrialJob {
  assertOperator(user);
  const job = get<StoredJob>(jobs, jobId);
  if (!job || !canRead(user, job)) throw new AppError('NOT_FOUND', '全量试跑任务不存在', 404);
  return present(job);
}

export function getLatestFullTrial(user: User): FullTrialJob | null {
  assertOperator(user);
  const job = list<StoredJob>(jobs).find((candidate) => canRead(user, candidate));
  return job ? present(job) : null;
}

export function cancelFullTrial(user: User, jobId: string): FullTrialJob {
  const visible = getFullTrial(user, jobId);
  if (visible.status !== 'running' || active?.job.id !== jobId) return visible;
  const { job, controller } = active;
  job.status = 'cancelled';
  job.durationMs = Date.now() - job.startedAt;
  job.progress.message = '全量试跑已取消';
  put(jobs, job.id, job);
  controller.abort();
  return present(job);
}

export function startFullTrial(
  user: User,
  { draftRev, bidIds, scope }: { draftRev: number; bidIds: string[]; scope: FullTrialScope },
  deps: { modelCall?: ModelCall } = {},
) {
  assertOperator(user);
  const state = getChecklistDraft();
  if (draftRev !== state.draftRev) throw new AppError('CONFLICT', '草稿已被别人改过，请刷新', 409);
  if (active) throw Object.assign(new AppError('CONFLICT', '已有全量试跑任务正在运行', 409), { jobId: active.job.id });
  const selectedIds = [...new Set(bidIds)];
  if (!selectedIds.length) throw new AppError('INVALID_ARGUMENT', '请至少选择一份已审核标书', 400);
  const eligible = new Map(listTrialBids(user).map((bid) => [bid.bidId, bid]));
  const selected = selectedIds.map((id) => {
    const bid = eligible.get(id);
    if (!bid) throw new AppError('INVALID_ARGUMENT', '请选择已通过审核、且你有权查看的投标', 400);
    return { id, name: bid.name, bid, run: getRun(bid.runId), estimatedCandidates: bid.estimatedCandidates };
  });
  const published = getRules();
  const draft = state.draft ?? published;
  const publishedHashes = new Map(published.items.map((item) => [item.id, checklistItemHash(item)]));
  const legacyIds = new Set(checklistLegacyTrialItemIds(published, draft));
  const items = draft.items.filter((item) => {
    if (scope === 'all') return item.enabled;
    const hash = checklistItemHash(item);
    const trial = get<TrialReport>(trials, item.id);
    if (legacyIds.has(item.id)) return trial?.itemHash !== hash || !trial.passed;
    return hash !== publishedHashes.get(item.id) && hash !== trial?.itemHash;
  });
  const answers = items.length ? indexTrialAnswers(selectedIds) : undefined;
  const histories = items.length ? selected.map((sample) => trialHistory(sample.bid, sample.run)) : [];
  const judgeEnabled = draft.judge.enabled && Boolean(deps.modelCall || modelStatus().configured);
  const estimatedCalls = judgeEnabled && items.length
    ? selected.reduce((total, sample) => total + Math.ceil(sample.estimatedCandidates / draft.judge.batchSize), 0) : 0;
  const job: StoredJob = { id: uid('tfull'), status: 'running', bidIds: selectedIds, startedAt: Date.now(), actualCalls: 0,
    progress: { bidsDone: 0, bidsTotal: selected.length, message: '排队中' } };
  const controller = new AbortController();
  const { signal } = controller;
  put(jobs, job.id, job);
  active = { job, controller };
  const call: ModelCall = async (system, prompt) => {
    signal.throwIfAborted();
    job.actualCalls = (job.actualCalls ?? 0) + 1;
    return deps.modelCall ? deps.modelCall(system, prompt) : callJudgeModel(system, prompt, signal);
  };
  const judge = judgeEnabled ? makeJudge(call, 'model', deps.modelCall ? 'trial-test' : modelStatus().model, signal) : undefined;

  const run = async () => {
    const completed: Completed[] = [];
    const failures: string[] = [];
    const incompleteBids: string[] = [];
    for (const [index, sample] of selected.entries()) {
      if (signal.aborted || !items.length) break;
      try {
        const { files, projectType } = loadRunSources(sample.run);
        const result = await parsePackage(draft, sample.run.packageName, files, sample.run.source, { judge, projectType, onProgress: (progress) => {
          if (signal.aborted) return;
          job.progress.message = '第 ' + (index + 1) + ' / ' + selected.length + ' 份标书 · ' + progress.message;
          put(jobs, job.id, job);
        } });
        if (signal.aborted) return;
        if (result.judge?.failedBatches) throw new Error(result.judge.note ?? '模型部分批次失败');
        completed.push({ sample, comparisons: compareBid(sample, result, items, histories[index], answers?.get(sample.id)) });
        job.progress.bidsDone = completed.length;
        put(jobs, job.id, job);
      } catch (error) {
        if (signal.aborted) return;
        incompleteBids.push(sample.id);
        failures.push(sample.name + '：' + (error instanceof Error ? error.message : String(error)));
      }
    }
    if (!signal.aborted) finish(job, user, draftRev, draft, items, completed, failures, incompleteBids);
  };

  void Promise.resolve().then(run).catch((error: unknown) => {
    put(jobs, job.id, { ...job, status: 'failed', error: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - job.startedAt, progress: { ...job.progress, message: '全量试跑失败' } });
  }).finally(() => { if (active?.job.id === job.id) active = undefined; });
  return { jobId: job.id, items: items.length, bids: selected.length, estimatedCalls };
}

function finish(job: StoredJob, user: User, draftRev: number, draft: ReturnType<typeof getRules>, items: ReviewItem[],
  completed: Completed[], failures: string[], incompleteBids: string[]) {
  const at = now();
  const durationMs = Date.now() - job.startedAt;
  const summary: FullTrialSummary = { draftRev, at, by: user.name, bids: completed.map(({ sample }) => ({ id: sample.id, name: sample.name })),
    totals: { items: 0, passed: 0, failed: 0, noSample: 0 }, byModule: [], issues: [],
    ...(incompleteBids.length ? { incompleteBids } : {}) };
  const modules = new Map(draft.modules.map((module) => [module.id, module.name]));
  const moduleTotals = new Map<string, FullTrialSummary['byModule'][number]>();
  const reports: TrialReport[] = [];
  for (const item of completed.length ? items : []) {
    const bids = completed.map(({ comparisons }) => comparisons.get(item.id)!);
    const extra = bids.reduce((total, bid) => total + bid.counts.extra, 0);
    const missing = bids.reduce((total, bid) => total + bid.counts.missing, 0);
    const wrong = bids.reduce((total, bid) => total + bid.counts.wrong, 0);
    const noSample = bids.every((bid) => !bid.rows.length);
    const hasDiffs = extra + missing + wrong > 0;
    const bucket = noSample ? 'noSample' : hasDiffs ? 'failed' : 'passed';
    const module = moduleTotals.get(item.moduleId) ?? { moduleId: item.moduleId, name: modules.get(item.moduleId) || item.moduleId, passed: 0, failed: 0, noSample: 0 };
    moduleTotals.set(item.moduleId, module);
    module[bucket]++;
    summary.totals[bucket]++;
    summary.totals.items++;
    if (hasDiffs) summary.issues.push({ itemId: item.id, name: item.name, moduleId: item.moduleId, extra, missing, wrong });
    reports.push({ itemId: item.id, itemHash: checklistItemHash(item), at, durationMs, mode: 'compare', bids, suggestions: [],
      passed: !hasDiffs, noSample, blockers: hasDiffs ? ['多了 ' + extra + ' 条，少了 ' + missing + ' 条，判错 ' + wrong + ' 条'] : [] });
  }
  summary.byModule = [...moduleTotals.values()];
  summary.issues.sort((a, b) => (b.extra + b.missing + b.wrong) - (a.extra + a.missing + a.wrong));
  const failed = failures.length > 0;
  const finished: StoredJob = { ...job, durationMs, status: failed ? 'failed' : 'done', summary,
    error: failures.length ? failures.join('；') : undefined,
    progress: { ...job.progress, message: failed ? '部分标书未完成' : '全量试跑完成' } };
  const current = getChecklistDraft().draft ?? getRules();
  const currentHashes = new Map(current.items.map((item) => [item.id, checklistItemHash(item)]));
  db.exec('BEGIN');
  try {
    if (!failed) for (const report of reports) {
      const existing = get<TrialReport>(trials, report.itemId);
      if (existing && existing.itemHash !== report.itemHash && existing.itemHash === currentHashes.get(report.itemId)) continue;
      put(trials, report.itemId, report);
    }
    put(jobs, job.id, finished);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
