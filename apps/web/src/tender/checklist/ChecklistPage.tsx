import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot, ChevronDown, ChevronRight, ChevronsLeft, ChevronsRight, Download, FlaskConical, History, Loader2, MoreHorizontal, Plus, RotateCcw, Save, Send, SlidersHorizontal, Sparkles, Trash2, Upload, Users, X,
} from 'lucide-react';
import '../tender.css';
import '../rules-page.css';
import './checklist.css';
import type { ChatMsg, Checklist, ChecklistModule, ChecklistOp, CkItem, DeliverableMode, Role, RoleDef, StandardEntry, TrialReport } from './types';
import { DEFAULT_BIDDER_ALIASES, needsFullTrial, summarizeTrialReport } from '../../../../../packages/contracts/tender';
import type { FullTrialJob, FullTrialScope } from '../../../../../packages/contracts/tender';
import { FullTrialPanel } from './FullTrialPanel';
import { MODE_HINT, MODE_LABEL } from './types';
import { applyOps, applyPresets, classifyFullTrialIssues, currentTrialSummaries, describeOp, emptyItem, itemHash, makeSource, newModule, PublishTrialConflict, roleUsage, sameChecklist, uid, validate, type Loaded, type PublishOverride } from './data';
import { ItemCard, MultiRole, RoleSelect, RolesCtx, TrialPicker, type TrialState } from './ItemCard';
import { Select } from './Select';
import { LibraryPanel, SuggestionsPanel, VersionsPanel } from '../EvolvePanels';
import { TenderRulesPage } from '../TenderRulesPage';
import { RoleOwnersPanel } from '../role-owners';

type Api = (path: string, options?: Record<string, unknown>) => Promise<any>;
type Tab = 'checklist' | 'pending' | 'standards' | 'system';

/**
 * 标书解析规则 · 审查清单（新版）。设计稿：Pencil「R5 标书解析规则 · 审查清单（简化版）」。
 * 模块 → 子类别 → 审查项；改动先暂存为草稿，审查项改过要试跑通过才能发布新版本。
 * 后端还没升级到新结构时进入预览模式：前端按交接文档做迁移，草稿只存在本机浏览器，试跑是示例数据。
 */
export function ChecklistPage({ api }: { api: Api }) {
  const source = useMemo(() => makeSource(api), [api]);
  const [L, setL] = useState<Loaded | null>(null);
  const [draft, setDraft] = useState<Checklist | null>(null);
  const [saved, setSaved] = useState<Checklist | null>(null);
  const [draftRev, setDraftRev] = useState(0);
  const [tab, setTab] = useState<Tab>('checklist');
  const [sel, setSel] = useState<{ moduleId: string; subId?: string }>({ moduleId: 'technical' });
  const [open, setOpen] = useState<string[]>([]);
  const [fingerprints, setFingerprints] = useState<{ draft: Checklist; hashes: Record<string, string> } | null>(null);
  const hashes = fingerprints?.hashes ?? {};
  const [baseHashes, setBaseHashes] = useState<Record<string, string>>({});
  const [fetchedTrials, setFetchedTrials] = useState<Loaded['trials']>({});
  const [localTrials, setLocalTrials] = useState<Loaded['trials']>({});
  const trialRefresh = useRef(0);
  const trials = currentTrialSummaries(fetchedTrials, localTrials, hashes);
  const [msg, setMsg] = useState<{ tone: 'green' | 'red'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // 窄屏时规则助理默认收起，给中间的表格留出宽度
  const [dock, setDock] = useState(() => typeof window === 'undefined' || window.innerWidth >= 1600);
  const [history, setHistory] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [fullPicker, setFullPicker] = useState(false);
  const [fullPanel, setFullPanel] = useState(false);
  const [more, setMore] = useState(false);
  const [fullJob, setFullJob] = useState<FullTrialJob | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [focusTrial, setFocusTrial] = useState<{ id: string; request: number } | null>(null);
  const [lib, setLib] = useState(false);
  const [importAsk, setImportAsk] = useState(false);
  const importMode = useRef<'merge' | 'replace'>('merge');
  const fileRef = useRef<HTMLInputElement>(null);

  const flash = (tone: 'green' | 'red', text: string) => { setMsg({ tone, text }); setTimeout(() => setMsg(null), 6000); };
  async function reload() {
    const refresh = ++trialRefresh.current;
    const l = await source.load();
    setL(l);
    const d = l.draft || l.published;
    setDraft(structuredClone(d)); setSaved(structuredClone(d)); setDraftRev(l.draftRev);
    if (refresh === trialRefresh.current) setFetchedTrials(l.trials);
    if (!d.modules.some((m) => m.id === sel.moduleId)) setSel({ moduleId: d.modules[0]?.id });
    const base: Record<string, string> = {};
    for (const i of l.published.items) base[i.id] = await itemHash(i);
    setBaseHashes(base);
  }
  useEffect(() => { reload().catch((e) => flash('red', e.message)); }, []);
  useEffect(() => {
    if (!draft) return;
    let live = true;
    Promise.all(draft.items.map(async (i) => [i.id, await itemHash(i)] as const)).then((rows) => live && setFingerprints({ draft, hashes: Object.fromEntries(rows) }));
    return () => { live = false; };
  }, [draft]);

  const supportsFull = L?.mode === 'live' && L.canEdit;
  useEffect(() => {
    if (!supportsFull) return;
    let active = true;
    source.latestFullTrial().then((job) => {
      if (active && job) { setFullJob((current) => current ?? job); if (job.status === 'running') setFullPanel(true); }
    }).catch(() => undefined);
    return () => { active = false; };
  }, [source, supportsFull]);

  const runningId = fullJob?.status === 'running' ? fullJob.id : null;
  useEffect(() => {
    if (!runningId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const job = await source.fullTrial(runningId!);
        if (!active) return;
        setFullJob((current) => current?.id === job.id && current.status === 'running' ? job : current);
        if (job.status !== 'running') { if (job.status === 'cancelled') { setFullPanel(false); flash('green', '已取消全量试跑'); } else setFullPanel(true); return; }
      } catch {
        if (!active) return;
      }
      timer = setTimeout(poll, 1700);
    }
    timer = setTimeout(poll, 1700);
    return () => { active = false; clearTimeout(timer); };
  }, [source, runningId]);

  const finishedSummary = fullJob?.summary;
  useEffect(() => {
    if (!finishedSummary) return;
    let active = true;
    const refresh = ++trialRefresh.current;
    source.load().then((latest) => {
      if (active && refresh === trialRefresh.current) {
        setFetchedTrials(latest.trials);
        setL((current) => current && current.version === latest.version ? { ...current, unverified: latest.unverified, legacyTrialItemIds: latest.legacyTrialItemIds } : current);
      }
    }).catch((e) => { if (active) flash('red', e.message); });
    return () => { active = false; };
  }, [source, finishedSummary]);

  if (!L || !draft) return <div className="rp-shell"><div className="rp-body"><div className="rp-card cl-pad">{msg?.text || '正在读取审查清单…'}</div></div></div>;

  const canEdit = L.canEdit;
  const dirty = !sameChecklist(draft, saved);
  const hasDraft = !!L.draft || dirty || !sameChecklist(draft, L.published);
  const legacyIds = new Set(L.legacyTrialItemIds);
  const needsReview = (id: string) => hashes[id] && (legacyIds.has(id) || hashes[id] !== baseHashes[id]);
  const changed = draft.items.filter((i) => needsReview(i.id));
  const needed = draft.items.filter(({ id, enabled }) => hashes[id] && needsFullTrial({
    enabled, itemHash: hashes[id], publishedHash: baseHashes[id], legacy: legacyIds.has(id), trial: trials[id],
  })).length;
  const trialOf = (i: CkItem): TrialState => {
    const t = trials[i.id];
    const isChanged = needsReview(i.id);
    if (t && t.itemHash === hashes[i.id]) return { status: t.passed ? 'passed' : 'failed', at: t.at, hash: t.itemHash, noSample: t.noSample };
    return { status: isChanged ? 'stale' : t ? 'passed' : 'none', at: t?.at, hash: t?.itemHash };
  };
  const hashesReady = fingerprints?.draft === draft && L.published.items.every((i) => baseHashes[i.id]);
  const unverified = Object.fromEntries(draft.items.flatMap((item) => {
    const version = L.unverified[item.id];
    const trial = trials[item.id];
    if (legacyIds.has(item.id) && !(trial?.passed && trial.itemHash === hashes[item.id])) {
      return [[item.id, '请按移除归属后的审查项重新试跑']];
    }
    if (!version || (trial?.passed && trial.itemHash === baseHashes[item.id])) return [];
    return [[item.id, `v${version} 强制发布时${version === L.version ? (L.forced?.untrialed.includes(item.id) ? '未试跑' : '试跑未通过') : '尚未验证'}`]];
  }));
  const mod = draft.modules.find((m) => m.id === sel.moduleId) || draft.modules[0];
  const items = draft.items.filter((i) => i.moduleId === mod?.id && (!sel.subId || i.subcategoryId === sel.subId))
    .map((i, k) => ({ i, k })).sort((a, b) => Number(!!b.i.firstRound) - Number(!!a.i.firstRound) || a.k - b.k).map((x) => x.i); // 首轮必审排最前

  const label = (i: CkItem) => `${draft.modules.find((m) => m.id === i.moduleId)?.name.slice(0, 2) || ''} ${i.name}`;
  const jump = (id: string, scrollToCard = true) => {
    const t = draft.items.find((x) => x.id === id);
    if (!t) return;
    setTab('checklist');
    setSel({ moduleId: t.moduleId, subId: undefined });
    setOpen((o) => (o.includes(id) ? o : [...o, id]));
    if (scrollToCard) setTimeout(() => document.getElementById('cl-item-' + id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  };
  const setItem = (i: CkItem) => setDraft({ ...draft, items: draft.items.map((x) => (x.id === i.id ? i : x)) });
  const setModule = (m: ChecklistModule) => setDraft({ ...draft, modules: draft.modules.map((x) => (x.id === m.id ? m : x)) });
  const apply = (ops: ChecklistOp[]) => {
    const { next, skipped } = applyOps(draft, ops);
    setDraft(next);
    if (skipped.length) flash('red', `有 ${skipped.length} 处改动没应用：${skipped.join('；')}`);
    return skipped;
  };

  async function saveCurrent() {
    const rev = await source.saveDraft(draft!, L!.version, draftRev);
    setDraftRev(rev);
    setSaved(structuredClone(draft!));
    setL((current) => current && { ...current, draft: draft!, draftRev: rev });
    return rev;
  }
  async function startFull(ids: string[], scope: FullTrialScope) {
    const rev = dirty ? await saveCurrent() : draftRev;
    try {
      const job = await source.startFullTrial(rev, ids, scope);
      setFullJob({
        id: job.jobId, status: 'running',
        progress: { bidsDone: 0, bidsTotal: job.bids, message: `准备解析 · 约 ${job.estimatedCalls} 次模型调用` },
      });
    } catch (e) {
      const active = await source.latestFullTrial().catch(() => null);
      if (active?.status !== 'running') throw e;
      setFullJob(active);
      flash('green', '已恢复正在运行的全量试跑任务');
    }
    setFullPanel(true);
    setFullPicker(false);
  }
  async function cancelFull() {
    if (!runningId) return;
    setCancelling(true);
    try { const job = await source.cancelFullTrial(runningId); setFullJob(job); setFullPanel(job.status === 'running'); if (job.status === 'cancelled') flash('green', '已取消全量试跑'); }
    catch (e) { flash('red', (e as Error).message); }
    finally { setCancelling(false); }
  }
  async function stash() {
    setBusy('save');
    try { await saveCurrent(); flash('green', source.mode === 'preview' ? '已暂存在本机浏览器' : '已暂存，还没有发布'); }
    catch (e) { flash('red', (e as Error).message); } finally { setBusy(null); }
  }
  async function discard() {
    if (!confirm('放弃暂存的改动，回到当前发布的版本？')) return;
    await source.discardDraft().catch(() => undefined);
    await reload();
  }
  async function onImport(f: File) {
    if (hasDraft && !confirm('导入会覆盖当前暂存的内容，确定吗？')) return;
    setBusy('import');
    try {
      const r = await source.importFile(f, draftRev, importMode.current);
      setDraft(r.draft); setSaved(structuredClone(r.draft)); setDraftRev(r.draftRev);
      flash('green', `${r.summary}${r.changes.length ? `（${r.changes.slice(0, 4).join('；')}${r.changes.length > 4 ? ' …' : ''}）` : ''}。已存为暂存，检查、试跑后再发布`);
    } catch (e) { flash('red', (e as Error).message); } finally { setBusy(null); if (fileRef.current) fileRef.current.value = ''; }
  }
  function onTrialDone(r: TrialReport) { setLocalTrials((t) => ({ ...t, [r.itemId]: summarizeTrialReport(r) })); }

  const { differences, pending } = classifyFullTrialIssues(fullJob?.summary?.issues);
  const fullTrialCounts = [
    differences.length && `差异 ${differences.length}`,
    pending.length && `待复核 ${pending.length}`,
  ].filter(Boolean).join(' · ');

  const tabs: [Tab, string][] = [['checklist', '审查清单'], ['pending', '改进建议'], ['standards', '我方资质'], ...(L.isAdmin ? [['system', '系统设置（管理员）'] as [Tab, string]] : [])];
  return (
    <RolesCtx.Provider value={draft.roles}>
    <div className="rp-shell cl-shell">
      <header className="rp-top">
        <SlidersHorizontal size={16} /><b>标书解析规则</b>
        <small>当前 v{L.version} · {L.updatedAt.slice(0, 10)} {L.updatedBy.replace(/（.*$/, '')}发布{hasDraft ? ' · 有暂存的改动' : ''}{dirty ? '（未暂存）' : ''}</small>
        <span className="rp-grow" />
        {msg && <span className={`rp-msg is-${msg.tone}`}>{msg.text}</span>}
        {canEdit && <button className="rp-btn" disabled={busy === 'import'} onClick={() => (source.roleDict ? setImportAsk(true) : fileRef.current?.click())}>{busy === 'import' ? <Loader2 size={13} className="spin" /> : <Upload size={13} />}上传新版</button>}
        <input ref={fileRef} type="file" hidden accept=".xlsx,.docx,.csv,.txt" onChange={(e) => e.target.files?.[0] && void onImport(e.target.files[0])} />
        {canEdit && <button className="rp-btn" disabled={!dirty || busy === 'save'} onClick={() => void stash()}>{busy === 'save' ? <Loader2 size={13} className="spin" /> : <Save size={13} />}暂存</button>}
        {supportsFull && <span className="cl-btn-group">
          <button className="rp-btn" disabled={!!runningId || !!busy || !hashesReady} onClick={() => setFullPicker(true)}><FlaskConical size={13} />全量试跑</button>
          {fullJob?.summary && !runningId && <button className={'cl-last' + (differences.length ? ' is-bad' : '')} title="查看上次全量试跑结果" onClick={() => setFullPanel((open) => !open)}>
            上次 {fullTrialCounts || '无差异'}</button>}
        </span>}
        {canEdit && <button className="rp-btn primary" disabled={(!hasDraft && !changed.some((i) => legacyIds.has(i.id))) || !!busy || !hashesReady} onClick={() => setPublishing(true)}><Upload size={13} />发布新版本</button>}
        <span className="cl-more">
          <button className="rp-icon" title="更多" aria-label="更多操作" onClick={() => setMore((v) => !v)}><MoreHorizontal size={16} /></button>
          {more && <>
            <div className="cl-more-mask" onClick={() => setMore(false)} />
            <div className="cl-more-menu" onClick={() => setMore(false)}>
              <button onClick={() => void source.exportFile(draft).catch((e) => flash('red', e.message))}><Download size={13} />导出清单</button>
              <button onClick={() => setHistory(true)}><History size={13} />历史版本</button>
              {canEdit && hasDraft && <button className="is-danger" onClick={() => void discard()}><RotateCcw size={13} />放弃暂存的改动</button>}
            </div>
          </>}
        </span>
      </header>
      {fullJob && (runningId || fullPanel) && <FullTrialPanel job={fullJob} cancelling={cancelling} onCancel={() => void cancelFull()}
        onClose={() => setFullPanel(false)} onJump={(id) => {
          if (!draft.items.some((item) => item.id === id)) { flash('red', '这个审查项已不在当前清单中'); return; }
          setFullPanel(false); jump(id, false);
          setFocusTrial((previous) => ({ id, request: (previous?.request || 0) + 1 }));
        }} />}
      <nav className="rp-tabs">{tabs.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</nav>
      {!canEdit && <div className="cl-banner is-info">只读：只有主管和管理员可以修改审查清单、试跑和发布。需要修改请切换到主管账号。</div>}
      {source.mode === 'preview' && <div className="cl-banner">预览模式：后端还没升级到新的审查清单结构。现在看到的是由当前规则自动转换的清单，改动只暂存在本机浏览器，试跑为示例数据，暂时不能发布。</div>}

      {tab === 'checklist' && (
        <div className={'cl-layout' + (dock ? ' has-dock' : '')}>
          <ModuleNav unverified={unverified} cl={draft} sel={sel} setSel={setSel} canEdit={canEdit} onChange={setDraft} />
          <div className="rp-card cl-main">
            <div className="cl-main-head"><b>{mod?.name}</b>{sel.subId && <span className="rp-tag is-gray">{mod?.subcategories.find((s) => s.id === sel.subId)?.name}</span>}</div>
            {mod && <Defaults m={mod} onChange={setModule} disabled={!canEdit} />}
            <div className="cl-part-head"><span className="cl-no is-solid">1</span><b>审查项与红线</b><small>告诉 AI 这一类要看什么、红线在哪</small><span className="rp-grow" />
              {canEdit && mod && <button className="rp-btn" title="加入 Retrofit / Repowering / 光储专项、并网仿真模型、控制权限，并补充 grid code / RfG / G99 等欧洲检索词" onClick={() => { const r = applyPresets(draft, mod.id); if (!r.added.length && !r.termsAdded.length) { flash('green', '推荐的专项审查项和检索词都已经有了'); return; } setDraft(r.next); flash('green', `已加入 ${r.added.length} 个审查项${r.termsAdded.length ? `，补充检索词：${r.termsAdded.join('、')}` : ''}。请试跑后发布。`); }}><Sparkles size={13} />补充推荐专项</button>}
              {canEdit && mod && <button className="rp-btn" onClick={() => { const it = emptyItem(mod.id, sel.subId); setDraft({ ...draft, items: [...draft.items, it] }); setOpen((o) => [...o, it.id]); }}><Plus size={13} />新增审查项</button>}
            </div>
            <div className="cl-items">
              {!items.length && <p className="rp-hint">这里还没有审查项。</p>}
              {items.map((i) => (
                <ItemCard key={i.id} item={i} modules={draft.modules} open={open.includes(i.id)} toggle={() => setOpen((o) => (o.includes(i.id) ? o.filter((x) => x !== i.id) : [...o, i.id]))}
                  onChange={setItem} onRemove={() => setDraft({ ...draft, items: draft.items.filter((x) => x.id !== i.id) })}
                  source={source} canEdit={canEdit} trial={trialOf(i)} unverified={unverified[i.id]} focusTrial={focusTrial?.id === i.id ? focusTrial.request : undefined} onTrialDone={onTrialDone} onApplyOps={(ops) => void apply(ops)} />
              ))}
            </div>
            {mod && <Deliverables m={mod} onChange={setModule} disabled={!canEdit} />}
          </div>
          {dock ? <Assistant source={source} cl={draft} focus={{ moduleId: mod?.id, itemId: open.find((id) => items.some((i) => i.id === id)) }} onApply={apply} onClose={() => setDock(false)} hasDraft={hasDraft} />
            : <button className="cl-dock-mini" title="打开规则助理" onClick={() => setDock(true)}><Bot size={16} /><ChevronsLeft size={13} /></button>}
        </div>
      )}
      {tab === 'pending' && (
        <div className="rp-body"><div className="cl-stack">
          <div className="rp-seg"><button className={lib ? '' : 'on'} onClick={() => setLib(false)}>待处理</button><button className={lib ? 'on' : ''} onClick={() => setLib(true)}>人工改判记录</button></div>
          {lib ? <LibraryPanel api={api} canEdit={canEdit} onChanged={() => void reload()} /> : <SuggestionsPanel api={api} canEdit={canEdit} version={L.version} onChanged={() => void reload()} />}
        </div></div>
      )}
      {tab === 'standards' && <div className="rp-body"><Standards rows={draft.standards} disabled={!canEdit} onChange={(s) => setDraft({ ...draft, standards: s })} /></div>}
      {tab === 'system' && <div className="rp-body cl-system">
        <RolesPanel cl={draft} disabled={!canEdit || !source.roleDict} legacy={!source.roleDict} onChange={(roles) => setDraft({ ...draft, roles })} />
        <RoleOwnersPanel api={api} roles={draft.roles} canEdit={canEdit} />
        <div className="rp-card cl-bidder-aliases">
          <label htmlFor="bidder-aliases"><b>我方在招标文件中的叫法</b></label>
          <p id="bidder-aliases-help" className="rp-hint">每行填写一个责任矩阵表头。发布后，找不到匹配列的矩阵条款会标为待确认。</p>
          <textarea id="bidder-aliases" aria-describedby="bidder-aliases-help" rows={7}
            disabled={!canEdit} value={(draft.bidderAliases ?? DEFAULT_BIDDER_ALIASES).join('\n')}
            onChange={(e) => setDraft({ ...draft, bidderAliases: e.target.value.split('\n') })}
            onBlur={(e) => {
              const bidderAliases = [...new Set(e.target.value.split('\n').map((alias) => alias.trim()).filter(Boolean))];
              setDraft((current) => current && { ...current, bidderAliases });
            }} />
        </div>
        <p className="rp-hint">系统内部规则：提示词、文件角色、章节、字段、解析参数等。日常不用改。</p><TenderRulesPage api={api} /></div>}

      {importAsk && (
        <div className="cl-modal-mask" onClick={() => setImportAsk(false)}>
          <div className="cl-modal" onClick={(e) => e.stopPropagation()}>
            <header><b>上传新版审查清单</b><button className="rp-icon" onClick={() => setImportAsk(false)}><X size={14} /></button></header>
            <p className="rp-hint">支持 Excel（按「导出」的格式）、Word、CSV、纯文本。导入结果先进暂存，检查、试跑后再发布；发布前都可以从历史版本恢复。</p>
            <div className="cl-choice">
              <button onClick={() => { importMode.current = 'merge'; setImportAsk(false); fileRef.current?.click(); }}>
                <b>合并</b><small>按模块 + 审查项名称对上的更新，新的加进来；文件里没有的审查项停用，不删除。</small>
              </button>
              <button onClick={() => { importMode.current = 'replace'; setImportAsk(false); fileRef.current?.click(); }}>
                <b>替换</b><small>以文件为准：文件里没有的审查项删除，没有审查项的模块也删除。适合整体换成新清单。</small>
              </button>
            </div>
          </div>
        </div>
      )}
      {history && (
        <div className="cl-modal-mask" onClick={() => setHistory(false)}>
          <div className="cl-modal is-wide" onClick={(e) => e.stopPropagation()}>
            <header><b>历史版本</b><button className="rp-icon" onClick={() => setHistory(false)}><X size={14} /></button></header>
            <VersionsPanel api={api} canEdit={canEdit} current={L.version} onChanged={() => void reload()} />
          </div>
        </div>
      )}
      {fullPicker && <TrialPicker source={source} onCancel={() => setFullPicker(false)} onStart={startFull}
        full={{ needed, all: draft.items.filter((i) => i.enabled).length, batchSize: Number(L.raw.judge?.batchSize) || 24, modelEnabled: !!L.model && !!L.raw.judge?.enabled }} />}
      {publishing && <PublishDialog L={L} draft={draft} changed={changed} trialOf={trialOf} dirty={dirty}
        onCancel={() => setPublishing(false)}
        onTrial={supportsFull ? () => { setPublishing(false); if (runningId) setFullPanel(true); else setFullPicker(true); } : undefined}
        onPublish={async (note, override) => {
          const rev = dirty || !L.draft ? await saveCurrent() : draftRev;
          const r = await source.publish(rev, note, override);
          setPublishing(false); await reload(); flash('green', `已发布为 v${r.version}，下次解析生效`);
        }} />}
    </div>
    </RolesCtx.Provider>
  );
}

// ---------- 左侧：模块 / 子类别 ----------
function ModuleNav({ cl, sel, setSel, canEdit, onChange, unverified }: { unverified: Record<string, string>; cl: Checklist; sel: { moduleId: string; subId?: string }; setSel: (s: { moduleId: string; subId?: string }) => void; canEdit: boolean; onChange: (c: Checklist) => void }) {
  const [adding, setAdding] = useState<string | null>(null); // 'module' 或模块编号（加子类别）
  const [name, setName] = useState('');
  const commit = () => {
    const n = name.trim();
    if (n && adding === 'module') { const m = newModule(n, cl.modules.length); onChange({ ...cl, modules: [...cl.modules, m] }); setSel({ moduleId: m.id }); }
    else if (n && adding) onChange({ ...cl, modules: cl.modules.map((m) => (m.id === adding ? { ...m, subcategories: [...m.subcategories, { id: uid('sc'), name: n }] } : m)) });
    setAdding(null); setName('');
  };
  const input = <input autoFocus className="cl-input cl-nav-input" value={name} placeholder="输入名称后回车" onChange={(e) => setName(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') { setAdding(null); setName(''); } }} />;
  return (
    <aside className="rp-card cl-nav">
      <div className="cl-nav-head"><small>模块 / 子类别</small><span className="rp-grow" />{canEdit && <button className="rp-icon cl-blue" title="新增模块" onClick={() => setAdding('module')}><Plus size={13} /></button>}</div>
      {[...cl.modules].sort((a, b) => a.order - b.order).map((m) => {
        const on = sel.moduleId === m.id;
        const moduleItems = cl.items.filter((i) => i.moduleId === m.id);
        const count = moduleItems.length;
        const pending = moduleItems.filter((i) => unverified[i.id]).length;
        return (
          <React.Fragment key={m.id}>
            <button className={'cl-nav-mod' + (on && !sel.subId ? ' on' : on ? ' in' : '')} onClick={() => setSel({ moduleId: m.id })}>
              {on ? <ChevronDown size={12} /> : <ChevronRight size={12} />}<b title={m.name}>{m.name}</b>{pending > 0 && <span className="cl-nav-flag" title={`${pending} 条强制发布后还没验证`}>{pending}</span>}<i>{count}</i>
            </button>
            {on && m.subcategories.map((s) => (
              <button key={s.id} className={'cl-nav-sub' + (sel.subId === s.id ? ' on' : '')} onClick={() => setSel({ moduleId: m.id, subId: s.id })}>
                <span>{s.name}</span><span className="rp-grow" /><i>{cl.items.filter((i) => i.moduleId === m.id && i.subcategoryId === s.id).length}</i>
              </button>
            ))}
            {on && canEdit && (adding === m.id ? <div className="cl-nav-sub">{input}</div> : <button className="cl-nav-sub cl-blue" onClick={() => setAdding(m.id)}><Plus size={11} />新增子类别</button>)}
          </React.Fragment>
        );
      })}
      {canEdit && (adding === 'module' ? <div className="cl-nav-add">{input}</div> : <button className="cl-nav-add" onClick={() => setAdding('module')}><Plus size={12} />新增模块</button>)}
    </aside>
  );
}

// ---------- 模块默认分工 ----------
function Defaults({ m, onChange, disabled }: { m: ChecklistModule; onChange: (m: ChecklistModule) => void; disabled: boolean }) {
  const set = (p: Partial<ChecklistModule['defaults']>) => onChange({ ...m, defaults: { ...m.defaults, ...p } });
  return (
    <div className="cl-defaults">
      <header><Users size={13} /><b>模块默认分工</b><small>审查项没有单独设置时，用这里的分工；工作项截止日按这里倒排</small></header>
      <div className="cl-fields">
        <label><small>默认主责人</small><RoleSelect value={m.defaults.owner} disabled={disabled} onChange={(v) => v && set({ owner: v })} /></label>
        <label><small>默认支持人</small><MultiRole value={m.defaults.supporters} disabled={disabled} onChange={(v) => set({ supporters: v })} /></label>
        <label><small>复核人</small><RoleSelect value={m.defaults.reviewer} disabled={disabled} onChange={(v) => v && set({ reviewer: v })} /></label>
        <label><small>默认完成时间</small>
          <span className="cl-input cl-days">投标截止前<input type="number" min={0} max={60} value={m.defaults.dueOffsetDays} disabled={disabled} onChange={(e) => set({ dueOffsetDays: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })} />天</span></label>
      </div>
    </div>
  );
}

// ---------- 一般交付物（兜底） ----------
function Deliverables({ m, onChange, disabled }: { m: ChecklistModule; onChange: (m: ChecklistModule) => void; disabled: boolean }) {
  const rows = m.deliverables;
  const set = (id: string, p: Partial<ChecklistModule['deliverables'][number]>) => {
    let next = rows.map((d) => (d.id === id ? { ...d, ...p } : d));
    // 承接只能有一个：把别的承接改成「有相关要求时带出」
    if (p.mode === 'carry') next = next.map((d) => (d.id !== id && d.mode === 'carry' ? { ...d, mode: 'when-related' as DeliverableMode } : d));
    onChange({ ...m, deliverables: next });
  };
  const carry = rows.filter((d) => d.mode === 'carry').length;
  return (
    <>
      <div className="cl-part-head"><span className="cl-no is-solid">2</span><b>一般交付物（兜底）</b><small>客户写了的按客户来，没写但照例要出的由这里补齐</small></div>
      <div className="cl-table">
        <div className="cl-tr cl-th"><span className="cl-grow">交付物</span><span style={{ width: 170 }}>带出方式</span><span style={{ width: 120 }}>负责</span><span style={{ width: 16 }} /></div>
        {rows.map((d) => (
          <div key={d.id} className="cl-tr">
            <input className="cl-input cl-grow" value={d.name} disabled={disabled} placeholder="交付物名称" onChange={(e) => set(d.id, { name: e.target.value })} />
            <Select<DeliverableMode> style={{ width: 170 }} value={d.mode} disabled={disabled} onChange={(v) => set(d.id, { mode: v })}
              options={(Object.keys(MODE_LABEL) as DeliverableMode[]).map((k) => ({ value: k, label: MODE_LABEL[k], hint: MODE_HINT[k], render: <span className={`rp-tag ${k === 'carry' ? 'is-purple' : k === 'always' ? 'is-green' : 'cl-tag-blue'}`}>{MODE_LABEL[k]}</span> }))} />
            <span style={{ width: 120 }}><RoleSelect value={d.owner} disabled={disabled} onChange={(v) => v && set(d.id, { owner: v })} /></span>
            {!disabled && !(d.mode === 'carry' && carry === 1) ? <button className="rp-icon" title="删除" onClick={() => onChange({ ...m, deliverables: rows.filter((x) => x.id !== d.id) })}><Trash2 size={13} /></button> : <span style={{ width: 16 }} />}
          </div>
        ))}
        {!disabled && <button className="cl-tr cl-add-row" onClick={() => onChange({ ...m, deliverables: [...rows, { id: uid('dl'), name: '', mode: carry ? 'when-related' : 'carry', owner: m.defaults.owner }] })}><Plus size={12} />添加交付物</button>}
      </div>
      <p className="cl-legend">{(Object.keys(MODE_LABEL) as DeliverableMode[]).map((k) => <span key={k}><b>{MODE_LABEL[k]}</b>：{MODE_HINT[k]}</span>)}</p>
      {carry !== 1 && <p className="rp-msg is-red">每个模块需要恰好一个「承接」交付物</p>}
    </>
  );
}

// ---------- 我方资质 ----------
const STD_LABEL: Record<StandardEntry['status'], string> = { have: '已具备', missing: '不具备', version: '版本不符' };
function Standards({ rows, onChange, disabled }: { rows: StandardEntry[]; onChange: (r: StandardEntry[]) => void; disabled: boolean }) {
  const set = (id: string, p: Partial<StandardEntry>) => onChange(rows.map((r) => (r.id === id ? { ...r, ...p } : r)));
  return (
    <div className="rp-card cl-main">
      <div className="cl-part-head"><b>我方资质</b><small>我方已有的认证和标准。解析时和标书要求的标准号比对，缺的标高风险。改动和审查清单一起暂存、发布</small></div>
      <div className="cl-table">
        <div className="cl-tr cl-th"><span style={{ width: 220 }}>标准 / 认证</span><span style={{ width: 120 }}>状态</span><span style={{ width: 140 }}>有效期至</span><span className="cl-grow">备注</span><span style={{ width: 16 }} /></div>
        {rows.map((r) => (
          <div key={r.id} className="cl-tr">
            <input className="cl-input" style={{ width: 220 }} value={r.code} disabled={disabled} onChange={(e) => set(r.id, { code: e.target.value })} />
            <Select<StandardEntry['status']> style={{ width: 120 }} value={r.status} disabled={disabled} onChange={(v) => set(r.id, { status: v })}
              options={(Object.keys(STD_LABEL) as StandardEntry['status'][]).map((k) => ({ value: k, label: STD_LABEL[k] }))} />
            <input className="cl-input" style={{ width: 140 }} type="date" value={r.expires || ''} disabled={disabled} onChange={(e) => set(r.id, { expires: e.target.value || undefined })} />
            <input className="cl-input cl-grow" value={r.note || ''} disabled={disabled} onChange={(e) => set(r.id, { note: e.target.value || undefined })} />
            {!disabled ? <button className="rp-icon" onClick={() => onChange(rows.filter((x) => x.id !== r.id))}><Trash2 size={13} /></button> : <span style={{ width: 16 }} />}
          </div>
        ))}
        {!disabled && <button className="cl-tr cl-add-row" onClick={() => onChange([...rows, { id: uid('std'), code: '', status: 'have' }])}><Plus size={12} />添加</button>}
      </div>
    </div>
  );
}

// ---------- 发布 ----------
function PublishDialog({ L, draft, changed, trialOf, dirty, onCancel, onTrial, onPublish }: {
  L: Loaded; draft: Checklist; changed: CkItem[]; trialOf: (i: CkItem) => TrialState; dirty: boolean;
  onCancel: () => void; onTrial?: () => void; onPublish: (note: string, override?: PublishOverride) => Promise<void>;
}) {
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [force, setForce] = useState(false);
  const [conflict, setConflict] = useState<PublishTrialConflict | null>(null);
  const problems = validate(draft);
  const untested = conflict?.missing ?? changed.filter((i) => ['stale', 'none'].includes(trialOf(i).status)).map((i) => i.id);
  const failed = conflict?.failed ?? changed.filter((i) => trialOf(i).status === 'failed').map((i) => i.id);
  const needsTrial = untested.length > 0;
  const needsReason = needsTrial ? force : failed.length > 0;
  const blocked = busy || problems.length > 0 || (needsTrial && (!L.isAdmin || !force || [...reason.trim()].length < 10))
    || (!needsTrial && needsReason && !reason.trim());
  const itemName = (id: string) => draft.items.find((i) => i.id === id)?.name || id;
  async function submit() {
    setBusy(true); setErr('');
    try {
      await onPublish(note, needsReason ? { reason: reason.trim(), ...(needsTrial ? { acceptUntrialed: true } : {}) } : undefined);
    } catch (e) {
      if (e instanceof PublishTrialConflict) setConflict(e);
      setErr((e as Error).message);
    } finally { setBusy(false); }
  }
  return (
    <div className="cl-modal-mask" onClick={busy ? undefined : onCancel}>
      <div className="cl-modal" onClick={(e) => e.stopPropagation()}>
        <header><b>发布为 v{L.version + 1}</b><button className="rp-icon" disabled={busy} onClick={onCancel}><X size={14} /></button></header>
        <p className="rp-hint">发布后下一次解析按新版本判断。{dirty ? '还没暂存的改动会先暂存。' : ''}</p>
        <div className="cl-pub-list">
          <b>试跑情况</b>
          {!needsTrial && !failed.length && <p className="rp-hint">全部审查项已试跑通过</p>}
          {needsTrial && <details><summary>还有 {untested.length} 条没有试跑</summary>
            <ul>{untested.map((id) => <li key={id}>{itemName(id)}</li>)}</ul>
          </details>}
          {failed.length > 0 && <><p className="rp-hint">有 {failed.length} 条试跑未通过</p>
            <ul>{failed.map((id) => <li key={id}>{itemName(id)}</li>)}</ul>
          </>}
        </div>
        {problems.map((p) => <p key={p} className="rp-msg is-red">{p}</p>)}
        {needsTrial && !L.isAdmin && <p className="rp-hint">需要管理员强制发布，或先完成全量试跑。</p>}
        {needsTrial && force && <p className="rp-hint">这些审查项会以未验证状态生效，可能导致拆解结果多了或漏了。</p>}
        {needsReason && <label className="cl-field"><small>{needsTrial ? '强制发布理由（至少 10 个字）' : '有审查项试跑没通过，仍要发布请写明理由'}</small>
          <textarea className="cl-input" value={reason} onChange={(e) => setReason(e.target.value)} />
        </label>}
        <label className="cl-field"><small>这一版改了什么（选填）</small><input className="cl-input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：质保年限红线改为 20 年" /></label>
        {err && <p className="rp-msg is-red">{err}</p>}
        <footer>
          <button className="rp-btn" onClick={onCancel} disabled={busy}>取消</button>
          {needsTrial && L.isAdmin && !force && <button className="rp-btn" onClick={() => setForce(true)}>强制发布</button>}
          {needsTrial && force && <button className="rp-btn" disabled={blocked} onClick={() => void submit()}>
            {busy && <Loader2 size={13} className="spin" />}确认强制发布
          </button>}
          {needsTrial && onTrial && <button className="rp-btn primary" disabled={busy} onClick={onTrial}><FlaskConical size={13} />先全量试跑</button>}
          {!needsTrial && <button className="rp-btn primary" disabled={blocked} onClick={() => void submit()}>
            {busy ? <Loader2 size={13} className="spin" /> : <Upload size={13} />}发布新版本
          </button>}
        </footer>
      </div>
    </div>
  );
}

// ---------- 规则助理 ----------
const QUICK: [string, string][] = [['新增一个审查项', '加一个审查项：'], ['改这条红线', '把这个审查项的红线改成：'], ['补全检索词', '帮我补全这个审查项的检索词']];
/** 角色字典（系统设置）。被引用的角色不能删；代码改了，引用处一起改 */
function RolesPanel({ cl, onChange, disabled, legacy }: { cl: Checklist; onChange: (r: RoleDef[]) => void; disabled: boolean; legacy: boolean }) {
  const [code, setCode] = useState('');
  const set = (k: number, p: Partial<RoleDef>) => onChange(cl.roles.map((r, j) => (j === k ? { ...r, ...p } : r)));
  const add = () => {
    const c = code.trim();
    if (!c || cl.roles.some((r) => r.code === c)) return;
    onChange([...cl.roles, { code: c, label: '' }]); setCode('');
  };
  return (
    <div className="rp-card cl-pad cl-roles">
      <div className="cl-part-head"><Users size={14} /><b>角色</b><small>审查项的主责人、支持人，模块默认分工都从这里选。被引用的角色不能删除。</small></div>
      {legacy && <p className="cl-banner">后端还没升级到角色字典，现在只能用这 6 个固定角色（BSD 即 BSPD）。升级后这里可以增删、改名。</p>}
      <table className="rp-table">
        <thead><tr><th style={{ width: 180 }}>代码</th><th>说明</th><th style={{ width: 90 }}>引用次数</th><th style={{ width: 40 }} /></tr></thead>
        <tbody>
          {cl.roles.map((r, k) => {
            const used = roleUsage(cl, r.code);
            return (
              <tr key={k}>
                <td><b>{r.code}</b></td>
                <td><input className="cl-input" value={r.label} disabled={disabled} placeholder="例如：财务" onChange={(e) => set(k, { label: e.target.value })} /></td>
                <td>{used || '—'}</td>
                <td>{!disabled && <button className="rp-icon" disabled={used > 0} title={used ? `有 ${used} 处在用，不能删除` : '删除'} onClick={() => onChange(cl.roles.filter((_, j) => j !== k))}><Trash2 size={13} /></button>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!disabled && <div className="cl-row"><input className="cl-input" style={{ width: 180 }} value={code} placeholder="新角色代码，如 FNC" onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} /><button className="rp-btn" disabled={!code.trim()} onClick={add}><Plus size={13} />添加角色</button></div>}
    </div>
  );
}

function Assistant({ source, cl, focus, onApply, onClose, hasDraft }: {
  source: ReturnType<typeof makeSource>; cl: Checklist; focus: { moduleId?: string; itemId?: string };
  onApply: (ops: ChecklistOp[]) => string[]; onClose: () => void; hasDraft: boolean;
}) {
  const [msgs, setMsgs] = useState<ChatMsg[]>([{ role: 'assistant', content: '我可以帮你新增或修改审查项。说清楚要审什么、什么情况算风险就行，改动先放进草稿。' }]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [msgs, busy]);
  const modName = cl.modules.find((m) => m.id === focus.moduleId)?.name;
  async function send(t: string) {
    const content = t.trim();
    if (!content || busy) return;
    const next: ChatMsg[] = [...msgs, { role: 'user', content }];
    setMsgs(next); setText(''); setBusy(true);
    try { const r = await source.assistant(next, cl, focus); setMsgs([...next, { role: 'assistant', content: r.reply, ops: r.ops }]); }
    catch (e) { setMsgs([...next, { role: 'assistant', content: `出错了：${(e as Error).message}` }]); }
    finally { setBusy(false); }
  }
  return (
    <aside className="cl-dock">
      <header><span className="cl-dock-logo"><Bot size={15} /></span><span className="cl-grow"><b>规则助理</b><small>AI · 可新增或修改审查项</small></span><button className="rp-icon" title="收起" onClick={onClose}><ChevronsRight size={14} /></button></header>
      <div className="cl-dock-ctx">
        <span className="rp-tag is-dark">当前：{modName || '全部'}</span>{hasDraft && <span className="rp-tag is-orange">有暂存改动</span>}
        <small>改动先进草稿，试跑通过后再发布</small>
      </div>
      <div className="cl-dock-quick">{QUICK.map(([q, t]) => <button key={q} onClick={() => setText(t)}>{q}</button>)}</div>
      <div className="cl-dock-body">
        {msgs.map((m, k) => m.role === 'user' ? <div key={k} className="cl-bubble-me">{m.content}</div> : (
          <div key={k} className="cl-bubble-ai">
            <small><Bot size={11} />规则助理</small>
            <p>{m.content}</p>
            {!!m.ops?.length && (
              <div className="cl-ops">
                {m.ops.map((o, j) => { const [k2, v] = describeOp(o, cl); return <div key={j}><span>{k2}</span><b>{v}</b></div>; })}
                <div className="cl-ops-act">
                  {m.applied ? <span className="rp-tag is-green">已应用到草稿</span> : <>
                    <button className="rp-btn primary cl-xs" onClick={() => { const skipped = onApply(m.ops!); setMsgs((all) => all.map((x, j) => (j === k ? { ...x, applied: true } : x))); if (!skipped.length) setText(''); }}>应用到草稿</button>
                    <button className="rp-btn cl-xs" onClick={() => setText('再改改：')}>再改改</button>
                  </>}
                </div>
              </div>
            )}
          </div>
        ))}
        {busy && <div className="cl-bubble-ai"><p><Loader2 size={12} className="spin" /> 正在想…</p></div>}
        <div ref={end} />
      </div>
      <div className="cl-dock-input">
        <textarea value={text} placeholder="说说要加什么审查项，或要怎么改现有的…" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(text); } }} />
        <button className="cl-send" disabled={!text.trim() || busy} onClick={() => void send(text)}><Send size={13} /></button>
        <small>AI 只改草稿，不会直接发布</small>
      </div>
    </aside>
  );
}

export type { Role };
