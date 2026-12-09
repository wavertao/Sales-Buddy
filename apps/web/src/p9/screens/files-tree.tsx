// P9.6 文件：目录由交付物清单自动生成（招标文件 / 投标文件 / 轮次 / 交付物名），和「分类打包归档」ZIP 一致。
// 客户在招标文件里约定了递交目录或文件名时，优先用客户的约定。手动建的文件夹放在「其他」下面。
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FileSpreadsheet, FileText, Folder, FolderOpen, FolderPlus, Search, Upload } from 'lucide-react';
import { delivered, type DeliveryTask } from '../../../../../packages/contracts/bid-delivery';
import { deliverableFolders, FOLDER_ROOTS, roundFolder } from '../../../../../packages/contracts/delivery-folders';
import * as D from '../demo';
import { useP9 } from '../store';
import { openTenderFile } from '../../tender/open-file';
import { mapFiles } from '../live';
import { Btn, cx } from '../ui';
import { downloadDeliveryFile, useArchivedFiles, type TreeFile } from './archive-files';
import './files-tree.css';

type Node = { key: string; name: string; path: string[]; children: Node[]; tasks: DeliveryTask[] };
const keyOf = (path: string[]) => path.join('/');
const roundNo = (code?: string) => Number(String(code || 'R1').replace(/\D/g, '')) || 1;

/** 旧的文件行（招标文件、会议、澄清、手动上传）没有路径：按原来的分类放进新目录 */
function legacyPath(f: D.FileRow, roundName: (no: number) => string | undefined): string[] {
  const round = roundFolder(roundNo(f.round), roundName(roundNo(f.round)));
  if (f.folder === '招标文件原件') return ['招标文件', round];
  if (f.folder === '会议文档') return ['会议纪要'];
  if (f.folder === '澄清材料') return ['澄清与偏差'];
  if (f.folder === '投标文件') return ['投标文件', round];
  return ['其他', f.folder, ...(f.sub ? [f.sub] : [])];
}

function buildTree(paths: string[][], tasksAt: Map<string, DeliveryTask[]>): Node[] {
  const roots: Node[] = FOLDER_ROOTS.map((name) => ({ key: name, name, path: [name], children: [], tasks: [] }));
  for (const path of paths) {
    let level = roots;
    path.forEach((name, i) => {
      const sub = path.slice(0, i + 1);
      let node = level.find((n) => n.name === name);
      if (!node) { node = { key: keyOf(sub), name, path: sub, children: [], tasks: tasksAt.get(keyOf(sub)) || [] }; level.push(node); }
      level = node.children;
    });
  }
  const sort = (nodes: Node[]) => {
    nodes.sort((a, b) => {
      const ra = /^R(\d+) /.exec(a.name), rb = /^R(\d+) /.exec(b.name);
      if (ra && rb) return Number(ra[1]) - Number(rb[1]);
      return a.name.localeCompare(b.name, 'zh', { numeric: true });
    });
    nodes.forEach((n) => sort(n.children));
  };
  roots.forEach((r) => sort(r.children));
  return roots;
}

/** 交付物文件夹的状态：有没交的就显示第一个没交的状态，否则已完成 */
function folderState(tasks: DeliveryTask[]) {
  if (!tasks.length) return null;
  const open = tasks.filter((t) => !delivered(t));
  return open.length ? open[0].state : '已完成';
}

function NameInput({ value, depth, onDone }: { value: string; depth: number; onDone: (v: string) => void }) {
  return (
    <div className="p9-tree-row is-on is-edit" style={{ paddingLeft: 8 + depth * 14 }}>
      <FolderOpen size={12} />
      <input autoFocus defaultValue={value} aria-label="文件夹名称" onFocus={e => e.target.select()} onBlur={e => onDone(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') onDone(value); }} />
    </div>
  );
}

export function Files() {
  const { live, notify, bid, api, archiveTarget, rounds } = useP9();
  const roundName = useMemo(() => (no: number) => rounds.find((r) => r.roundNo === no || r.no === 'R' + no)?.label, [rounds]);
  const archived = useArchivedFiles(roundName);
  const [fresh, setFresh] = useState<D.FileRow[] | null>(null);
  // 进入文件 Tab 时重新取一次：标书拆解里刚解析的文件要能马上看到
  useEffect(() => { if (!live) return; let alive = true; void api('/bids/' + encodeURIComponent(bid.id) + '/files').then((rows: Record<string, unknown>[]) => { if (alive) setFresh(mapFiles(rows)); }).catch(() => undefined); return () => { alive = false; }; }, [bid.id, !!live]);
  const base = fresh?.length ? fresh : live?.files.length ? live.files : D.FILES;
  const [extra, setExtra] = useState<TreeFile[]>([]);
  const [made, setMade] = useState<string[][]>([]);
  const all: TreeFile[] = useMemo(() => [
    ...base.map((f) => ({ ...f, path: legacyPath(f, roundName) })),
    ...extra, ...(archived.files || []),
  ], [base, extra, archived.files, roundName]);

  // 应有的交付物文件夹：交付物清单里的每一项，还没上传的也显示
  const tasksAt = useMemo(() => {
    const m = new Map<string, DeliveryTask[]>();
    for (const stage of archived.board?.stages || []) for (const t of stage.tasks) {
      const k = keyOf(deliverableFolders(stage.key, t, roundName));
      m.set(k, [...(m.get(k) || []), t]);
    }
    return m;
  }, [archived.board, roundName]);
  const tree = useMemo(() => buildTree([...[...tasksAt.keys()].map((k) => k.split('/')), ...all.map((f) => f.path), ...made], tasksAt), [tasksAt, all, made]);

  const initial = archiveTarget?.folders || ['投标文件'];
  const [sel, setSel] = useState<string[]>(initial);
  const [open, setOpen] = useState<Set<string>>(() => new Set(initial.map((_, i) => keyOf(initial.slice(0, i + 1)))));
  const [selectedKey, setSelectedKey] = useState(archiveTarget ? 'delivery:' + archiveTarget.taskId : null);
  const locatedFile = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (archiveTarget && selectedKey === 'delivery:' + archiveTarget.taskId && locatedFile.current) {
      locatedFile.current.focus({ preventScroll: true });
      locatedFile.current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [archiveTarget, archived.files, selectedKey]);
  const [fq, setFq] = useState('');
  const [q, setQ] = useState('');
  const [rf, setRf] = useState('全部');
  const [naming, setNaming] = useState<string | null>(null);
  const up = useRef<HTMLInputElement>(null);

  const under = (f: TreeFile, path: string[]) => path.every((p, i) => f.path[i] === p);
  const countOf = (path: string[]) => all.filter((f) => under(f, path)).length;
  const rows = all.filter((f) => under(f, sel) && (!q || (f.name + f.who).includes(q)) && (rf === '全部' || (f.round || 'R1') === rf));
  const selKey = keyOf(sel);
  const selTasks = tasksAt.get(selKey) || [];
  const hit = (n: Node): boolean => !fq || n.name.toLowerCase().includes(fq.toLowerCase()) || n.children.some(hit);

  const select = (n: Node) => {
    setSelectedKey(null); setQ(''); setSel(n.path);
    setOpen((s) => { const x = new Set(s); if (x.has(n.key) && keyOf(sel) === n.key) x.delete(n.key); else x.add(n.key); return x; });
  };
  // 新建文件夹：只能建在「其他」下面（选中的就是「其他」里的文件夹时建在它下面）
  const newFolder = () => {
    const parent = sel[0] === '其他' ? sel : ['其他'];
    const taken = new Set(tree.find((r) => r.name === '其他')?.children.map((c) => c.name));
    let name = '新建文件夹'; for (let i = 2; taken.has(name); i++) name = '新建文件夹 ' + i;
    const path = [...parent, name];
    setMade((m) => [...m, path]); setSel(path); setOpen((s) => new Set([...s, ...parent.map((_, i) => keyOf(parent.slice(0, i + 1)))]));
    setNaming(keyOf(path));
    if (sel[0] !== '其他') notify('交付物文件夹按交付物清单自动生成，手动新建的文件夹放在「其他」下');
  };
  const rename = (from: string[], to: string) => {
    const v = to.trim(); setNaming(null);
    if (!v || v === from[from.length - 1]) return;
    const next = [...from.slice(0, -1), v];
    setMade((m) => m.map((p) => (keyOf(p.slice(0, from.length)) === keyOf(from) ? [...next, ...p.slice(from.length)] : p)));
    setSel(next);
    notify(`已新建文件夹「${v}」`);
  };
  const openFile = async (f: TreeFile) => {
    try {
      if (f.delivery) await downloadDeliveryFile(bid.id, f);
      else if (f.fileId) await openTenderFile(bid.id, f.fileId, f.name);
    } catch (e) { notify(e instanceof Error ? e.message : '文件读取失败'); }
  };

  const renderNode = (n: Node, depth: number): React.ReactNode => {
    if (!hit(n)) return null;
    const isOpen = open.has(n.key) || !!fq;
    const on = n.key === selKey;
    const state = folderState(n.tasks);
    return (
      <React.Fragment key={n.key}>
        {naming === n.key ? <NameInput value={n.name} depth={depth} onDone={(v) => rename(n.path, v)} /> : (
          <button type="button" className={cx('p9-tree-row ft-row', on && 'is-on')} style={{ paddingLeft: 8 + depth * 14 }} aria-current={on ? 'location' : undefined} aria-expanded={n.children.length ? isOpen : undefined} onClick={() => select(n)} title={n.name}>
            {n.children.length ? (isOpen ? <ChevronDown size={10} /> : <ChevronRight size={10} />) : <i className="ft-gap" />}
            {isOpen && n.children.length ? <FolderOpen size={12} /> : <Folder size={12} />}
            <span className="p9-grow ft-name">{n.name}</span>
            {state && <span className="ft-state" data-status={state}>{state}</span>}
            <small>{countOf(n.path) || ''}</small>
          </button>
        )}
        {isOpen && n.children.map((c) => renderNode(c, depth + 1))}
      </React.Fragment>
    );
  };

  return (
    <div className="p9-files">
      <section className="p9-card p9-folders">
        <header className="p9-card-head"><div className="p9-card-head-left"><Folder size={13} className="ic-blue" /><h3>文件夹</h3><span className="p9-card-hint">按交付物清单自动生成</span></div><button type="button" className="p9-sq-btn is-xs" aria-label="新建文件夹" onClick={newFolder}><FolderPlus size={11} /></button></header>
        <label className="p9-search is-sm"><Search size={11} /><input value={fq} onChange={e => setFq(e.target.value)} placeholder="搜索文件夹" /></label>
        <div className="p9-tree is-folders ft-tree">{tree.map((n) => renderNode(n, 0))}</div>
      </section>
      <section className="p9-card is-grow">
        <header className="p9-card-head">
          <div className="p9-card-head-left"><FolderOpen size={13} className="ic-blue" /><h3 className="ft-crumb">{sel.join(' / ')}</h3><span className="p9-card-hint">{rows.length} 个文件</span></div>
          <div className="p9-card-head-right">
            <Btn kind="outline" size="sm" icon={FolderPlus} onClick={newFolder}>新建文件夹</Btn>
            <input ref={up} type="file" hidden onChange={e => { const f = e.target.files?.[0]; if (!f) return; setExtra(x => [{ name: f.name, type: '投标文件', v: 'v1', size: (f.size / 1048576).toFixed(1) + ' MB', who: '我', time: '刚刚', status: '进行中', folder: sel[0], sub: sel[1], path: sel, kind: f.name.endsWith('.xlsx') ? 'xls' : f.name.endsWith('.pdf') ? 'pdf' : 'doc' }, ...x]); notify('已上传，版本号 +1 并保留历史'); }} />
            <Btn kind="primary" size="sm" icon={Upload} onClick={() => up.current?.click()}>上传文件</Btn>
          </div>
        </header>
        {selTasks.length > 0 && (
          <div className="ft-deliverable">
            {selTasks.map((t) => (
              <div key={t.id}><b>{t.output || t.title}</b><span data-status={t.state} className="ft-state">{t.state}</span>
                <span className="p9-muted">主责 {t.owner}{t.due ? ' · 截止 ' + t.due : ''}</span>
                {t.customerFileName && <span className="ft-custom">客户约定文件名：{t.customerFileName}</span>}</div>
            ))}
            <small className="p9-muted">交付物在待办里上传、审核，归档后自动放进这个文件夹{selTasks.some((t) => t.customerFileName) ? '，并按客户约定改名' : ''}。</small>
          </div>
        )}
        <div className="p9-search-line"><label className="p9-search is-wide"><Search size={12} /><input value={q} onChange={e => setQ(e.target.value)} placeholder="搜索文件名、上传人" /></label><label className="p9-round-filter">轮次<select value={rf} onChange={e => setRf(e.target.value)}><option value="全部">全部轮次</option>{rounds.filter(r => r.state !== 'cancelled').map(r => <option key={r.no} value={r.no}>{r.no} · {r.label}</option>)}</select></label></div>
        <div className="p9-table" style={{ '--cols': 'minmax(0,1fr) 60px 44px 52px 52px 70px 44px' } as React.CSSProperties}>
          <div className="p9-tr is-head">{['文件名', '类型', '版本', '大小', '上传人', '更新时间', '状态'].map(h => <div key={h} className="p9-th">{h}</div>)}</div>
          {rows.map(f => {
            const key = f.delivery ? 'delivery:' + f.delivery.id : f.fileId || JSON.stringify([...f.path, f.name, f.v]);
            const selected = key === selectedKey;
            return <div key={key} className={cx('p9-tr is-38', selected && 'is-selected')} aria-current={selected ? 'true' : undefined} onClick={() => setSelectedKey(key)}>
              <div className="p9-file-name" title={[f.path.join(' / '), f.note].filter(Boolean).join('\n')}>{f.kind === 'xls' ? <FileSpreadsheet size={11} className="ic-orange" /> : <FileText size={11} className={f.kind === 'pdf' ? 'ic-green' : 'ic-blue'} />}{f.fileId || f.delivery ? <button type="button" ref={selected ? locatedFile : undefined} className="p9-file-link" onClick={() => void openFile(f)}>{f.name}</button> : <span>{f.name}</span>}{f.path.length > sel.length && <small className="ft-sub">{f.path.slice(sel.length).join(' / ')}</small>}</div>
              <div className="p9-td-c is-muted">{f.type}</div>
              <div className="p9-td-c tone-blue is-bold">{f.v}</div>
              <div className="p9-td-c is-muted">{f.size}</div>
              <div className="p9-td-c">{f.who}</div>
              <div className="p9-td-c is-muted p9-mono">{f.time}</div>
              <div className={cx('p9-td-c is-bold', f.status === '进行中' ? 'tone-blue' : f.status === '已归档' ? 'tone-green' : 'is-muted')}>{f.status}</div>
            </div>;
          })}
          {archived.error && <div className="p9-empty-row" role="alert">{archived.error} <Btn size="sm" onClick={archived.retry}>重试</Btn></div>}
          {!rows.length && !archived.error && <div className="p9-empty-row">{archived.files ? (selTasks.length ? '交付物还没归档' : '这个文件夹里还没有文件') : '正在读取文件…'}</div>}
        </div>
        <span className="p9-grow" />
        <footer className="p9-card-foot"><span>共 {rows.length} 个文件 · 含子文件夹 · 支持按版本回溯</span></footer>
      </section>
    </div>
  );
}
