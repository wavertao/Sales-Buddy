import assert from 'node:assert/strict';
import test from 'node:test';
import type { TenderParseResult } from '../packages/contracts/tender.ts';
import { modelTurn } from '../apps/server/src/model.ts';
import { measureParsePhase, runInParseStats, withParseModelMeta, withParseStats } from '../apps/server/src/parse-stats.ts';

test('parse stats count outbound requests and isolate overlapping runs', async (t) => {
  const environment = { MODEL_API_BASE_URL: 'https://example.test', MODEL_API_KEY: 'test', MODEL_NAME: 'test', MODEL_PROTOCOL: 'chat_completions' };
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
    const prompt = body.messages[0].content;
    sent.push(prompt);
    assert.deepEqual(body.stream_options, { include_usage: true });
    if (prompt === 'fail') return new Response('', { status: 503 });
    if (prompt === 'unreported') return Response.json({ choices: [] });
    const usage = { prompt_tokens: 90, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 12 } };
    return new Response('data: ' + JSON.stringify({ choices: [], usage }) + '\n\ndata: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  const result = () => ({ durationMs: 0 } as TenderParseResult);
  const call = (content: string, signal = new AbortController().signal) => modelTurn([{ role: 'user', content }], [], signal, () => undefined);
  const [first, independent] = await Promise.all([
    runInParseStats(() => withParseStats(async () => {
      await measureParsePhase('judge', async () => {
        await assert.rejects(call('fail'), /HTTP 503/);
        await withParseModelMeta({ retry: true }, () => call('retry'));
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
  assert.deepEqual(usage.promptChars, { avg: 6, max: 10 });
  assert.ok(usage.latencyMs.p50 <= usage.latencyMs.p95 && usage.latencyMs.p95 <= usage.latencyMs.max);
  assert.equal(Object.values(first.timing!).reduce((sum, duration) => sum + duration, 0), first.durationMs);
  assert.equal(independent.modelUsage?.calls, 1);
  assert.equal(independent.modelUsage?.retries, 0);

  const unreported = await withParseStats(async () => { await call('unreported'); return result(); });
  assert.equal(unreported.modelUsage?.inputTokens, null);
  assert.equal(unreported.modelUsage?.outputTokens, null);
  assert.equal(unreported.modelUsage?.cachedInputTokens, null);
});
