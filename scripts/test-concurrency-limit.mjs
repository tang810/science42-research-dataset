import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const baseUrl = (process.env.SCIENCE42_BASE_URL || 'https://www.science42.tech').replace(/\/$/, '');
const storageState = process.env.SCIENCE42_STORAGE_STATE || 'shared/auth/.auth/science42.json';
const sessionState = process.env.SCIENCE42_SESSION_STATE || 'shared/auth/.auth/science42-session.json';
const timeoutMs = Number(process.env.CONCURRENCY_TEST_TIMEOUT_MS || 180_000);
const concurrencyLevels = [...new Set((process.env.CONCURRENCY_TEST_LEVELS || '1,2,3,4').split(',')
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isInteger(value) && value > 0 && value <= 8))];
const betweenBatchesMs = Number(process.env.CONCURRENCY_TEST_BETWEEN_BATCHES_MS || 15_000);
const stopAtFirstFailure = process.env.CONCURRENCY_TEST_STOP_AT_FIRST_FAILURE !== 'false';
const outputDir = 'results/advanced-research';
const outputFile = path.join(outputDir, `concurrency-test-${new Date().toISOString().replaceAll(':', '-').replace(/\.\d+Z$/, 'Z')}.json`);
const runnerLock = path.join(outputDir, '.runner.lock');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const textOf = async (locator) => (await locator.innerText().catch(() => '')).trim();

async function assertNoActiveDatasetRunner() {
  if (process.env.ALLOW_CONCURRENT_TEST_WITH_RUNNER === 'true') return;
  const owner = await fs.readFile(runnerLock, 'utf8').then(JSON.parse).catch(() => null);
  if (!Number.isInteger(owner?.pid) || owner.pid <= 0) return;
  try {
    process.kill(owner.pid, 0);
    throw new Error('正式采集正在运行。为避免抢占平台队列，本次并发测试已拒绝启动；待采集停止后再运行，或显式设置 ALLOW_CONCURRENT_TEST_WITH_RUNNER=true。');
  } catch (error) {
    if (error.message?.startsWith('正式采集')) throw error;
    if (error.code === 'EPERM') throw new Error('无法确认正式采集是否仍在运行；为保护采集结果，已拒绝并发测试。');
  }
}

async function selectAdvancedResearch(page) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const actions = page.locator('div[class*="chat-action"]');
    const count = await actions.count();
    for (let index = 0; index < count; index += 1) {
      const action = actions.nth(index);
      if (await textOf(action) !== 'AdvancedResearch' || !(await action.isVisible().catch(() => false))) continue;
      if (!((await action.getAttribute('class')) || '').includes('selected')) await action.click();
      return;
    }
    await sleep(500);
  }
  throw new Error('未找到 AdvancedResearch');
}

async function startNewChat(page) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const titledControl = page.locator('[title="新建聊天"]');
    if (await titledControl.count() && await titledControl.first().isVisible().catch(() => false)) {
      await titledControl.first().click();
      return;
    }
    const buttons = page.locator('button');
    const count = await buttons.count();
    for (let index = 0; index < count; index += 1) {
      const button = buttons.nth(index);
      if ((await textOf(button)) === '新建聊天' && await button.isVisible().catch(() => false)) {
        await button.click();
        return;
      }
    }
    await sleep(500);
  }
  throw new Error('未找到“新建聊天”按钮，无法隔离并发测试对话');
}

async function prepare(context, ordinal) {
  const page = await context.newPage();
  await page.goto(`${baseUrl}/#/chat`, { waitUntil: 'domcontentloaded' });
  // Wait for the chat application to finish hydrating before looking for its
  // sidebar controls; otherwise a cold page fails before the UI is available.
  await selectAdvancedResearch(page);
  await startNewChat(page);
  await selectAdvancedResearch(page);
  const input = page.locator('textarea').first();
  await input.waitFor({ state: 'visible', timeout: 30_000 });
  const marker = `concurrency-probe:${ordinal}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  await input.fill(`并发能力检测 [${marker}]：请仅回复“已收到”，无需进行深度研究。`);
  return { page, marker };
}

async function sendAndMeasure({ page, marker }, ordinal) {
  const startedAt = new Date().toISOString();
  const started = Date.now();
  try {
    const button = page.locator('button[class*="chat-input-send"]');
    await button.waitFor({ state: 'visible', timeout: 10_000 });
    await button.click();
    while (Date.now() - started < timeoutMs) {
      const answer = await page.locator('[data-role]').evaluateAll((nodes, requestMarker) => {
        const userIndex = nodes.findIndex((node) => node.getAttribute('data-role') === 'user' && node.innerText.includes(requestMarker));
        if (userIndex < 0) return '';
        const assistant = nodes.slice(userIndex + 1).find((node) => node.getAttribute('data-role') === 'assistant');
        return assistant?.querySelector('.markdown-body')?.innerText.trim() || '';
      }, marker);
      if (answer.length > 0) return { ordinal, startedAt, firstAnswer: true, firstAnswerMs: Date.now() - started, answerPreview: answer.slice(0, 200) };
      await sleep(1_000);
    }
    return { ordinal, startedAt, firstAnswer: false, timeoutMs };
  } catch (error) {
    return { ordinal, startedAt, firstAnswer: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    await page.close().catch(() => {});
  }
}

await fs.mkdir(outputDir, { recursive: true });
await assertNoActiveDatasetRunner();
await fs.access(storageState);
const session = await fs.readFile(sessionState, 'utf8').then(JSON.parse).catch(() => ({}));
const browser = await chromium.launch({ headless: process.env.HEADLESS !== 'false' });
const context = await browser.newContext({ storageState });
await context.addInitScript((entries) => { for (const [key, value] of Object.entries(entries)) sessionStorage.setItem(key, value); }, session);
const report = { startedAt: new Date().toISOString(), timeoutMs, concurrencyLevels, stopAtFirstFailure, batches: [] };
try {
  for (const concurrency of concurrencyLevels) {
    console.log(`测试 ${concurrency} 个并发请求…`);
    // Chat creation mutates the account's active-conversation pointer.  Create
    // the isolated conversations sequentially, then send their requests at once.
    const prepared = [];
    for (let index = 0; index < concurrency; index += 1) prepared.push(await prepare(context, `${concurrency}-${index + 1}`));
    const results = await Promise.all(prepared.map((item, index) => sendAndMeasure(item, `${concurrency}-${index + 1}`)));
    const passed = results.filter((item) => item.firstAnswer);
    report.batches.push({ concurrency, results, passed: passed.length, passRate: passed.length / concurrency, medianFirstAnswerMs: passed.length ? [...passed].map((item) => item.firstAnswerMs).sort((a, b) => a - b)[Math.floor(passed.length / 2)] : null });
    console.log(JSON.stringify(report.batches.at(-1)));
    if (stopAtFirstFailure && passed.length !== concurrency) {
      console.log(`并发 ${concurrency} 未全部成功，停止继续提高并发。`);
      break;
    }
    await sleep(betweenBatchesMs);
  }
} finally {
  report.finishedAt = new Date().toISOString();
  report.recommendedMaxConcurrency = report.batches.filter((batch) => batch.passRate === 1).at(-1)?.concurrency || 0;
  await fs.writeFile(outputFile, JSON.stringify(report, null, 2), 'utf8');
  await browser.close();
}
console.log(`结果已保存：${outputFile}`);
