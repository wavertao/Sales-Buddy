import assert from 'node:assert/strict';
import test from 'node:test';
import type { TenderParseResult } from '../packages/contracts/tender.ts';
import { callJudgeModel } from '../apps/server/src/tender/judge.ts';
import { modelTurn } from '../apps/server/src/model.ts';
import { measureParsePhase, runInParseStats, withParseModelMeta, withParseStats } from '../apps/server/src/parse-stats.ts';

test('parse stats count outbound requests and isolate overlapping runs', async (t) => {
  const environment = { MODEL_API_BASE_URL: 'https://api.scnet.cn/v1', MODEL_API_KEY: 'test', MODEL_NAME: 'DeepSeek-V4.1-Flash-1017', MODEL_PROTOCOL: 'chat_completions' };
  const previous = Object.fromEntries(Object.keys(environment).map((name) => [name, process.env[name]]));
  Object.assign(process.env, environment);
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const sent: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const prompt = body.messages.at(-1).content;
    if (prompt === 'retry') {
      assert.equal(body.enable_thinking, false);
      assert.equal(body.max_tokens, 1536);
    } else {
      assert.equal(body.enable_thinking, undefined);
      assert.equal(body.max_tokens, undefined);
    }
    sent.push(prompt);
    assert.deepEqual(body.stream_options, { include_usage: true });
    if (prompt === 'fail') return new Response('', { status: 503 });
    if (prompt === 'unreported') return Response.json({ choices: [] });
    const usage = { prompt_tokens: 90, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 12 }, completion_tokens_details: { reasoning_tokens: 2 } };
    return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: 'result', reasoning_content: 'discarded' } }], usage }) + '\n\ndata: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  const result = () => ({ durationMs: 0 } as TenderParseResult);
  const call = (content: string, signal = new AbortController().signal) => modelTurn([{ role: 'user', content }], [], signal, () => undefined);
  const [first, independent] = await Promise.all([
    runInParseStats(() => withParseStats(async () => {
      await measureParsePhase('judge', async () => {
        await assert.rejects(call('fail'), /HTTP 503/);
        assert.equal(await withParseModelMeta({ retry: true }, () => callJudgeModel('policy', 'retry', undefined, 1536)), 'result');
      });
      await measureParsePhase('group', () => call('unreported'));
      await assert.rejects(call('aborted', AbortSignal.abort()));
      return result();
    })),
    withParseStats(async () => {
      await measureParsePhase('judge', () => call('independent'));
      return result();
    }),
  ]);

  assert.deepEqual(sent.sort(), ['fail', 'independent', 'retry', 'unreported']);
  const usage = first.modelUsage!;
  assert.equal(usage.calls, 3);
  assert.equal(usage.retries, 1);
  assert.equal(usage.failedCalls, 1);
  assert.equal(usage.inputTokens, 90);
  assert.equal(usage.outputTokens, 5);
  assert.equal(usage.cachedInputTokens, 12);
  assert.equal(usage.usageCoveredCalls, 1);
  assert.equal(usage.missingUsageCalls, 2);
  assert.equal(usage.missingCachedInputCalls, 2);
  assert.equal(usage.reasoningTokens, 2);
  assert.equal(usage.missingReasoningCalls, 2);
  assert.equal(usage.reasoningContentCalls, 1);
  assert.equal(usage.noThinkingRequestedCalls, 1);
  assert.deepEqual(usage.promptChars, { avg: 8, max: 11 });
  assert.ok(usage.latencyMs.p50 <= usage.latencyMs.p95 && usage.latencyMs.p95 <= usage.latencyMs.max);
  assert.equal(Object.values(first.timing!).reduce((sum, duration) => sum + duration, 0), first.durationMs);
  assert.equal(independent.modelUsage?.calls, 1);
  assert.equal(independent.modelUsage?.retries, 0);

  const unreported = await withParseStats(async () => { await call('unreported'); return result(); });
  assert.equal(unreported.modelUsage?.inputTokens, null);
  assert.equal(unreported.modelUsage?.outputTokens, null);
  assert.equal(unreported.modelUsage?.cachedInputTokens, null);
});
