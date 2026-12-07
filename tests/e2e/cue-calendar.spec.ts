import { expect, test } from '@playwright/test';

test('小Cue 待办与日程按原型下钻，支持日周月切换与搜索', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const events = [
    { id: 'TEST-CUE-CALENDAR-1', name: '项目周会', scheduledAt: '2026-11-05T10:00:00+08:00', endAt: '2026-11-05T11:00:00+08:00' },
    { id: 'TEST-CUE-CALENDAR-2', name: '客户方案评审', scheduledAt: '2026-11-06T14:00:00+08:00', endAt: '2026-11-06T15:00:00+08:00' },
  ];

  await page.route('**/api/home-workbench', route => route.fulfill({
    json: { day: '2026-11-05', cues: { records: [], total: 0 }, schedule: events.slice(0, 1) },
  }));
  let taskCompleted = false;
  await page.route('**/api/my-goals/tasks*', route => route.fulfill({
    json: { counts: { today: taskCompleted ? 0 : 1 }, groups: [{
      key: 'today', label: '今天到期', total: taskCompleted ? 0 : 1,
      records: taskCompleted ? [] : [{
        id: 'TEST-CUE-TODO', name: '核对客户资料', status: 'pending', dueAt: '2026-11-05T16:00:00+08:00',
      }],
    }] },
  }));
  await page.route('**/api/my-tasks/TEST-CUE-TODO/status', route => {
    taskCompleted = route.request().postDataJSON().status === 'completed';
    return route.fulfill({ json: { reportSync: 'synced' } });
  });
  await page.route('**/api/my-schedule?*', async route => {
    const url = new URL(route.request().url());
    const date = url.searchParams.get('date')!;
    const end = url.searchParams.get('end') || date;
    await route.fulfill({ json: { date, end, records: events.filter(event => {
      const day = event.scheduledAt.slice(0, 10);
      return day >= date && day <= end;
    }) } });
  });

  await page.goto('/home');
  await page.getByRole('button', { name: /张小小/ }).click();
  const homeSchedule = page.locator('.sb-home-schedule');
  const tasks = page.locator('.sb-col-side .sb-sidecard').filter({ has: page.getByRole('heading', { name: '今日待办', exact: true }) });
  await expect(tasks.getByText('核对客户资料')).toBeVisible();
  await tasks.getByRole('button', { name: /查看更多/ }).click();
  await expect(page.getByRole('heading', { name: '待办', exact: true })).toBeVisible();
  await expect(page.getByText('核对客户资料')).toBeVisible();
  await page.getByRole('button', { name: '按截止时间', exact: true }).click();
  await expect(page.getByRole('button', { name: '按优先级', exact: true })).toBeVisible();
  const todoSearch = page.getByRole('searchbox', { name: '搜索待办' });
  await todoSearch.fill('没有匹配的待办标题');
  await expect(page.getByText('核对客户资料')).toHaveCount(0);
  await todoSearch.clear();
  await expect(page.getByText('核对客户资料')).toBeVisible();
  await page.getByRole('button', { name: '按优先级', exact: true }).click();
  await page.screenshot({path: testInfo.outputPath('cue-todos.png')});
  await page.locator('.sb-pc-subheader').getByRole('button', { name: '返回', exact: true }).click();
  await expect(tasks.getByText('核对客户资料')).toBeVisible();
  await expect(homeSchedule.getByText('项目周会')).toBeVisible();
  await homeSchedule.getByRole('button', { name: '查看 2026-11-06 日程' }).click();
  await expect(homeSchedule.getByText('客户方案评审')).toBeVisible();
  await page.screenshot({path: testInfo.outputPath('cue-home-schedule.png')});
  await homeSchedule.getByRole('button', { name: /查看更多/ }).click();

  const calendar = page.locator('.sb-calendar');
  await expect(page.getByRole('heading', { name: '日程', exact: true })).toBeVisible();
  await expect(calendar.getByText('客户方案评审').first()).toBeVisible();
  await page.screenshot({path: testInfo.outputPath('cue-calendar-day.png')});
  await calendar.getByRole('button', { name: '周', exact: true }).click();
  await expect(calendar.getByText('项目周会').first()).toBeVisible();
  await expect(calendar.getByText('客户方案评审').first()).toBeVisible();
  const search = calendar.getByRole('searchbox', { name: '搜索日程' });
  const searchBox = (await search.boundingBox())!;
  const shortcutBox = (await calendar.locator('kbd').boundingBox())!;
  expect(Math.abs(searchBox.y + searchBox.height / 2 - shortcutBox.y - shortcutBox.height / 2)).toBeLessThan(2);
  await search.fill('方案');
  await expect(calendar.getByText('项目周会')).toHaveCount(0);
  await expect(calendar.getByText('客户方案评审').first()).toBeVisible();
  await search.clear();
  await page.screenshot({path: testInfo.outputPath('cue-calendar-week.png')});
  await calendar.getByRole('button', { name: '月', exact: true }).click();
  await expect(calendar.getByText('项目周会').first()).toBeVisible();
  await page.screenshot({path: testInfo.outputPath('cue-calendar-month.png')});
  await page.locator('.sb-pc-subheader').getByRole('button', { name: '返回', exact: true }).click();
  await expect(page.getByRole('heading', { name: '小Cue', exact: true })).toBeVisible();
  await tasks.getByRole('button', { name: /核对客户资料/ }).click();
  await expect(tasks.getByText('核对客户资料')).toHaveCount(0);
  expect(taskCompleted).toBe(true);
});

test('日程新增幂等，日期范围只返回本人创建的日程', async ({ request }) => {
  const signIn = async (userId: string) => {
    const response = await request.post('/api/mock-session', { data: { userId } });
    return { Authorization: 'Bearer ' + (await response.json()).token };
  };
  const headers = await signIn('U-018');
  const other = await signIn('U-019');
  const data = {
    requestId: 'schedule-range-' + Date.now(),
    fields: { name: '日程写入验证', customerId: 'C-UK-0086', scheduledAt: '2026-11-06T09:00:00+08:00' },
  };
  const create = async () => {
    const response = await request.post('/api/my-schedule', { headers, data });
    expect(response.status()).toBe(201);
    return (await response.json()).record;
  };
  const record = await create();
  expect((await create()).id).toBe(record.id);

  const range = '/api/my-schedule?date=2026-11-02&end=2026-11-08';
  const fetchOwn = await request.get(range, { headers });
  expect((await fetchOwn.json()).records.filter((row: {id: string}) => row.id === record.id)).toHaveLength(1);
  const fetchOther = await request.get(range, { headers: other });
  expect((await fetchOther.json()).records.some((row: {id: string}) => row.id === record.id)).toBe(false);
  expect((await request.get('/api/my-schedule?date=2026-11-08&end=2026-11-02', { headers })).status()).toBe(400);
});

test('小Cue 日程下钻支持新建并查看日程详情', async ({ page }) => {
  await page.goto('/home');
  await page.getByRole('button', { name: /张小小/ }).click();
  await page.locator('.sb-home-schedule').getByRole('button', { name: /查看更多/ }).click();
  await page.getByRole('button', { name: '新建日程', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '新建日程' });
  const title = '小Cue 日程表单验证';
  await dialog.getByLabel('日程标题').fill(title);
  await dialog.getByLabel('关联客户').selectOption({ value: 'C-UK-0086' });
  await dialog.getByLabel('开始时间').fill('2026-11-06T15:15');
  await dialog.getByRole('button', { name: '保存日程', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.locator('.sb-calendar').getByRole('button', { name: new RegExp(title) }).click();
  const detail = page.getByRole('dialog', { name: '日程详情' });
  await expect(detail).toContainText(title);
  await expect(detail).toContainText('15:15');
});

test('C17 待办页可新建、查看并完成待办', async ({ page }) => {
  await page.goto('/home');
  await page.getByRole('button', { name: /张小小/ }).click();
  await page.getByRole('region', { name: '今日待办', exact: true }).getByRole('button', { name: /查看更多/ }).click();
  await page.getByRole('button', { name: '新建待办', exact: true }).click();

  const dialog = page.getByRole('dialog', { name: '新建待办' });
  const title = 'C17 待办表单验证';
  await dialog.getByLabel('标题', { exact: true }).fill(title);
  await dialog.getByLabel('搜索关联对象').fill('英国储能一期');
  await dialog.getByLabel('关联对象', { exact: true }).selectOption({ value: 'OP-UK-026' });
  await dialog.getByLabel('待办说明').fill('核对项目下次沟通所需材料');
  await dialog.getByLabel('截止时间（北京时间）').fill('2026-11-06T15:15');
  await dialog.getByRole('button', { name: '确认创建', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const list = page.getByRole('region', { name: '待办清单' });
  await page.getByRole('searchbox', { name: '搜索待办' }).fill(title);
  await list.getByRole('button', { name: new RegExp('^' + title) }).click();
  await expect(page.getByRole('dialog')).toContainText('核对项目下次沟通所需材料');
  await page.keyboard.press('Escape');
  await list.getByRole('button', { name: '完成待办：' + title, exact: true }).click();
  await expect(list.getByRole('button', { name: '恢复待办：' + title, exact: true })).toBeVisible();
});
