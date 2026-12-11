import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { checklistTrialInput, type FullTrialJob, type ReviewItem, type TrialReport } from '../../packages/contracts/tender';

test('全量试跑刷新保留未暂存的单项试跑通过和普通发布入口', async ({ page }) => {
  test.setTimeout(25000);
  const at = '2026-12-10T00:00:00.000Z';
  const bid = { bidId: 'test-bid', name: '历史投标', approvedAt: at };
  const running: FullTrialJob = { id: 'full-refresh', status: 'running', progress: { bidsDone: 0, bidsTotal: 1, message: '正在试跑' } };
  const done: FullTrialJob = {
    ...running, status: 'done', progress: { bidsDone: 1, bidsTotal: 1, message: '完成' },
    summary: {
      draftRev: 0, at, by: '测试', bids: [{ id: bid.bidId, name: bid.name }],
      totals: { items: 1, passed: 0, failed: 1, noSample: 0 },
      byModule: [{ moduleId: 'technical', name: '技术规范', passed: 0, failed: 1, noSample: 0 }],
      issues: [{ itemId: 'numeric-evidence', name: '设备容量', moduleId: 'technical', extra: 0, missing: 0, wrong: 0, pending: 2 }],
    },
  };
  let fullFinished = false;
  let report: TrialReport | null = null;
  await page.route('**/api/tender/rules', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ status: response.status(), json: { ...body, draft: null, trials: {}, legacyTrialItemIds: [] } });
  });
  await page.route('**/api/tender/rules/trial/full/latest', (route) => route.fulfill({ json: running }));
  await page.route('**/api/tender/rules/trial/full/full-refresh', (route) => route.fulfill({ json: fullFinished ? done : running }));
  await page.route('**/api/tender/rules/trial/bids', (route) => route.fulfill({ json: [bid] }));
  await page.route('**/api/tender/rules/items/*/trial', (route) => {
    if (route.request().method() === 'GET') {
      return report ? route.fulfill({ json: report }) : route.fulfill({ status: 404, json: { message: '没有试跑结果' } });
    }
    const { item } = route.request().postDataJSON() as { item: ReviewItem };
    const itemHash = createHash('sha256').update(JSON.stringify(checklistTrialInput(item))).digest('hex').slice(0, 12);
    report = { itemId: item.id, itemHash, at, durationMs: 0, bids: [], mode: 'compare', passed: true, blockers: [], suggestions: [] };
    return route.fulfill({ json: { id: 'single-refresh' } });
  });
  await page.route('**/api/tender/jobs/single-refresh', (route) => route.fulfill({ json: { status: 'done' } }));
  expect((await page.goto('/'))?.ok()).toBe(true);
  await page.getByRole('button', { name: /演示管理员/ }).click();
  await page.getByRole('group', { name: '管理菜单' }).getByRole('button', { name: '标书解析规则', exact: true }).click({ timeout: 8000 });

  const card = page.locator('.cl-item').first();
  await card.click();
  await card.getByPlaceholder('这个审查项要看哪些条款、关注什么').fill('额外核对设备验收凭证');
  await card.getByRole('button', { name: '试跑', exact: true }).click();
  await page.getByRole('button', { name: '开始试跑', exact: true }).click();
  await expect(card.getByText(/已试跑 ·/)).toBeVisible();

  const refreshed = page.waitForResponse((response) => response.url().endsWith('/api/tender/rules'), { timeout: 8000 });
  fullFinished = true;
  await (await refreshed).finished();
  const lastTrial = page.getByTitle('查看上次全量试跑结果');
  await expect(lastTrial).toBeVisible();
  await expect(lastTrial).toHaveText('上次 待复核 1');
  await expect(lastTrial).not.toHaveClass(/is-bad/);
  const panel = page.getByRole('region', { name: '全量试跑结果' });
  await expect(panel.getByText('有差异 0', { exact: true })).toBeVisible();
  await expect(panel.getByText('待复核 1', { exact: true })).toBeVisible();
  await expect(panel.getByText(/^待复核的审查项/)).toBeVisible();
  await expect(panel.getByRole('button', { name: '设备容量 红线数值证据待复核 2 条', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: '按模块查看' }).click();
  await expect(panel.getByRole('columnheader', { name: '待复核' })).toBeVisible();
  await expect(panel.getByRole('row', { name: '技术规范 — — 1 —', exact: true })).toBeVisible();
  await expect(card.getByText(/已试跑 ·/)).toBeVisible();
  await page.getByRole('button', { name: '发布新版本', exact: true }).click();
  const dialog = page.locator('.cl-modal');
  await expect(dialog.getByText('全部审查项已试跑通过')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '发布新版本', exact: true })).toBeEnabled();
});

test('全量试跑默认重跑同指纹的待复核审查项', async ({ page }) => {
  const at = '2026-12-10T00:00:00.000Z';
  const bid = { bidId: 'pending-bid', name: '历史投标', approvedAt: at };
  await page.route('**/api/tender/rules', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const item = (body.rules.items as ReviewItem[]).find(({ enabled }) => enabled)!;
    const itemHash = createHash('sha256').update(JSON.stringify(checklistTrialInput(item))).digest('hex').slice(0, 12);
    await route.fulfill({ status: response.status(), json: { ...body, draft: null, draftRev: 8, legacyTrialItemIds: [],
      trials: { [item.id]: { itemHash, passed: false, at, pending: 2 } } } });
  });
  await page.route('**/api/tender/rules/trial/bids', (route) => route.fulfill({ json: [bid] }));
  await page.route('**/api/tender/rules/trial/full/latest', (route) => route.fulfill({ json: null }));
  await page.route('**/api/tender/rules/trial/full', (route) => route.fulfill({ json: { jobId: 'pending-retry', items: 1, bids: 1, estimatedCalls: 1 } }));
  await page.route('**/api/tender/rules/trial/full/pending-retry', (route) => route.fulfill({
    json: { id: 'pending-retry', status: 'running', progress: { bidsDone: 0, bidsTotal: 1, message: '正在试跑' } },
  }));

  expect((await page.goto('/'))?.ok()).toBe(true);
  await page.getByRole('button', { name: /演示管理员/ }).click();
  await page.getByRole('group', { name: '管理菜单' }).getByRole('button', { name: '标书解析规则', exact: true }).click({ timeout: 8000 });
  await page.getByRole('button', { name: '全量试跑', exact: true }).click();
  await expect(page.getByRole('radio', { name: '只跑需要的（1 条）', exact: true })).toBeChecked();
  const start = page.getByRole('button', { name: '开始试跑', exact: true });
  await expect(start).toBeEnabled();
  const request = page.waitForRequest((req) => req.method() === 'POST' && req.url().endsWith('/api/tender/rules/trial/full'));
  await start.click();
  expect((await request).postDataJSON()).toEqual({ draftRev: 8, bidIds: [bid.bidId], scope: 'needed' });
});
