import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { QUESTIONS } from '../shared/questions.mjs';

const wsUrl = process.env.WS_URL || 'ws://36.103.177.198:1120/api/v1/start';
const conversationId = process.env.WS_CONVERSATION_ID || 'conv_1785914018_3944';
const userName = process.env.WS_USER_NAME || 'user_hhk4vo1s';
const teamType = process.env.WS_TEAM_TYPE || 'deepresearch';
const outputDir = process.env.DATASET_RESULTS_DIR || 'results/advanced-research';
const datasetFile = process.env.DATASET_OUTPUT_FILE || path.join(outputDir, 'science42-advanced-research.jsonl');
const errorFile = path.join(outputDir, `ws-errors-${new Date().toISOString().replaceAll(':', '-').replace(/\.\d+Z$/, 'Z')}.jsonl`);
const statusFile = path.join(outputDir, 'ws-runner-status.json');
const lockFile = path.join(outputDir, '.ws-runner.lock');
const answerTimeoutMs = Number(process.env.WS_ANSWER_TIMEOUT_MS || 25 * 60 * 1000);
const retryCooldownMs = Number(process.env.WS_RETRY_COOLDOWN_MS || 30_000);
const maxRetryCooldownMs = Number(process.env.WS_MAX_RETRY_COOLDOWN_MS || 15 * 60 * 1000);
const minAnswerChars = Number(process.env.WS_MIN_ANSWER_CHARS || 300);
const maxInFlight = Math.max(1, Math.min(4, Number(process.env.WS_MAX_IN_FLIGHT || 2)));
const recollectIds = new Set((process.env.WS_RECOLLECT_IDS || '').split(',').map((id) => id.trim()).filter(Boolean));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let writeQueue = Promise.resolve();
const serializeWrite = (operation) => {
  const next = writeQueue.then(operation);
  writeQueue = next.catch(() => {});
  return next;
};

function retryDelay(attempt) {
  return Math.min(maxRetryCooldownMs, retryCooldownMs * (2 ** Math.min(attempt - 1, 10)));
}

async function writeStatus(state) {
  await serializeWrite(() => fs.writeFile(statusFile, JSON.stringify({ updatedAt: new Date().toISOString(), pid: process.pid, ...state }, null, 2), 'utf8'));
}

async function completedIds() {
  try {
    const rows = (await fs.readFile(datasetFile, 'utf8')).split(/\r?\n/).filter(Boolean).map(JSON.parse);
    return new Set(rows.map((row) => row.metadata?.id).filter(Boolean));
  } catch (error) {
    if (error?.code === 'ENOENT') return new Set();
    throw error;
  }
}

async function removeForRecollection(ids) {
  if (!ids.size) return;
  const validIds = new Set(QUESTIONS.map((job) => job.id));
  for (const id of ids) if (!validIds.has(id)) throw new Error(`未知的问题编号，无法重采：${id}`);
  const source = await fs.readFile(datasetFile, 'utf8');
  const rows = source.split(/\r?\n/).filter(Boolean).map(JSON.parse);
  const retained = rows.filter((row) => !ids.has(row.metadata?.id));
  const removed = rows.length - retained.length;
  const backup = `${datasetFile}.${new Date().toISOString().replaceAll(':', '-').replace(/\.\d+Z$/, 'Z')}.before-recollect.backup`;
  await fs.copyFile(datasetFile, backup);
  await fs.writeFile(datasetFile, retained.map((row) => JSON.stringify(row)).join('\n') + (retained.length ? '\n' : ''), 'utf8');
  console.log(`已从正式结果移除 ${removed} 条待重采记录；原文件备份为 ${backup}`);
}

function extractText(raw) {
  try {
    const value = JSON.parse(raw);
    return [value.content, value.text, value.delta, value.message?.content, value.data?.content, value.data?.text]
      .find((candidate) => typeof candidate === 'string') || raw;
  } catch { return raw; }
}

function isControlFrame(text) {
  return /^【XXX (?:开始|已完成):/.test(text) || /^\[(?:start|done|complete)\]$/i.test(text);
}

function askViaWebSocket(job, attempt, completedCount) {
  return new Promise((resolve, reject) => {
    const clientMessageId = `ws-${job.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const payload = { action: 'send_message', conversation_id: conversationId, client_message_id: clientMessageId, message: { content: job.prompt }, user_name: userName, file_metadata: [], taskid: `${conversationId}-${clientMessageId}`, team_type: teamType };
    const chunks = [];
    let settled = false;
    let opened = false;
    const timeout = setTimeout(() => settle(reject, new Error(`WebSocket 回答等待超时（${Math.round(answerTimeoutMs / 60000)} 分钟）`)), answerTimeoutMs);
    const socket = new WebSocket(wsUrl);
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try { socket.close(); } catch {}
      callback(value);
    };
    socket.addEventListener('open', () => { opened = true; socket.send(JSON.stringify(payload)); });
    socket.addEventListener('message', async (event) => {
      const text = extractText(typeof event.data === 'string' ? event.data : await event.data.text()).trim();
      if (!text) return;
      if (text.includes('团队服务暂时不可用')) return settle(reject, new Error('团队服务暂时不可用'));
      if (text.includes('【XXX 已完成:')) {
        const answer = chunks.join('\n').trim();
        return answer.length >= minAnswerChars
          ? settle(resolve, { answer, clientMessageId })
          : settle(reject, new Error(`任务完成但有效回答仅 ${answer.length} 字符`));
      }
      if (!isControlFrame(text)) {
        chunks.push(text);
        writeStatus({ state: 'running', phase: 'streaming', job, attempt, completed: completedCount, total: QUESTIONS.length, answerChars: chunks.join('\n').length }).catch(() => {});
      }
    });
    socket.addEventListener('error', () => settle(reject, new Error('WebSocket 连接错误')));
    socket.addEventListener('close', (event) => { if (!settled) settle(reject, new Error(opened ? `WebSocket 提前关闭（${event.code}）` : 'WebSocket 未能建立连接')); });
  });
}

async function renderAnswerPng(browser, job, answer) {
  const directory = path.join(outputDir, 'screenshots');
  const target = path.join(directory, `${job.id}.png`);
  await fs.mkdir(directory, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.setContent('<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#fff;color:#172033;font:16px/1.75 "Microsoft YaHei",Arial,sans-serif}article{max-width:1180px;margin:32px auto;padding:0 36px 48px;white-space:pre-wrap;overflow-wrap:anywhere}h1{font-size:22px;line-height:1.4;border-bottom:1px solid #d7dde8;padding-bottom:12px}</style><article><h1 id="title"></h1><div id="answer"></div></article>');
    await page.locator('#title').evaluate((element, text) => { element.textContent = text; }, `${job.id} · ${job.topic}`);
    await page.locator('#answer').evaluate((element, text) => { element.textContent = text; }, answer);
    await page.screenshot({ path: target, fullPage: true });
    return path.relative(outputDir, target).replaceAll('\\', '/');
  } finally {
    await page.close().catch(() => {});
  }
}

async function ensureNoPageRunner() {
  const owner = await fs.readFile(path.join(outputDir, '.runner.lock'), 'utf8').then(JSON.parse).catch(() => null);
  if (!Number.isInteger(owner?.pid)) return;
  try { process.kill(owner.pid, 0); throw new Error('页面采集仍在运行；为避免重复提问，WebSocket 采集已停止。'); } catch (error) { if (error.message?.startsWith('页面采集')) throw error; }
}

await fs.mkdir(outputDir, { recursive: true });
await ensureNoPageRunner();
await fs.writeFile(lockFile, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), maxInFlight }), 'utf8');
let browser;
try {
  await removeForRecollection(recollectIds);
  const completed = await completedIds();
  const pending = recollectIds.size ? QUESTIONS.filter((job) => recollectIds.has(job.id)) : QUESTIONS.filter((job) => !completed.has(job.id));
  let nextJob = 0;
  browser = await chromium.launch({ headless: true });
  const worker = async () => {
    while (true) {
      const job = pending[nextJob++];
      if (!job) return;
      for (let attempt = 1; ; attempt += 1) {
        try {
          await writeStatus({ state: 'running', phase: 'sending', job, attempt, completed: completed.size, total: QUESTIONS.length, maxInFlight });
          const { answer, clientMessageId } = await askViaWebSocket(job, attempt, completed.size);
          const screenshot = await renderAnswerPng(browser, job, answer).catch((error) => ({ error: error instanceof Error ? error.message : String(error) }));
          await serializeWrite(async () => {
            const row = { messages: [{ role: 'user', content: job.prompt }, { role: 'assistant', content: answer }], metadata: { ...job, source: 'science42/AdvancedResearch-websocket', collected_at: new Date().toISOString(), client_message_id: clientMessageId, screenshot } };
            await fs.appendFile(datasetFile, `${JSON.stringify(row)}\n`, 'utf8');
            completed.add(job.id);
          });
          await writeStatus({ state: 'running', phase: 'saved_answer', job, completed: completed.size, total: QUESTIONS.length, answerChars: answer.length, screenshot, maxInFlight });
          break;
        } catch (error) {
          const detail = { job, attempt, error: error instanceof Error ? error.message : String(error), collected_at: new Date().toISOString() };
          await serializeWrite(() => fs.appendFile(errorFile, `${JSON.stringify(detail)}\n`, 'utf8'));
          const cooldownMs = retryDelay(attempt);
          await writeStatus({ state: 'running', phase: 'retry_cooldown', job, attempt, completed: completed.size, total: QUESTIONS.length, cooldownMs, error: detail.error, maxInFlight });
          await sleep(cooldownMs);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: maxInFlight }, worker));
  await writeStatus({ state: 'completed', phase: 'finished', completed: completed.size, total: QUESTIONS.length, maxInFlight });
} finally {
  await browser?.close().catch(() => {});
  await fs.unlink(lockFile).catch(() => {});
}
