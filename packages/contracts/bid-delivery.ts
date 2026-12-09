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
