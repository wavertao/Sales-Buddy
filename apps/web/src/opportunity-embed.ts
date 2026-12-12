import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { publicText, useReadablePage, type ReadablePage } from './readable-page';

const parentOrigins = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
]);

type Opportunity = {
  id: string;
  name: string;
  stage?: string;
  description?: string;
  customerId?: string;
  amount?: number;
  probability?: number;
  expectedCloseDate?: string;
};

type Snapshot = {
  kind: 'list' | 'detail' | 'page' | 'loading' | 'unavailable';
  page?: ReadablePage;
  userId: string;
  records: Opportunity[];
  total?: number;
  query?: string;
};

export type ListResult = {
  kind: 'list' | 'loading' | 'unavailable';
  query: string;
  data?: unknown;
};

export type DetailResult = {
  kind: 'detail' | 'loading' | 'unavailable';
  id: string;
  data?: unknown;
};

function fields(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object'
    ? value as Record<string, unknown>
    : undefined;
}

function opportunity(value: unknown): Opportunity | undefined {
  const row = fields(value);
  if (row?.type !== 'opportunity' || typeof row.id !== 'string' || !row.id ||
      typeof row.name !== 'string' || !row.name) return;
  const allowed: Opportunity = { id: row.id, name: publicText(row.name).slice(0, 160) };
  const textLimits = { stage: 64, description: 800, customerId: 128, expectedCloseDate: 40 };
  for (const key of ['stage', 'description', 'customerId', 'expectedCloseDate'] as const) {
    const text = row[key];
    if (typeof text === 'string') allowed[key] = publicText(text).slice(0, textLimits[key]);
  }
  for (const key of ['amount', 'probability'] as const) {
    const number = row[key];
    if (typeof number === 'number' && Number.isFinite(number)) allowed[key] = number;
  }
  return allowed;
}

export function useOpportunityEmbed(
  enabled: boolean,
  opportunityPage: boolean,
  userId: string,
  route: string,
  detail: { id: string; type: string } | null,
  setDetail: (record: (Opportunity & { type: 'opportunity' }) | null) => void,
) {
  const view = useReadablePage(enabled, userId, route);
  const [reloadKey, setReloadKey] = useState(0);
  const [list, setList] = useState<Snapshot>();
  const [entity, setEntity] = useState<{ id: string; page: Snapshot }>();
  const connection = useRef<{ origin: string; nonce: string } | undefined>(undefined);
  const onListResult = useCallback(({ kind, data, query }: ListResult) => {
    const response = fields(data);
    const records = kind === 'list' && Array.isArray(response?.records)
      ? response.records.slice(0, 30).flatMap(row => {
        const allowed = opportunity(row);
        return allowed ? [allowed] : [];
      })
      : [];
    const total = response?.total;
    setList({ kind, userId, records, query: publicText(query).slice(0, 160),
      ...(kind === 'list' && typeof total === 'number' && Number.isFinite(total) && total >= 0 ? { total } : {}),
    });
  }, [userId]);
  const onDetailResult = useCallback(({ kind, data, id }: DetailResult) => {
    const record = opportunity(fields(data)?.record);
    const validated = kind === 'detail' && record?.id === id ? record : undefined;
    setEntity({ id, page: {
      kind: validated ? 'detail' : kind === 'loading' ? 'loading' : 'unavailable',
      userId,
      records: validated ? [validated] : [],
    } });
  }, [userId]);

  const empty = (kind: 'loading' | 'unavailable'): Snapshot => ({ kind, userId, records: [] });
  const generic = (): Snapshot => view?.page
    ? { kind: 'page', userId, records: [], page: view.page }
    : empty('loading');
  let snapshot: Snapshot;
  if (!enabled || !userId) snapshot = empty('unavailable');
  else if (!opportunityPage || (detail && detail.type !== 'opportunity') || (view?.dialog && !detail)) snapshot = generic();
  else {
    const structured = detail
      ? entity?.id === detail.id && entity.page.userId === userId ? entity.page : undefined
      : list?.userId === userId ? list : undefined;
    snapshot = structured && view?.page ? { ...structured, page: view.page } : empty('loading');
  }

  const latest = useRef({ enabled, opportunityPage, snapshot, detail, setDetail });
  const lastSent = useRef('');
  useLayoutEffect(() => {
    // Keep only data from the current view in the message path.
    latest.current = { enabled, opportunityPage, snapshot, detail, setDetail };
    const peer = connection.current;
    const serialized = JSON.stringify(snapshot);
    if (peer && serialized !== lastSent.current) {
      lastSent.current = serialized;
      window.parent.postMessage({ type: 'sb:page', nonce: peer.nonce, snapshot }, peer.origin);
    }
  }, [enabled, opportunityPage, snapshot, detail, setDetail]);

  useEffect(() => {
    if (!enabled) return;
    const sendUnavailable = () => {
      const peer = connection.current;
      if (peer) window.parent.postMessage({
        type: 'sb:page', nonce: peer.nonce,
        snapshot: { kind: 'unavailable', userId: latest.current.snapshot.userId, records: [] },
      }, peer.origin);
    };
    function receive(event: MessageEvent<unknown>) {
      if (event.source !== window.parent || !parentOrigins.has(event.origin)) return;
      const message = fields(event.data);
      if (!message || typeof message.nonce !== 'string' || !message.nonce ||
          message.nonce.length > 256 || !latest.current.enabled) return;

      const state = latest.current;
      if (message.type === 'sb:connect') {
        connection.current = { origin: event.origin, nonce: message.nonce };
        lastSent.current = JSON.stringify(state.snapshot);
        window.parent.postMessage({ type: 'sb:page', nonce: message.nonce, snapshot: state.snapshot }, event.origin);
        return;
      }
      const peer = connection.current;
      if (message.type !== 'sb:action' || peer?.nonce !== message.nonce ||
          peer.origin !== event.origin || !state.snapshot.userId || !state.opportunityPage ||
          state.snapshot.kind === 'page') return;
      if (message.name === 'reload') {
        if (state.detail && state.detail.type !== 'opportunity') return;
        if (state.detail) setEntity(undefined);
        else setList(undefined);
        setReloadKey(revision => revision + 1);
      } else if (message.name === 'back') {
        if (state.detail) {
          setEntity(undefined);
          state.setDetail(null);
        }
      } else if (message.name === 'openOpportunity' && state.snapshot.kind === 'list' && typeof message.id === 'string') {
        const record = state.snapshot.records.find(row => row.id === message.id);
        if (record) {
          setEntity(undefined);
          state.setDetail({ ...record, type: 'opportunity' });
        }
      }
    }
    window.addEventListener('message', receive);
    window.addEventListener('pagehide', sendUnavailable);
    return () => {
      window.removeEventListener('message', receive);
      window.removeEventListener('pagehide', sendUnavailable);
      connection.current = undefined;
    };
  }, [enabled]);

  function selectDetail(record: Parameters<typeof setDetail>[0]) {
    if (enabled) setEntity(undefined);
    setDetail(record);
  }

  return { reloadKey, onListResult, onDetailResult, selectDetail };
}
