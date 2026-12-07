/**
 * 小Cue 待办 / 日程演示数据（宁德时代储能销售场景）。
 *
 * 用法：
 *   npx tsx scripts/seed-cue-demo.ts          # 写入/更新演示数据（可重复执行）
 *   npx tsx scripts/seed-cue-demo.ts --clean  # 顺带把本人旧 fixture 待办备份后置为 cancelled
 *
 * 说明：只写 Mock 记录、不调用模型；按固定 ID 幂等更新，不删除任何行（避免外键约束失败）。
 */
import {db, allRecords, now, saveRecord, record} from '../apps/server/src/db.ts';
import {writeFileSync, mkdirSync} from 'node:fs';
import {resolve} from 'node:path';

const USER = 'U-018';
const CUSTOMER = 'C-CATL-001';
const OP_Q3 = 'OP-CATL-001';
const OP_EU = 'OP-CATL-002';
const OP_CITY = 'OP-CATL-003';

const clean = process.argv.includes('--clean');
const stamp = now();

/** 幂等写入：存在则 UPDATE，不存在才 INSERT，避免 REPLACE 触发外键删除 */
function upsert(r: any) {
  const exists = db.prepare('SELECT id FROM records WHERE id=?').get(r.id);
  if (exists) {
    db.prepare('UPDATE records SET type=?,customer_id=?,entity_type=?,entity_id=?,name=?,data=?,updated_at=? WHERE id=?')
      .run(r.type, r.customerId, r.entityType || null, r.entityId || null, r.name, JSON.stringify(r), r.updatedAt || stamp, r.id);
  } else {
    saveRecord(r);
  }
  return r;
}

function at(dayOffset: number, hour: number, minute = 0) {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

/** 旧 fixture 待办：不删除，改成 cancelled（等价于已收口），并留一份备份 */
function retireLegacyTasks() {
  const rows = allRecords('task').filter((r: any) => r.assigneeId === USER && r.fixtureGenerated === true && r.cueDemo !== true && r.status === 'pending');
  if (!rows.length) return 0;
  const dir = resolve('runtime/backup');
  mkdirSync(dir, {recursive: true});
  writeFileSync(resolve(dir, `fixture-tasks-${Date.now()}.json`), JSON.stringify(rows, null, 2), 'utf8');
  for (const r of rows) {
    const next = {...r, status: 'cancelled', retiredReason: 'cue-demo', updatedAt: stamp};
    db.prepare('UPDATE records SET data=?,updated_at=? WHERE id=?').run(JSON.stringify(next), stamp, r.id);
  }
  return rows.length;
}

const customer = record(CUSTOMER);
if (!customer) throw new Error('缺少客户 ' + CUSTOMER + '，请先执行 npm run seed');
const custName = '宁德时代';

const opportunities = [
  {id: OP_EU, name: '宁德时代 · 图林根 GWh 级储能工厂', stage: 'S3'},
  {id: OP_CITY, name: '宁德时代 · 总部园区工商业储能', stage: 'S2'},
];
for (const o of opportunities) {
  if (record(o.id)) continue;
  upsert({
    id: o.id, type: 'opportunity', customerId: CUSTOMER, entityType: 'customer', entityId: CUSTOMER,
    name: o.name, stage: o.stage, businessMode: 'utility_scale', ownerId: USER,
    customerName: custName,
    description: '演示商机：宁德时代储能销售场景。', cueDemo: true, updatedAt: stamp,
  });
}

const retired = clean ? retireLegacyTasks() : 0;

const opName = (id: string) => id === OP_Q3 ? 'Q3 追加 200GWh 框架'
  : id === OP_EU ? '图林根 GWh 级储能工厂'
  : '总部园区工商业储能';

const tasks = [
  // 逾期
  {name: '补齐 Q3 追加报价单的落地页文案', desc: '报价单落地页还差储能系统容量与并网口径两段说明，采购部明天要终稿。', due: at(-2, 18), prio: 'P0', op: OP_Q3},
  {name: '确认图林根工厂并网时间窗口', desc: '与德国项目组核对并网窗口，避免与当地电网年检冲突。', due: at(-1, 17, 30), prio: 'P1', op: OP_EU},
  // 今天到期
  {name: '给郭女士回电话确认 Q3 追加 200GWh', desc: '上周邮件提到的 200GWh 追加量需要电话确认口径与交付节奏。', due: at(0, 18), prio: 'P0', op: OP_Q3},
  {name: '发起深圳前海储能中心协同评估', desc: '技术中心与商务需要共同评估交期与本地化服务方案。', due: at(0, 18), prio: 'P1', op: OP_Q3},
  {name: '审阅拆标分解表并提交 BSD', desc: '拆标分解表已生成，逐条确认责任角色后提交 BSD 审核。', due: at(0, 20), prio: 'P1', op: OP_EU},
  // 本周
  {name: '准备周四宁德时代方案评审材料', desc: '评审会需要技术方案、报价口径与交付计划三份材料。', due: at(3, 14), prio: 'P1', op: OP_Q3},
  {name: '更新客户 360 的 5 条对接人信息', desc: '采购、技术、财务三个部门对接人有变动，需要同步到 CRM。', due: at(4, 12), prio: 'P2', op: OP_Q3},
  {name: '整理报价资料缺的 2 个附件', desc: '缺少 UL9540A 报告与本地化服务承诺函。', due: at(3, 18), prio: 'P1', op: OP_EU},
  {name: '复盘上周丢单原因（远景能源）', desc: '价格不是唯一因素，需要补齐竞争分析与客户决策链复盘。', due: at(5, 17), prio: 'P2', op: OP_EU},
  // 已完成
  {name: '把 11 月活动记录补进 CRM', desc: '11 月 6 场商务活动已补录完成。', due: at(-6, 18), prio: 'P2', op: OP_Q3, done: true},
  {name: '回复张工的储能知识库问题', desc: '已把液冷与风冷选型对比资料发过去。', due: at(-8, 16), prio: 'P2', op: OP_CITY, done: true},
];

tasks.forEach((t, i) => {
  upsert({
    id: `TD-DEMO-${String(i + 1).padStart(2, '0')}`,
    type: 'task', customerId: CUSTOMER, entityType: 'opportunity', entityId: t.op,
    name: t.name, description: t.desc,
    assigneeId: USER, createdBy: USER,
    customerName: custName, entityName: opName(t.op),
    dueAt: t.due, priority: t.prio, status: t.done ? 'completed' : 'pending',
    cueDemo: true, updatedAt: stamp,
  });
});

const activities = [
  {name: '宁德时代 Q3 追加方案内部对齐会', day: 0, hour: 9, minute: 30, op: OP_Q3, status: 'completed', desc: '对齐 200GWh 追加量的报价口径与交付节奏'},
  {name: '图林根项目并网节点复盘', day: 0, hour: 14, minute: 0, op: OP_EU, status: 'in_progress', desc: '与德国项目组核对并网窗口与本地服务资源'},
  {name: '与宁德时代采购部首轮商务沟通', day: 0, hour: 16, minute: 30, op: OP_Q3, status: 'planned', desc: '确认框架协议条款与付款节点'},
  {name: '储能产品路演（宁德）', day: 1, hour: 10, minute: 0, op: OP_CITY, status: 'planned', desc: '面向总部园区能源管理团队的路演'},
];
activities.forEach((it, i) => {
  upsert({
    id: `ACT-DEMO-${String(i + 1).padStart(2, '0')}`,
    type: 'activity', customerId: CUSTOMER, entityType: 'opportunity', entityId: it.op,
    name: it.name, description: it.desc, content: it.desc,
    activityType: 'meeting', scheduledAt: at(it.day, it.hour, it.minute), status: it.status,
    createdBy: USER, ownerId: USER,
    customerName: custName, entityName: opName(it.op),
    cueDemo: true, updatedAt: stamp,
  });
});

console.log(`演示数据已写入：待办 ${tasks.length} 条、日程 ${activities.length} 场（旧 fixture 置为 cancelled ${retired} 条）`);
console.log('本机业务日:', new Date().toISOString().slice(0, 10));
