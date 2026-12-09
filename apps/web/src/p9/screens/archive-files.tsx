import { useEffect, useState } from 'react';
import type { DeliveryBoard, DeliveryTask } from '../../../../../packages/contracts/bid-delivery';
import { deliverableFileName, deliverableFolders } from '../../../../../packages/contracts/delivery-folders';
import type { FileRow } from '../demo';
import { useP9 } from '../store';

/** 文件页的一行：带完整目录路径（见 contracts/delivery-folders.ts） */
export type TreeFile = FileRow & { path: string[] };
export type RoundNameFn = (no: number) => string | undefined;

/** 交付物归档后所在的文件夹：和「分类打包归档」ZIP 一致 */
export function deliveryFileFolders(stageKey: string, task: DeliveryTask, roundName?: RoundNameFn): string[] {
  return deliverableFolders(stageKey, task, roundName);
}

function deliveryFileRow(stageKey: string, task: DeliveryTask, roundName?: RoundNameFn): TreeFile {
  const path = deliveryFileFolders(stageKey, task, roundName);
  const name = deliverableFileName(task);
  const bytes = task.fileSize;
  return {
    name, folder: path[0], sub: path[1], path, type: '交付物', status: '已归档',
    kind: /\.(xlsx?|xlsm|csv)$/i.test(name) ? 'xls' : /\.pdf$/i.test(name) ? 'pdf' : 'doc',
    size: bytes == null ? '—' : bytes < 1024 ? bytes+' B' : bytes < 1048576 ? (bytes/1024).toFixed(1)+' KB' : (bytes/1048576).toFixed(1)+' MB',
    v: 'r'+task.revision, who: task.owner || '—', time: '—', note: name !== task.filename ? `上传名：${task.filename}` : task.title,
    delivery: { id: task.id, revision: task.revision }, round: 'R'+(task.roundNo || 1),
  };
}

/** 交付物看板 + 已归档文件。看板也用来生成「应有」的文件夹（还没上传的显示待上传） */
export function useArchivedFiles(roundName?: RoundNameFn) {
  const { bid, api } = useP9();
  const [board, setBoard] = useState<DeliveryBoard | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setBoard(null);
    setError('');
    api('/bids/'+encodeURIComponent(bid.id)+'/delivery').then((b: DeliveryBoard) => { if (active) setBoard(b); })
      .catch(e => { if (active) setError(e.message || '归档文件读取失败'); });
    return () => { active = false; };
  }, [bid.id, api, attempt]);
  const files = board ? board.stages.flatMap(stage => stage.tasks
    .filter(t => t.state === '已归档' && t.filename)
    .map(t => deliveryFileRow(stage.key, t, roundName))) : null;
  return { board, files, error, retry: () => setAttempt(n => n + 1) };
}

export async function downloadDeliveryFile(bidId: string, file: FileRow) {
  if (!file.delivery) return;
  const {id, revision} = file.delivery;
  const response = await fetch('/api/bids/'+encodeURIComponent(bidId)+'/delivery/'+encodeURIComponent(id)+'/file?revision='+revision, {
    headers: { Authorization:'Bearer '+(localStorage.getItem('sb-token') || '') },
  });
  if (!response.ok) throw new Error('归档文件读取失败，请刷新后重试');
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),15000);
}
