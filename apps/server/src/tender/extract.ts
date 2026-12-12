import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { XMLParser } from 'fast-xml-parser';
import { responsibilityTable, worksheetTables, type TableRow, type StructuredRow, type WorksheetRow } from './structured-tables.ts';
import type { ExtractStatus } from '../../../../packages/contracts/tender.ts';

/** 第一步：把整包里每个文件抽成按页的纯文本。只做抽取，不做判断。 */
export type SourceFile = { name: string; path: string; bytes: Uint8Array; layout?: LayoutObserver };
export type ArchiveLayoutEntry = { path: string; directory: boolean };
export type LayoutObserver = {
  archive: (name: string, entries: ArchiveLayoutEntry[]) => void;
  text: (name: string, pages: ExtractedPage[]) => void;
};
export type ExtractedPage = {
  page: number; text: string; worksheet?: string; rows?: WorksheetRow[]; structuredRows?: StructuredRow[];
};
export type Extracted = {
  name: string; path: string; ext: string; size: number;
  status: ExtractStatus; note?: string; pages: ExtractedPage[]; totalPages: number;
};

const PSEUDO_PAGE = 3000; // 无分页概念的格式（docx / doc / txt）按字数切成虚拟页，方便回指出处
const ZIP_MAX_ENTRIES = 80;

export const extOf = (name: string) => (name.match(/\.([^.\\/]+)$/)?.[1] || '').toLowerCase();

function pseudoPages(text: string): ExtractedPage[] {
  const out: ExtractedPage[] = [];
  const lines = text.split(/\r?\n/);
  let buf = '';
  for (const line of lines) {
    if (buf.length + line.length > PSEUDO_PAGE && buf) { out.push({ page: out.length + 1, text: buf }); buf = ''; }
    buf += line + '\n';
  }
  if (buf.trim()) out.push({ page: out.length + 1, text: buf });
  return out;
}

async function pdfPages(bytes: Uint8Array, maxPages: number): Promise<{ pages: ExtractedPage[]; total: number }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loading = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: false, verbosity: 0 });
  const pdf = await loading.promise;
  try {
    const pages: ExtractedPage[] = [];
    const n = Math.min(pdf.numPages, maxPages);
    for (let i = 1; i <= n; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items as { str?: string; hasEOL?: boolean }[]) {
        text += item.str || '';
        text += item.hasEOL ? '\n' : (item.str && !/\s$/.test(item.str) ? ' ' : '');
      }
      pages.push({ page: i, text });
      page.cleanup();
    }
    return { pages, total: pdf.numPages };
  } finally { await loading.destroy(); }
}

const tableXml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', textNodeName: '#text', parseTagValue: false, trimValues: false, htmlEntities: true });
const arr = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
function textOf(node: unknown): string {
  if (node == null) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object') {
    const o = node as Record<string, unknown>;
    if ('t' in o || 'r' in o) return textOf(o.t) + arr(o.r).map(textOf).join('');
    if ('#text' in o) return String(o['#text']);
  }
  return '';
}

/** 抽取层标出的标题行前缀：Word 里用标题样式的段落，切分时直接当章节标题。 */
export const HEADING_MARK = '\u0001';

/**
 * docx 转文字：走 HTML 而不是纯文本，保住标题样式和列表项。
 * 自动编号的标题在纯文本里只剩标题文字，章节规则认不出来，整份规范会变成一个章节。
 */
function docxText(html: string): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
  return html
    .replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/g, (_m, t: string) => `\n${HEADING_MARK}${t.replace(/<[^>]+>/g, '')}\n`)
    .replace(/<li[^>]*>/g, '\n- ')
    .replace(/<\/(p|li|tr|table)>/g, '\n')
    .replace(/<\/t[dh]>/g, ' | ')
    .replace(/<br\s*\/?>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_m, k: string) => entities[k])
    .replace(/\n{3,}/g, '\n\n');
}

/** 超过这个大小的工作表多是传感器、气象这类原始数据：只读开头一段，够看表头和样例，不拖慢整包 */
const SHEET_XML_CAP = 1_000_000;
/** 一行里没有任何字母或汉字，就是纯数据行，不可能是条款 */
const HAS_WORDS = /[A-Za-z一-龥]/;

function docxPages(html: string): ExtractedPage[] {
  let index = 0;
  const tables = new Map<string, StructuredRow[]>();
  const genericHtml = html.replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (whole, table: string) => {
    index++;
    const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(([, row], i) => {
      const cells: string[] = [];
      for (const [, attributes, cell] of row.matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)) {
        const span = Math.min(256, Number(attributes.match(/\bcolspan="(\d+)"/i)?.[1]) || 1);
        cells.push(docxText(cell).trim(), ...Array<string>(span - 1).fill(''));
      }
      return { row: i + 1, cells };
    });
    const extracted = responsibilityTable(rows, (row) => `表 ${index} · 第 ${row} 行`);
    if (!extracted?.structured.length) return whole;
    const token = `\u0002TABLE${index}\u0002`;
    tables.set(token, extracted.structured);
    return `<p>${token}</p>`;
  });
  return pseudoPages(docxText(genericHtml)).map((page) => {
    const structuredRows: StructuredRow[] = [];
    const text = page.text.replace(/\u0002TABLE\d+\u0002/g, (token) => {
      structuredRows.push(...(tables.get(token) ?? []));
      return '';
    });
    return { ...page, text, ...(structuredRows.length ? { structuredRows } : {}) };
  });
}

function columnIndex(address: string) {
  const letters = address.match(/^([A-Z]+)\d+$/)?.[1];
  return letters ? Array.from(letters).reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 : undefined;
}

/** xlsx 通过工作簿关系定位页签文件，保留原始行号及空单元格的列位置。 */
async function xlsxPages(bytes: Uint8Array, notes: string[] = [], tables?: string[][][]): Promise<ExtractedPage[]> {
  const zip = await JSZip.loadAsync(bytes);
  const sstXml = await zip.file('xl/sharedStrings.xml')?.async('string');
  const sst = sstXml ? arr(tableXml.parse(sstXml).sst?.si as unknown[]).map(textOf) : [];
  const wbXml = await zip.file('xl/workbook.xml')?.async('string');
  const relXml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
  const sheets = wbXml ? arr(tableXml.parse(wbXml).workbook?.sheets?.sheet as { name: string; 'r:id': string }[]) : [];
  const relationships = new Map(relXml ? arr(tableXml.parse(relXml).Relationships?.Relationship as { Id: string; Target: string }[])
    .map(({ Id, Target }) => [Id, Target.startsWith('/') ? Target.slice(1) : `xl/${Target}`]) : []);
  const sheetFiles = Object.keys(zip.files).filter((f) => /^xl\/worksheets\/sheet\d+\.xml$/.test(f))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)![1]) - Number(b.match(/(\d+)\.xml$/)![1]));
  const entries = (sheets.length ? sheets.map((sheet, i) => ({
    name: sheet.name, path: relationships.get(sheet['r:id']) ?? sheetFiles[i],
  })) : sheetFiles.map((path, i) => ({ name: `Sheet${i + 1}`, path })));
  const pages: ExtractedPage[] = [];
  let numericRows = 0;
  for (const [i, { name, path }] of entries.entries()) {
    const file = path && zip.file(path);
    if (!file) continue;
    let raw = await file.async('string');
    if (raw.length > SHEET_XML_CAP) {
      const cut = raw.lastIndexOf('</row>', SHEET_XML_CAP);
      if (cut > 0) { raw = raw.slice(0, cut + 6) + '</sheetData></worksheet>'; notes.push(`工作表「${name}」过大（多为原始数据），只读了开头部分`); }
    }
    const worksheet = tableXml.parse(raw).worksheet;
    const mergedHeadings = new Set<number>();
    for (const { ref } of arr(worksheet?.mergeCells?.mergeCell as { ref: string }[])) {
      const match = ref.match(/^([A-Z]+)(\d+):([A-Z]+)\2$/);
      if (match && match[1] !== match[3]) mergedHeadings.add(Number(match[2]));
    }
    const readCell = (c: Record<string, unknown>) => {
      if (c.t === 's') return sst[Number(textOf(c.v))] ?? '';
      if (c.t === 'inlineStr') return textOf(c.is);
      return textOf(c.v);
    };
    const rows: TableRow[] = [];
    let lastRow = 0;
    for (const row of arr(worksheet?.sheetData?.row as Record<string, unknown>[])) {
      const cells: string[] = [];
      for (const cell of arr(row.c as Record<string, unknown>[])) {
        const index = columnIndex(String(cell.r ?? '')) ?? cells.length;
        if (index < 16384) cells[index] = readCell(cell);
      }
      lastRow = Number(row.r) || lastRow + 1;
      rows.push({ row: lastRow, cells, heading: mergedHeadings.has(lastRow) });
    }
    if (tables) { tables.push(rows.map(({ cells }) => cells)); continue; }
    for (const row of rows) {
      row.cells = row.cells.map((cell) => cell.replace(/\s+/g, ' ').trim());
      const text = row.cells.join('');
      if (text && !HAS_WORDS.test(text)) numericRows++;
    }
    const { generic, structured } = worksheetTables(rows, name);
    pages.push({ page: i + 1, worksheet: name, rows: generic,
      text: [`【${name}】`, ...generic.map(({ text }) => text)].join('\n'), structuredRows: structured });
  }
  if (numericRows > 200) notes.push(`跳过 ${numericRows} 行纯数字数据`);
  return pages;
}

export async function readXlsxRows(bytes: Uint8Array, notes: string[]) {
  const tables: string[][][] = [];
  await xlsxPages(bytes, notes, tables);
  return tables;
}

/**
 * 旧版 .doc（OLE 复合文档）没有现成解析库，这里做粗提取：正文在 WordDocument 流里多为 UTF-16LE，
 * 找连续的可读字符段（中文、ASCII、全角标点）拼回去。会丢格式和少量字，但足够做条款识别。
 */
function legacyDocText(bytes: Uint8Array): string {
  const out: string[] = [];
  let run = '';
  const flush = () => { if (run.replace(/\s/g, '').length >= 6) out.push(run); run = ''; };
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = bytes[i] | (bytes[i + 1] << 8);
    const ok = (code >= 0x20 && code < 0x7f) || code === 0x0d || code === 0x09
      || (code >= 0x4e00 && code <= 0x9fa5) || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)
      || code === 0x2014 || code === 0x2026 || code === 0x201c || code === 0x201d || code === 0x2018 || code === 0x2019 || code === 0x2605 || code === 0x25b2;
    if (ok) run += code === 0x0d ? '\n' : String.fromCharCode(code);
    else flush();
  }
  flush();
  return out.join('\n');
}

/** 整包去重：只有来源路径和内容都相同的文件才算重复。 */
export type Dedupe = { keys: Set<string>; skipped: number };
export const newDedupe = (): Dedupe => ({ keys: new Set(), skipped: 0 });

export async function extractFile(f: SourceFile, maxPages: number, minChars: number, dedupe?: Dedupe): Promise<Extracted[]> {
  const ext = extOf(f.name);
  const base = { name: f.name, path: f.path, ext, size: f.bytes.length };
  if (dedupe) {
    const hash = createHash('sha1').update(f.bytes).digest('hex');
    const key = JSON.stringify([f.path, hash]);
    if (dedupe.keys.has(key)) { dedupe.skipped++; return []; }
    dedupe.keys.add(key);
  }
  try {
    let pages: ExtractedPage[] = [];
    let total = 0;
    let note: string | undefined;
    if (ext === 'pdf') {
      const r = await pdfPages(f.bytes, maxPages); pages = r.pages; total = r.total;
      if (total > maxPages) note = `共 ${total} 页，按规则只读前 ${maxPages} 页`;
    } else if (ext === 'docx') {
      pages = docxPages((await mammoth.convertToHtml({ buffer: Buffer.from(f.bytes) })).value); total = pages.length;
    } else if (ext === 'xlsx' || ext === 'xlsm') {
      const notes: string[] = [];
      pages = await xlsxPages(f.bytes, notes); total = pages.length;
      if (notes.length) note = notes.join('；');
    } else if (ext === 'doc') {
      pages = pseudoPages(legacyDocText(f.bytes)); total = pages.length; note = '旧版 .doc 为粗提取，建议另存为 .docx 再解析';
    } else if (ext === 'txt' || ext === 'md' || ext === 'csv') {
      pages = pseudoPages(Buffer.from(f.bytes).toString('utf8')); total = pages.length;
    } else if (ext === 'zip') {
      return await extractZip(f, maxPages, minChars, dedupe);
    } else {
      return [{ ...base, status: 'unsupported', note: `不支持 .${ext || '无扩展名'} 格式`, pages: [], totalPages: 0 }];
    }
    f.layout?.text(f.path, pages);
    const textPages = pages.filter((p) => p.text.replace(/\s/g, '').length >= minChars).length;
    let status: ExtractStatus = 'ok';
    // 只有 PDF 才有「扫描件」一说；表格 / 文本文件内容少只是内容少
    if (ext !== 'pdf') { if (!pages.some((p) => p.text.trim() || p.structuredRows?.length)) note = '文件里没有文字内容'; }
    else if (pages.length && textPages === 0) { status = 'scanned'; note = '没有文字层（扫描件），需 OCR 后再解析'; }
    else if (pages.length && textPages < pages.length * 0.6) { status = 'partial_scanned'; note = `${pages.length - textPages} 页没有文字层（图纸或扫描页）`; }
    return [{ ...base, status, note, pages, totalPages: total }];
  } catch (e) {
    return [{ ...base, status: 'error', note: `读取失败：${(e as Error).message}`, pages: [], totalPages: 0 }];
  }
}

export function isTenderMetadataPath(path: string): boolean {
  const parts = path.split(/[/\\]/u);
  return parts.some((part) => /^(?:\.|~\$|__MACOSX$|Thumbs\.db$|desktop\.ini$)/iu.test(part))
    || /(?:^目录\.txt$|\.partial$)/iu.test(parts.at(-1) ?? '');
}

/** 压缩包：展开一层，逐个文件按上面的规则抽取，路径记成「包名/内部路径」。 */
async function extractZip(f: SourceFile, maxPages: number, minChars: number, dedupe?: Dedupe): Promise<Extracted[]> {
  const zip = await JSZip.loadAsync(f.bytes);
  const all = Object.values(zip.files).filter((entry) => !isTenderMetadataPath(entry.name));
  f.layout?.archive(f.path, all.slice(0, 5000).map((e) => ({ path: e.name, directory: e.dir })));
  const entries = all.filter((e) => !e.dir).slice(0, ZIP_MAX_ENTRIES);
  const out: Extracted[] = [];
  const before = dedupe?.skipped || 0;
  for (const e of entries) {
    const inner = e.name.split('/').pop() || e.name;
    if (extOf(inner) === 'zip') continue;
    const bytes = await e.async('uint8array');
    out.push(...(await extractFile({ name: inner, path: `${f.path}/${e.name}`, bytes, layout: f.layout }, maxPages, minChars, dedupe)));
  }
  // 全部是重复文件时什么都不登记，提示由调用方统一给
  if (!out.length && dedupe && dedupe.skipped > before) return out;
  if (!out.length) out.push({ name: f.name, path: f.path, ext: 'zip', size: f.bytes.length, status: 'unsupported', note: '压缩包内没有可解析的文件', pages: [], totalPages: 0 });
  return out;
}
