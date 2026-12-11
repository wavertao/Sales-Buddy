import { test, expect } from '@playwright/test';

// P9 投标全流程集成旅程：真实后端（种子主标 BID-20261010-003）+ 按设计稿重写的前端。
// 覆盖：列表 → 驾驶舱 → 计划 → 待办完成（真实接口落库）→ 轮次对比报价权限 → 移动端 390。
test('P9 投标全流程：列表→驾驶舱→计划→待办完成→轮次对比权限→移动端', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.getByRole('button', { name: /张小小/ }).click();
  await expect(page.getByRole('heading', { name: '小Cue' })).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('sb-token'));
  const res = await page.request.get('/api/bids', { headers: { Authorization: 'Bearer ' + token } });
  expect(res.ok()).toBeTruthy();
  const records = (await res.json()).records ?? [];
  expect(records.some((b: any) => (b.number ?? b.id) === 'BID-20261010-003')).toBeTruthy();

  // 列表 → 主标驾驶舱
  await page.getByRole('button', { name: '工具箱', exact: true }).click();
  await page.locator('.sb-main').getByRole('button', { name: /投标全流程/ }).click();
  await expect(page.getByRole('heading', { name: '投标', exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: /BID-20261010-003/ }).first().click();
  await expect(page.getByText('AI 投标作战室')).toBeVisible();
  // 投标助理默认收起，点「和纵横对话」展开
  await expect(page.getByText('投标助理')).toHaveCount(0);
  await page.getByRole('button', { name: '和纵横对话' }).click();
  await expect(page.getByText('投标助理').first()).toBeVisible();
  await page.getByRole('button', { name: '收起投标助理' }).click();

  // 节点条只做推进 / 回退：点已完成节点弹回退确认，不跳 Tab
  await page.getByTitle('回退到「投标策略」').click();
  await expect(page.getByRole('dialog', { name: '回退到此节点' })).toBeVisible();
  await page.getByRole('button', { name: '取消' }).click();

  // 计划：里程碑与交付任务
  await page.getByRole('tab', { name: '计划', exact: true }).click();
  await expect(page.getByRole('heading', { name: '倒排排期' })).toBeVisible();

  // 待办：勾选 → 完成弹层 → 确认后进入详情（真实完成接口）
  await page.getByRole('tab', { name: '待办与澄清', exact: true }).click();
  await page.getByRole('checkbox', { name: 'AC侧商务偏差表', checked: false }).first().click();
  await page.getByPlaceholder('写一句完成情况…').fill('已核对 AC 侧商务偏差并完成响应。');
  await page.getByRole('button', { name: '确认完成' }).click();
  await expect(page.getByText('评论与动态', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: '重新打开' })).toBeVisible();

  // 轮次对比：普通销售角色只看到「已报价」状态
  await page.getByRole('tab', { name: '轮次对比', exact: true }).click();
  await expect(page.getByText('报价内容仅 admin 与投标 pricingTeam 成员可见')).toBeVisible();

  // 移动端 390
  await page.getByRole('button', { name: '返回投标列表' }).click();
  await page.getByRole('button', { name: '移动端' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('button', { name: '回 PC 列表' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('文件页手工创建目录并上传后，刷新仍可获取原文件', async ({ page }) => {
  await page.goto('/p9');
  await page.getByRole('button', { name: /演示管理员/ }).click();
  const bidRow = page.getByRole('button', { name: /BID-20261010-003/ }).first();
  await bidRow.click();
  const filesTab = page.getByRole('tab', { name: '文件', exact: true });
  await filesTab.click();
  const folderName = '浏览器验收附件';
  const fileName = '持久化证据.txt';
  const contents = '文件页浏览器持久化验收';
  const folderResponse = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.url().endsWith('/files/folders'));
  await page.locator('.p9-folders').getByRole('button', { name: '新建文件夹' }).click();
  const input = page.getByRole('textbox', { name: '文件夹名称' });
  await input.fill(folderName);
  await input.press('Enter');
  expect((await folderResponse).status()).toBe(201);
  await expect(page.getByRole('heading', { name: '其他 / ' + folderName })).toBeVisible();

  const uploadResponse = page.waitForResponse(response =>
    response.request().method() === 'POST' && response.url().endsWith('/files'));
  await page.locator('.p9-files input[type=file]').setInputFiles({
    name: fileName, mimeType: 'text/plain', buffer: Buffer.from(contents),
  });
  const upload = await uploadResponse;
  expect(upload.status()).toBe(201);
  const uploaded = await upload.json();
  expect(uploaded.path).toEqual(['其他', folderName]);
  await expect(page.getByText(fileName, { exact: true })).toBeVisible();

  await page.reload();
  await bidRow.click();
  await filesTab.click();
  await page.getByTitle('其他', { exact: true }).click();
  await page.getByTitle(folderName, { exact: true }).click();
  await expect(page.getByText(fileName, { exact: true })).toBeVisible();
  const token = await page.evaluate(() => localStorage.getItem('sb-token'));
  const readBack = await page.request.get(upload.url() + '/' + encodeURIComponent(uploaded.tenderFileId), {
    headers: { Authorization: 'Bearer ' + token },
  });
  expect(readBack.ok()).toBeTruthy();
  expect(await readBack.text()).toBe(contents);
});

test('工具箱和投标侧栏可打开标书解析规则，刷新保留当前页面', async ({ page }) => {
  await page.goto('/toolbox');
  await page.getByRole('button', { name: /张小小/ }).click();
  await expect(page.getByRole('heading', { name: '工具箱' })).toBeVisible();

  await page.locator('.sb-main').getByRole('button', { name: /标书解析规则.*维护审查清单/ }).click();
  await expect(page.getByRole('button', { name: '审查清单', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: '审查清单', exact: true })).toBeVisible();

  const sidebar = page.getByRole('complementary', { name: '侧边栏' });
  await expect(sidebar.getByText('聊天记录', { exact: true })).toBeVisible();
  await sidebar.getByRole('button', { name: '工具箱', exact: true }).click();
  await expect(page.getByRole('heading', { name: '工具箱' })).toBeVisible();
  await page.locator('.sb-main').getByRole('button', { name: /投标全流程/ }).click();
  await expect(page.getByRole('heading', { name: '投标', exact: true })).toBeVisible();
  await expect(sidebar).toHaveCount(1);
  await sidebar.getByRole('button', { name: '工具箱', exact: true }).click();
  await page.locator('.sb-main').getByRole('button', { name: /标书解析规则.*维护审查清单/ }).click();
  await expect(page.getByRole('button', { name: '审查清单', exact: true })).toBeVisible();
});

test('项目空间和投标共用桌面侧栏，新建对话后可从侧栏继续', async ({ page }) => {
  await page.goto('/spaces');
  await page.getByRole('button', { name: /张小小/ }).click();
  const sidebar = page.getByRole('complementary', { name: '侧边栏' });
  await expect(page).toHaveURL(/\/spaces$/);
  await expect(sidebar.getByText('聊天记录', { exact: true })).toBeVisible();

  await sidebar.getByRole('button', { name: '新建普通对话' }).click();
  await expect(page).toHaveURL(/\/conversations\/[^/]+$/);
  const conversationUrl = page.url();
  const question = '桌面侧栏历史回归';
  await page.getByLabel('普通对话输入').fill(question);
  await page.getByLabel('发送普通对话', { exact: true }).click();
  await expect(page.locator('.general-message.assistant')).toBeVisible();

  await sidebar.getByRole('button', { name: '工具箱', exact: true }).click();
  await page.locator('.sb-main').getByRole('button', { name: /投标全流程/ }).click();
  await expect(page.getByRole('heading', { name: '投标', exact: true })).toBeVisible();
  await sidebar.locator('.sb-history-open').filter({ hasText: question }).click();
  await expect(page).toHaveURL(conversationUrl);
  await expect(page.locator('.general-message.user')).toContainText(question);
});

test('桌面工具箱按组筛选，搜索打开后进入最近使用', async ({ page }) => {
  await page.goto('/toolbox');
  await page.getByRole('button', { name: /张小小/ }).click();
  const toolbox = page.locator('.sb-main');
  await expect(toolbox.getByRole('heading', { name: '工作台', exact: true })).toBeVisible();
  await toolbox.getByRole('button', { name: /^知识与记忆/ }).click();
  await expect(toolbox.getByRole('heading', { name: '工作台', exact: true })).toHaveCount(0);
  await toolbox.getByRole('searchbox', { name: '搜索工具' }).fill('投标');
  await toolbox.getByRole('button', { name: /投标全流程/ }).click();
  await expect(page.getByRole('heading', { name: '投标', exact: true })).toBeVisible();
  await page.getByRole('complementary', { name: '侧边栏' }).getByRole('button', { name: '工具箱', exact: true }).click();
  await expect(toolbox.locator('.sb-toolbox-recent').getByRole('button', { name: '投标全流程' })).toBeVisible();
});

test('宽屏工具箱工作台横向铺满，搜索提示留在输入框内', async ({ page }, testInfo) => {
  await page.goto('/toolbox');
  await page.getByRole('button', { name: /演示管理员/ }).click();
  const workbench = page.getByRole('region', { name: '工作台', exact: true });
  const cards = workbench.getByRole('button');
  await expect(cards).toHaveCount(3);
  const search = page.getByRole('searchbox', { name: '搜索工具' });
  const shortcut = page.locator('.sb-toolbox-search kbd');

  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const first = (await cards.nth(0).boundingBox())!;
    const last = (await cards.nth(2).boundingBox())!;
    const group = (await workbench.boundingBox())!;
    expect(first.width).toBeGreaterThan(260);
    expect(Math.abs(first.width - last.width)).toBeLessThan(2);
    expect(Math.abs(first.y - last.y)).toBeLessThan(2);
    expect(Math.abs(last.x + last.width - group.x - group.width)).toBeLessThan(2);

    const field = (await search.boundingBox())!;
    const hint = (await shortcut.boundingBox())!;
    expect(Math.abs(field.y + field.height / 2 - hint.y - hint.height / 2)).toBeLessThan(2);
  }
  await page.screenshot({ path: testInfo.outputPath('toolbox-wide.png') });
});
