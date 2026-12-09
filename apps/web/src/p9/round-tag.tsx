// 轮次标签：编号 + 当前名称（R3 · BAFO），当前轮高亮；轮次不固定，名称从投标的轮次列表取。
import React from 'react';
import { useP9 } from './store';
import { RoundTag } from './ui';

export function RoundBadge({ round, withName }: { round: string; withName?: boolean }) {
  const { curRound, roundName } = useP9();
  const name = roundName(round);
  return <RoundTag round={round} label={withName ? name : undefined} now={round === curRound.no} title={`${round} · ${name}`} />;
}
