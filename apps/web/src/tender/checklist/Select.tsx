import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, X } from 'lucide-react';

/**
 * 自绘下拉框（单选 / 多选），不用浏览器原生 select。
 * 菜单挂到 body 上并按触发框定位，避免被表格的 overflow:hidden 裁掉。
 * 多选：点标签上的 × 删除，点空白处打开下拉。
 */
export type Option<T extends string> = { value: T; label: string; hint?: string; render?: React.ReactNode };

function useMenu(disabled?: boolean) {
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const place = () => box.current && setRect(box.current.getBoundingClientRect());
  useLayoutEffect(() => { if (open) place(); }, [open]);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { const t = e.target as Node; if (!box.current?.contains(t) && !menu.current?.contains(t)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('mousedown', down); window.removeEventListener('keydown', key); window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  }, [open]);
  const toggle = () => !disabled && setOpen((o) => !o);
  return { open, setOpen, rect, box, menu, toggle };
}

function Menu({ rect, menuRef, children }: { rect: DOMRect | null; menuRef: React.RefObject<HTMLDivElement | null>; children: React.ReactNode }) {
  if (!rect) return null;
  const below = window.innerHeight - rect.bottom;
  const up = below < 240 && rect.top > below;
  const style: React.CSSProperties = { left: rect.left, minWidth: rect.width, ...(up ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }) };
  return createPortal(<div ref={menuRef} className="cl-menu" style={style}>{children}</div>, document.body);
}

export function Select<T extends string>({ value, options, onChange, placeholder, disabled, className, style }: {
  value: T | ''; options: Option<T>[]; onChange: (v: T) => void; placeholder?: string; disabled?: boolean; className?: string; style?: React.CSSProperties;
}) {
  const m = useMenu(disabled);
  const cur = options.find((o) => o.value === value);
  return (
    <div ref={m.box} className={'cl-input cl-select' + (m.open ? ' is-open' : '') + (disabled ? ' is-disabled' : '') + (className ? ' ' + className : '')} style={style}
      tabIndex={disabled ? -1 : 0} onClick={m.toggle} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); m.toggle(); } }}>
      <span className="cl-select-value">{cur ? cur.render ?? cur.label : <span className="cl-placeholder">{placeholder || '请选择'}</span>}</span>
      {!disabled && <ChevronDown size={12} className="cl-select-arrow" />}
      {m.open && (
        <Menu rect={m.rect} menuRef={m.menu}>
          {options.map((o) => (
            <button key={o.value} className={'cl-menu-item' + (o.value === value ? ' on' : '')} onMouseDown={(e) => e.preventDefault()} onClick={(e) => { e.stopPropagation(); onChange(o.value); m.setOpen(false); }}>
              <span className="cl-menu-label">{o.render ?? o.label}{o.hint && <small>{o.hint}</small>}</span>
              {o.value === value && <Check size={12} />}
            </button>
          ))}
        </Menu>
      )}
    </div>
  );
}

export function MultiSelect<T extends string>({ value, options, onChange, placeholder, disabled }: {
  value: T[]; options: Option<T>[]; onChange: (v: T[]) => void; placeholder?: string; disabled?: boolean;
}) {
  const m = useMenu(disabled);
  const label = (v: T) => options.find((o) => o.value === v)?.label.split(' ')[0] || v;
  return (
    <div ref={m.box} className={'cl-input cl-select cl-multi' + (m.open ? ' is-open' : '') + (disabled ? ' is-disabled' : '')}
      tabIndex={disabled ? -1 : 0} onClick={m.toggle} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); m.toggle(); } }}>
      <span className="cl-select-value">
        {value.map((v) => (
          <span key={v} className="cl-chip">{label(v)}
            {!disabled && <button className="cl-x" title="删除" onMouseDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onChange(value.filter((x) => x !== v)); }}><X size={10} /></button>}
          </span>
        ))}
        {!value.length && <span className="cl-placeholder">{placeholder || '请选择'}</span>}
      </span>
      {!disabled && <ChevronDown size={12} className="cl-select-arrow" />}
      {m.open && (
        <Menu rect={m.rect} menuRef={m.menu}>
          {options.map((o) => {
            const on = value.includes(o.value);
            return (
              <button key={o.value} className={'cl-menu-item' + (on ? ' on' : '')} onMouseDown={(e) => e.preventDefault()} onClick={(e) => { e.stopPropagation(); onChange(on ? value.filter((x) => x !== o.value) : [...value, o.value]); }}>
                <span className={'cl-check' + (on ? ' on' : '')}>{on && <Check size={10} />}</span>
                <span className="cl-menu-label">{o.render ?? o.label}</span>
              </button>
            );
          })}
        </Menu>
      )}
    </div>
  );
}
