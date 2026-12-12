import { AppError, type User } from '../../../../packages/contracts/index.ts';
import { needsFullTrial, summarizeTrialReport } from '../../../../packages/contracts/tender.ts';
import type { DecompItem, ExcludedClause, FullTrialJob, FullTrialScope, FullTrialSummary, Outcome, ReviewItem, TenderParseResult, TrialBid, TrialReport, TrialRow } from '../../../../packages/contracts/tender.ts';
import { canAccess } from '../crm.ts';
import { db, get, list, now, put, record, uid } from '../db.ts';
import { modelStatus } from '../model.ts';
import { checklistItemHash } from './checklist-redlines.ts';
import { attributedTrialOutcome, classifyTrialRow, clauseExcerpt, indexTrialAnswers, listTrialBids, reference, trialHistory, type TrialAnswersByItem } from './checklist-trial.ts';
import { callJudgeModel, clauseKey, isExactSourceFragment, makeJudge, type ModelCall } from './judge.ts';
import { parsePackage } from './pipeline.ts';
import { checklistLegacyTrialItemIds, getChecklistDraft, getRules } from './rules.ts';
import { getRun, loadRunSources } from './service.ts';
import { CHECKLIST_TRIAL_LOGIC_VERSION, getTrialReport, requiresCurrentTrialLogic, saveTrialReport } from './checklist-trial-reports.ts';

const jobs = 'tender_full_trials';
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

function groupByParent(keys: Iterable<string>) {
  const grouped = new Map<string, string[]>();
  for (const key of keys) {
    const parent = parentKey(key);
    const group = grouped.get(parent) ?? [];
    group.push(key);
    grouped.set(parent, group);
  }
  return grouped;
}

const outcomeOrder: Outcome[] = ['veto', 'high', 'medium', 'low', 'normal', 'none'];
const highestOutcome = (levels: Outcome[]) => outcomeOrder.find((level) => levels.includes(level)) ?? 'none';

function sameSource(historical: DecompItem | ExcludedClause, current: DecompItem, oldFileId: string | undefined) {
  // Chapter recognition can rename the display label for the same source clause.
  return historical.fileId === oldFileId && historical.page === current.page && historical.location === current.location;
}

function compareBid(sample: Sample, current: TenderParseResult, items: ReviewItem[],
  history: ReturnType<typeof trialHistory>, answers: TrialAnswersByItem | undefined) {
  const gold = indexItems(sample.run.items);
  const recent = indexItems(current.items);
  const historicalPaths = new Map(sample.run.files.map(({ id, path, name }) => [id, path || name]));
  const currentPaths = new Map(current.files.map(({ id, path, name }) => [id, path || name]));
  const isSourceKey = (key: string, piece: DecompItem | ExcludedClause, path: string | undefined) => {
    const legacy = clauseKey(piece.location ? JSON.stringify([path, piece.location, piece.text]) : piece.text);
    return key === legacy || (path !== undefined && key === clauseKey(legacy, path));
  };
  const oldFiles = new Map(sample.run.files.map((file) => [file.path || file.name, file.id]));
  const fileIds = new Map(current.files.map((file) => [file.id, oldFiles.get(file.path || file.name)]));
  const result = new Map<string, TrialBid>();
  for (const { id, redLines } of items) {
    const expected = gold.get(id);
    const actual = recent.get(id) ?? new Map<string, DecompItem>();
    const marked = answers?.get(id);
    const rows: TrialRow[] = [];
    const counts = { same: 0, extra: 0, missing: 0, wrong: 0 };
    const numeric = redLines.some(({ compiled }) => compiled?.mode === 'check');
    let pending = 0;
    const labeledKeys = [...(marked?.keys() ?? [])].filter((key) => history.pieces.has(key));
    const historicalKeys = new Set([...(expected?.keys() ?? []), ...labeledKeys]);
    const historicalByParent = groupByParent(historicalKeys);
    const currentByParent = groupByParent(actual.keys());
    const priorClause = (key: string) => expected?.get(key) ?? history.pieces.get(key);
    const matchedHistorical = new Set<string>();
    const matchedCurrent = new Set<string>();

    const addRow = (key: string, previousKeys: string[], currentKeys: string[], alignment?: 'split' | 'merge') => {
      for (const previousKey of previousKeys) matchedHistorical.add(previousKey);
      for (const currentKey of currentKeys) matchedCurrent.add(currentKey);
      const historical = previousKeys.flatMap((previousKey) => {
        const clause = priorClause(previousKey);
        return clause ? [{ clause, gold: history.resolve(id, previousKey, clause, marked?.get(previousKey)).gold }] : [];
      });
      const next = currentKeys.map((currentKey) => actual.get(currentKey)).filter((clause) => clause !== undefined);
      const original = historical[0]?.clause;
      const source = alignment === 'merge' ? next[0] : original ?? next[0];
      if (!source) return;
      const goldLevel = highestOutcome(historical.map(({ gold }) => gold));
      // A cross-reference alone does not add a requirement without positive historical evidence.
      const eligible = next.filter((clause) => clause.reviewItem === id || goldLevel !== 'none');
      const currentLevel = highestOutcome(eligible.map((clause) => attributedTrialOutcome(clause, id)));
      const kind = classifyTrialRow(goldLevel, currentLevel);
      counts[kind]++;
      const incomplete = next.some((clause) => clause.reviewItem === id && clause.incompleteNumericEvidence)
        || (numeric && next.some((clause) => clause.reviewItem === id && clause.source === 'rule')
          && historical.some(({ clause }) => 'incompleteNumericEvidence' in clause && clause.reviewItem === id && clause.incompleteNumericEvidence));
      if (incomplete) pending++;
      const reason = { same: next.length && !eligible.length ? '本次条款也涉及此审查项' : undefined, extra: '这次判断条款归这个审查项，历史记录没有归入', missing: '这次判断没有将条款归入这个审查项', wrong: '这次判出的风险等级和历史不同' }[kind];
      const alignmentReason = alignment === 'split' ? '本次将历史整条拆分，按已匹配子条款的最高风险与历史整条对比'
        : alignment === 'merge' ? '本次合并为整条，按已匹配历史子条款的最高风险与本次整条对比' : undefined;
      const fileId = original?.fileId ?? fileIds.get(source.fileId);
      rows.push({ kind, clauseKey: key, ref: reference(source), excerpt: clauseExcerpt(source, !alignment ? next[0]?.summary : undefined),
        fileId: fileId ? sample.run.id + ':' + fileId : '', page: source.page, gold: goldLevel, now: currentLevel,
        reason: [alignmentReason, reason, incomplete ? '缺少可核验的红线数值证据，请人工复核' : undefined].filter(Boolean).join('。') || undefined });
    };

    const sourcedTogether = (previousKey: string, currentKey: string) => {
      const historical = priorClause(previousKey);
      const next = actual.get(currentKey);
      return Boolean(historical && next && sameSource(historical, next, fileIds.get(next.fileId)));
    };
    const containedHistoricalChildren = (parent: string, text: string) =>
      (historicalByParent.get(parent) ?? []).filter((key) => key !== parent && !matchedHistorical.has(key) &&
        isExactSourceFragment(priorClause(key)?.text ?? '', text) && sourcedTogether(key, parent));
    for (const [key, next] of actual) {
      if (!historicalKeys.has(key) || !sourcedTogether(key, key)) continue;
      const text = priorClause(key)?.text ?? '';
      // Legacy runs could give a trimmed child the bare parent key next to a recovered guard.
      const legacyChildren = key === parentKey(key) && text !== next.text && isExactSourceFragment(text, next.text)
        ? containedHistoricalChildren(key, next.text).filter((child) => !actual.has(child)) : [];
      if (text === next.text || legacyChildren.length) {
        addRow(key, [key, ...legacyChildren], [key], legacyChildren.length ? 'merge' : undefined);
        continue;
      }
      if (key !== parentKey(key)) continue;
      const historical = priorClause(key)!;
      if (isSourceKey(key, historical, historicalPaths.get(historical.fileId)) && isExactSourceFragment(next.text, text)) {
        addRow(key, [key], [key], 'split');
      } else if (isSourceKey(key, next, currentPaths.get(next.fileId)) && isExactSourceFragment(text, next.text)) {
        addRow(key, [key], [key], 'merge');
      }
    }
    const matchExactText = (childOnly: boolean) => {
      for (const [key, next] of actual) {
        const parent = parentKey(key);
        if (matchedCurrent.has(key) || (childOnly && key === parent)) continue;
        const exact = (historicalByParent.get(parent) ?? []).filter((previousKey) =>
          !(childOnly && previousKey === parent) && !matchedHistorical.has(previousKey) &&
          priorClause(previousKey)?.text === next.text && sourcedTogether(previousKey, key));
        if (exact.length === 1) addRow(key, exact, [key]);
      }
    };
    const alignParent = (minimum: number) => {
      for (const parent of historicalByParent.keys()) {
        const historical = historicalKeys.has(parent) ? priorClause(parent) : undefined;
        if (historical && !matchedHistorical.has(parent)) {
          const children = (currentByParent.get(parent) ?? []).filter((key) =>
            key !== parent && !matchedCurrent.has(key) &&
            isExactSourceFragment(actual.get(key)?.text ?? '', historical.text) && sourcedTogether(parent, key));
          if (children.length >= minimum) addRow(parent, [parent], children, 'split');
        }
        const next = actual.get(parent);
        if (next && !matchedCurrent.has(parent)) {
          const children = containedHistoricalChildren(parent, next.text);
          if (children.length >= minimum) addRow(parent, children, [parent], 'merge');
        }
      }
    };
    matchExactText(true);
    // A whole-source guard can have a child key. Align its siblings before pairing the guard's exact text alone.
    alignParent(2);
    matchExactText(false);
    alignParent(1);
    for (const [key, next] of actual) {
      if (matchedCurrent.has(key)) continue;
      const sameClause = !matchedHistorical.has(key) && priorClause(key)?.text === next.text && sourcedTogether(key, key);
      // A reused parent key can yield both an extra row and a missing row for distinct source text.
      const rowKey = historicalKeys.has(key) && !matchedHistorical.has(key) && !sameClause ? key + ':current' : key;
      addRow(rowKey, sameClause ? [key] : [], [key]);
    }
    for (const key of historicalKeys) {
      if (!matchedHistorical.has(key)) addRow(key, [key], []);
    }
    const diffs = counts.extra + counts.missing + counts.wrong;
    result.set(id, { bidId: sample.id, name: sample.name, counts,
      summary: !rows.length ? '这份标书没有相关条款' : diffs ? '有 ' + diffs + ' 处和历史不一样'
        : pending ? '有 ' + pending + ' 条红线数值证据待复核' : '和历史完全一致',
      ...(pending ? { pending } : {}),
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
    const trial = getTrialReport(item.id, hash, requiresCurrentTrialLogic(item, legacyIds));
    return needsFullTrial({ enabled: item.enabled, itemHash: hash, publishedHash: publishedHashes.get(item.id),
      legacy: legacyIds.has(item.id), trial: trial && summarizeTrialReport(trial) });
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
        const { files, projectType, clauseSources } = loadRunSources(sample.run);
        const result = await parsePackage(draft, sample.run.packageName, files, sample.run.source, { judge, projectType, clauseSources, onProgress: (progress) => {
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
    const pending = bids.reduce((total, bid) => total + (bid.pending ?? 0), 0);
    const noSample = bids.every((bid) => !bid.rows.length);
    const hasDiffs = extra + missing + wrong > 0;
    const bucket = noSample ? 'noSample' : hasDiffs || pending > 0 ? 'failed' : 'passed';
    const module = moduleTotals.get(item.moduleId) ?? { moduleId: item.moduleId, name: modules.get(item.moduleId) || item.moduleId, passed: 0, failed: 0, noSample: 0 };
    moduleTotals.set(item.moduleId, module);
    module[bucket]++;
    summary.totals[bucket]++;
    summary.totals.items++;
    if (hasDiffs || pending) {
      summary.issues.push({ itemId: item.id, name: item.name, moduleId: item.moduleId, extra, missing, wrong, ...(pending ? { pending } : {}) });
    }
    const blockers = [
      hasDiffs ? '多了 ' + extra + ' 条，少了 ' + missing + ' 条，判错 ' + wrong + ' 条' : '',
      pending ? '有 ' + pending + ' 条红线数值证据待复核' : '',
    ].filter(Boolean);
    reports.push({ itemId: item.id, itemHash: checklistItemHash(item), logicVersion: CHECKLIST_TRIAL_LOGIC_VERSION, at, durationMs, mode: 'compare', bids, suggestions: [],
      passed: !hasDiffs && pending === 0, noSample, blockers });
  }
  summary.byModule = [...moduleTotals.values()];
  summary.issues.sort((a, b) => (b.extra + b.missing + b.wrong + (b.pending ?? 0)) - (a.extra + a.missing + a.wrong + (a.pending ?? 0)));
  const failed = failures.length > 0;
  const finished: StoredJob = { ...job, durationMs, status: failed ? 'failed' : 'done', summary,
    error: failures.length ? failures.join('；') : undefined,
    progress: { ...job.progress, message: failed ? '部分标书未完成' : '全量试跑完成' } };
  db.exec('BEGIN');
  try {
    if (!failed) for (const report of reports) saveTrialReport(report, 'preserve');
    put(jobs, job.id, finished);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
