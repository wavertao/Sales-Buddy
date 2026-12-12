import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import JSZip from 'jszip';

const dll = resolve(process.argv[2] || 'services/tender-dotnet/bin/Release/net8.0/TenderDotnet.dll');
const sdk = process.env.DOTNET || 'dotnet';
const headers = { 'X-Tender-Request': '1' };
const text = 'The bidder must provide a warranty period of 2 years for every delivery.';
const item = {
  id: 'warranty', moduleId: 'commercial', name: 'Warranty', ask: 'Warranty period',
  enabled: true, terms: ['warranty period'], redLines: [{
    id: 'warranty-min', text: 'Warranty shorter than five years', level: 'veto',
    compiled: { mode: 'check', field: 'Warranty period', op: '<', value: 5, unit: 'years' },
  }],
};
const rules = {
  version: 1,
  modules: [{ id: 'commercial', name: 'Commercial', order: 0 }],
  fileRoles: [], headings: [], categories: [], risks: [], owners: [],
  mandatory: [{ id: 'must', enabled: true, strength: 'mandatory', pattern: '\\bmust\\b' }],
  items: [item],
  judge: { enabled: true, minConfidence: 0.5, batchSize: 8, prompt: 'fixture' },
  options: { minCharsPerPage: 1, clauseMinLength: 6, clauseMaxLength: 700, minCategoryScore: 2, maxPagesPerFile: 10 },
};
const verdict = (quote, value, evidence) => ({
  isRequirement: true, party: 'bidder', confidence: 1, strength: 'mandatory', category: 'commercial',
  reviewItem: 'warranty', risks: [], quote, summary: 'Warranty period', reason: 'Required',
  values: [{ field: 'Warranty period', value, unit: 'years', evidence }],
});
const portServer = createServer();
portServer.listen(0, '127.0.0.1');
await once(portServer, 'listening');
const servicePort = portServer.address().port;
await new Promise((done) => portServer.close(done));
let modelCalls = 0;
const provider = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end();
    return;
  }
  modelCalls++;
  const buffers = [];
  for await (const data of req) buffers.push(data);
  const request = JSON.parse(Buffer.concat(buffers).toString());
  const candidates = JSON.parse(request.messages.at(-1).content);
  const results = candidates.map((candidate) => candidate.matchOnly
    ? { key: candidate.key, category: 'commercial', reviewItem: 'warranty', summary: 'Structured match' }
    : { key: candidate.key, ...verdict('warranty period of 2 years', 2, '2 years') });
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
    choices: [{ message: { content: JSON.stringify({ results }) } }],
  }));
});
provider.listen(0, '127.0.0.1');
await once(provider, 'listening');

const base = `http://127.0.0.1:${servicePort}`;
const child = spawn(sdk, [dll, '--urls', base], {
  env: { ...process.env, MODEL_API_BASE_URL: `http://127.0.0.1:${provider.address().port}/v1`,
    MODEL_API_KEY: 'fixture-key', MODEL_NAME: 'fixture-model' },
  stdio: ['ignore', 'ignore', 'inherit'],
});

async function parse(mode, parameters = {}) {
  const form = new FormData();
  form.append('files', new Blob([parameters.bytes ?? parameters.text ?? text]), parameters.path ?? 'folder/requirements.txt');
  form.set('rules', JSON.stringify(rules));
  form.set('mode', mode);
  if (parameters.verdicts) form.set('verdicts', JSON.stringify(parameters.verdicts));
  const response = await fetch(base + '/v1/parse', { headers, method: 'POST', body: form });
  assert.equal(response.status, 200, response.ok ? undefined : await response.text());
  return response.json();
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) break;
    ready = await fetch(base + '/health').then((response) => response.ok).catch(() => false);
    if (ready) break;
    await new Promise((done) => setTimeout(done, 50));
  }
  assert.ok(ready, 'The independent .NET service did not start');
  const denied = await fetch(base + '/v1/parse', { method: 'POST', body: new FormData() });
  assert.equal(denied.status, 400);

  const plain = await parse('rules');
  assert.equal(plain.extraction.files[0].path, 'folder/requirements.txt');
  assert.equal(plain.analysis.items.length, 1);
  const { key } = plain.analysis.candidates[0];
  assert.ok(key);
  const replay = await parse('replay', { verdicts: { [key]: verdict('warranty period of 2 years', 2, '2 years') } });
  assert.equal(replay.analysis.items[0].strength, 'prohibited');
  assert.equal(replay.analysis.items[0].checks.some(({ hit }) => hit), true);

  const wrong = await parse('replay', { verdicts: { [key]: verdict('warranty period of 2 years', 12, '2 years') } });
  assert.equal(wrong.analysis.items[0].checks.some(({ hit }) => hit), false);
  assert.equal(wrong.analysis.items[0].needsReview, true);

  const liabilityText = 'The bidder must accept unlimited liability in the contract';
  const warrantyText = 'the bidder must provide a warranty period of 6 years for every delivery';
  const compoundText = liabilityText + ', and ' + warrantyText + '.';
  const compound = await parse('rules', { text: compoundText });
  const compoundKey = compound.analysis.candidates[0].key;
  const separated = await parse('replay', { text: compoundText, verdicts: { [compoundKey]: {
    ...verdict(liabilityText, 6, '6 years'), strength: 'prohibited',
    risks: [{ label: 'Unlimited liability', severity: 'high', advice: 'Review' }],
    requirements: [
      { text: liabilityText, category: 'commercial', strength: 'prohibited',
        risks: [{ label: 'Unlimited liability', severity: 'high', advice: 'Review' }] },
      { text: warrantyText, reviewItem: 'warranty', category: 'commercial', strength: 'mandatory',
        risks: [], values: [{ field: 'Warranty period', value: 6, unit: 'years', evidence: '6 years' }] },
    ],
  } } });
  const liability = separated.analysis.items.find(({ text }) => text === liabilityText);
  const warranty = separated.analysis.items.find(({ text }) => text === warrantyText);
  assert.equal(liability?.strength, 'prohibited');
  assert.equal(liability?.risks.some(({ label }) => label === 'Unlimited liability'), true);
  assert.equal(warranty?.strength, 'mandatory');
  assert.equal(warranty?.risks.some(({ label }) => label === 'Unlimited liability'), false);
  assert.equal(warranty?.needsReview, false);
  assert.equal(warranty?.checks.some(({ hit }) => hit), false);

  const modeled = await parse('model');
  assert.equal(modelCalls, 1);
  assert.equal(modeled.modelCalls, 1);
  assert.equal(modeled.analysis.items[0].strength, 'prohibited');
  const matrixZip = new JSZip();
  matrixZip.file('xl/workbook.xml', '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="DOR" sheetId="1" r:id="rId1"/></sheets></workbook>');
  matrixZip.file('xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>');
  const cell = (name, content) => '<c r="' + name + '" t="inlineStr"><is><t>' + content + '</t></is></c>';
  matrixZip.file('xl/worksheets/sheet1.xml', '<worksheet><sheetData><row r="1">' +
    cell('A1', 'Description') + cell('B1', 'Supplier') + cell('C1', 'Principal') + '</row><row r="2">' +
    cell('A2', 'Submit the site inspection record') + cell('B2', 'Responsible') + cell('C2', 'Nil') +
    '</row></sheetData></worksheet>');
  const matrix = await parse('model', { bytes: await matrixZip.generateAsync({ type: 'uint8array' }), path: 'DOR.xlsx' });
  assert.equal(modelCalls, 2);
  assert.equal(matrix.analysis.candidates.some(({ matchOnly }) => matchOnly), true);
  assert.equal(matrix.analysis.items[0].reviewItem, 'warranty');
  assert.equal(matrix.analysis.items[0].source, 'model');
  console.log('HTTP smoke passed: extraction, rules, replay, grounded red lines, local model protocol.');
} finally {
  if (child.exitCode === null) {
    child.kill();
    await once(child, 'exit');
  }
  await new Promise((done) => provider.close(done));
}
