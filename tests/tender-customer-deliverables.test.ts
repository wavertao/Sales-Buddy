import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { DecompItem, ParsedFile } from '../packages/contracts/tender.ts';

const temp = mkdtempSync(join(tmpdir(), 'tender-customer-deliverables-'));
process.env.DATABASE_PATH = join(temp, 'test.sqlite');
const { buildCustomerDeliverables } = await import('../apps/server/src/tender/customer-deliverables.ts');
const { makeGrouper } = await import('../apps/server/src/tender/workitems.ts');
const { db } = await import('../apps/server/src/db.ts');
after(() => { db.close(); rmSync(temp, { recursive: true, force: true }); });

function file(name: string, role: ParsedFile['role']): ParsedFile {
  return { id: name, name, role, path: name, ext: name.split('.').at(-1)!, size: 0,
    status: 'ok', pages: 1, textPages: 1, chars: 0, roleLabel: role, roleScore: 0, precedence: 0, sections: 1, clauses: 1 };
}
const itb = file('ITB.pdf', 'itb');
const ack = file('B.0_BUNW_BESS_RFP_Acknowledgement_Form.xlsx', 'itb');
const schedulesFile = file('B.0_BUNW_BESS_RFP_Returnable_Schedules.xlsx', 'form');
const scheduleNames = Array.from({ length: 21 }, (_, n) => {
  if (n === 10) return 'Schedule 10 Commercial Departures';
  if (n === 12) return 'Schedule 12 Subcontractors and vendors';
  if (n === 15) return 'Schedule 15A Service Plans';
  if (n === 18) return 'Schedule 18 Technical Specifications';
  if (n === 20) return 'Schedule 20 Technical Departures';
  return 'Schedule ' + n + ' Response';
});
scheduleNames.splice(16, 0, 'Schedule 15B Service Pricing');
const evidence = [{ fileName: itb.name, section: '3.5.4 Form of Proposal',
  text: 'Proposal must include: (a) cover letter, (b) Acknowledgement Form, and (c) a single ZIP archive.' }];
const sources = { items: [], schedules: scheduleNames, files: [itb, ack, schedulesFile] };

function requirement(n: number, patch?: Partial<DecompItem>): DecompItem {
  return {
    id: 'r' + n, clauseKey: 'k' + n, no: n, category: n % 2 ? 'technical' : 'commercial',
    strength: 'required', title: '投标要求 ' + n, summary: '投标要求 ' + n, text: '投标要求 ' + n,
    fileId: itb.id, fileName: itb.name, fileRole: 'itb', section: '投标说明', page: 1,
    owner: 'SLS', reviewer: 'SC', risks: [],
    ...patch,
  } as DecompItem;
}

test('015 客户清单只做 40 条一批的跨类别分配，保留所有空交付物与一个未归类项', async () => {
  let extractionCalls = 0;
  const catalog = await buildCustomerDeliverables(sources, async (_system, user) => {
    extractionCalls++;
    assert.match(user, /Proposal must include/);
    return '["cover letter","Acknowledgement Form","single ZIP archive","不存在于原文的资料"]';
  }, evidence);
  assert.equal(extractionCalls, 1);
  assert.deepEqual(catalog.map(({ name }) => name), [...scheduleNames, ack.name, 'cover letter', 'single ZIP archive']);
  assert.ok(!catalog.some(({ name }) => name === schedulesFile.name));
  assert.ok(catalog.some(({ id }) => id === 'sch-15a') && catalog.some(({ id }) => id === 'sch-15b'));

  const subcontract = requirement(0, {
    category: 'commercial', fileName: 'Supply Contract Term Sheet.pdf', fileRole: 'contract', page: 24,
    summary: '供应商分包须取得业主书面批准', text: 'The Supplier must obtain prior written approval to subcontract.',
  });
  const rows = [subcontract, ...Array.from({ length: 81 }, (_, n) => requirement(n + 1))];
  const sizes: number[] = [];
  const grouper = makeGrouper(async (system, user) => {
    assert.match(system, /Term Sheet/);
    assert.match(system, /Schedule 18 \/ 20/);
    assert.doesNotMatch(system, /拟一份工作项清单/);
    const entries = user.split('\n');
    sizes.push(entries.length);
    const commercial = catalog.findIndex(({ id }) => id === 'sch-10');
    const subcontracting = catalog.findIndex(({ id }) => id === 'sch-12');
    return JSON.stringify({ groups: [
      { wi: subcontracting, ids: entries.filter((row) => row.includes('分包')).map((row) => row.split(' | ')[0]) },
      { wi: commercial, ids: entries.slice(1).map((row) => row.split(' | ')[0]) },
      { wi: -1, ids: ['r1'] },
      { wi: 999, ids: ['r39'] },
    ] });
  }, '015-fixture');
  const work = await grouper(rows, scheduleNames, () => undefined, [], [], catalog);
  assert.deepEqual(sizes.sort((a, b) => a - b), [2, 40, 40]);
  assert.equal(work.length, 26);
  assert.deepEqual(work.slice(0, -1).map(({ title }) => title), catalog.map(({ name }) => name));
  assert.equal(work.at(-1)?.title, '未对应客户交付物（待 BSPD 归类）');
  assert.equal(work.at(-1)?.requirementKeys.length, 2);
  assert.deepEqual(work.find(({ key }) => key === 'cust|sch-12')?.requirementKeys, ['k0']);
  assert.equal(work.find(({ key }) => key === 'cust|sch-12')?.category, 'commercial');
  assert.deepEqual(work.find(({ key }) => key === 'cust|cover-letter')?.requirementKeys, []);
  assert.equal(work.find(({ key }) => key === 'cust|cover-letter')?.customerDeliverableId, 'cover-letter');
  assert.deepEqual(work.flatMap(({ requirementKeys }) => requirementKeys).sort(), rows.map(({ clauseKey }) => clauseKey).sort());
  assert.deepEqual(await grouper(rows, scheduleNames, () => undefined, [], [], catalog), work);
  assert.equal(sizes.length, 3, '相同清单复用缓存');
  await grouper(rows, scheduleNames, () => undefined, [], [], [...catalog.slice(0, -1), { ...catalog.at(-1)!, name: '附录' }]);
  assert.equal(sizes.length, 6, '客户清单变化后重新分配');
});

test('015 离线时显式封面信和分包条款仍归入客户清单', async () => {
  const submission = { root: 'Appendix B', folders: ['Schedule 10 Commercial Departures'],
    templates: [{ path: ack.name, fileName: ack.name }] };
  const catalog = await buildCustomerDeliverables({ ...sources, submission }, null, [
    { fileName: itb.name, section: '3.5.4', text: 'Bidder must attach a cover letter.' },
  ]);
  assert.equal(catalog[0].source, 'folder');
  assert.equal(catalog[1].customerFolder, 'Appendix B');
  assert.equal(catalog.filter(({ id }) => id === 'sch-10').length, 1);
  const item = requirement(1, { summary: '供应商分包须取得业主书面批准', fileRole: 'contract',
    fileName: 'Supply Contract Term Sheet.pdf', page: 24 });
  const grouped = await makeGrouper(undefined, null)([item], scheduleNames, () => undefined, [], [], catalog);
  assert.deepEqual(grouped.find(({ key }) => key === 'cust|sch-12')?.requirementKeys, ['k1']);
  assert.ok(grouped.some(({ key }) => key === 'cust|cover-letter'));
});

test('015 客户清单不足三项时单个类别至多八项，模型和离线均保留所有要求', async () => {
  const items = Array.from({ length: 12 }, (_, n) => requirement(n + 1, { category: 'commercial', fileName: n + '.pdf' }));
  const model = makeGrouper(async (system) => {
    assert.match(system, /一般 2 到 6 个/);
    return JSON.stringify({ workItems: items.map((_, n) => ({ title: '交付物 ' + n, ids: ['r' + (n + 1)] })) });
  }, '015-category');
  for (const grouper of [model, makeGrouper(undefined, null)]) {
    const out = await grouper(items, [], () => undefined);
    assert.equal(out.length, 8);
    assert.ok(out.every(({ category }) => category === 'commercial'));
    assert.deepEqual(out.flatMap(({ requirementKeys }) => requirementKeys).sort(), items.map(({ clauseKey }) => clauseKey).sort());
  }
});
