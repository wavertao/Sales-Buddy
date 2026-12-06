import React from 'react';
import { LiveDocs } from './docs-live';
import { Delivery } from './delivery';
import { TaskNavigation } from './task-navigation';

export function TaskPages({section}: {section:'docs'|'todos'}) {
  return <Delivery mode="tasks" renderDocs={editor=><TaskNavigation section={section} editor={editor}>
    <LiveDocs delivery={editor}/>
  </TaskNavigation>}/>;
}
