import type { TenderSubmission } from '../../../../packages/contracts/tender.ts';
import { safeName } from '../../../../packages/contracts/delivery-folders.ts';
import type { ArchiveLayoutEntry, ExtractedPage, LayoutObserver, SourceFile } from './extract.ts';

const ROOT = /\b(?:returnables?|responses?|submission|schedules)\b|应答|投标文件格式|响应文件|递交目录/i;
const TEMPLATE = /\.(?:xlsx|xlsm|xls|csv|docx|doc|ods|odt)$/i;
const DIRECTIVE = /folder structure|directory structure|file\s*names?|naming convention|named as|save as|returnable schedules?|文件名|命名为|目录结构|文件夹|应答表/i;
const DIRECTORY_DIRECTIVE = /(?:following|below|use|maintain|preserve).*?(?:folder|directory).*?(?:structure|below|as follows)|按以下目录|目录如下|使用以下文件夹/i;
const ORDER = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const parts = (path: string) => path.replace(/\\/g, '/').split('/').filter(Boolean);
const safeParts = (path: string) => {
  const names = parts(path);
  return names.every((name) => name !== '.' && name !== '..' && !/^__MACOSX$|^\./i.test(name)) ? names : [];
};
const relativeTo = (prefix: string, path: string) => path.startsWith(prefix + '/') ? path.slice(prefix.length + 1) : undefined;
const sorted = (values: Iterable<string>) => [...new Set(values)].sort(ORDER.compare);

type Layout = { source: string; entries: ArchiveLayoutEntry[]; archive: boolean };
type Candidate = { layout: Layout; prefix: string; root: string; folders: string[]; templates: TenderSubmission['templates']; score: number };
type Evidence = { source: string; page: number; section?: string; line: string };

function candidates(layout: Layout, instructions: Evidence[]): Candidate[] {
  const entries = layout.entries.flatMap((entry) => {
    const segments = safeParts(entry.path);
    return segments.length ? [{ ...entry, path: segments.join('/'), segments }] : [];
  });
  const possible = new Set<string>();
  for (const { segments, directory } of entries) {
    const depth = directory ? segments.length : segments.length - 1;
    for (let i = 0; i < depth; i++) {
      const name = segments[i];
      const cited = name.length >= 5 && instructions.some(({ line }) => DIRECTORY_DIRECTIVE.test(line)
        && line.toLowerCase().includes(name.toLowerCase()));
      if (ROOT.test(name) || cited) possible.add(segments.slice(0, i + 1).join('/'));
    }
  }
  const result: Candidate[] = [];
  for (const prefix of possible) {
    const descendants = entries.flatMap((e) => {
      const rel = relativeTo(prefix, e.path);
      return rel ? [{ ...e, path: rel }] : [];
    });
    const dirs = descendants.filter((e) => e.directory).map((e) => e.path);
    const files = descendants.filter((e) => !e.directory);
    const inferred = files.flatMap(({ path }) => parts(path).slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/')));
    const folders = sorted([...dirs, ...inferred]);
    const empty = dirs.filter((dir) => !descendants.some((e) => e.path.startsWith(dir + '/')));
    const templates = files.filter(({ path }) => TEMPLATE.test(path)).map(({ path }) => ({ path, fileName: parts(path).at(-1)! }));
    if (!empty.length && !templates.length) continue;
    const root = parts(prefix).at(-1)!;
    const rootWeight = /returnable|应答|投标文件格式/i.test(root) ? 10 : 0;
    result.push({ layout, prefix, root, folders, templates, score: rootWeight + empty.length * 3 + templates.length * 2 + (layout.archive ? 8 : 0) });
  }
  return result;
}

function namesInDirective(line: string): string[] {
  const quoted = [...line.matchAll(/["'“‘「『`]([^"'”’」』`\r\n]+)["'”’」』`]/g)]
    .map(([, name]) => name.trim()).filter((name) => TEMPLATE.test(name));
  const unquoted = [...line.matchAll(/(?:[\p{L}\p{N}_-]+[.])*[\p{L}\p{N}_-]+\.(?:xlsx|xlsm|xls|csv|docx|doc|ods|odt)\b/giu)].map(([name]) => name);
  return sorted([...quoted, ...unquoted.filter((name) => !quoted.some((q) => q.endsWith(name)))]);
}

/** 只收集目录和相关条款的上下文，复用正文抽取结果，不重复遍历原文件。 */
export function collectSubmission(files: SourceFile[]) {
  const layouts: Layout[] = [{ source: '上传文件路径', entries: files.filter((file) => !/\.zip$/i.test(file.name))
    .map((file) => ({ path: file.path, directory: false })), archive: false }];
  const instructions: Evidence[] = [];
  const bodyFolders = new Set<string>();
  const scheduleNames = new Set<string>();
  const workbookTemplates = new Map<string, string[]>();
  let bodyRoot: string | undefined;
  const layout: LayoutObserver = {
    archive(name, entries) { layouts.push({ source: name, entries, archive: true }); },
    text(name, pages: ExtractedPage[]) {
      for (const page of pages) {
        if (page.worksheet) {
          if (ROOT.test(name)) {
            const match = page.worksheet.match(/^\s*(?:Sch(?:edule)?\.?\s*\d+(?:\.\d+)*\s*[.:-]?\s*)(.+)$/i);
            if (match?.[1] && /[\p{L}]{2,}/u.test(match[1])) {
              scheduleNames.add(page.worksheet.trim());
              const found = workbookTemplates.get(name) || [];
              if (!found.length) workbookTemplates.set(name, [page.worksheet]);
            }
          }
          continue;
        }
        const lines = page.text.split(/\r?\n/);
        let previousSection: string | undefined;
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i].replace(/^\u0001/, '').trim();
          if (!line) continue;
          previousSection = line.match(/^\d+(?:\.\d+)+\b/)?.[0] ?? previousSection;
          if (!DIRECTIVE.test(line)) continue;
          const context = lines.slice(i, i + 3).join(' ').trim();
          if (instructions.length < 400) instructions.push({ source: name, page: page.page, section: previousSection, line: context.slice(0, 500) });
          if (!DIRECTORY_DIRECTIVE.test(line)) continue;
          const quoted = [...context.matchAll(/["“「『]([^"”」』]+)["”」』]/g)].map(([, value]) => value.trim());
          bodyRoot ??= quoted.find((value) => ROOT.test(value));
          for (const value of quoted) {
            if (value !== bodyRoot && !TEMPLATE.test(value) && safeParts(value).length) bodyFolders.add(value);
          }
          for (const row of lines.slice(i + 1, i + 15)) {
            const folder = row.trim().match(/^(?:[-*•]\s+|\d+[.)、]\s+)(.{1,120})$/)?.[1];
            if (!folder) break;
            if (!TEMPLATE.test(folder) && safeParts(folder).length) bodyFolders.add(folder);
          }
        }
      }
    },
  };
  const scan = (): TenderSubmission | undefined => {
    const [best] = layouts.flatMap((entry) => candidates(entry, instructions)).sort((a, b) => b.score - a.score || a.prefix.localeCompare(b.prefix));
    const related = instructions.filter(({ line }) => !best || line.toLowerCase().includes(best.root.toLowerCase())
      || /maintain(?:ing)? the folder structure|use the folder structure|按以下目录|目录结构/i.test(line));
    const cited = related.slice(0, 3).map(({ source, page, section, line }) => `${source} 第 ${page} 页${section ? ` §${section}` : ''}：${line}`);
    const named = sorted(instructions.flatMap(({ line }) => namesInDirective(line)));
    const fileNames = new Set((best?.templates || []).map(({ fileName }) => fileName.toLowerCase()));
    const templates = [...(best?.templates || []), ...named.filter((fileName) => !fileNames.has(fileName.toLowerCase()))
      .map((fileName) => ({ path: fileName, fileName }))];
    const folders = best?.layout.archive && best.folders.length ? best.folders : sorted([...(best?.folders || []), ...bodyFolders, ...scheduleNames]);
    if (!templates.length && !folders.length) return undefined;
    const roots = best?.root ?? (bodyRoot ? safeParts(bodyRoot).map(safeName).join('/') : '');
    const basis = best
      ? `${best.layout.source}：目录 ${best.prefix} 命中应答或递交目录关键词，含 ${best.folders.length} 个子目录和 ${best.templates.length} 份模板`
      : '按正文递交说明或应答表名称提取';
    const sheets = [...workbookTemplates].map(([name, tabs]) => `${name}：${tabs.join('、')} 等工作表`);
    return { root: roots, folders, templates, evidence: [basis, ...cited, ...sheets.slice(0, 3)].join('；') };
  };
  return { layout, scan };
}
