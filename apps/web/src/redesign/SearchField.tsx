import React, {useRef} from 'react';
import {Search} from 'lucide-react';

/**
 * 统一搜索框（页内筛选类）。
 *
 * 结构固定：图标 15 + 输入框 + 快捷键提示 kbd；外观由 `.sb-search` 提供基础样式，
 * 各页面只通过 `className` 覆盖宽度/高度等尺寸，不要再重写边框、底色、圆角。
 *
 * ```tsx
 * <SbSearch fieldClassName="sb-home-todos-search" width={327} height={40} label="搜索待办" />
 * ```
 */
export type SbSearchProps = {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** 无障碍名称，如「搜索待办」 */
  label: string;
  /** 追加到 root 的类名，用于页面级尺寸微调 */
  fieldClassName?: string;
  /** 明确指定宽度（px）；不传则填满父容器 */
  width?: number | string;
  /** 明确指定高度（px），默认 40 */
  height?: number;
  /** 是否显示 ⌘K / Ctrl+K 提示 */
  shortcut?: boolean;
  onEnter?: () => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  disabled?: boolean;
};

export function shortcutLabel() {
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform);
  return mac ? '⌘ K' : 'Ctrl K';
}

export function SbSearch({
  value, onChange, placeholder, label, fieldClassName, width, height = 40, shortcut = true, onEnter, inputRef, disabled,
}: SbSearchProps) {
  const localRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? localRef;
  const style: React.CSSProperties = {};
  if (width !== undefined) style.width = typeof width === 'number' ? width + 'px' : width;
  if (height !== 40) style.height = height + 'px';
  return <label className={['sb-search', fieldClassName].filter(Boolean).join(' ')} style={style}>
    <Search size={15} aria-hidden="true"/>
    <input
      ref={ref}
      type="search"
      aria-label={label}
      aria-keyshortcuts={shortcut ? 'Meta+K Control+K' : undefined}
      placeholder={placeholder}
      value={value}
      disabled={disabled}
      onChange={event => onChange(event.target.value)}
      onKeyDown={event => { if (event.key === 'Enter' && onEnter) onEnter(); }}
    />
    {shortcut && <kbd aria-hidden="true">{shortcutLabel()}</kbd>}
  </label>;
}