import React,{useEffect,useState} from 'react';
import {Bell,ChevronLeft,ChevronRight,LogOut,Menu,MoreHorizontal} from 'lucide-react';
import {CueAvatar} from './blocks';
import type {Ctx} from './context';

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
