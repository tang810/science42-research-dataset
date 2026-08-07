import { expect, test } from '@playwright/test';

const baseUrl = (process.env.XIMUALPHA_BASE_URL || 'http://www.science42.vip:23196').replace(/\/$/, '');
const storageState = process.env.XIMUALPHA_STORAGE_STATE || process.env.SCIENCE42_STORAGE_STATE;

const researchCases = [
  { name: '飞行器', card: '常规布局固定翼', prompt: '请给出这款固定翼飞行器的总体设计建议。', sendsMessage: true },
  { name: '材料', card: 'AI智能计算设备关键材料选型与优化', prompt: '请给出关键材料的选型建议。', sendsMessage: true },
  { name: '航空发动机', card: '航空发动机', sendsMessage: false },
  { name: '机器人零部件', card: '机器人零部件等耗材选型优化', sendsMessage: false }
];

test.use({ storageState });
test.describe.configure({ retries: 1 });

async function expectAuthenticated(page) {
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/, { timeout: 15_000 });
  await expect(page.getByRole('heading', { name: '结构设计 · 材料筛选 · 仿真模拟 · 工艺优化' }))
    .toBeVisible({ timeout: 15_000 });
}

async function enterResearch(page, cardName) {
  const card = page
    .getByRole('button', { name: new RegExp(cardName) })
    .filter({ has: page.getByRole('button', { name: '进入研究', exact: true }) });
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: '进入研究', exact: true }).click();

  const composer = page.getByRole('textbox');
  await expect(composer).toBeEnabled({ timeout: 30_000 });
  await expectFlowPromptNodes(page);
  return composer;
}

async function expectFlowPromptNodes(page) {
  const nodes = page.locator('[data-testid^="flow-run-"]');
  const count = await nodes.count();
  expect(count, '研究流程中至少应存在一个发送提示词节点').toBeGreaterThan(0);
  for (let index = 0; index < count; index += 1) await expect(nodes.nth(index)).toBeVisible();
}

async function sendAndExpectNonEmptyReply(page, composer, prompt) {
  const chatPanel = composer.locator('xpath=ancestor::main[1]');
  const textBefore = (await chatPanel.innerText()).trim();
  await composer.fill(prompt);
  const sendButton = chatPanel.getByRole('button', { name: '发送', exact: true });
  await expect(sendButton).toBeEnabled();
  await sendButton.click();

  await expect.poll(async () => {
    const textAfter = (await chatPanel.innerText()).trim();
    return textAfter.length > textBefore.length && textAfter.replace(prompt, '').trim().length > 0;
  }, { timeout: 120_000, message: '发送后未发现非空输出' }).toBe(true);
}

for (const researchCase of researchCases) {
  test(`${researchCase.name}流程可进入研究${researchCase.sendsMessage ? '并发送消息' : '并加载流程节点'}`, async ({ page }) => {
    await page.goto(`${baseUrl}/zh-CN/new-chat`);
    await expectAuthenticated(page);
    const composer = await enterResearch(page, researchCase.card);
    if (researchCase.sendsMessage) await sendAndExpectNonEmptyReply(page, composer, researchCase.prompt);
  });
}

test('business entry routes are accessible', async ({ page }) => {
  await page.goto(`${baseUrl}/zh-CN/new-chat`);
  await expectAuthenticated(page);

  for (const destination of [
    { label: '公共资产库', path: '/zh-CN/assets' },
    { label: '设备数据中心', path: '/zh-CN/devices' },
    { label: '新建任务', path: '/zh-CN/new-chat' },
    { label: '机械臂', path: '/zh-CN/materials' },
    { label: '航空航天', path: '/zh-CN/aviation' },
    { label: '芯片设计', path: '/zh-CN/ic' },
    { label: '机器人', path: '/zh-CN/robot' },
    { label: '无人车', path: '/zh-CN/autonomous-vehicle' },
    { label: '3D打印机', path: '/zh-CN/printer3d' }
  ]) {
    await page.goto(`${baseUrl}/zh-CN/new-chat`, { waitUntil: 'domcontentloaded' });
    await expectAuthenticated(page);
    await expect(page.getByRole('link', { name: destination.label, exact: true })).toBeVisible();
    await page.goto(`${baseUrl}${destination.path}`, { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(new RegExp(`${destination.path}$`), { timeout: 15_000 });
    await expect(page.getByRole('main').first()).toBeVisible({ timeout: 15_000 });
  }
});
