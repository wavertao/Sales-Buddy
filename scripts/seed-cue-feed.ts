/**
 * 往库里写小Cue 动态（magic_cues），供未配置模型时预览首页 Feed 与原型的还原度。
 *
 * 用法：npx tsx scripts/seed-cue-feed.ts
 * 幂等：固定 id（cue-demo-NN），可重复执行；不会改动其他集合。
 *
 * 约束（对应 home-workbench.checkCue）：
 * - userId 必须是当前用户；scope 需可授权
 * - ruleVersion 必须等于 CUE_RULE_VERSION（2）
 * - sources 至少一条指向本人在范围内的记录（sales 角色：ownerId / assigneeId / createdBy 命中本人）
 */
import {db, get, now, allRecords, record} from '../apps/server/src/db.ts';
import {CUE_RULE_VERSION} from '../apps/server/src/cue-scenarios.ts';

const USER = 'U-018';
const STAMP = now();

function put(collection: string, id: string, data: unknown, userId: string, objectId: string | null) {
  db.prepare('INSERT OR REPLACE INTO documents VALUES (?,?,?,?,?,?)').run(collection, id, userId, objectId, JSON.stringify(data), STAMP);
}

/** 取一条本人可读的任务作为来源 */
function taskSource(id: string) {
  const t = allRecords('task').find((r: any) => r.id === id && r.assigneeId === USER);
  const opp = t?.entityId ? record(t.entityId) : null;
  if (!t || !opp) throw new Error('缺少来源任务 ' + id + '，请先执行 npx tsx scripts/seed-cue-demo.ts');
  return {
    scope: {objectType: 'opportunity', objectId: opp.id, customerId: opp.customerId},
    sources: [{recordId: t.id, entityType: opp.type, title: t.name, customerId: opp.customerId, updatedAt: t.updatedAt, capturedAt: STAMP, sourceKind: 'crm'}],
  };
}

const items = [
  {id: 'TD-DEMO-03', scenario: 'opportunity_stalled', priority: 1, icon: 'trending-up',
   title: '宁德时代 Q3 追加 200 GWh 已确认，报价单还卡在审批',
   description: '报价单已 2 天没回执，客户今天可能追问；技术方案下周三交付，先发一条进展稳住节奏。'},
  {id: 'TD-DEMO-04', scenario: 'approval_timeout', priority: 1, icon: 'users',
   title: '深圳前海储能中心的协同评估已发起，PM 接了单',
   description: 'PM 李明接单后 SC 还没确认远程调试方案，超过 48 小时会自动升级到部门主管。'},
  {id: 'TD-DEMO-05', scenario: 'lead_stale', priority: 2, icon: 'target',
   title: '郭女士这条线索 3 天没跟进',
   description: '需求已明确（光储一体化 EPC），同类线索平均 48 小时响应，再拖一周大概率被同行接手。'},
  {id: 'TD-DEMO-08', scenario: 'task_overdue', priority: 2, icon: 'list-checks',
   title: '报价资料还差 2 份，3 天后到期',
   description: '补齐后当天能走完审批，不影响 11-05 的交标窗口。'},
  {id: 'TD-DEMO-01', scenario: 'critical_task_overdue', priority: 1, icon: 'file-text',
   title: '报价单 R2 等你审批，金额 1,280 万',
   description: '超过 24 小时未处理，会挤占 11-05 交标；审批后自动回写商机阶段。'},
];

let n = 0;
for (const [index, item] of items.entries()) {
  const {scope, sources} = taskSource(item.id);
  const id = 'cue-demo-' + String(index + 1).padStart(2, '0');
  const cue = {
    id, userId: USER, scope, title: item.title, description: item.description,
    priority: item.priority, rank: index + 1, scenario: item.scenario, sources,
    context: {persona: 'sales', snapshotAt: STAMP, factsOnly: true},
    ruleVersion: CUE_RULE_VERSION, active: true,
    createdAt: new Date(Date.parse(STAMP) - (index + 1) * 86400000).toISOString(),
  };
  put('magic_cues', id, cue, USER, scope.objectId);
  // 未完成状态，避免残留旧状态
  const state = get('cue_states', id);
  if (state) put('cue_states', id, {...(state as any), status: 'in_progress', feedback: null, updatedAt: STAMP}, USER, scope.objectId);
  n += 1;
}

console.log(`已写入小Cue 动态 ${n} 条（ruleVersion=${CUE_RULE_VERSION}）`);
