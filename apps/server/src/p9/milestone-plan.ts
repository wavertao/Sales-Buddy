import type { P9Bid, BidItem, BidTask } from '../../../../packages/contracts/p9.ts';
import { inheritTenderPlan, packageDates, type MilestoneSettings } from '../../../../packages/contracts/tender-milestones.ts';
import { record, db } from '../db.ts';
import { children, roundsForBid, saveChild, saveBid } from './store.ts';
import { buildPlanDraft } from './plan.ts';

export function settingsForBid(bid: P9Bid) {
  const opportunity = bid.opportunityId ? record(bid.opportunityId) : null;
  return inheritTenderPlan(bid.milestoneSettings, opportunity?.customerId === bid.customerId ? opportunity : null);
}

export function currentDraft(bid: P9Bid, settings: MilestoneSettings) {
  const old = bid.aiDraft;
  const standard = buildPlanDraft(bid.deadlineAt, {SLS:bid.ownerId}, settings);
  const extras = old?.items.filter(it => !it.id.startsWith('milestone-')) ?? [];
  return {...standard,generatedAt:old?.generatedAt ?? standard.generatedAt,items:[
    ...standard.items.map(it => {
      const existing = old?.items.find(x => x.id === it.id || (settings.side === settings.selectedSide && x.id === it.id.replace(/milestone-(AC|DC)-/,'milestone-')));
      return {...it,assigneeId:existing ? existing.assigneeId : it.assigneeId};
    }), ...extras]};
}

export function persistSchedule(bid: P9Bid, settings: MilestoneSettings) {
  const draft = currentDraft(bid,settings);
  const dates = packageDates(settings,settings.selectedSide ?? settings.side);
  const deadlineAt = dates.deadline ? dates.deadline + bid.deadlineAt.slice(10) : bid.deadlineAt;
  db.exec('BEGIN');
  try {
    const milestones = new Map(draft.items.filter(x=>x.id.startsWith('milestone-')).map(x=>[x.title,x]));
    if (settings.side === settings.selectedSide) {
      for (const step of [...milestones.values()]) milestones.set(step.title.replace(/^(AC|DC)侧 · /,''),step);
    }
    const readOnly = new Set(roundsForBid(bid.id).filter((r) => r.locked || r.status === 'cancelled').map((r) => r.roundNo));
    const byId = new Map<string, string>();
    for (const item of children<BidItem>(bid.id,'bid_item')) {
      if (item.status === 'cancelled' || readOnly.has(item.roundNo ?? 1)) continue;
      const step = milestones.get(item.title);
      if (!step) continue;
      byId.set(item.id,step.end);
      if (item.status !== 'done') saveChild({...item,start:step.start,end:step.end});
    }
    for (const task of children<BidTask>(bid.id,'bid_task')) {
      if (task.source === 'round-carry' || readOnly.has(task.roundNo ?? 1)) continue;
      const end = (task.bidItemId ? byId.get(task.bidItemId) : undefined) ?? milestones.get(task.title)?.end;
      if (end !== undefined && task.status !== 'done' && task.status !== 'cancelled') saveChild({...task,dueAt:end});
    }
    const updated = saveBid({...bid,deadlineAt,milestoneSettings:settings,aiDraft:{...draft,deadlineAt}});
    db.exec('COMMIT');
    return updated;
  } catch (err) {db.exec('ROLLBACK'); throw err;}
}
