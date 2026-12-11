import {useEffect,useMemo,useRef,useState} from 'react';
import type {Any} from './types';

export const DAY_MS = 86400000;

export function dayKey(v?: string | null) { return (v || '').slice(0, 10); }
export function todayKey() { return new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); }

export function relTime(v?: string | null, now = Date.now()) {
  if (!v) return '';
  const t = Date.parse(v);
  if (Number.isNaN(t)) return '';
  const diff = Math.max(0, now - t);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return mins + '分钟前';
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + '小时前';
  const days = Math.floor(hours / 24);
  if (days < 8) return days + '天';
  const d = new Date(t);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 会话列表的相对时间：刚刚 / N分钟前 / N小时前 / 昨天 / N天前（不再换成月日） */
export function listTime(v?: string | null, now = Date.now()) {
  if (!v) return '';
  const t = Date.parse(v);
  if (Number.isNaN(t)) return '';
  const mins = Math.floor(Math.max(0, now - t) / 60000);
  if (mins < 1) return '刚刚';
  if (mins < 60) return mins + '分钟前';
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + '小时前';
  const days = Math.floor(hours / 24);
  return days === 1 ? '昨天' : days + '天前';
}

export function clock(v?: string | null) {
  if (!v) return '';
  const t = Date.parse(v);
  if (Number.isNaN(t)) return '';
  return new Date(t).toLocaleTimeString('zh-CN', {timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false});
}

export function stamp(v?: string | null) {
  if (!v) return '';
  const t = Date.parse(v);
  if (Number.isNaN(t)) return '';
  return new Date(t).toLocaleString('zh-CN', {timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false});
}

export function dueLabel(v?: string | null) {
  if (!v) return '未设置';
  const t = Date.parse(v);
  if (Number.isNaN(t)) return '未设置';
  const d = new Date(t + 8 * 3600e3);
  const day = d.toISOString().slice(0, 10);
  const today = todayKey();
  const tomorrow = new Date(Date.parse(today + 'T00:00:00Z') + DAY_MS).toISOString().slice(0, 10);
  const prefix = day === today ? '今天' : day === tomorrow ? '明天' : day.slice(5);
  return prefix + ' ' + clock(v);
}

export function initials(name?: string | null) { return (name || '?').trim().charAt(0); }

const AVATARS = ['#4F6CF7', '#FF9500', '#34C759', '#8B5CF6', '#FF3B30', '#0EA5E9'];
export function avatarColor(key: string) {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 9973;
  return AVATARS[h % AVATARS.length];
}

export function typeLabel(t: string) {
  return ({customer: '客户', lead: '线索', opportunity: '商机', activity: '商务活动', task: '待办', contact: '联系人'} as Any)[t] || t;
}

export const CUE_KIND: Record<string, string> = {
  critical_task_overdue: 'overdue',
  task_overdue: 'overdue',
  opportunity_stalled: 'opportunity',
  lead_overdue: 'lead',
  lead_stale: 'lead',
  customer_no_response: 'customer',
  approval_timeout: 'approval',
  activity_upcoming: 'activity',
  opportunity_progress: 'opportunity',
};
export function cueKind(cue: Any): string {
  return CUE_KIND[cue?.scenario] || (cue?.scope?.objectType === 'lead' ? 'lead' : cue?.scope?.objectType === 'opportunity' ? 'opportunity' : cue?.scope?.objectType === 'customer' ? 'customer' : 'task');
}

export function useQuery<T>(load: () => Promise<T>, deps: Any[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);
  useEffect(() => {
    const id = ++seq.current;
    setLoading(true);
    setError('');
    load().then(v => { if (id === seq.current) { setData(v); setLoading(false); } })
      .catch((e: Error) => { if (id === seq.current) { setError(e.message || '加载失败'); setLoading(false); } });
    return () => { seq.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  const reload = () => setTick(t => t + 1);
  return {data: data as Any, setData, error, loading, reload};
}

export function weekdayCN(d: Date) { return '日一二三四五六'[d.getDay()]; }

export function useNow(interval = 60000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), interval); return () => clearInterval(t); }, [interval]);
  return now;
}
