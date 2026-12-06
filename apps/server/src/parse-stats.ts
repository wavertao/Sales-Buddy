import { AsyncLocalStorage } from 'node:async_hooks';
import type { TenderParseResult } from '../../../packages/contracts/tender.ts';

type Phase = 'extract' | 'split' | 'judge' | 'group';
type Usage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  completion_tokens_details?: { reasoning_tokens?: number };
  reasoning_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
  prompt_cache_hit_tokens?: number;
};
type ModelAttempt = { retry: boolean; failed: boolean; latency: number; promptChars: number; noThinkingRequested: boolean; hasReasoningContent: boolean; usage: Usage | null };
type Stats = { startedAt: number; phases: Record<Phase, number>; attempts: ModelAttempt[] };
const storage = new AsyncLocalStorage<{ stats: Stats; retry: boolean }>();

export function runInParseStats<T>(fn: () => T): T {
  if (storage.getStore()) return fn();
  const stats: Stats = { startedAt: performance.now(), phases: { extract: 0, split: 0, judge: 0, group: 0 }, attempts: [] };
  return storage.run({ stats, retry: false }, fn);
}

export async function withParseStats(fn: () => Promise<TenderParseResult>): Promise<TenderParseResult> {
  return runInParseStats(async () => {
    const result = await fn();
    finalizeParseStats(result);
    return result;
  });
}

export function startParsePhase(phase: Phase): () => void {
  const stats = storage.getStore()?.stats;
  if (!stats) return () => undefined;
  const startedAt = performance.now();
  return () => { stats.phases[phase] += performance.now() - startedAt; };
}

export async function measureParsePhase<T>(phase: Phase, fn: () => Promise<T>): Promise<T> {
  const stop = startParsePhase(phase);
  try { return await fn(); }
  finally { stop(); }
}

export function withParseModelMeta<T>(meta: { retry: boolean }, fn: () => T): T {
  const context = storage.getStore();
  return context ? storage.run({ ...context, retry: context.retry || meta.retry }, fn) : fn();
}

export function hasParseStats(): boolean {
  return !!storage.getStore();
}

export function startParseModelAttempt(messages: { content?: unknown }[], noThinkingRequested: boolean): (failed: boolean, usage: Usage | null, hasReasoningContent: boolean) => void {
  const context = storage.getStore();
  if (!context) return () => undefined;
  const promptChars = messages.reduce((length, message) => length + (typeof message.content === 'string' ? message.content.length : 0), 0);
  const startedAt = performance.now();
  return (failed, usage, hasReasoningContent) => {
    context.stats.attempts.push({ retry: context.retry, failed, usage, promptChars, noThinkingRequested, hasReasoningContent, latency: Math.round(performance.now() - startedAt) });
  };
}

function tokenCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function sumTokens(counts: (number | undefined)[]): number | null {
  const reported = counts.filter(tokenCount);
  return reported.length ? reported.reduce((sum, count) => sum + count, 0) : null;
}

function percentile(sorted: number[], fraction: number): number {
  return sorted[Math.ceil(sorted.length * fraction) - 1] ?? 0;
}

export function finalizeParseStats(result: TenderParseResult): void {
  const stats = storage.getStore()?.stats;
  if (!stats) return;
  const { phases, attempts } = stats;
  let measuredMs = 0;
  const roundPhase = (duration: number) => {
    const previousMs = Math.round(measuredMs);
    measuredMs += duration;
    return Math.round(measuredMs) - previousMs;
  };
  const extractMs = roundPhase(phases.extract);
  const splitMs = roundPhase(phases.split);
  const judgeMs = roundPhase(phases.judge);
  const groupMs = roundPhase(phases.group);
  result.durationMs = Math.round(performance.now() - stats.startedAt);
  result.timing = { extractMs, splitMs, judgeMs, groupMs, otherMs: Math.max(0, result.durationMs - Math.round(measuredMs)) };

  const input = attempts.map(({ usage }) => usage?.prompt_tokens);
  const output = attempts.map(({ usage }) => usage?.completion_tokens);
  const cached = attempts.map(({ usage }) => usage?.prompt_tokens_details?.cached_tokens ?? usage?.prompt_cache_hit_tokens);
  const reasoning = attempts.map(({ usage }) => usage?.completion_tokens_details?.reasoning_tokens ?? usage?.reasoning_tokens);
  const calls = attempts.length;
  const usageCoveredCalls = attempts.filter((_, index) => tokenCount(input[index]) && tokenCount(output[index])).length;
  const latencies = attempts.map(({ latency }) => latency).sort((a, b) => a - b);
  const promptLengths = attempts.map(({ promptChars }) => promptChars);
  result.modelUsage = {
    calls, retries: attempts.filter(({ retry }) => retry).length, failedCalls: attempts.filter(({ failed }) => failed).length,
    inputTokens: sumTokens(input), outputTokens: sumTokens(output), cachedInputTokens: sumTokens(cached),
    usageCoveredCalls, missingUsageCalls: calls - usageCoveredCalls, missingCachedInputCalls: calls - cached.filter(tokenCount).length,
    reasoningTokens: sumTokens(reasoning), missingReasoningCalls: calls - reasoning.filter(tokenCount).length,
    reasoningContentCalls: attempts.filter(({ hasReasoningContent }) => hasReasoningContent).length,
    noThinkingRequestedCalls: attempts.filter(({ noThinkingRequested }) => noThinkingRequested).length,
    latencyMs: { p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95), max: percentile(latencies, 1) },
    promptChars: {
      avg: calls ? Math.round(promptLengths.reduce((sum, length) => sum + length, 0) / calls) : 0,
      max: promptLengths.reduce((max, length) => Math.max(max, length), 0),
    },
  };
}
