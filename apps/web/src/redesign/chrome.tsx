import React,{useEffect,useState} from 'react';
import {Bell,ChevronLeft,ChevronRight,LogOut,Menu,MoreHorizontal,Search,Settings} from 'lucide-react';
import {CueAvatar} from './blocks';
import type {Ctx} from './context';

type PcSubpageHeaderProps = {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
  onBack: () => void;
  onNotifications: () => void;
  onMore: () => void;
};

export function PcSubpageHeader({title, description, actions, className, onBack, onNotifications, onMore}: PcSubpageHeaderProps) {
  return <header className={['sb-pcheader', 'sb-pc-subheader', className].filter(Boolean).join(' ')}>
    <div className="l">
      <button type="button" className="sb-icon-btn" aria-label="返回" onClick={onBack}><ChevronLeft size={18}/></button>
      <h1>{title}</h1>
      {description && <span className="desc">{description}</span>}
    </div>
    <div className="r">
      {actions}
      <button type="button" className="sb-icon-btn" aria-label="通知" onClick={onNotifications}><Bell size={18}/></button>
      <button type="button" className="sb-icon-btn" aria-label="更多" onClick={onMore}><MoreHorizontal size={18}/></button>
    </div>
  </header>;
}

export function PcPageHeader({ctx, ...props}: Omit<PcSubpageHeaderProps, 'onBack' | 'onNotifications' | 'onMore'> & {ctx: Ctx}) {
  return <PcSubpageHeader {...props} onBack={ctx.goBack} onNotifications={() => ctx.setPage('notify')} onMore={ctx.openMenu}/>;
}

export function PcWorkspaceMenu({onClose, onKnowledge, onSettings, onLogout}: {
  onClose: () => void;
  onKnowledge: () => void;
  onSettings: () => void;
  onLogout: () => void;
}) {
  useEffect(() => {
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [onClose]);
  return <>
    <div className="sb-overlay" onClick={onClose}/>
    <div className="sb-menu sb-desktop-menu" role="group" aria-label="更多操作">
      <button onClick={() => { onClose(); onKnowledge(); }}><Search size={15}/>搜索知识库</button>
      <button onClick={() => { onClose(); onSettings(); }}><Settings size={15}/>设置</button>
      <button className="danger" onClick={() => { onClose(); onLogout(); }}><LogOut size={15}/>退出纵横</button>
    </div>
  </>;
}

export function MobileStatusBar() {
  const [now, setNow] = useState(new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t); }, []);
  return <div className="sb-statusbar">
    <b>{now.toLocaleTimeString('zh-CN', {hour: '2-digit', minute: '2-digit', hour12: false})}</b>
    <span>●●● ▮</span>
  </div>;
}

export function MobileHeader({ctx, title, small, back}: {ctx: Ctx; title: string; small?: boolean; back?: string}) {
  return <div className="sb-mheader">
    <div className="grp">
      <button className="sb-icon-btn is-bg" aria-label="打开菜单" onClick={ctx.openDrawer}><Menu size={18}/></button>
      {back && <button className="sb-icon-btn is-bg" aria-label="返回" onClick={() => ctx.setPage(back)}><ChevronLeft size={18}/></button>}
    </div>
    <div className={'title' + (small ? ' small' : '')}>{title}</div>
    <div className="grp">
      <button className="sb-icon-btn is-bg" aria-label="通知" onClick={() => ctx.setPage('notify')}><Bell size={18}/></button>
      {back
        ? <button className="sb-icon-btn is-bg" aria-label="更多" onClick={ctx.openMenu}><MoreHorizontal size={18}/></button>
        : <button className="sb-icon-btn is-bg" aria-label="退出" onClick={() => ctx.openLegacy('logout')}><LogOut size={18}/></button>}
    </div>
  </div>;
}

export function MobileHomeHeader({ctx}: {ctx: Ctx}) {
  return <div className="sb-mheader">
    <div className="grp">
      <button className="sb-icon-btn is-bg" aria-label="打开菜单" onClick={ctx.openDrawer}><Menu size={18}/></button>
    </div>
    <div className="sb-identity">
      <CueAvatar size={40}/>
      <span className="name">小Cue</span>
    </div>
    <div className="grp">
      <button className="sb-icon-btn is-bg" aria-label="通知" onClick={() => ctx.setPage('notify')}><Bell size={18}/></button>
      <button className="sb-icon-btn is-bg" aria-label="退出" onClick={() => ctx.openLegacy('logout')}><LogOut size={18}/></button>
    </div>
  </div>;
}

export function SparkLine({children}: {children: React.ReactNode}) {
  return <span style={{display: 'inline-flex', alignItems: 'center', gap: 4}}>{children}</span>;
}
