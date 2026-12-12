import { expect, test } from '@playwright/test';

test('标书交付物支持部门默认指派、退回改派、评估和上传送审', async ({ page, browser, request, baseURL }) => {
  const login = async (userId: string) => {
    const response = await request.post('/api/mock-session', { data: { userId } });
    expect(response.ok()).toBeTruthy();
    return { Authorization: 'Bearer ' + (await response.json()).token };
  };
  const owner = await login('U-018');
  const manager = await login('U-020');
  const bids = await request.get('/api/bids', { headers: owner });
  const bid = (await bids.json()).records.find((row: { id: string }) => row.id === 'BID-20251205-011');
  expect(bid).toBeTruthy();
  const path = '/api/bids/' + bid.id;
  const uploaded = await request.post(path + '/tender/upload', {
    headers: owner, multipart: {
      name: '交付物评估验收',
      files: {
        name: 'RFP/Documents/Invitation to Tender.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Invitation to Tender\n\n1 Mandatory Supplier Requirements\nThe Supplier shall submit a signed bid response before the closing date.\nThe Supplier shall provide valid technical certifications and test reports.\n报价时必须提供完整报价清单。\n须提交签署的营业执照副本。\n'),
      },
    },
  });
  expect(uploaded.ok()).toBeTruthy();
  const job = await uploaded.json();
  await expect.poll(async () => (await (await request.get('/api/tender/jobs/' + job.id, { headers: owner })).json()).status).toBe('done');
  const tender = await (await request.get(path + '/tender', { headers: owner })).json();
  expect(tender.result.files[0].path).toBe('RFP/Documents/Invitation to Tender.txt');
  const item = tender.items.find((row: { requirementCount?: number }) => row.requirementCount);
  expect(item).toBeTruthy();
  const defaultPath = '/api/tender/settings/role-owners';
  const previous = (await (await request.get(defaultPath, { headers: manager })).json()).owners[item.assigneeRole] ?? null;
  const defaults = await request.put(defaultPath, { headers: manager, data: { owners: { [item.assigneeRole]: 'U-021' } } });
  expect(defaults.ok()).toBeTruthy();
  const assigned = await browser.newContext({ baseURL });
  try {
    const openBid = async (target: typeof page, name: string) => {
      await target.goto('/p9');
      await target.getByRole('button', { name: new RegExp(name) }).click();
      await target.getByRole('button', { name: new RegExp(bid.number) }).first().click();
    };
    await openBid(page, '张小小');
    await page.getByRole('tab', { name: '标书拆解' }).click();
    await expect(page.getByRole('button', { name: '重新归纳' })).toBeVisible();
    await page.getByRole('button', { name: '分发', exact: true }).click();
    const confirmation = page.getByRole('group', { name: '分发确认' });
    await expect(confirmation.getByRole('combobox').first()).toHaveValue('U-021');
    await confirmation.getByRole('button', { name: '分发', exact: true }).click();
    await expect(page.getByText(/已分发 [1-9]\d* 个交付物/).first()).toBeVisible();
    const board = await (await request.get(path + '/delivery', { headers: owner })).json();
    const task = board.stages.flatMap((stage: { tasks: any[] }) => stage.tasks).find((row: { bidItemId: string }) => row.bidItemId === item.id);
    expect(task.assigneeId).toBe('U-021');
    const row = '[data-task-row="delivery:' + task.id + '"]';

    const assigneePage = await assigned.newPage();
    await assigneePage.goto('/p9');
    await assigneePage.getByRole('button', { name: /王强/ }).click();
    await assigneePage.getByRole('button', { name: '移动端' }).click();
    await assigneePage.getByRole('button', { name: new RegExp(bid.number) }).click();
    const assigneeTodo = assigneePage.locator(row);
    await expect(assigneeTodo.getByRole('button', { name: /待评估/ })).toBeVisible();
    await assigneeTodo.locator('.p9-todo-title').click();
    await expect(assigneePage.getByRole('tab', { name: '标书拆解' })).toHaveCount(0);
    await expect(assigneePage.getByRole('button', { name: '关联已有解析条款' })).toHaveCount(0);
    await assigneePage.getByRole('radio', { name: '无法承担，请改派' }).check();
    await assigneePage.getByPlaceholder(/写明原因/).fill('需要投标负责人统一协调样件');
    await assigneePage.getByRole('button', { name: '退回改派' }).click();
    await expect(assigneePage.getByText('已退回投标负责人改派')).toBeVisible();
    await expect(assigneePage.getByRole('button', { name: new RegExp(bid.number) })).toHaveCount(0);

    await page.getByRole('tab', { name: '待办与澄清' }).click();
    await page.locator('.p9-card').filter({ has: page.getByText('按交付物查看与办理') }).getByRole('button', { name: /^全部 \d+$/ }).click();
    const ownerTodo = page.locator(row);
    await expect(ownerTodo.getByRole('button', { name: /待指派/ })).toBeVisible();
    await ownerTodo.locator('.p9-todo-title').click();
    await expect(page.getByText(/王强 退回改派：需要投标负责人统一协调样件/)).toBeVisible();
    await page.getByRole('combobox', { name: '负责人', exact: true }).selectOption('U-018');
    await page.getByRole('button', { name: '确定', exact: true }).click();
    await expect(page.getByText('负责人：')).toContainText('张小小');
    const pending = page.getByRole('radiogroup', { name: '能否达成' });
    await expect(pending.first()).toBeVisible();
    for (const group of await pending.all()) {
      const editor = group.locator('..');
      await group.getByRole('radio', { name: '满足', exact: true }).click();
      const save = editor.getByRole('button', { name: '保存', exact: true });
      if (await save.isVisible()) {
        const written = page.waitForResponse(response => response.request().method() === 'PATCH' && response.url().endsWith('/compliance'));
        await save.click();
        expect((await written).ok()).toBeTruthy();
      }
    }
    await page.getByRole('radio', { name: '有风险，需要支持' }).check();
    await page.getByPlaceholder(/写明风险/).fill('需协调样件到货时间');
    await page.getByRole('button', { name: '提交评估' }).click();
    await expect(page.getByText('评估：有风险，需要支持')).toBeVisible();
    await page.getByLabel('上传交付物', { exact: true }).setInputFiles({
      name: '交付物.txt', mimeType: 'text/plain', buffer: Buffer.from('验收交付物'),
    });
    await expect(page.getByText('已上传，等待审核')).toBeVisible();
    await expect(page.getByRole('button', { name: '修改评估' })).toHaveCount(0);
    await expect(page.getByRole('radiogroup', { name: '能否达成' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '关联已有解析条款' })).toHaveCount(0);
  } finally {
    await assigned.close();
    await request.put(defaultPath, { headers: manager, data: { owners: { [item.assigneeRole]: previous } } });
  }
});
