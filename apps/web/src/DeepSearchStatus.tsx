import React, { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import './deep-search-status.css';

export function DeepSearchStatus() {
  const [startedAt] = useState(Date.now);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const interval = window.setInterval(() => {
      setElapsed(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(interval);
  }, [startedAt]);

  const minutes = Math.floor(elapsed / 60);
  const seconds = elapsed % 60;
  return <>
    <div className="deep-search-status" role="status" aria-label="深度思考中">
      <img src="/sales-buddy-thinking.svg" alt="" width={18} height={18}/>
      <span aria-hidden="true">深度思考中，用时 {minutes > 0 && `${minutes} 分 `}{seconds} 秒 ···</span>
    </div>
    <div className="assistant-label deep-search-mobile"><LoaderCircle size={15} className="spin"/> 正在整理回答</div>
  </>;
}
