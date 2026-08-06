import fs from 'node:fs/promises';
import path from 'node:path';

const wsUrl = process.env.WS_URL || 'ws://36.103.177.198:1120/api/v1/start';
const conversationId = process.env.WS_CONVERSATION_ID || 'conv_1785914018_3944';
const userName = process.env.WS_USER_NAME || 'user_hhk4vo1s';
const teamType = process.env.WS_TEAM_TYPE || 'deepresearch';
const outputDir = process.env.DATASET_RESULTS_DIR || 'results/advanced-research';
const lockFile = path.join(outputDir, '.ws-runner.lock');
const levels = [...new Set((process.env.WS_CONCURRENCY_TEST_LEVELS || '1,2,3,4').split(',').map(Number).filter((value) => Number.isInteger(value) && value > 0 && value <= 8))];
const timeoutMs = Number(process.env.WS_CONCURRENCY_TEST_TIMEOUT_MS || 5 * 60 * 1000);
const minAnswerChars = Number(process.env.WS_MIN_ANSWER_CHARS || 300);
const betweenBatchesMs = Number(process.env.WS_CONCURRENCY_TEST_BETWEEN_BATCHES_MS || 15_000);
const outputFile = path.join(outputDir, `ws-concurrency-test-${new Date().toISOString().replaceAll(':', '-').replace(/\.\d+Z$/, 'Z')}.json`);
const statusFile = path.join(outputDir, 'ws-concurrency-test-status.json');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function writeStatus(state) {
  await fs.writeFile(statusFile, JSON.stringify({ updatedAt: new Date().toISOString(), pid: process.pid, ...state }, null, 2), 'utf8');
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

async function assertNoActiveWsRunner() {
  const owner = await fs.readFile(lockFile, 'utf8').then(JSON.parse).catch(() => null);
  if (!Number.isInteger(owner?.pid)) return;
  try { process.kill(owner.pid, 0); throw new Error('WebSocket 正式采集正在运行；为避免抢占团队队列，并发测试已拒绝启动。'); } catch (error) { if (error.message?.startsWith('WebSocket 正式采集')) throw error; }
}

function probe(ordinal) {
  return new Promise((resolve) => {
    const clientMessageId = `ws-concurrency-${ordinal}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const marker = `[${clientMessageId}]`;
    const payload = { action: 'send_message', conversation_id: conversationId, client_message_id: clientMessageId, message: { content: `并发能力检测 ${marker}：请简要说明已收到本次检测请求。` }, user_name: userName, file_metadata: [], taskid: `${conversationId}-${clientMessageId}`, team_type: teamType };
    const started = Date.now();
    const chunks = [];
    let settled = false;
    const socket = new WebSocket(wsUrl);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.close(); } catch {}
      resolve({ ordinal, clientMessageId, durationMs: Date.now() - started, ...result });
    };
    const timer = setTimeout(() => finish({ success: false, error: `timeout after ${timeoutMs}ms` }), timeoutMs);
    socket.addEventListener('open', () => socket.send(JSON.stringify(payload)));
    socket.addEventListener('message', async (event) => {
      const text = extractText(typeof event.data === 'string' ? event.data : await event.data.text()).trim();
      if (!text) return;
      if (text.includes('团队服务暂时不可用')) return finish({ success: false, error: 'team unavailable' });
      if (text.includes('【XXX 已完成:')) {
        const answer = chunks.join('\n').trim();
        return finish(answer.length >= minAnswerChars
          ? { success: true, answerChars: answer.length, answerPreview: answer.slice(0, 200) }
          : { success: false, error: `completed with only ${answer.length} answer characters` });
      }
      if (!isControlFrame(text)) chunks.push(text);
    });
    socket.addEventListener('error', () => finish({ success: false, error: 'websocket error' }));
    socket.addEventListener('close', (event) => { if (!settled) finish({ success: false, error: `closed early (${event.code})` }); });
  });
}

await fs.mkdir(outputDir, { recursive: true });
await assertNoActiveWsRunner();
const report = { startedAt: new Date().toISOString(), wsUrl, levels, timeoutMs, minAnswerChars, batches: [] };
try {
  await writeStatus({ state: 'running', phase: 'ready', levels, timeoutMs });
  for (const concurrency of levels) {
    console.log(`测试 WebSocket ${concurrency} 路并发…`);
    await writeStatus({ state: 'running', phase: 'testing_batch', concurrency, levels, completedBatches: report.batches.length });
    const results = await Promise.all(Array.from({ length: concurrency }, (_, index) => probe(`${concurrency}-${index + 1}`)));
    const passed = results.filter((result) => result.success);
    const batch = { concurrency, passed: passed.length, passRate: passed.length / concurrency, medianDurationMs: passed.length ? passed.map((result) => result.durationMs).sort((a, b) => a - b)[Math.floor(passed.length / 2)] : null, results };
    report.batches.push(batch);
    console.log(JSON.stringify(batch));
    await writeStatus({ state: 'running', phase: 'batch_finished', concurrency, passed: batch.passed, total: concurrency, passRate: batch.passRate, durationMs: batch.medianDurationMs, completedBatches: report.batches.length });
    if (passed.length !== concurrency) break;
    await sleep(betweenBatchesMs);
  }
} finally {
  report.finishedAt = new Date().toISOString();
  report.recommendedMaxConcurrency = report.batches.filter((batch) => batch.passRate === 1).at(-1)?.concurrency || 0;
  await fs.writeFile(outputFile, JSON.stringify(report, null, 2), 'utf8');
  await writeStatus({ state: 'completed', phase: 'finished', batches: report.batches.length, recommendedMaxConcurrency: report.recommendedMaxConcurrency, outputFile });
}
console.log(`结果已保存：${outputFile}`);
