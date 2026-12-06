import { tenderPackages, defaultMilestoneSettings } from '../../../../packages/contracts/tender-milestones.ts';
import type { PlanDraft, PlanDraftItem } from '../../../../packages/contracts/p9.ts';

/** 倒排计算：以交标截止日为锚点，按工作日（跳过周六日）倒推。 */
export const dateOnly = (iso: string) => iso.slice(0, 10);
export const isWorkingDay = (d: Date) => d.getDay() !== 0 && d.getDay() !== 6;
export function fmt(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function parseDate(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
/** 从 end（含）往前数 duration 个工作日，返回 start。 */
export function backWorkingDays(end: string, duration: number): string {
  let d = parseDate(end); let count = 0;
  while (!isWorkingDay(d)) d.setDate(d.getDate() - 1);
  while (count < duration - 1) { d = new Date(d.getTime() - 86400000); if (isWorkingDay(d)) count++; }
  // 若 end 本身不是工作日，先回退到最近工作日
  while (!isWorkingDay(d)) d = new Date(d.getTime() - 86400000);
  return fmt(d);
}
export function prevWorkingDay(date: string): string {
  let d = new Date(parseDate(date).getTime() - 86400000);
  while (!isWorkingDay(d)) d = new Date(d.getTime() - 86400000);
  return fmt(d);
}

export function buildPlanDraft(deadlineAt: string, roleToUser: Record<string, string | null>, settings = defaultMilestoneSettings): PlanDraft {
  const items: PlanDraftItem[] = tenderPackages(deadlineAt, settings).map(s => ({
    id: s.planId, title: s.planTitle, node: s.node, start: s.start, end: s.end,
    durationDays: s.days, assigneeRole: s.role, assigneeId: roleToUser[s.role] ?? null,
    dependsOn: [],
  }));
  return { items, generatedAt: new Date().toISOString(), source: 'standard-milestones', deadlineAt };
}

/**
 * 拖动改期后端校验（失败不落库）：
 * 1) 起止合法；2) 结束不得晚于交标截止日；3) 依赖：前置项结束不得晚于本项开始；
 * 4) 节点门禁：已完成节点的已完成条目不得改期（须先重新打开）。
 */
export function validateReschedule(
  item: { node: number; status: string; start: string; end: string },
  next: { start: string; end: string },
  deadlineAt: string,
  deps: { end: string }[],
  currentNode: number,
): { ok: boolean; reason: string } {
  if (next.start > next.end) return { ok: false, reason: '开始日期不得晚于结束日期' };
  if (next.end > dateOnly(deadlineAt)) return { ok: false, reason: '结束日期不得晚于交标截止日' };
  for (const d of deps) if (d.end > next.start) return { ok: false, reason: '改期后开始日期早于前置依赖结束日期' };
  if (item.status === 'done' && item.node < currentNode) return { ok: false, reason: '已完成节点的已完成条目不得改期，须先重新打开' };
  return { ok: true, reason: '' };
}
