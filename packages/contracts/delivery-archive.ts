import { delivered, type DeliveryBoard, type DeliveryTask } from './bid-delivery.ts';

export const archiveRoot = '交付物归档';
export type ArchiveTarget = { folders: string[]; taskId: string };
export type ArchivedFile = { folders: string[]; name: string; task: DeliveryTask };

export function archiveName(name: string) {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+|[. ]+$/g, '').slice(0, 140) || '文件';
}

export function archiveFolders(stageName: string, task: DeliveryTask): string[] {
  const stage = archiveName(stageName);
  const path = [archiveRoot, task.side + '侧', stage];
  const category = task.category.trim();
  if (category && archiveName(category) !== stage) path.push(archiveName(category));
  return path;
}

// Preserve every file in the ZIP when uploads in the same directory share a name.
export function archiveEntries(board: DeliveryBoard): ArchivedFile[] {
  const entries: ArchivedFile[] = [];
  const used = new Set<string>();
  for (const stage of board.stages) {
    for (const task of stage.tasks) {
      if (!task.filename || !delivered(task)) continue;
      const folders = archiveFolders(stage.name, task);
      const original = archiveName(task.filename);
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
