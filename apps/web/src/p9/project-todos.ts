import { delivered, deliveryPhase, type DeliveryBoard } from '../../../../packages/contracts/bid-delivery';
import type * as D from './demo';

export const personalTaskLabels = {
  全部: '我的任务',
  已完成: '我的已完成',
  我的: '我的剩余',
  逾期: '我的逾期',
} as const;
export type PersonalTaskFilter = keyof typeof personalTaskLabels;

export function personalTaskGroups(rows: D.Todo[]): Record<PersonalTaskFilter,D.Todo[]> {
  const mine = rows.filter(row=>row.mine);
  const completed = (row: D.Todo) => row.status === '已完成' || row.status === '已归档';
  const remaining = mine.filter(row=>!completed(row) && row.status !== '已取消');
  return {
    我的: remaining,
    全部: mine,
    逾期: remaining.filter(row=>row.overdue),
    已完成: mine.filter(completed),
  };
}

export function projectTodoRows(board: DeliveryBoard, projectTodos: D.Todo[], _legacyActiveRound?: string) {
  const links = board.stages.flatMap(stage=>stage.tasks.map(task=>({task,stage})));
  const byRecord = new Map(projectTodos.map(t=>[t.id,t]));
  const deliveryRows = links.map(({task,stage}): D.Todo => {
    const source = task.recordId ? byRecord.get(task.recordId) : undefined;
    const overdue = !delivered(task) && !!task.due && task.due < board.today;
    const title = task.output || task.title;
    const phase = deliveryPhase(task);
    return {...source, id:'delivery:'+task.id, title, full:title, src:stage.name, // 所属轮次：交付物自己的 roundNo（011 起）优先，否则跟随关联待办，再否则 R1（旧数据不迁移）
      round:task.roundNo ? 'R'+task.roundNo : source?.round || 'R1', roundNo:task.roundNo || source?.roundNo || 1,
      deliveryRequirement:task.requirement, owner:task.owner, due:task.due || '待排期', pri:source?.pri || (overdue ? 'P0' : 'P2'),
      mine:task.mine, overdue, status:phase === '待上传' && task.assessment?.verdict === 'risk' ? '有风险' : phase, comments:source?.comments || []};
  });
  const recordIds = new Set(links.map(({task})=>task.recordId));
  const todos = [...deliveryRows,...projectTodos.filter(t=>!recordIds.has(t.id))];
  return {links, byRecord, deliveryRows, todos};
}
