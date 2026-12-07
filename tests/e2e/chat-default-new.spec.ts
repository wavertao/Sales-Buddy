import {test,expect} from '@playwright/test';
for(const width of [390,1440])test(width+'px 对话入口直接新建，透明消息气泡打开历史并可继续旧对话',async({page,request})=>{
 const session=await(await request.post('/api/mock-session',{data:{userId:'U-018'}})).json();await page.addInitScript((t:string)=>localStorage.setItem('sb-token',t),session.token);await page.setViewportSize({width,height:900});await page.goto('/home');const nav=page.getByRole('navigation',{name:'主导航',exact:true});if(width===390)await nav.getByRole('button',{name:'对话',exact:true}).click();else await page.getByRole('button',{name:'新建普通对话',exact:true}).click();await expect(page.getByLabel('普通对话输入')).toBeVisible();await expect.poll(async()=>{const composer=await page.locator('.general-composer').boundingBox();return composer?900-composer.y-composer.height:Infinity;}).toBeLessThan(110);await expect(page.locator('.general-chat>header').getByRole('button',{name:'新对话',exact:true})).toBeVisible();const firstUrl=page.url(),question='历史气泡入口验证 '+width+' '+Date.now();await page.getByLabel('普通对话输入').fill(question);await page.getByLabel('发送普通对话',{exact:true}).click();await expect(page.locator('.general-message.assistant').filter({hasText:'可以在这里讨论'})).toBeVisible();const newButton=page.locator('.general-chat>header').getByRole('button',{name:'新对话',exact:true});const newBox=await newButton.boundingBox();const historyBox=await page.getByRole('button',{name:'查看历史对话',exact:true}).boundingBox();expect(newBox!.x).toBeGreaterThan(historyBox!.x+historyBox!.width);expect(Math.abs(newBox!.y+newBox!.height/2-historyBox!.y-historyBox!.height/2)).toBeLessThan(5);await newButton.click();await expect(page).not.toHaveURL(firstUrl);await expect(page.getByLabel('普通对话输入')).toHaveValue('');await expect(page.locator('.general-message')).toHaveCount(0);await expect(page.locator('.object-bar')).toHaveCount(0);const history=page.getByRole('button',{name:'查看历史对话',exact:true});await expect(history).toBeVisible();expect(await history.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');const box=await history.boundingBox();expect(box!.y).toBeLessThan(160);if(width===390)await expect(page.locator('.general-chat>header h1,.general-chat>header small')).toHaveCount(0);await expect(page.locator('.general-chat>header').getByRole('button',{name:'查看历史对话',exact:true})).toBeVisible();await history.click();await expect(page.locator('.hub-list-row').filter({hasText:question})).toBeVisible();await page.locator('.hub-list-row').filter({hasText:question}).click();await expect(page).toHaveURL(firstUrl);await expect(page.locator('.general-message.user')).toContainText(question);await page.reload();await expect(page.locator('.general-message.user')).toContainText(question);await expect(page.getByRole('button',{name:'查看历史对话',exact:true})).toBeVisible();if(width===390)await page.screenshot({path:'runtime/reports/screenshots/chat-default-new-mobile.png'});
});

test('桌面旁聊可归档、撤销、刷新后从归档打开', async ({ page }) => {
  await page.goto('/home');
  await page.getByRole('button', { name: /张小小/ }).click();
  const sidebar = page.getByRole('complementary', { name: '侧边栏' });
  await sidebar.getByRole('button', { name: '新建普通对话' }).click();
  const title = '归档恢复浏览器验证';
  await page.getByLabel('普通对话输入').fill(title);
  await page.getByLabel('发送普通对话').click();
  await expect(page.locator('.general-message.assistant')).toContainText('可以在这里讨论');
  const current = page.url();
  const row = sidebar.locator('.sb-history-row').filter({ hasText: title });

  await row.hover();
  await row.getByRole('button', { name: '归档会话：' + title }).click();
  await expect(page.getByRole('status')).toContainText('已归档「' + title + '」');
  await page.getByRole('button', { name: '取消归档', exact: true }).click();
  await expect(row).toBeVisible();
  await row.hover();
  await row.getByRole('button', { name: '归档会话：' + title }).click();

  await page.reload();
  await expect(sidebar.getByRole('button', { name: '归档', exact: true })).toHaveCount(0);
  await page.goto('/conversations');
  const filter = page.getByLabel('会话状态');
  await filter.selectOption('archived');
  await page.locator('.hub-list-row').filter({ hasText: title }).click();
  await expect(page).toHaveURL(current);
  await expect(page.locator('.general-message.user')).toContainText(title);

  await page.goto('/conversations');
  await filter.selectOption('archived');
  await page.getByRole('button', { name: '取消归档：' + title }).click();
  await expect(page.locator('.hub-list-row').filter({ hasText: title })).toHaveCount(0);
  await filter.selectOption('active');
  await expect(page.locator('.hub-list-row').filter({ hasText: title })).toBeVisible();
});
