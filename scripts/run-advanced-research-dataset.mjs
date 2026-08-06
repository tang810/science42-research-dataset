import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { runDataset } from '../shared/dataset-runner.mjs';

const baseUrl = (process.env.SCIENCE42_BASE_URL || 'https://www.science42.tech').replace(/\/$/, '');
const storageState = process.env.SCIENCE42_STORAGE_STATE || 'shared/auth/.auth/science42.json';
const sessionState = process.env.SCIENCE42_SESSION_STATE || 'shared/auth/.auth/science42-session.json';
const lockPath = path.resolve(process.env.DATASET_RESULTS_DIR || 'results/advanced-research', '.runner.lock');
// Each pass skips already-saved IDs.  Retrying only the remaining IDs in later
// passes is more effective against temporary service queues than retrying one
// loading request repeatedly in the same conversation.
// 0 means keep revisiting the remaining set until every row has been saved.
const RECOVERY_ROUNDS = Math.max(0, Number(process.env.RECOVERY_ROUNDS || 0));
const ROUND_COOLDOWN_MS = Math.max(0, Number(process.env.ROUND_COOLDOWN_MS || 10 * 60 * 1000));

async function gotoChatWithRetry(page) {
  let lastError;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    try {
      await page.goto(`${baseUrl}/#/chat`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      return;
    } catch (error) {
      lastError = error;
      const transientNetworkError = /ERR_NETWORK_(?:CHANGED|CLOSED|RESET)|ERR_CONNECTION_(?:CLOSED|RESET)|ERR_TIMED_OUT/.test(String(error?.message || error));
      if (!transientNetworkError || attempt === 5) throw error;
      await page.waitForTimeout(attempt * 5_000);
    }
  }
  throw lastError;
}

async function acquireRunnerLock() {
  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  try {
    await fs.writeFile(lockPath, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { encoding: 'utf8', flag: 'wx' });
    return;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }

  const owner = await fs.readFile(lockPath, 'utf8').then(JSON.parse).catch(() => null);
  let ownerIsRunning = false;
  if (Number.isInteger(owner?.pid) && owner.pid > 0) {
    try { process.kill(owner.pid, 0); ownerIsRunning = true; } catch (error) { if (error.code === 'EPERM') ownerIsRunning = true; }
  }
  if (ownerIsRunning) throw new Error(`已有数据集运行器正在执行（锁文件：${lockPath}）。请勿重复运行 .\\science42.cmd run；可用 .\\science42.cmd monitor 查看进度。`);

  // A crash used to leave this file behind forever, blocking safe recovery.
  await fs.unlink(lockPath).catch(() => {});
  await fs.writeFile(lockPath, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), recoveredStaleLock: true }), { encoding: 'utf8', flag: 'wx' });
  console.warn(`已清理失效运行锁并恢复任务：${lockPath}`);
}

await acquireRunnerLock();

let browser;
try {
  try { await fs.access(storageState); } catch { throw new Error(`未找到登录态 ${storageState}。请先执行 .\\science42.cmd auth，完成浏览器中的验证码和登录后再执行 .\\science42.cmd run。`); }
  const session = await fs.readFile(sessionState, 'utf8').then(JSON.parse).catch(() => ({}));
  browser = await chromium.launch({ headless: process.env.HEADLESS !== 'false' });
  const context = await browser.newContext({ storageState });
  await context.addInitScript((entries) => { for (const [key, value] of Object.entries(entries)) sessionStorage.setItem(key, value); }, session);
  const page = await context.newPage();
  await gotoChatWithRetry(page);
  let summary;
  for (let round = 1; RECOVERY_ROUNDS === 0 || round <= RECOVERY_ROUNDS; round += 1) {
    console.log(`开始补跑第 ${round}/${RECOVERY_ROUNDS} 轮`);
    summary = await runDataset(page);
    console.log(JSON.stringify({ round, completed: summary.completedAtStart + summary.succeeded, total: summary.total, succeededThisRound: summary.succeeded, failedThisRound: summary.failed }, null, 2));
    if (summary.completedAtStart + summary.succeeded >= summary.total) break;
    if (RECOVERY_ROUNDS === 0 || round < RECOVERY_ROUNDS) {
      console.log(`第 ${round} 轮结束，等待 ${Math.round(ROUND_COOLDOWN_MS / 60000)} 分钟后补跑未保存题。`);
      await page.waitForTimeout(ROUND_COOLDOWN_MS);
      await gotoChatWithRetry(page);
    }
  }
  if (summary && summary.completedAtStart + summary.succeeded < summary.total) process.exitCode = 1;
} finally {
  await browser?.close();
  await fs.unlink(lockPath).catch(() => {});
}
