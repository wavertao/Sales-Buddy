// 项目空间界面（opencode-workspace 插件）用的 MCP 查询与写入工具。
import {testDirectory} from './helpers/temp.ts';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
process.env.DATABASE_PATH=join(testDirectory('workspace-ui'),'test.sqlite');
process.env.SALES_BUDDY_TEST_MODE='1';
process.env.MEMORY_ROOT=join(process.env.DATABASE_PATH,'..','memory');
const C=await import('../apps/server/src/crm.ts');
const {seed}=await import('../apps/server/src/seed.ts');
seed();
const u=C.user('U-018'),u2=C.user('U-019');
const opp='OP-UK-026';

test('界面写入工具对 Salesbuddy 自己的 Agent 不可见（write:true）',()=>{
 for(const name of ['update_opportunity','update_task','create_task_from_ui','create_customer','update_customer','create_lead','update_lead','create_opportunity','create_business_activity_from_ui','update_business_activity'])assert.equal(C.toolSpecs[name]?.write,true,name);
});
test('改商机阶段与信心度，阶段非法会被拒绝',()=>{
 const r=C.crmCall(u,'update_opportunity',{id:opp,fields:{stage:'S4',winConfidence:60}}).records[0];
 assert.equal(r.stage,'S4');assert.equal(r.winConfidence,60);
 assert.throws(()=>C.crmCall(u,'update_opportunity',{id:opp,fields:{stage:'S9'}}),/阶段无效/);
 assert.throws(()=>C.crmCall(u,'update_opportunity',{id:opp,fields:{ownerId:'U-019'}}),/不能在界面修改/);
});
test('新建待办、我的待办、只有负责人能完成；requestId 幂等',()=>{
 const a=C.crmCall(u,'create_task_from_ui',{title:'界面待办',relatedId:opp,dueAt:'2026-12-01',requestId:'req-1'}).records[0];
 const b=C.crmCall(u,'create_task_from_ui',{title:'界面待办',relatedId:opp,dueAt:'2026-12-01',requestId:'req-1'}).records[0];
 assert.equal(a.id,b.id);
 assert.ok(C.crmCall(u,'list_my_tasks',{}).records.some((t:any)=>t.id===a.id));
 assert.throws(()=>C.crmCall(u2,'update_task',{id:a.id,fields:{status:'completed'}}));
 const done=C.crmCall(u,'update_task',{id:a.id,fields:{status:'completed'},requestId:'req-2'}).records[0];
 assert.equal(done.status,'completed');assert.ok(done.completedAt);
});
test('新建客户后可在其名下按客户名新建商机',()=>{
 const c=C.crmCall(u,'create_customer',{fields:{name:'界面测试客户',region:'华东'}}).records[0];
 assert.equal(c.customerId,c.id);
 const o=C.crmCall(u,'create_opportunity',{fields:{name:'界面测试商机',customerName:'界面测试客户',stage:'S2'}}).records[0];
 assert.equal(o.customerId,c.id);assert.equal(o.stage,'S2');
 assert.equal(C.crmCall(u,'get_opportunity',{id:o.id}).records[0].name,'界面测试商机');
});

test('商机 ↔ 钉钉群绑定存在 Salesbuddy：按群查、列出、冲突、解绑',()=>{
 C.crmCall(u,'update_opportunity',{id:opp,fields:{dingtalkGroupId:'cid-team-1'}});
 assert.equal(C.crmCall(u,'get_opportunity_by_group',{cid:'cid-team-1'}).records[0].id,opp);
 assert.ok(C.crmCall(u,'list_group_bindings',{}).records.some((b:any)=>b.cid==='cid-team-1'&&b.opportunityId===opp));
 const other=C.crmCall(u,'create_opportunity',{fields:{name:'另一个商机',customerId:C.crmCall(u,'get_opportunity',{id:opp}).records[0].customerId}}).records[0];
 assert.throws(()=>C.crmCall(u,'update_opportunity',{id:other.id,fields:{dingtalkGroupId:'cid-team-1'}}),/已经绑定/);
 assert.throws(()=>C.crmCall(u,'update_opportunity',{id:opp,fields:{dingtalkGroupId:'cid-team-2'}}),/先解绑/);
 C.crmCall(u,'update_opportunity',{id:opp,fields:{dingtalkGroupId:''}});
 assert.equal(C.crmCall(u,'get_opportunity_by_group',{cid:'cid-team-1'}).records.length,0);
});
