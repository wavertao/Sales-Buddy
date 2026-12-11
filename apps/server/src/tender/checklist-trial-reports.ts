import type { ReviewItem, TrialReport } from '../../../../packages/contracts/tender.ts';
import { get, list, put } from '../db.ts';

/**
 * 单项试跑报告按「审查项 + 版本指纹」保存。
 * 同一个审查项可能有未暂存编辑和已暂存版本两份报告，不能互相覆盖。
 */
const trials = 'tender_item_trials';
const SEP = '::';
export const CHECKLIST_TRIAL_LOGIC_VERSION = 2;

export function requiresCurrentTrialLogic(item: ReviewItem, legacyIds: ReadonlySet<string>): boolean {
  return legacyIds.has(item.id) || item.redLines.some(({ compiled }) => compiled?.mode === 'check');
}

export const trialReportKey = (itemId: string, itemHash: string) => `${itemId}${SEP}${itemHash}`;

const valid = (report: TrialReport | undefined): report is TrialReport =>
  Boolean(report && typeof report.itemId === 'string' && typeof report.itemHash === 'string');

// Attribution migrations and numeric checks require a current trial when a report is used.
function eligible(report: TrialReport | undefined, itemId: string, requireCurrentLogic: boolean): report is TrialReport {
  return valid(report) && report.itemId === itemId
    && (!requireCurrentLogic || report.logicVersion === CHECKLIST_TRIAL_LOGIC_VERSION);
}

export function getTrialReport(itemId: string, itemHash: string, requireCurrentLogic = false): TrialReport | undefined {
  const legacy = get<TrialReport>(trials, itemId);
  if (eligible(legacy, itemId, requireCurrentLogic) && legacy.itemHash === itemHash) return legacy;
  const exact = get<TrialReport>(trials, trialReportKey(itemId, itemHash));
  return eligible(exact, itemId, requireCurrentLogic) && exact.itemHash === itemHash ? exact : undefined;
}

function allTrialReports(itemId: string, requireCurrentLogic: boolean): TrialReport[] {
  const latest = new Map<string, TrialReport>();
  for (const report of list<TrialReport>(trials)) {
    if (!eligible(report, itemId, requireCurrentLogic)) continue;
    const key = trialReportKey(report.itemId, report.itemHash);
    const prior = latest.get(key);
    if (!prior || report.at >= prior.at) latest.set(key, report);
  }
  return [...latest.values()];
}

export function latestTrialReport(itemId: string, requireCurrentLogic = false): TrialReport | undefined {
  const preferred = get<TrialReport>(trials, itemId);
  if (eligible(preferred, itemId, requireCurrentLogic)) return preferred;
  return allTrialReports(itemId, requireCurrentLogic)
    .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''))[0];
}

/**
 * 永远写指纹键；旧版单槽只在没有冲突或同一版本时更新。
 * 单项试跑是用户当前动作，可以显式覆盖旧槽；全量试跑不能覆盖另一个人已完成的未暂存版本。
 */
export function saveTrialReport(report: TrialReport, legacy: 'force' | 'preserve' = 'preserve') {
  const current = get<TrialReport>(trials, report.itemId);
  if (valid(current) && current.itemId === report.itemId && current.itemHash !== report.itemHash) {
    const previousKey = trialReportKey(current.itemId, current.itemHash);
    if (!get<TrialReport>(trials, previousKey)) put(trials, previousKey, current);
  }
  put(trials, trialReportKey(report.itemId, report.itemHash), report);
  if (legacy === 'force' || !valid(current) || current.itemId !== report.itemId || current.itemHash === report.itemHash) {
    put(trials, report.itemId, report);
  }
}
