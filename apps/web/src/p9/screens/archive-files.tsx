import { useEffect, useState } from 'react';
import type { DeliveryBoard, DeliveryTask } from '../../../../../packages/contracts/bid-delivery';
import type { FileRow } from '../demo';
import { useP9 } from '../store';

export function deliveryFileFolders(stageKey: string, task: DeliveryTask): string[] {
  if (stageKey === 'release') return ['招标文件原件'];
  if (stageKey === 'stage-3' || stageKey === 'atb') return ['会议文档'];
  if (stageKey === 'stage-4') return ['澄清材料'];
  const description = [task.title, task.category, task.filename].join(' ');
  if (/资质|资格|业绩|资信|证书/.test(description)) return ['投标文件', '资质业绩'];
  if (/报价|价格/.test(description) || stageKey === 'bafo') return ['投标文件', '报价文件'];
  if (/技术|配置|参数|接口/.test(description) || stageKey === 'stage-5') return ['投标文件', '技术标'];
  if (/商务/.test(description) || stageKey === 'commercial') return ['投标文件', '商务标'];
  return ['投标文件'];
}

function deliveryFileRow(stageKey: string, task: DeliveryTask): FileRow {
  const [folder, sub] = deliveryFileFolders(stageKey, task);
  const name = task.filename;
  const bytes = task.fileSize;
  return {
    name, folder, sub, type: task.side+'侧交付物', status: '已归档',
    kind: /\.(xlsx?|xlsm|csv)$/i.test(name) ? 'xls' : /\.pdf$/i.test(name) ? 'pdf' : 'doc',
    size: bytes == null ? '—' : bytes < 1024 ? bytes+' B' : bytes < 1048576 ? (bytes/1024).toFixed(1)+' KB' : (bytes/1048576).toFixed(1)+' MB',
    v: 'r'+task.revision, who: '—', time: '—', note: task.title,
    delivery: { id: task.id, revision: task.revision },
  };
}

export function useArchivedFiles() {
  const { bid, api } = useP9();
  const [files, setFiles] = useState<FileRow[] | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setFiles(null);
    setError('');
    api('/bids/'+encodeURIComponent(bid.id)+'/delivery').then((board: DeliveryBoard) => {
      if (active) setFiles(board.stages.flatMap(stage => stage.tasks
        .filter(t => t.state === '已归档' && t.filename)
        .map(t => deliveryFileRow(stage.key, t))));
    }).catch(e => { if (active) setError(e.message || '归档文件读取失败'); });
    return () => { active = false; };
  }, [bid.id, api, attempt]);
  return { files, error, retry: () => setAttempt(n => n + 1) };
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
