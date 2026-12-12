import { packageDeadline, packageDates, type TenderSide, type MilestoneSettings } from './tender-milestones.ts';
export type DeliveryState = '待上传' | '待审核' | '审核驳回' | '已完成' | '已归档';
export interface DeliveryTask {
  side: TenderSide; id: string; recordId?: string; bidItemId?: string; title: string; node: number; owner: string; mine: boolean; assigned: boolean;
  due: string; output: string; requirement: string; category: string; state: DeliveryState;
  filename: string; fileSize?: number; revision: number; reason: string; delayed: boolean;
  /** 所属投标轮次（011 起）；旧数据没有，按 R1 处理 */
  roundNo?: number;
  /** 由招标条款解析生成的交付物，沿用关联清单项判断（也适用于跨轮复制） */
  tenderDerived?: boolean;
  /** 客户约定的递交目录（相对投标文件/轮次，如 Appendix B - Returnable Schedules/B.13 HSE）和文件名；后端 013 解析填入 */
  customerFolder?: string; customerFileName?: string;
  /** 016：具体负责人（分发时选，之后可改派）；没有表示待指派 */
  assigneeId?: string | null;
  /** 016：负责人填完逐条能否达成后提交的整体评估；没有表示待评估 */
  assessment?: TaskAssessment | null;
  assessmentRequired?: boolean;
  /** 016：后端算好的「当前用户能否审核 / 改派」；没给时前端按投标负责人、主管、管理员判断 */
  canReview?: boolean; canAssign?: boolean;
  /** 014/016：交付物下有效需求的能否达成汇总（后端给时用于列表展示） */
  complianceTotal?: number; complianceFilled?: number; unverifiedCount?: number; highRiskCount?: number;
}
/** 016 整体评估：可按时完成 / 有风险需要支持 / 无法承担请改派 */
export type AssessmentVerdict = 'ok' | 'risk' | 'reassign';
export interface TaskAssessment { verdict: AssessmentVerdict; note?: string; by: string; at: string }
export const ASSESSMENT_LABEL: Record<AssessmentVerdict, string> = { ok: '可按时完成', risk: '有风险，需要支持', reassign: '无法承担，请改派' };
/**
 * 016 交付物所处阶段：在上传/审核/归档前面加「待指派」「待评估」。
 * 只对由招标解析生成的交付物要求评估；里程碑模板交付物没有客户需求，指派后直接进入执行。
 */
export type DeliveryPhase = '待指派' | '待评估' | DeliveryState;
export function deliveryPhase(t: DeliveryTask): DeliveryPhase {
  if (delivered(t) || t.state !== '待上传' || t.filename) return t.state;
  if (!t.assigned) return '待指派';
  if (t.tenderDerived && t.assessmentRequired !== false && (!t.assessment || t.assessment.verdict === 'reassign')) return '待评估';
  return t.state;
}
export interface DeliveryStage {
  side: TenderSide; key: string; rule: string; rfp?: 'feedback'|'bafo'; node: number; name: string; start: string; end: string; days: number; tasks: DeliveryTask[];
}
export interface DeliveryBoard {
  settings: MilestoneSettings; today: string; deadline: string; submitted: boolean; stages: DeliveryStage[];
}
export const delivered = (t: DeliveryTask) => t.state === '已完成' || t.state === '已归档';
export const distance = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000);
export function risks(t: DeliveryTask, today: string): string[] {
  if (delivered(t)) return [];
  const reasons: string[] = [];
  const days = distance(today, t.due);
  if (days < 0) reasons.push(`已超期 ${-days} 天`);
  else if (days <= 2) reasons.push(days === 0 ? '今天到期' : `${days} 天后到期`);
  if (t.delayed) reasons.push('负责人已标记需延期');
  if (t.state === '审核驳回') reasons.push('需要修改后重新提交');
  if (!t.assigned) reasons.push('尚未指派责任人');
  return reasons;
}

/** 按节点串行、节点内任务并行估算。用未完成占比折算该节点剩余标准工期。 */
export function forecastDays(board: DeliveryBoard, side: TenderSide) {
  const required = board.stages.filter(s => s.side === side && s.node <= 6).reduce((days, stage) => {
    const pending = stage.tasks.filter(t => !delivered(t)).length;
    return days + Math.ceil(stage.days * pending / Math.max(1, stage.tasks.length));
  }, 0);
  const available = Math.max(0, distance(board.today, packageDeadline(board.deadline,packageDates(board.settings,side))) + 1);
  return { required, available };
}
