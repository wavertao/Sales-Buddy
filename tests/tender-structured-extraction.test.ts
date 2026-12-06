import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import JSZip from 'jszip';
import { extractFile } from '../apps/server/src/tender/extract.ts';

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tr = (cells: string[][]) => `<w:tr>${cells.map(p => `<w:tc>${p.map(paragraph).join('')}</w:tc>`).join('')}</w:tr>`;
const cell = (address: string, value: string) => `<c r="${address}" t="inlineStr"><is><t>${value}</t></is></c>`;
const row = (n: number, cells: string[]) => `<row r="${n}">${cells.map((value, i) => value ? cell(String.fromCharCode(65 + i) + n, value) : '').join('')}</row>`;
const sheet = (...rows: string[]) => `<worksheet><sheetData>${rows.join('')}</sheetData></worksheet>`;
async function extract(zip: JSZip, name: string) {
  const [file] = await extractFile({ name, path: name, bytes: await zip.generateAsync({ type: 'uint8array' }) }, 100, 10);
  assert.equal(file.status, 'ok', file.note);
  return file.pages;
}

test('Word responsibility cells preserve each paragraph and its assigned party', async () => {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph('Tender introduction')}<w:tbl>${tr([['Description'], ['Principal Responsibility'], ['BESS Contractor Responsibility']])}${tr([['Electrical interface'], ['Install site power', 'Connect the substation'], ['Provide DC equipment']])}</w:tbl></w:body></w:document>`);
  const pages = await extract(zip, 'matrix.docx');
  const clauses = pages.flatMap((page) => page.structuredRows ?? []);
  assert.equal(clauses.length, 3);
  assert.deepEqual(clauses.map(({ parties }) => parties?.map(({ mark }) => mark)), [
    ['Responsible', ''], ['Responsible', ''], ['', 'Responsible'],
  ]);
  assert.equal(clauses[2].location, '表 1 · 第 2 行');
  assert.match(pages[0].text, /Tender introduction/);
  assert.doesNotMatch(pages[0].text, /Install site power/);
});

test('Excel preserves worksheet order, names, subsection boundaries and source row numbers', async () => {
  const zip = new JSZip();
  zip.file('xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sch 13. HSE" r:id="rId2"/><sheet name="Sch 17. Insurance" r:id="rId1"/></sheets></workbook>');
  zip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>');
  zip.file('xl/worksheets/sheet1.xml', sheet(row(15, ['Provide insurance certificates'])));
  zip.file('xl/worksheets/sheet2.xml', sheet(row(3, ['B.13.1 Incidents']), row(8, ['Provide incident statistics'])));
  const [hse, insurance] = await extract(zip, 'schedules.xlsx');
  assert.deepEqual(hse.rows, [{ row: 8, text: 'Provide incident statistics', section: 'Sch 13. HSE · B.13.1 Incidents' }]);
  assert.deepEqual(insurance.rows, [{ row: 15, text: 'Provide insurance certificates', section: 'Sch 17. Insurance' }]);
});

test('Excel table rows retain responsibility marks, values, automatic entries, options and attachments', async () => {
  const zip = new JSZip();
  zip.file('xl/workbook.xml', '<workbook><sheets><sheet name="DOR"/><sheet name="Sch 18. Technical Specification"/><sheet name="Sch 19. Technical Documents"/></sheets></workbook>');
  zip.file('xl/worksheets/sheet1.xml', sheet(row(8, ['Item Description', 'Principal', 'BESS Supply Contractor', 'EBOP Contractor']),
    row(10, ['Site fencing', '', '', 'Responsible']), row(11, ['Network layout', 'Responsible', 'Provide Req.'])));
  zip.file('xl/worksheets/sheet2.xml', sheet(row(9, ['Description', 'Units', 'Requirement', 'Option 1 - Base', 'Option 2 - Alternative', 'Comments']),
    row(11, ['Design life', 'years', '20+']), row(12, ['Maximum noise', 'dBA']),
    row(15, ['Power', 'MW', '350', '', '', 'Calculated automatically - supplier not to fill out'])));
  zip.file('xl/worksheets/sheet3.xml', sheet(row(9, ['Submitted in RFP?', 'Document', 'Description']),
    row(10, ['', 'Fire protection system', 'Product data sheets']), row(13, ['', '', 'Include detection and suppression'])));
  const [dor, tech, docs] = await extract(zip, 'returnables.xlsx');
  assert.deepEqual(dor.structuredRows?.map(({ parties }) => parties?.map(({ mark }) => mark)), [
    ['', '', 'Responsible'], ['Responsible', 'Provide Req.', ''],
  ]);
  const [design, noise, automatic] = tech.structuredRows ?? [];
  assert.equal(design.requirement, '20+');
  assert.equal(design.unit, 'years');
  assert.deepEqual(design.options, ['Option 1 - Base', 'Option 2 - Alternative']);
  assert.equal(noise.requirement, undefined);
  assert.equal(automatic.automatic, true);
  assert.equal(automatic.location, 'Sch 18. Technical Specification · 第 15 行');
  assert.equal(docs.structuredRows?.length, 1);
  assert.match(docs.structuredRows![0].text, /Include detection and suppression/);
});
