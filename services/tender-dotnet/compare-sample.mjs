// Run with node --import tsx from the repository root.
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { basename, join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';

const [operation, folder, output, value] = process.argv.slice(2);
if (!['reference', 'compare'].includes(operation) || !folder || !output) {
  throw new Error('usage: compare-sample.mjs reference|compare SAMPLE_DIR OUTPUT_DIR [RULES_JSON|SERVICE_URL]');
}
const root = resolve(folder);
const out = resolve(output);
await mkdir(out, { recursive: true });
const save = (name, data) => writeFile(join(out, name), JSON.stringify(data, null, 2));
const load = async (path) => JSON.parse(await readFile(path, 'utf8'));

async function walk(dir) {
  const paths = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) paths.push(...await walk(path));
    else if (entry.isFile() && !/^(目录\.txt|\.DS_Store|Thumbs\.db)$/i.test(entry.name) && !entry.name.endsWith('.partial')) {
      paths.push(path);
    }
  }
  return paths.sort();
}
const files = await Promise.all((await walk(root)).map(async (path) => ({
  name: basename(path), path: relative(root, path).split(sep).join('/'), bytes: await readFile(path),
})));
if (operation === 'reference') {
  // Keep the reference run away from the user's active database.
  process.env.DATABASE_PATH = join(out, 'reference.sqlite');
  process.env.DOTENV_CONFIG_PATH = join(out, 'no-env');
  const [{ DEFAULT_RULES }, { parsePackage }, { extractFile }] = await Promise.all([
    import('../../apps/server/src/tender/default-rules.ts'),
    import('../../apps/server/src/tender/pipeline.ts'),
    import('../../apps/server/src/tender/extract.ts'),
  ]);
  const rules = value ? await load(resolve(value)) : {
    ...DEFAULT_RULES, version: 1, updatedAt: new Date(0).toISOString(), updatedBy: '默认规则对照',
  };
  const start = performance.now();
  let excluded = [];
  const analysis = await parsePackage(rules, basename(root), files, 'sample', {
    onExcluded: (_id, rows) => { excluded = rows; },
  });
  const durationMs = Math.round(performance.now() - start);
  const ordered = [...files].sort((a, b) => Number(/\.zip$/i.test(a.path)) - Number(/\.zip$/i.test(b.path)));
  const dedupe = { hashes: new Set(), skipped: 0 };
  const extracted = [];
  for (const file of ordered) extracted.push(...await extractFile(file, rules.options.maxPagesPerFile, rules.options.minCharsPerPage, dedupe));
  await save('rules.json', rules);
  await save('reference.json', { extraction: { files: extracted, skipped: dedupe.skipped }, analysis: { ...analysis, excluded }, durationMs });
  console.log(JSON.stringify({ inputs: files.length, files: analysis.files.length, items: analysis.items.length, excluded: excluded.length, durationMs }));
} else {
  const rules = await load(join(out, 'rules.json'));
  const reference = await load(join(out, 'reference.json'));
  const base = value || 'http://127.0.0.1:5088';
  const form = new FormData();
  form.set('rules', JSON.stringify(rules));
  form.set('mode', 'rules');
  for (const file of files) form.append('files', new Blob([file.bytes]), file.path);
  const start = performance.now();
  const response = await fetch(new URL('/v1/parse', base), {
    method: 'POST', body: form, headers: { 'X-Tender-Request': '1' },
  });
  if (!response.ok) throw new Error(`service ${response.status}: ${await response.text()}`);
  const actual = await response.json();
  actual.durationMs = Math.round(performance.now() - start);
  await save('dotnet.json', actual);
  const difference = compare(reference, actual, rules.options.minCharsPerPage);
  await save('differences.json', difference);
  console.log(JSON.stringify(difference.totals, null, 2));
}

function compare(left, right, minChars) {
  const normalize = (text) => text.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
  const count = (values, key) => Object.fromEntries([...Map.groupBy(values, key)].map(([label, rows]) => [label, rows.length]));
  const files = (run) => new Map(run.extraction.files.map((file) => [file.path, file]));
  const paths = (run) => new Map(run.analysis.files.map((file) => [file.id, file.path]));
  const clauses = (run) => {
    const byId = paths(run);
    return run.analysis.items.map((row) => ({ ...row, path: row.path || byId.get(row.fileId) || row.fileName }));
  };
  const original = clauses(left);
  const current = clauses(right);
  const identity = (row) => JSON.stringify([row.path, row.page, normalize(row.text)]);
  const unmatched = Map.groupBy(current, identity);
  const matched = [];
  const onlyReference = [];
  for (const row of original) {
    const options = unmatched.get(identity(row)) || [];
    const sameLocation = options.findIndex((option) => (option.location || '') === (row.location || ''));
    const index = sameLocation >= 0 ? sameLocation : options.length ? 0 : -1;
    if (index < 0) onlyReference.push(row);
    else matched.push([row, options.splice(index, 1)[0]]);
  }
  const onlyDotnet = [...unmatched.values()].flat();
  const riskKey = (row) => JSON.stringify((row.risks || []).map((risk) => `${risk.severity}:${risk.label}`).sort());
  const checkKey = (row) => JSON.stringify((row.checks || []).filter((line) => line.hit).map((line) => line.label).sort());
  const comparisons = matched.map(([reference, dotnet]) => {
    const fields = ['location', 'clauseKey', 'category', 'reviewItem', 'strength'].filter((key) => (reference[key] ?? null) !== (dotnet[key] ?? null));
    if (riskKey(reference) !== riskKey(dotnet)) fields.push('risks');
    if (checkKey(reference) !== checkKey(dotnet)) fields.push('redLineHits');
    return { fields, reference, dotnet };
  });
  const fileReference = files(left);
  const fileDotnet = files(right);
  const allFiles = [...new Set([...fileReference.keys(), ...fileDotnet.keys()])].sort();
  const textCount = (file) => file?.pages.filter((page) => page.text.replace(/\s/g, '').length >= minChars).length ?? 0;
  const comparisonsByFile = allFiles.map((path) => {
    const reference = fileReference.get(path);
    const dotnet = fileDotnet.get(path);
    return { path,
      status: [reference?.status ?? null, dotnet?.status ?? null],
      pages: [reference?.totalPages ?? 0, dotnet?.totalPages ?? 0],
      readablePages: [textCount(reference), textCount(dotnet)],
      identicalPageText: reference?.pages.filter((page) => {
        const other = dotnet?.pages.find((candidate) => candidate.page === page.page);
        return other && normalize(page.text) === normalize(other.text);
      }).length ?? 0,
      items: [original.filter((item) => item.path === path).length, current.filter((item) => item.path === path).length],
      matched: matched.filter(([item]) => item.path === path).length,
    };
  });
  const summarize = (run, items) => ({
    files: run.extraction.files.length,
    fileStatuses: count(run.extraction.files, (file) => file.status),
    pages: run.extraction.files.reduce((sum, file) => sum + file.totalPages, 0),
    readablePages: run.extraction.files.reduce((sum, file) => sum + textCount(file), 0),
    duplicates: run.extraction.skipped,
    items: items.length,
    strengths: count(items, (item) => item.strength),
    withRisks: items.filter((item) => item.risks?.length).length,
    redLineHits: items.reduce((sum, item) => sum + (item.checks || []).filter((line) => line.hit).length, 0),
    excluded: run.analysis.excluded?.length ?? 0,
    durationMs: run.durationMs,
  });
  return {
    totals: {
      reference: summarize(left, original), dotnet: summarize(right, current),
      matched: matched.length, onlyReference: onlyReference.length, onlyDotnet: onlyDotnet.length,
      differingFields: count(comparisons.flatMap(({ fields }) => fields), (field) => field),
    },
    files: comparisonsByFile,
    changed: comparisons.filter(({ fields }) => fields.length),
    onlyReference, onlyDotnet,
  };
}
