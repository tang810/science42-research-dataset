import fs from 'node:fs/promises';
import path from 'node:path';

const outputDir = process.env.DATASET_RESULTS_DIR || 'results/advanced-research';
const runnerStatus = path.join(outputDir, 'ws-runner-status.json');
const testStatus = path.join(outputDir, 'ws-concurrency-test-status.json');
const testLog = path.join(outputDir, 'ws-concurrency-test.stdout.log');

async function readJson(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return null; }
}

async function latestLogLine() {
  try { return (await fs.readFile(testLog, 'utf8')).split(/\r?\n/).filter(Boolean).at(-1) || ''; } catch { return ''; }
}

console.log('Monitoring WebSocket collection/test status. Press Ctrl+C to stop.');
let previous = '';
for (;;) {
  const [runner, test, log] = await Promise.all([readJson(runnerStatus), readJson(testStatus), latestLogLine()]);
  const lines = [];
  if (runner?.state === 'running') lines.push(`采集 | ${runner.phase} | ${runner.job?.id || '-'} | saved=${runner.completed ?? 0}/${runner.total ?? 150} | chars=${runner.answerChars ?? 0} | attempt=${runner.attempt ?? '-'}`);
  else if (runner?.state) lines.push(`采集 | ${runner.state} | saved=${runner.completed ?? 0}/${runner.total ?? 150}`);
  if (test?.state === 'running') lines.push(`并发测试 | ${test.phase} | concurrency=${test.concurrency ?? '-'} | batches=${test.completedBatches ?? 0} | passed=${test.passed ?? '-'}/${test.total ?? '-'}`);
  else if (test?.state) lines.push(`并发测试 | ${test.state} | recommended=${test.recommendedMaxConcurrency ?? '-'}`);
  if (!test && log) lines.push(`并发测试日志 | ${log}`);
  if (!lines.length) lines.push('等待 WebSocket 采集或并发测试启动…');
  const snapshot = lines.join('\n');
  if (snapshot !== previous) { console.log(`[${new Date().toISOString()}] ${snapshot}`); previous = snapshot; }
  await new Promise((resolve) => setTimeout(resolve, 2_000));
}
