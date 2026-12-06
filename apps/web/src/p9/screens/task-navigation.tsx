import React, { useLayoutEffect, useRef } from 'react';
import { useP9 } from '../store';
import { ProjectTodos } from './todos';
import type { DeliveryEditor } from './delivery';

type Section = 'docs' | 'todos';
type Entry = {
  section: Section; row: string; button: HTMLButtonElement;
  scroll: { element: Element; top: number; left: number }[];
};

export function TaskNavigation({section,editor,children}: {
  section: Section; editor: DeliveryEditor; children: React.ReactNode;
}) {
  const {todoId,setTodoId,setTab,roomTaskOrigin} = useP9();
  const root = useRef<HTMLDivElement>(null);
  const entry = useRef<Entry | null>(null);
  const returning = useRef(false);
  const fromRoom = !!todoId && roomTaskOrigin.current?.id === todoId;
  const fromDocs = !!todoId && entry.current?.section === 'docs';

  function remember(event: React.MouseEvent) {
    if (todoId) return;
    const button = (event.target as Element).closest('button');
    const row = button?.closest<HTMLElement>('[data-task-row]')?.dataset.taskRow;
    if (!button || !row) return;
    const scroll: Entry['scroll'] = [];
    for (let element: Element | null = button.parentElement; element; element = element.parentElement) {
      if (element === document.scrollingElement || element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth) {
        scroll.push({element,top:element.scrollTop,left:element.scrollLeft});
      }
    }
    entry.current = {section,row,button,scroll};
  }

  function back() {
    if (fromRoom) {
      const origin = roomTaskOrigin.current;
      setTab('cockpit');
      roomTaskOrigin.current = origin;
      return;
    }
    returning.current = true;
    if (fromDocs) setTab('docs');
    else setTodoId(null);
  }

  useLayoutEffect(()=>{
    const saved = entry.current;
    if (todoId) {
      // Only scroll the page containing the detail; the hidden split pane keeps its own offset.
      const page = root.current?.closest('.p9-body') || document.scrollingElement;
      if (page) page.scrollTop = 0;
      return;
    }
    if (returning.current && saved && section===saved.section) {
      const row = root.current?.querySelector('[data-task-row="'+CSS.escape(saved.row)+'"]');
      const button = saved.button.isConnected ? saved.button : row?.querySelector<HTMLButtonElement>('.'+CSS.escape(saved.button.classList[0]));
      button?.focus({preventScroll:true});
      for (const {element,top,left} of saved.scroll) {
        if (element.isConnected) {element.scrollTop=top; element.scrollLeft=left;}
      }
    }
    returning.current=false;
    entry.current=null;
  },[section,todoId]);

  return <div ref={root} onClickCapture={remember}>
    {(section==='docs' || fromDocs) && <div hidden={section!=='docs'}>{children}</div>}
    {section==='todos' && <ProjectTodos editor={editor} onBack={back} backLabel={fromRoom?'作战室':fromDocs?'标书拆解':'待办与澄清'}/>}
  </div>;
}
