import {useEffect,useState} from 'react';
import type {Any} from './types';

export type Ctx = {
  api: Any; user: Any; token: string;
  page: string; setPage: (p: string) => void; goBack: () => void;
  crmTab: string; setCrmTab: (t: string) => void;
  goalTab: string; setGoalTab: (t: string) => void;
  openChat: (id: string, title?: string, quote?: Any) => void;
  openLegacy: (p: string) => void;
  openRecord: (r: Any) => void;
  openDrawer: () => void;
  openMenu: () => void;
  toast: (t: string) => void;
  notify: (t: string) => void;
  chatId: string | null; chatTitle: string; quote: Any;
  closeChat: () => void;
};

export function useIsMobile(maxWidth = 900) {
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia(`(max-width: ${maxWidth}px)`).matches);
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${maxWidth}px)`);
    const on = () => setMobile(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [maxWidth]);
  return mobile;
}

export function useCueActions(api: Any, refresh: () => void, openChat: (id: string, title?: string, quote?: Any) => void, showError: (message: string) => void) {
  const [busy, setBusy] = useState('');
  async function feedback(cue: Any, value: 'like' | 'dislike') {
    if (busy) return;
    setBusy(cue.id);
    try {
      await api('/magic-cues/' + cue.id, {method: 'PATCH', body: {feedback: cue.feedback === value ? null : value}});
      refresh();
    } catch (error: Any) {
      showError(error.message || '操作失败，请重试');
    } finally { setBusy(''); }
  }
  async function complete(cue: Any) {
    if (busy) return;
    setBusy(cue.id);
    try {
      await api('/magic-cues/' + cue.id, {method: 'PATCH', body: {status: cue.status === 'completed' ? 'in_progress' : 'completed'}});
      refresh();
    } catch (error: Any) {
      showError(error.message || '操作失败，请重试');
    } finally { setBusy(''); }
  }
  async function discuss(cue: Any) {
    if (busy) return;
    setBusy(cue.id);
    try {
      const result = await api('/magic-cues/' + cue.id + '/conversation', {method: 'POST', body: {}});
      const id = result?.conversation?.id || result?.id;
      if (id) openChat(id, cue.title, {title: cue.title});
    } catch (error: Any) {
      showError(error.message || '操作失败，请重试');
    } finally { setBusy(''); }
  }
  return {busy, feedback, complete, discuss};
}
