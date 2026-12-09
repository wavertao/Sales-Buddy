import { delivered, type DeliveryBoard, type DeliveryTask } from './bid-delivery.ts';
import { deliverableFileName, deliverableFolders, safeName } from './delivery-folders.ts';

/** 「文件」页定位用：文件夹路径 + 交付物 */
export type ArchiveTarget = { folders: string[]; taskId: string };
export type ArchivedFile = { folders: string[]; name: string; task: DeliveryTask };

export const archiveName = safeName;

/** 归档目录和「文件」页一致，见 delivery-folders.ts */
export function archiveFolders(stageKey: string, task: DeliveryTask, roundName?: (no: number) => string | undefined): string[] {
  return deliverableFolders(stageKey, task, roundName);
}

/**
 * ZIP 里的文件：同一目录下重名的自动加 (2)、(3)。
 * roundNo 只打某一轮（递交包）；roundName 传轮次名称（改过名的轮次），不传用默认名。
 */
export function archiveEntries(board: DeliveryBoard, opts: { roundNo?: number; roundName?: (no: number) => string | undefined } = {}): ArchivedFile[] {
  const entries: ArchivedFile[] = [];
  const used = new Set<string>();
  for (const stage of board.stages) {
    for (const task of stage.tasks) {
      if (!task.filename || !delivered(task)) continue;
      if (opts.roundNo && (task.roundNo || 1) !== opts.roundNo) continue;
      const path = archiveFolders(stage.key, task, opts.roundName);
      if (opts.roundNo && path[0] !== '投标文件') continue;
      const folders = opts.roundNo ? path.slice(2) : path;
      const original = deliverableFileName(task);
      const dot = original.lastIndexOf('.');
      const base = dot > 0 ? original.slice(0, dot) : original;
      const extension = dot > 0 ? original.slice(dot) : '';
      const prefix = folders.join('/').toLowerCase() + '/';
      let name = original;
      for (let n = 2; used.has(prefix + name.toLowerCase()); n++) name = base + ' (' + n + ')' + extension;
      used.add(prefix + name.toLowerCase());
      entries.push({ folders, name, task });
    }
  }
  return entries;
}
