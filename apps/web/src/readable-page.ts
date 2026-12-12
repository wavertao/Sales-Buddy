import { useLayoutEffect, useState } from 'react';

const PAGE_LIMIT = 6000;
const TITLE_LIMIT = 120;
const excluded = [
  'nav', '[role="navigation"]', '.sidebar', '.sb-sidebar', '.sb-drawer', '.sb-menu', '.mobile-bottom-nav',
  '.topbar', '.sb-topbar', '.sb-mhead', '.mobile-page-toolbar', '.login', '[hidden]', '[aria-hidden="true"]', '[inert]',
  'input', 'textarea', 'select', 'option', 'form', '[contenteditable]', '[role="textbox"]',
  '[role="alert"]', 'script', 'style', 'template', 'noscript', 'svg', 'canvas', 'iframe',
  'pre', '[data-sb-private]', '.draft-modal', '.composer', '.general-composer', '.sb-composer', '.ps-composer',
  '.sb-td-compose', '.sb-mtodo-compose',
].join(',');
const dialogSelector = '[role="dialog"], dialog[open], .modal-mask > .modal, .modal-mask > form';
const boundary = 'article,section,li,p,div,h1,h2,h3,h4,h5,h6,dt,dd,tr,br';
const sensitiveLabel = /密码|口令|密钥|令牌|访问凭证|身份证|银行卡|信用卡|手机号|联系电话|电子邮箱|邮箱地址|报价底价|保密|secret|password|api[ _-]?key|access[ _-]?token|authorization|private[ _-]?key|credential/i;

export type ReadablePage = { key: string; title: string; text: string; truncated: boolean };
type Scope = { key: string; root: Element; dialog: boolean; tabs: string };

export function publicText(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*/gi, '[已隐藏]')
    .replace(/\bBearer\s+[^\s,;]+/gi, '[已隐藏]')
    .replace(/(?:password|secret|api[ _-]?key|access[ _-]?token|密码|密钥|令牌)\s*[:=：]\s*[^\s,;，；]+/gi, '[已隐藏]')
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, '[已隐藏]')
    .replace(/\b(?:sk-[\w-]{10,}|gh[pousr]_[\w]{16,}|AKIA[A-Z0-9]{16})\b/g, '[已隐藏]')
    .replace(/\b(?:https?:\/\/|www\.)[^\s]+/gi, '[链接]')
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[已隐藏]')
    .replace(/\b\d{17}[\dX]\b/gi, '[已隐藏]')
    .replace(/(?:\+?86[ -]?)?\b1[3-9]\d[ -]?\d{4}[ -]?\d{4}\b/g, '[已隐藏]')
    .replace(/\b0\d{2,3}[- ]\d{7,8}\b/g, '[已隐藏]')
    .replace(/\s+/g, ' ').trim();
}

function rendered(element: Element): boolean {
  let child: Element | null = null;
  for (let current: Element | null = element; current; child = current, current = current.parentElement) {
    if (child && current.matches("details:not([open])") && child !== current.querySelector(":scope > summary")) return false;
    if (current.matches('[hidden],[aria-hidden="true"],[inert]')) return false;
    const style = getComputedStyle(current);
    if (style.display === 'none' || style.visibility !== 'visible' || style.opacity === '0' || style.contentVisibility === 'hidden') return false;
  }
  return true;
}

function visibleInline(element: Element): string {
  if (element.closest(excluded) || !rendered(element)) return '';
  return [...element.childNodes].map(node => node instanceof Element ? visibleInline(node) :
    node.nodeType === Node.TEXT_NODE ? node.textContent ?? '' : '').join('');
}

const selectedTabs = '[role="tab"][aria-selected="true"],[role="tablist"] [aria-pressed="true"]';

function pageScope(): Scope | undefined {
  const container = document.querySelector('[data-sb-readable-page]');
  if (!container) return;
  const name = container.getAttribute('data-sb-readable-page')?.toLowerCase() ?? '';
  const key = /^[a-z0-9][a-z0-9._-]{0,99}$/.test(name) ? name : 'workspace';
  const dialogs = [...document.querySelectorAll(dialogSelector)].filter(rendered);
  const dialog = dialogs.at(-1);
  const root = dialog ?? container.querySelector('.sb-main,.sb-mobile') ?? container;
  const tabs = [...root.querySelectorAll(selectedTabs)].map(visibleInline).join(' ');
  return { key: dialog ? key + ':dialog' : key, root, dialog: Boolean(dialog), tabs };
}

function collect(scope: Scope): ReadablePage {
  const { root } = scope;
  const pieces: string[] = [];
  let line = '';
  let length = 0;
  let truncated = false;

  function add(value: string) {
    if (truncated || sensitiveLabel.test(value)) return;
    const text = publicText(value);
    if (!text || pieces.at(-1) === text) return;
    const room = PAGE_LIMIT - length - (pieces.length ? 1 : 0);
    if (text.length > room) {
      if (room > 0) pieces.push(text.slice(0, room));
      truncated = true;
      return;
    }
    pieces.push(text);
    length += text.length + (pieces.length > 1 ? 1 : 0);
  }

  function flush() {
    add(line);
    line = '';
  }

  function walk(node: Node) {
    if (truncated) return;
    if (node.nodeType === Node.TEXT_NODE) {
      line += (node.textContent ?? '').replace(/\s+/g, ' ');
      return;
    }
    if (!(node instanceof Element) || node.matches(excluded) || !rendered(node)) return;
    if (node.matches('tr,dl > div,dd,dt')) {
      const label = node.matches('dd') ? node.previousElementSibling :
        node.matches('dt') ? node : node.querySelector('th,dt,label');
      if (label && sensitiveLabel.test(visibleInline(label))) return;
    }
    const block = node.matches(boundary);
    if (block) flush();
    const children = node.matches("details:not([open])") ? [node.querySelector(":scope > summary")].filter(child => child !== null) : node.childNodes;
    for (const child of children) walk(child);
    if (node.matches('td,th')) line += ' | ';
    if (block) flush();
  }

  const heading = [...root.querySelectorAll('h1,h2,[role="heading"]')]
    .find(element => !element.closest(excluded) && rendered(element));
  const label = scope.dialog ? root.getAttribute('aria-label') : undefined;
  const rawTitle = (heading ? visibleInline(heading) : '') || label || 'Sales Buddy 工作区';
  const visibleTitle = sensitiveLabel.test(rawTitle) ? 'Sales Buddy 工作区' : publicText(rawTitle) || 'Sales Buddy 工作区';
  const title = visibleTitle.slice(0, TITLE_LIMIT);

  if (!root.matches(excluded)) {
    for (const selected of root.querySelectorAll(selectedTabs)) {
      add(visibleInline(selected));
    }
    walk(root);
    flush();
  } else if (scope.dialog && !sensitiveLabel.test(title)) {
    add(title);
  }
  return { key: scope.key, title, text: pieces.join('\n'), truncated: truncated || visibleTitle.length > TITLE_LIMIT };
}

export function useReadablePage(enabled: boolean, userId: string, route: string) {
  const [view, setView] = useState<{ userId: string; route: string; page?: ReadablePage; dialog: boolean }>();
  useLayoutEffect(() => {
    if (!enabled || !userId) return;
    let scope = pageScope();
    let timer: number | undefined;
    let deadline: number | undefined;
    const publish = () => {
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
      timer = deadline = undefined;
      if (!scope) return;
      const page = collect(scope);
      setView(old => old?.userId === userId && old.route === route && old.dialog === scope?.dialog &&
        old.page?.key === page.key && old.page.title === page.title && old.page.text === page.text &&
        old.page.truncated === page.truncated ? old : { userId, route, page, dialog: scope!.dialog });
    };
    const clear = () => setView({ userId, route, dialog: scope?.dialog ?? false });
    const update = () => {
      const next = pageScope();
      if (next?.key !== scope?.key || next?.root !== scope?.root || next?.tabs !== scope?.tabs) {
        scope = next;
        clear();
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(publish, 100);
      deadline ??= window.setTimeout(publish, 400);
    };
    clear();
    const observer = new MutationObserver(update);
    observer.observe(document.body, {
      childList: true, subtree: true, characterData: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'aria-selected', 'aria-pressed', 'inert', 'open', 'data-sb-readable-page'],
    });
    window.addEventListener('resize', update);
    update();
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', update);
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
    };
  }, [enabled, userId, route]);

  return view?.userId === userId && view.route === route ? view : undefined;
}
