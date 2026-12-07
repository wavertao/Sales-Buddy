import { expect, test } from '@playwright/test';

test('管理员入口集中收纳管理菜单，收起态保留 Logo 与首页底部输入框', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/home');
  await page.getByRole('button', { name: /演示管理员/ }).click();

  const sidebar = page.getByRole('complementary', { name: '侧边栏' });
  const admin = sidebar.getByRole('button', { name: '管理员', exact: true });
  const menu = sidebar.getByRole('group', { name: '管理菜单' });
  await expect(admin).toHaveAttribute('aria-expanded', 'true');
  for (const label of ['赢单领航员知识库', '标书解析规则', '管理员设置', '执行与MCP日志', '场景控制台', '验收用例']) {
    await expect(menu.getByRole('button', { name: label, exact: true })).toBeVisible();
  }
  await admin.click();
  await expect(menu).toBeHidden();
  await admin.click();

  const composer = page.locator('.sb-composer');
  await expect(composer).toBeInViewport();
  await expect.poll(async () => {
    const box = await composer.boundingBox();
    return box ? 900 - box.y - box.height : Infinity;
  }).toBeLessThan(35);
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(320);
  await sidebar.getByRole('button', { name: '收起侧边栏' }).click();
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(72);
  await expect(composer).toBeInViewport();
  await page.mouse.move(400, 55);
  const mark = sidebar.getByRole('img', { name: '纵横' });
  await expect(mark).toHaveCSS('opacity', '1');
  await page.screenshot({ path: testInfo.outputPath('home-collapsed.png') });
  await sidebar.locator('.sb-brand').hover();
  await expect(mark).toHaveCSS('opacity', '0');
  await sidebar.getByRole('button', { name: '展开侧边栏' }).click();
  await expect.poll(async () => (await sidebar.boundingBox())?.width).toBe(320);

  await page.screenshot({ path: testInfo.outputPath('home-expanded.png') });
  await menu.getByRole('button', { name: '管理员设置', exact: true }).click();
  await expect(page).toHaveURL(/\/settings$/);
});

test('销售账号保留业务入口且无法直接访问管理设置', async ({ page }) => {
  await page.goto('/settings');
  await page.getByRole('button', { name: /张小小/ }).click();
  await expect(page).toHaveURL(/\/home$/);
  const sidebar = page.getByRole('complementary', { name: '侧边栏' });
  await expect(sidebar.getByRole('button', { name: '管理员', exact: true })).toHaveCount(0);
  await sidebar.getByRole('button', { name: '工具箱', exact: true }).click();
  await expect(page.locator('.sb-main').getByRole('button', { name: /标书解析规则/ })).toBeVisible();

  await sidebar.getByRole('button', { name: '客户经营', exact: true }).click();
  const assistant = page.getByRole('complementary', { name: '小Cue' });
  await expect(assistant.getByRole('textbox', { name: '问一句' })).toBeInViewport();
  await assistant.getByRole('button', { name: '收起小Cue' }).click();
  const customerExpand = assistant.getByRole('button', { name: '展开小Cue', exact: true });
  await expect(customerExpand).toBeVisible();
  await expect.poll(async () => (await assistant.boundingBox())?.width).toBe(48);
  await expect(page.locator('.sb-pc-crm-header').getByRole('button', { name: '展开小Cue' })).toHaveCount(0);
  await customerExpand.click();
  await expect(assistant.getByRole('textbox', { name: '问一句' })).toBeVisible();

  await page.getByRole('tab', { name: '商机' }).click();
  const question = assistant.getByRole('textbox', { name: '问一句' });
  await question.fill('整理商机进展');
  await assistant.getByRole('button', { name: '收起小Cue' }).press('Enter');
  const expand = assistant.getByRole('button', { name: '展开小Cue' });
  await expect(expand).toBeFocused();
  await expect(question).toBeHidden();
  await expect(assistant.getByRole('button', { name: '当前旁聊' })).toBeVisible();
  await expect(assistant.getByRole('button', { name: '新建对话', exact: true })).toBeVisible();
  await expect(assistant.getByRole('button', { name: '语音输入' })).toBeVisible();
  await expect(assistant.getByRole('button', { name: '更多小Cue操作' })).toBeVisible();
  await expect.poll(async () => (await assistant.boundingBox())?.width).toBe(48);
  await expand.press('Enter');
  await expect(assistant.getByRole('button', { name: '收起小Cue' })).toBeFocused();
  await expect(question).toHaveValue('整理商机进展');
});

test('C17 桌面子页页头统一，通知能返回上一页', async ({ page }) => {
  await page.goto('/home');
  await page.getByRole('button', { name: /张小小/ }).click();
  const header = page.locator('.sb-pc-subheader');
  const sidebar = page.getByRole('complementary', { name: '侧边栏' });
  await expect(header).toHaveCount(0);

  for (const label of ['客户经营', '待办', '工具箱']) {
    await sidebar.getByRole('button', { name: label, exact: true }).click();
    for (const action of ['返回', '通知', '更多']) {
      await expect(header.getByRole('button', { name: action, exact: true })).toBeVisible();
    }
  }

  await header.getByRole('button', { name: '通知', exact: true }).click();
  await expect(header.getByRole('heading', { name: '通知' })).toBeVisible();
  await header.getByRole('button', { name: '返回', exact: true }).click();
  await expect(header.getByRole('heading', { name: '工具箱' })).toBeVisible();

  await sidebar.getByRole('button', { name: '新建普通对话' }).click();
  await expect(page.getByLabel('普通对话输入')).toBeVisible();
  const chatUrl = page.url();
  await header.getByRole('button', { name: '通知', exact: true }).click();
  await expect(header.getByRole('heading', { name: '通知' })).toBeVisible();
  await header.getByRole('button', { name: '返回', exact: true }).click();
  await expect(page).toHaveURL(chatUrl);
  await header.getByRole('button', { name: '更多', exact: true }).click();
  await expect(page.getByRole('button', { name: '搜索知识库', exact: true })).toBeVisible();
});
