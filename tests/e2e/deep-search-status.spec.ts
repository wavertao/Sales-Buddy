import { expect, test } from '@playwright/test';

test('桌面普通对话显示流动双环和思考用时，回答开始后隐藏', async ({ page }, testInfo) => {
  let releaseStream!: () => void;
  const streamGate = new Promise<void>(resolve => { releaseStream = resolve; });
  await page.route('**/api/runs/*/events', async route => {
    await streamGate;
    await route.continue();
  });

  await page.goto('/home');
  await page.getByRole('button', { name: /张小小/ }).click();
  await page.getByRole('button', { name: '新建普通对话' }).click();
  await page.getByLabel('普通对话输入').fill('整理一下今天的销售安排');
  await page.getByLabel('发送普通对话').click();

  const status = page.getByRole('status', { name: '深度思考中' });
  try {
    await expect(status).toBeVisible();
    const mark = status.locator('img');
    await expect(mark).toHaveJSProperty('complete', true);
    const firstFrame = await mark.screenshot();
    await expect.poll(async () => (await mark.screenshot()).equals(firstFrame)).toBe(false);
    await expect(status).toContainText(/用时 [1-9]\d* 秒/);
    await status.screenshot({ path: testInfo.outputPath('deep-search-status.png') });
  } finally {
    releaseStream();
  }
  await expect(page.locator('.general-message.assistant')).toContainText('可以在这里讨论');
  await expect(status).toHaveCount(0);
});
