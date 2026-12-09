import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import JSZip from 'jszip';
import { testDirectory } from './helpers/temp.ts';
import type { Candidate, JudgeRunner } from '../apps/server/src/tender/judge.ts';
import type { ExcludedClause, TenderRuleSet } from '../packages/contracts/tender.ts';

process.env.DATABASE_PATH = join(testDirectory('tender-structured'), 'test.sqlite');
const { DEFAULT_RULES } = await import('../apps/server/src/tender/default-rules.ts');
const { upgrade } = await import('../apps/server/src/tender/rules.ts');
const { parsePackage } = await import('../apps/server/src/tender/pipeline.ts');

const rules = (): TenderRuleSet => upgrade({
  ...structuredClone(DEFAULT_RULES), version: 1, updatedAt: '', updatedBy: 'test',
});

async function workbook(sheets: { name: string; rows: string[][] }[]) {
  const zip = new JSZip();
  zip.file('xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
    sheets.map(({ name }, i) => '<sheet name="' + name + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') +
    '</sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships>' +
    sheets.map((_, i) => '<Relationship Id="rId' + (i + 1) + '" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join('') +
    '</Relationships>');
  sheets.forEach(({ rows }, i) => {
    zip.file('xl/worksheets/sheet' + (i + 1) + '.xml', '<worksheet><sheetData>' +
      rows.map((row, r) => '<row r="' + (r + 1) + '">' + row.map((cell, c) =>
        '<c r="' + String.fromCharCode(65 + c) + (r + 1) + '" t="inlineStr"><is><t>' + cell + '</t></is></c>').join('') + '</row>').join('') +
      '</sheetData></worksheet>');
  });
  const name = 'Returnable Schedules.xlsx';
  return { name, path: name, bytes: await zip.generateAsync({ type: 'uint8array' }) };
}

test('超过 1500 条的拆标结果完整保留要求、来源顺序及统计', async () => {
  const requirements = Array.from({ length: 1501 }, (_, i) => `Commissioning requirement ${i + 1}`);
  const file = await workbook([{ name: 'DOR', rows: [
    ['Description', 'Principal', 'BESS Supply Contractor', 'EBOP'],
    ...requirements.map((requirement) => [requirement, '', 'Responsible', '']),
  ] }]);
  const result = await parsePackage(rules(), '大体量责任矩阵', [file], 'upload');

  assert.equal(result.items.length, requirements.length);
  assert.deepEqual(result.items.map(({ text }) => text), requirements);
  assert.equal(result.items.at(-1)?.id, 'R1501');
  assert.equal(result.items.at(-1)?.location, 'DOR · 第 1502 行');
  assert.equal(result.stats.items, requirements.length);
  assert.equal(Object.values(result.stats.byCategory).reduce((sum, count) => sum + count, 0), requirements.length);
  assert.equal(result.truncated, false);
  assert.ok(!result.warnings.some((warning) => warning.includes('保留前 1500 条')));
});

test('责任矩阵即使模型排除仍保留我方责任，并记录明确的其他负责方', async () => {
  const file = await workbook([
    { name: 'DOR', rows: [
      ['Description', 'Principal', 'BESS Supply Contractor', 'EBOP'],
      ['Water entitlement', 'Responsible', '', ''],
      ['SCADA interface', '', 'Comply with Req.', 'R'],
      ['BESS commissioning', '', 'Lead', 'R'],
      ['Unspecified maintenance', '', '', ''],
    ] },
    { name: 'Grid DOR', rows: [
      ['Description', 'Principal', 'EBOP'],
      ['Grid connection coordination', 'Responsible', ''],
    ] },
  ]);
  let candidates: Candidate[] = [];
  let excluded: ExcludedClause[] = [];
  const judge: JudgeRunner = async (rows) => {
    candidates = rows;
    return {
      source: 'model', model: 'test', batches: 1, failedBatches: 0, cached: 0,
      verdicts: new Map(rows.map(({ key, text }) => [key, {
        isRequirement: false, party: 'other', risks: [], summary: '中文要点', quote: text, reason: '', confidence: 1,
      }])),
    };
  };
  const result = await parsePackage(rules(), '测试包', [file], 'upload', {
    judge, onExcluded: (_, rows) => { excluded = rows; },
  });
  assert.equal(excluded.length, 1);
  assert.equal(excluded[0].party, 'owner');
  assert.equal(excluded[0].evidence, '责任矩阵 · Principal 列');
  assert.equal(excluded[0].location, 'DOR · 第 2 行');
  assert.equal(candidates.length, 4);
  assert.ok(candidates.every(({ matchOnly }) => matchOnly));
  const support = result.items.find((item) => item.text.includes('SCADA interface'));
  assert.ok(support);
  assert.ok(support.tags?.includes('配合'));
  assert.equal(support.strength, 'required');
  assert.equal(support.needsReview, true);
  const joint = result.items.find((item) => item.text.includes('BESS commissioning'));
  assert.ok(joint);
  assert.ok(joint.tags?.includes('共同负责'));
  assert.match(joint.reason || '', /EBOP/);
  const unknown = result.items.find((item) => item.text.includes('Grid connection coordination'));
  assert.ok(unknown?.reviewReasons?.includes('责任矩阵里没找到我方所在列'));
  assert.ok(result.items.find((item) => item.text.includes('Unspecified maintenance'))?.needsReview);
});

test('参数及文件清单逐行进入要求，并保留 Excel 页签和行号', async () => {
  const file = await workbook([
    { name: 'Sch 18. Technical Specification', rows: [
      ['B.18.1 System parameters'],
      ['Description', 'Units', 'Requirement', 'Option 1', 'Option 2'],
      ['Design life', 'years', '20+', '', ''],
      ['Container length', 'm', '', '', ''],
      ['Container length', 'm', '', '', ''],
      ['Derived value', 'kWh', 'Calculated automatically - supplier not to fill out', '', ''],
    ] },
    { name: 'Sch 19. Technical Documents', rows: [
      ['Submitted in RFP?', 'Document', 'Description'],
      ['', 'Fire protection system', 'Provide technical details'],
      ['', 'Communication network', 'Provide topology diagram'],
    ] },
  ]);
  let excluded: ExcludedClause[] = [];
  const { items } = await parsePackage(rules(), '测试包', [file], 'upload', {
    onExcluded: (_, rows) => { excluded = rows; },
  });
  assert.deepEqual(items.map((item) => item.requirementType), ['confirmation', 'fill', 'fill', 'attachment', 'attachment']);
  assert.match(items[0].text, /20\+/);
  assert.match(items[0].text, /years/);
  assert.equal(items[0].section, 'Sch 18. Technical Specification · B.18.1 System parameters');
  assert.ok(items[1].tags?.includes('分方案填报'));
  assert.equal(items[2].location, 'Sch 18. Technical Specification · 第 5 行');
  assert.equal(items[3].section, 'Sch 19. Technical Documents');
  assert.equal(items[3].location, 'Sch 19. Technical Documents · 第 2 行');
  assert.match(items[4].text, /topology diagram/);
  assert.equal(excluded[0].location, 'Sch 18. Technical Specification · 第 6 行');
});
