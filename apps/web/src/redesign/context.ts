import {useEffect,useState} from 'react';
import type {Any} from './types';

export type Ctx = {
  api: Any; user: Any; token: string;
  page: string; setPage: (p: string) => void;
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

export function useIsMobile() {
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 900px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 900px)');
    const on = () => setMobile(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return mobile;
}

export function useCueActions(api: Any, refresh: () => void, openChat: (id: string, title?: string, quote?: Any) => void) {
  const [busy, setBusy] = useState('');
  async function feedback(cue: Any, value: 'like' | 'dislike') {
    if (busy) return;
    setBusy(cue.id);
    try {
      await api('/magic-cues/' + cue.id, {method: 'PATCH', body: {feedback: cue.feedback === value ? null : value}});
      refresh();
    } finally { setBusy(''); }
  }
  async function complete(cue: Any) {
    if (busy) return;
    setBusy(cue.id);
    try {
      await api('/magic-cues/' + cue.id, {method: 'PATCH', body: {status: cue.status === 'completed' ? 'in_progress' : 'completed'}});
      refresh();
    } finally { setBusy(''); }
  }
  async function discuss(cue: Any) {
    if (busy) return;
    setBusy(cue.id);
    try {
      const result = await api('/magic-cues/' + cue.id + '/conversation', {method: 'POST', body: {}});
      const id = result?.conversation?.id || result?.id;
      if (id) openChat(id, cue.title, {title: cue.title});
    } finally { setBusy(''); }
  }
  return {busy, feedback, complete, discuss};
}
