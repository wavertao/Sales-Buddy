import type { DeliveryTask } from '../../../../packages/contracts/bid-delivery.ts';
import { archiveFolders } from '../../../../packages/contracts/delivery-archive.ts';
import { bidDocumentFolders, FOLDER_ROOTS, roundFolder, safeName } from '../../../../packages/contracts/delivery-folders.ts';
import { AppError, type User } from '../../../../packages/contracts/index.ts';
import { COMPLIANCE_LABEL, isDeviation, validityOf } from '../../../../packages/contracts/tender.ts';
import { db, get, now, put, uid } from '../db.ts';
import { writeSingleSheetXlsx } from '../tender/write-xlsx.ts';
import { board } from './deliveries.ts';
import { listFiles, tenderFile, tenderForBid } from './service.ts';
import { assertRoundWritable, loadBid, roundsForBid } from './store.ts';

type FolderRow = { path: string[]; roundNo?: number; tasks?: DeliveryTask[] };
type StoredUpload = {
  id: string; path: string; roundNo: number; filename: string; version: number; size: number; uploader: string; updatedAt: string;
  latestVersion?: number;
};
const folderCollection = 'p9_file_folders';
const scopedRound = (path: string[]) => path[0] === '投标文件' || path[0] === '招标文件';
const roundNamer = (bid: string) => {
  const byNumber = new Map(roundsForBid(bid).map(round => [round.roundNo, round.name]));
  return (no: number) => byNumber.get(no);
};
const uploads = (bid: string) => db.prepare(`
  SELECT id,path,round_no AS roundNo,filename,version,length(content) AS size,uploader,updated_at AS updatedAt,
         MAX(version) OVER (PARTITION BY
           CASE WHEN json_extract(path,'$[0]') IN ('投标文件','招标文件') THEN round_no ELSE 0 END,
           path,filename) AS latestVersion
  FROM p9_uploaded_file WHERE bid=? ORDER BY updated_at DESC, version DESC
`).all(bid) as StoredUpload[];
const folderRows = (bid: string) => (db.prepare('SELECT data FROM documents WHERE collection=? AND object_id=? ORDER BY rowid')
  .all(folderCollection, bid) as { data: string }[]).map(({ data }) => JSON.parse(data) as FolderRow);
const reports = {
  'report:deviations': { title: '偏差表', head: ['编号', '交付物', '客户需求', '原文', '能否达成', '类型', '偏差说明', '风险', '出处', '主责', '填写人'] },
  'report:clarifications': { title: '澄清清单', head: ['编号', '交付物', '客户需求', '原文', '澄清问题', '出处', '主责', '提出人'] },
} as const;
type ReportId = keyof typeof reports;
const isReport = (id: string): id is ReportId => Object.hasOwn(reports, id);
const xlsxMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function uploadRow(file: StoredUpload, roundName: (no: number) => string | undefined) {
  const parts = JSON.parse(file.path) as string[];
  const path = file.roundNo && scopedRound(parts) ? [parts[0], roundFolder(file.roundNo, roundName(file.roundNo)), ...parts.slice(1)] : parts;
  return {
    id: file.id, filename: file.filename, uploader: file.uploader, updatedAt: file.updatedAt,
    path, roundNo: file.roundNo,
    status: file.version < (file.latestVersion ?? file.version) ? '历史' : '进行中',
    category: path[0], version: 'v' + file.version, size: file.size + ' B', tenderFileId: 'upload:' + file.id,
  };
}

export function bidFileRows(user: User, bid: string) {
  const raw = listFiles(user, bid);
  const roundName = roundNamer(bid);
  const files = raw.map(file => {
    if ('path' in file && Array.isArray(file.path)) return { ...file, path: file.path as string[] };
    const no = file.roundNo ?? 1;
    const nested = 'tenderPath' in file && typeof file.tenderPath === 'string' ? file.tenderPath : undefined;
    return { ...file, roundNo: no, path: bidDocumentFolders(file.category, roundFolder(no, roundName(no)), nested) };
  });
  const { doc } = tenderForBid(user, bid);
  const generated = doc ? Object.entries(reports).map(([id, { title }]) => ({
    id, filename: title + '.xlsx', path: ['澄清与偏差'], category: '澄清材料', status: '进行中',
    roundNo: doc.roundNo ?? 1, version: doc.version, uploader: '系统', tenderFileId: id,
  })) : [];
  return [...files, ...uploads(bid).map(upload => uploadRow(upload, roundName)), ...generated];
}

export function bidFileFolders(user: User, bid: string): FolderRow[] {
  const data = board(user, bid);
  const roundName = roundNamer(bid);
  const folders = new Map<string, FolderRow>();
  function add(path: string[], roundNo?: number, task?: DeliveryTask) {
    for (let i = 1; i < path.length; i++) {
      const prefix = path.slice(0, i);
      const key = JSON.stringify(prefix);
      if (!folders.has(key)) folders.set(key, { path: prefix, roundNo: i > 1 && scopedRound(path) ? roundNo : undefined });
    }
    const key = JSON.stringify(path);
    const previous = folders.get(key);
    if (!previous) folders.set(key, { path, roundNo, tasks: task ? [task] : undefined });
    else if (task) (previous.tasks ??= []).push(task);
  }
  for (const root of FOLDER_ROOTS) add([root]);
  const rounds = roundsForBid(bid);
  for (const no of rounds.length ? rounds.map(round => round.roundNo) : [1]) {
    for (const root of ['招标文件', '投标文件']) add([root, roundFolder(no, roundName(no))], no);
  }
  for (const stage of data.stages) {
    for (const task of stage.tasks) add(archiveFolders(stage.key, task, roundName), task.roundNo ?? 1, task);
  }
  for (const row of bidFileRows(user, bid)) add(row.path, row.roundNo);
  for (const folder of folderRows(bid)) add(folder.path);
  return [...folders.values()];
}

export function createBidFileFolder(user: User, bid: string, path: string[]) {
  loadBid(user, bid);
  if (path[0] !== '其他' || path.length < 2) throw new AppError('INVALID_ARGUMENT', '只能在「其他」下新建文件夹', 400);
  const id = JSON.stringify([bid, path]);
  const existing = get<FolderRow>(folderCollection, id);
  if (existing) return existing;
  const folder = { path };
  put(folderCollection, id, folder, user.id, bid);
  return folder;
}

export function uploadBidFile(user: User, bid: string, path: string[], original: string, bytes: Buffer) {
  const selected = bidFileFolders(user, bid).find(folder => JSON.stringify(folder.path) === JSON.stringify(path));
  if (!selected) throw new AppError('INVALID_ARGUMENT', '请选择已有的文件夹', 400);
  // Use the stable round number as the storage key so a rename preserves version history.
  const current = roundsForBid(bid).find(round => round.status === 'current')?.roundNo ?? 1;
  const roundNo = scopedRound(path) ? selected.roundNo ?? current : current;
  assertRoundWritable(bid, roundNo);
  const inRoundFolder = scopedRound(path);
  const storedPath = JSON.stringify(inRoundFolder ? [path[0], ...path.slice(2)] : path);
  const filename = safeName(original);
  const id = uid('UP');
  const updatedAt = now();
  const row = db.prepare(`
    INSERT INTO p9_uploaded_file(id,bid,path,round_no,filename,version,content,uploader,updated_at)
    SELECT ?,?,?,?,?, COALESCE(MAX(version),0)+1, ?,?,?
    FROM p9_uploaded_file WHERE bid=? AND path=? AND (? = 0 OR round_no=?) AND filename=?
    RETURNING id,path,round_no AS roundNo,filename,version,length(content) AS size,uploader,updated_at AS updatedAt
  `).get(id, bid, storedPath, roundNo, filename, bytes, user.name, updatedAt,
    bid, storedPath, inRoundFolder ? 1 : 0, roundNo, filename) as StoredUpload;
  return uploadRow(row, roundNamer(bid));
}

async function generatedReport(user: User, bid: string, id: ReportId) {
  const { result, items } = tenderForBid(user, bid);
  if (!result) throw new AppError('NOT_FOUND', '尚未解析招标文件，暂无需求报表', 404);
  const report = reports[id];
  const owner = new Map<string, typeof items[number]>();
  for (const item of items) {
    if (Array.isArray(item.requirementIds)) {
      for (const requirementId of item.requirementIds) owner.set(String(requirementId), item);
    }
  }
  const severity = { high: '高', medium: '中', low: '低' };
  const rows: string[][] = [Array.from(report.head)];
  for (const requirement of result.items) {
    if (validityOf(requirement) === 'na') continue;
    const item = owner.get(requirement.id);
    const where = `${requirement.fileName} · ${requirement.location || requirement.section}${requirement.location ? '' : ' · 第 ' + requirement.page + ' 页'}`;
    const prefix = [requirement.id, item?.deliverable?.trim() || item?.title || '', requirement.refined?.trim() || requirement.summary || requirement.title, requirement.text];
    const suffix = [where, item?.assigneeRole || requirement.owner, requirement.complianceBy || ''];
    if (id === 'report:deviations' && requirement.compliance && isDeviation(requirement.compliance)) {
      const risks = requirement.risks.map(risk => `${severity[risk.severity]}·${risk.label}`).join('；');
      rows.push([...prefix, COMPLIANCE_LABEL[requirement.compliance], COMPLIANCE_LABEL[requirement.compliance], requirement.deviation || '', risks, ...suffix]);
    }
    if (id === 'report:clarifications' && requirement.compliance === 'clarify') {
      rows.push([...prefix, requirement.clarification || '', ...suffix]);
    }
  }
  return { name: report.title + '.xlsx', bytes: await writeSingleSheetXlsx(report.title, rows), mime: xlsxMime, inline: false };
}

export async function readBidFile(user: User, bid: string, id: string) {
  if (isReport(id)) return generatedReport(user, bid, id);
  if (!id.startsWith('upload:')) return tenderFile(user, bid, id);
  loadBid(user, bid);
  const row = db.prepare('SELECT filename,content FROM p9_uploaded_file WHERE id=? AND bid=?').get(id.slice('upload:'.length), bid);
  if (!row) throw new AppError('NOT_FOUND', '文件不存在', 404);
  return { name: String(row.filename), bytes: Buffer.from(row.content as Uint8Array), mime: 'application/octet-stream', inline: false };
}
