import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { User } from '../packages/contracts/index.ts';
import type { DecompItem, TenderParseResult } from '../packages/contracts/tender.ts';

const temp = mkdtempSync(join(tmpdir(), 'data-test-tender-regroup-'));
process.env.DATABASE_PATH = join(temp, 'regroup.sqlite');
process.env.MODEL_API_KEY = '';
const { db, get, put, record, saveRecord } = await import('../apps/server/src/db.ts');
const { regroupTender } = await import('../apps/server/src/p9/service.ts');
const { makeGrouper } = await import('../apps/server/src/tender/workitems.ts');

after(() => {
  db.close();
  rmSync(temp, { recursive: true, force: true });
});

const owner: User = { id: 'regroup-owner', name: '投标负责人', role: 'sales', teamId: 'regroup-team' };
const schedules = [
  'Schedule 0 Conflicts of Interest', 'Schedule 1 Respondent information', 'Schedule 2 Supply Pricing',
  'Schedule 3 Payment Milestones', 'Schedule 4 LTSA Pricing', 'Schedule 5 Spare Parts',
  'Schedule 6 Pricing Validity', 'Schedule 7 LTSA & Guarantees', 'Schedule 8 Track Record and Experience',
  'Schedule 9 Capacity', 'Schedule 10 Commercial Departures', 'Schedule 11 Programme',
  'Schedule 12 Subcontractors and vendors', 'Schedule 13 HSE', 'Schedule 14 Quality',
  'Schedule 15A Social Licence', 'Schedule 15B Local Content & FN', 'Schedule 16 Modern Slavery',
  'Schedule 17 Insurances', 'Schedule 18 Technical Specification', 'Schedule 19 Technical Documents',
  'Schedule 20 Technical Departures',
];
const stamp = '2026-12-01T00:00:00.000Z';
const deadlineAt = '2027-01-30T14:00:00+08:00';

test('客户清单重新归纳以原名保留全部交付物，只分配需求，分包批准归到 Schedule 12', async () => {
  const bidId = 'BID-regroup-customer';
  const customerId = 'regroup-customer';
  const runId = 'regroup-run';
  saveRecord({ id: customerId, type: 'customer', name: '验收客户', ownerId: owner.id, customerId });
  saveRecord({ id: bidId, type: 'bid', customerId, name: '客户交付物验收', number: bidId,
    ownerId: owner.id, currentNode: 3, deadlineAt, aiPipeline: 'decomposing' });
  saveRecord({ id: 'regroup-doc', type: 'bid_doc', customerId, bidId, name: '标书',
    version: 'v1', tenderRunId: runId, roundNo: 1, createdAt: stamp });
  saveRecord({ id: 'retired-group', type: 'bid_item', customerId, bidId, name: '旧模型归纳',
    tenderKey: 'commercial|old', tenderRunId: runId, roundNo: 1, requirementCount: 1, status: 'pending' });

  const clause = (no: number, overrides: Partial<DecompItem>): DecompItem => ({
    id: 'R' + no, no, clauseKey: 'clause-' + no, category: 'commercial', title: '投标要求', text: '投标要求',
    risks: [], fileId: 'contract', fileName: 'BESS Supply Contract Term Sheet.pdf', fileRole: 'contract',
    section: 'Subcontractors', page: 24, owner: 'SLS', reviewer: 'BSPD', score: 1, amended: false,
    ...overrides,
  });
  const target = clause(1, {
    text: 'The Supplier must obtain the Principal’s prior written approval to the proposed subcontractor.',
    title: '供应商分包须取得业主的事先书面批准',
    refined: '在分包前书面报请业主批准', validity: 'valid',
  });
  const cover = clause(2, {
    fileId: 'itb', fileName: 'Bungaban ITB.pdf', fileRole: 'itb', section: 'Form of Proposal', page: 15,
    text: 'The Proposal must include: a. a cover letter outlining the proposal and pricing;',
  });
  const parsedFile = (id: string, name: string, role: DecompItem['fileRole']) => ({
    id, name, role, path: name, ext: name.split('.').at(-1) ?? '', size: 100, status: 'ok' as const,
    pages: 24, textPages: 24, chars: 1000, roleLabel: role, roleScore: 5, precedence: 50, sections: 1, clauses: 3,
  });
  const result: TenderParseResult = {
    id: runId, packageName: 'Bungaban fixture', source: 'upload', createdAt: stamp, durationMs: 0, ruleVersion: 1,
    files: [parsedFile('contract', target.fileName, 'contract'), parsedFile('itb', cover.fileName, 'itb'),
      parsedFile('ack', 'B.0_BUNW_BESS_RFP_Acknowledgement_Form.xlsx', 'itb'),
      parsedFile('response', 'B.0_BUNW_BESS_RFP_Returnable_Schedules.xlsx', 'form')],
    schedules, items: [target, cover, clause(3, { category: 'technical', text: 'Provide unrelated information.' })],
    fields: [], overrides: [], warnings: [], truncated: false, duplicateFiles: 0,
    stats: { files: 4, pages: 24, scannedFiles: 0, unsupportedFiles: 0, items: 3, mandatory: 0,
      risks: { high: 0, medium: 0, low: 0 }, byCategory: { commercial: 2, technical: 1 }, conflicts: 0 },
  };
  put('tender_runs', runId, result);
  let assignments = 0;
  const grouper = makeGrouper(async (system) => {
    assignments++;
    const schedule = system.match(/(?:^|\n)(\d+)\s*\|\s*"Schedule 12 Subcontractors and vendors"/);
    const coverSlot = system.match(/(?:^|\n)(\d+)\s*\|\s*"cover letter"/i);
    assert.ok(schedule && coverSlot, system);
    assert.doesNotMatch(system, /先拟清单|归纳成工作项/);
    return JSON.stringify({ groups: [
      { wi: Number(schedule[1]), ids: ['r1'] },
      { wi: Number(coverSlot[1]), ids: ['r2'] },
      { wi: -1, ids: ['r3'] },
    ] });
  }, 'regroup-fixture-model');
  const after = await regroupTender(owner, bidId, { grouper, catalogModel: async () => '["cover letter"]' });
  assert.equal(assignments, 1);
  assert.equal(after.canEdit, true);
  assert.equal(after.result?.id, runId);
  assert.equal(after.result?.items.find(({ id }) => id === target.id)?.refined, target.refined);
  assert.equal(after.items.length, 25);
  for (const name of schedules) assert.ok(after.items.some(({ title }) => title === name), name);
  const assigned = after.items.find(({ tenderKey }) => tenderKey === 'cust|sch-12');
  assert.deepEqual(assigned?.requirementIds, [target.id]);
  assert.ok(after.items.some(({ title }) => /Acknowledgement_Form/.test(title)));
  assert.equal(after.items.filter(({ title }) => title.startsWith('未对应客户交付物')).length, 1);
  assert.equal(after.items.find(({ title }) => title === 'Schedule 0 Conflicts of Interest')?.submissionSlot, true);
  assert.equal(record('retired-group').status, 'cancelled');
  assert.equal(get<TenderParseResult>('tender_runs', runId)?.workItems?.find(({ key }) => key === 'cust|sch-12')?.customerDeliverableId, 'sch-12');
});
