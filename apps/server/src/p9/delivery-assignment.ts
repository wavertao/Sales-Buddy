import { z } from 'zod';
import { AppError, type User } from '../../../../packages/contracts/index.ts';
import type { BidTask, P9Bid } from '../../../../packages/contracts/p9.ts';
import { checklistRoleSchema } from '../../../../packages/contracts/checklist-ops.ts';
import { canAccess, users } from '../crm.ts';
import { get, put, record } from '../db.ts';
import { children } from './store.ts';

export const assigneeIdSchema = z.string({ error: '请选择有效的负责人' }).trim().min(1, '请选择负责人').max(100, '负责人编号过长');
export const roleOwnersSchema = z.strictObject({
  owners: z.record(checklistRoleSchema, assigneeIdSchema.nullable(), { error: '请填写部门默认负责人' }),
}, { error: '请填写部门默认负责人' });
export const assessmentSchema = z.strictObject({
  verdict: z.enum(['ok', 'risk', 'reassign'], { error: '请选择交付物评估结论' }),
  note: z.string({ error: '评估说明必须为文字' }).trim().max(1000, '评估说明不能超过 1000 字').optional(),
}, { error: '请填写交付物评估' }).refine(
  ({ verdict, note }) => verdict === 'ok' || !!note,
  { path: ['note'], message: '请填写风险或退回改派的原因' },
);

export type AssessmentInput = z.infer<typeof assessmentSchema>;
export type AssignedTask = BidTask & {
  assessmentRequired?: boolean;
  assessment?: (AssessmentInput & { by: string; at: string }) | null;
};

export const canManageDelivery = (user: User, bid: P9Bid) =>
  user.role === 'admin' || bid.ownerId === user.id || (user.role === 'manager' && canAccess(user, bid.customerId));

export function bidTeam(bid: P9Bid, directory = users()) {
  return directory.find(person => person.id === bid.ownerId)?.teamId
    ?? directory.find(person => person.id === record(bid.customerId)?.ownerId)?.teamId;
}

export function teamAssignees(teamId: string | undefined, directory = users()) {
  return new Map(directory.filter(person => person.teamId === teamId).map(person => [person.id, person]));
}

export function tenderAssignmentTeam(user: User, bidId?: string) {
  if (!bidId) return user.teamId;
  const { bid } = loadDeliveryAccess(user, bidId);
  if (!canManageDelivery(user, bid)) throw new AppError('FORBIDDEN', '无权查看该投标的可指派人员配置', 403);
  const team = bidTeam(bid);
  if (!team) throw new AppError('CONFLICT', '投标尚未关联团队', 409);
  return team;
}

export function listTenderAssignees(team: string) {
  return [...teamAssignees(team).values()]
    .map(({ id, name, role }) => ({ id, name, role }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export function getRoleOwners(team: string) {
  const people = teamAssignees(team);
  const stored = get<Record<string, string>>('tender_role_owners', team) ?? {};
  return { owners: Object.fromEntries(Object.entries(stored).filter(([, id]) => people.has(id))) };
}

export function updateRoleOwners(user: User, team: string, patch: Record<string, string | null>) {
  if (user.role !== 'admin' && user.role !== 'manager') throw new AppError('FORBIDDEN', '只有主管或管理员可以设置部门默认负责人', 403);
  const people = teamAssignees(team);
  const owners = new Map(Object.entries(getRoleOwners(team).owners));
  for (const [code, id] of Object.entries(patch)) {
    if (id === null) owners.delete(code);
    else {
      if (!people.has(id)) throw new AppError('INVALID_ARGUMENT', '部门默认负责人必须属于本团队', 400);
      owners.set(code, id);
    }
  }
  const result = { owners: Object.fromEntries(owners) };
  put('tender_role_owners', team, result.owners);
  return result;
}

export function assignedDeliveryTasks(user: User, bid: P9Bid) {
  if (bidTeam(bid) !== user.teamId) return [];
  return children<AssignedTask>(bid.id, 'bid_task').filter(task =>
    task.assessmentRequired !== undefined && task.assigneeId === user.id && task.status !== 'cancelled');
}

export function deliveryAccess(user: User, bid: P9Bid) {
  const full = bid.ownerId === user.id || canAccess(user, bid.customerId);
  return { full, assigned: full ? [] : assignedDeliveryTasks(user, bid) };
}

export function loadDeliveryAccess(user: User, id: string) {
  const bid = record(id) as P9Bid | undefined;
  if (bid?.type !== 'bid') throw new AppError('NOT_FOUND', '投标不存在', 404);
  const scope = deliveryAccess(user, bid);
  if (!scope.full && !scope.assigned.length) throw new AppError('FORBIDDEN', '无权访问当前投标交付物', 403);
  return { bid, ...scope };
}
