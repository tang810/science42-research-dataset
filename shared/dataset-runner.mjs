import fs from 'node:fs/promises';
import path from 'node:path';
import { QUESTIONS } from './questions.mjs';

const INPUT = 'textarea[placeholder*="输入关键字"]';
const SEND = 'button[class*="chat-input-send"]';
const ASSISTANT = '[data-role="assistant"] .markdown-body';
const DEFAULT_TIMEOUT = Number(process.env.ANSWER_TIMEOUT_MS || 25 * 60 * 1000);
// AdvancedResearch may spend several minutes fetching sources before its first
// visible token.  Do not discard a request after the former 90-second window.
const FIRST_ANSWER_TIMEOUT = Number(process.env.FIRST_ANSWER_TIMEOUT_MS || 2 * 60 * 1000);
const RESEARCH_PLAN_STALL_TIMEOUT = Number(process.env.RESEARCH_PLAN_STALL_TIMEOUT_MS || 2 * 60 * 1000);
// 0 means retry a pending question until it has actually been written to JSONL.
// A finite value is still available for diagnostic runs.
const MAX_ATTEMPTS_PER_QUESTION = Math.max(0, Number(process.env.MAX_ATTEMPTS_PER_QUESTION || 0));
const POLL_MS = Number(process.env.ANSWER_POLL_MS || 1500);
const STABLE_MS = Number(process.env.ANSWER_STABLE_MS || 15000);
const BETWEEN_QUESTIONS_MS = Number(process.env.BETWEEN_QUESTIONS_MS || 5_000);
const FAILURE_COOLDOWN_MS = Number(process.env.FAILURE_COOLDOWN_MS || 10 * 1000);
const MAX_RETRY_COOLDOWN_MS = Number(process.env.MAX_RETRY_COOLDOWN_MS || 5 * 60 * 1000);
const MAX_IN_FLIGHT = Math.max(1, Math.min(2, Number(process.env.MAX_IN_FLIGHT || 1)));
// 服务器最多允许两条在途请求；默认严格串行，防止页面长期停在“三个点”状态。
// 默认持续采集：单题失败会写入 errors JSONL 和截图，随后继续下一题。
// 仅在显式设置 FAIL_FAST=true 时才因单题失败停止整批任务。
const FAIL_FAST = process.env.FAIL_FAST === 'true';
// A response can be a useful final answer even when the UI retains its
// "research" label.  Only very short planning placeholders are rejected.
const MIN_SAVED_ANSWER_CHARS = Number(process.env.MIN_SAVED_ANSWER_CHARS || 300);
// AdvancedResearch 会先把检索计划/轮次写入同一条 assistant 消息；这些不是最终答案。
const RESEARCH_IN_PROGRESS = /(?:\[\s*Round\s*\d+\s*\]|正调取专业文献库|即刻启动深度检索|中文检索项|英文检索项|正在生成|生成中)/i;
// 每个关键词建立一个对话，5 个延伸问题共享该主题上下文。
// 这避免旧对话的虚拟滚动内容被误当作新答案，同时不会创建 150 个对话。
const NEW_CHAT_PER_TOPIC = process.env.NEW_CHAT_PER_TOPIC === 'true';
const NEW_CHAT_PER_JOB = process.env.NEW_CHAT_PER_JOB !== 'false';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let statusWriteQueue = Promise.resolve();
const textOf = async (locator) => (await locator.innerText().catch(() => '')).trim();

function retryDelay(attempt) {
  // 30s, 60s, 120s … capped at 15 minutes.  A little jitter prevents a
  // recurring retry from always landing on the same overloaded server window.
  const exponential = Math.min(MAX_RETRY_COOLDOWN_MS, FAILURE_COOLDOWN_MS * (2 ** Math.min(attempt - 1, 10)));
  return Math.round(exponential * (0.85 + Math.random() * 0.3));
}

function isRecoverable(error) {
  const message = String(error?.message || error);
  return !/登录\/注册遮罩层|登录态已失效|验证码未完成/.test(message);
}

function resultDir() {
  return process.env.DATASET_RESULTS_DIR || 'results/advanced-research';
}

function runFileNames() {
  const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\.\d+Z$/, 'Z');
  const dir = resultDir();
  const dataset = process.env.DATASET_OUTPUT_FILE || path.join(dir, 'science42-advanced-research.jsonl');
  return { dir, dataset, errors: path.join(dir, `science42-advanced-research-errors-${stamp}.jsonl`), manifest: path.join(dir, `science42-advanced-research-${stamp}.manifest.json`), status: path.join(dir, 'runner-status.json'), events: path.join(dir, 'runner-events.jsonl') };
}

async function updateStatus(files, state, event = false) {
  const questionNumber = state.job ? QUESTIONS.findIndex((job) => job.id === state.job.id) + 1 : null;
  const payload = { updatedAt: new Date().toISOString(), pid: process.pid, ...state, questionNumber: questionNumber || null };
  const write = statusWriteQueue.then(async () => {
    await fs.writeFile(files.status, JSON.stringify(payload, null, 2), 'utf8');
    if (event) await fs.appendFile(files.events, `${JSON.stringify(payload)}\n`, 'utf8');
  });
  statusWriteQueue = write.catch(() => {});
  await write;
}

async function chooseAdvancedResearch(page) {
  const loginOverlay = page.locator('div[class*="register-section"], div[class*="login-section"], [role="dialog"] input[type="password"]');
  const overlayCount = await loginOverlay.count();
  for (let index = 0; index < overlayCount; index += 1) {
    if (await loginOverlay.nth(index).isVisible().catch(() => false)) {
      throw new Error('登录/注册遮罩层仍在页面上：登录态已失效或验证码未完成。请先运行 .\\science42.cmd auth 并完成登录。');
    }
  }
  const actions = page.locator('div[class*="chat-action"]');
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const count = await actions.count();
    for (let index = 0; index < count; index += 1) {
      const action = actions.nth(index);
      if ((await textOf(action)) !== 'AdvancedResearch' || !(await action.isVisible().catch(() => false))) continue;
      if (!((await action.getAttribute('class')) || '').includes('selected')) await action.click();
      for (let retry = 0; retry < 15; retry += 1) {
        if (((await action.getAttribute('class')) || '').includes('selected')) return;
        await page.waitForTimeout(300);
      }
      throw new Error('AdvancedResearch 切换失败');
    }
    await page.waitForTimeout(500);
  }
  throw new Error('90 秒内未找到 AdvancedResearch 入口；请确认当前已登录并打开聊天页');
}

async function startNewChat(page) {
  const titledControl = page.locator('[title="新建聊天"]');
  if (await titledControl.count()) {
    await titledControl.first().click();
    await page.locator(INPUT).waitFor({ state: 'visible', timeout: 30_000 });
    await page.waitForTimeout(800);
    return;
  }
  const candidates = page.locator('button');
  const count = await candidates.count();
  for (let index = 0; index < count; index += 1) {
    const button = candidates.nth(index);
    if ((await textOf(button)) !== '新建聊天' || !(await button.isVisible().catch(() => false))) continue;
    await button.click();
    await page.locator(INPUT).waitFor({ state: 'visible', timeout: 30_000 });
    // 等待聊天主区域完成替换，随后再制作本主题的 assistant 基线快照。
    await page.waitForTimeout(800);
    return;
  }
  throw new Error('未找到“新建聊天”按钮，无法隔离本主题的回答');
}

async function sendQuestion(page, prompt) {
  const input = page.locator(INPUT);
  await input.waitFor({ state: 'visible', timeout: 30_000 });
  const usersBefore = await page.locator('[data-role="user"]').count();
  await input.fill(prompt);
  const button = page.locator(SEND);
  await button.waitFor({ state: 'visible', timeout: 10_000 });
  if (!(await button.isEnabled())) throw new Error('发送按钮不可用');
  await button.click();
  return usersBefore;
}

async function answerAfterLatestUser(page, usersBefore) {
  return page.locator('[data-role]').evaluateAll((nodes, minimumUsers) => {
    const users = nodes.filter((node) => node.getAttribute('data-role') === 'user');
    if (users.length <= minimumUsers) return '';
    const user = users.at(-1);
    const start = nodes.indexOf(user);
    const assistant = nodes.slice(start + 1).find((node) => node.getAttribute('data-role') === 'assistant');
    return assistant?.querySelector('.markdown-body')?.innerText.trim() || '';
  }, usersBefore);
}

async function waitForAnswer(page, usersBefore, reportProgress) {
  const deadline = Date.now() + DEFAULT_TIMEOUT;
  const firstAnswerDeadline = Date.now() + FIRST_ANSWER_TIMEOUT;
  let previous = '';
  let unchangedAt = Date.now();
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    // 以“发送后新增的最后一条 user 消息”为锚点，只读取其后的 assistant 消息。
    // 这避免虚拟滚动把旧对话的回答延迟渲染时误采集为新回答。
    const latest = await answerAfterLatestUser(page, usersBefore);
    if (!latest) {
      if (Date.now() >= firstAnswerDeadline) throw new Error(`首次回答等待超时（${Math.round(FIRST_ANSWER_TIMEOUT / 1000)} 秒）；平台未返回任何内容`);
      await reportProgress({ phase: 'waiting_for_first_answer', answerChars: 0 });
      continue;
    }
    if (latest !== previous) {
      previous = latest;
      unchangedAt = Date.now();
      await reportProgress({ phase: 'answer_streaming', answerChars: latest.length, stableForMs: 0, containsResearchPlan: RESEARCH_IN_PROGRESS.test(latest) });
      continue;
    }
    const isShortResearchPlan = RESEARCH_IN_PROGRESS.test(latest) && latest.length < MIN_SAVED_ANSWER_CHARS;
    await reportProgress({ phase: isShortResearchPlan ? 'research_in_progress' : 'answer_stabilizing', answerChars: latest.length, stableForMs: Date.now() - unchangedAt, containsResearchPlan: RESEARCH_IN_PROGRESS.test(latest) });
    if (isShortResearchPlan && Date.now() - unchangedAt >= RESEARCH_PLAN_STALL_TIMEOUT) {
      throw new Error(`研究计划停滞超时（${Math.round(RESEARCH_PLAN_STALL_TIMEOUT / 1000)} 秒）；平台未生成最终回答`);
    }
    if (latest.length >= 40 && Date.now() - unchangedAt >= STABLE_MS && !isShortResearchPlan) return latest;
  }
  throw new Error(`回答等待超时（${Math.round(DEFAULT_TIMEOUT / 60000)} 分钟）`);
}

async function answerImageSources(page, usersBefore) {
  return page.locator('[data-role]').evaluateAll((nodes, previousUsers) => {
    const users = nodes.filter((node) => node.getAttribute('data-role') === 'user');
    if (users.length <= previousUsers) return [];
    const latestUser = users.at(-1);
    const assistant = nodes.slice(nodes.indexOf(latestUser) + 1).find((node) => node.getAttribute('data-role') === 'assistant');
    return Array.from(assistant?.querySelectorAll('.markdown-body img') || []).map((image) => ({
      src: image.currentSrc || image.src,
      alt: image.alt || '',
    })).filter((image) => image.src);
  }, usersBefore);
}

async function latestAnswerLocator(page, usersBefore) {
  const index = await page.locator('[data-role]').evaluateAll((nodes, previousUsers) => {
    const users = nodes.filter((node) => node.getAttribute('data-role') === 'user');
    if (users.length <= previousUsers) return -1;
    const latestUser = users.at(-1);
    const start = nodes.indexOf(latestUser);
    const offset = nodes.slice(start + 1).findIndex((node) => node.getAttribute('data-role') === 'assistant');
    return offset < 0 ? -1 : start + 1 + offset;
  }, usersBefore);
  return index >= 0 ? page.locator('[data-role]').nth(index).locator('.markdown-body') : null;
}

async function saveAnswerScreenshot(page, usersBefore, files, job) {
  let renderPage;
  try {
    const answer = await latestAnswerLocator(page, usersBefore);
    if (!answer) return null;
    const html = await answer.innerHTML();
    const directory = path.join(files.dir, 'screenshots');
    await fs.mkdir(directory, { recursive: true });
    const target = path.join(directory, `${job.id}.png`);
    renderPage = await page.context().newPage();
    await renderPage.setViewportSize({ width: 1440, height: 900 });
    await renderPage.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#fff;color:#1f2937;font:16px/1.7 "Microsoft YaHei",Arial,sans-serif}article{max-width:1180px;margin:32px auto;padding:0 36px 48px;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{border-collapse:collapse;max-width:100%}th,td{border:1px solid #cbd5e1;padding:8px;vertical-align:top}pre{white-space:pre-wrap}code{white-space:pre-wrap}</style></head><body><article>${html}</article></body></html>`, { waitUntil: 'load' });
    await renderPage.screenshot({ path: target, fullPage: true });
    return path.relative(files.dir, target).replaceAll('\\', '/');
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  } finally {
    await renderPage?.close().catch(() => {});
  }
}

function imageExtension(src, contentType = '') {
  if (contentType.includes('png')) return '.png';
  if (contentType.includes('jpeg') || contentType.includes('jpg')) return '.jpg';
  if (contentType.includes('webp')) return '.webp';
  if (contentType.includes('gif')) return '.gif';
  if (contentType.includes('svg')) return '.svg';
  const match = src.match(/\.(png|jpe?g|webp|gif|svg)(?:$|[?#])/i);
  return match ? `.${match[1].toLowerCase().replace('jpeg', 'jpg')}` : '.bin';
}

async function saveAnswerImages(page, usersBefore, files, job) {
  const images = await answerImageSources(page, usersBefore);
  if (!images.length) return [];
  const directory = path.join(files.dir, 'images', job.id);
  await fs.mkdir(directory, { recursive: true });
  const saved = [];
  for (let index = 0; index < images.length; index += 1) {
    const image = images[index];
    try {
      let bytes;
      let contentType = '';
      if (image.src.startsWith('data:')) {
        const [header, encoded = ''] = image.src.split(',', 2);
        contentType = header.slice(5).split(';')[0];
        bytes = Buffer.from(encoded, header.includes(';base64') ? 'base64' : 'utf8');
      } else {
        const response = await page.context().request.get(image.src, { timeout: 30_000 });
        if (!response.ok()) throw new Error(`HTTP ${response.status()}`);
        contentType = response.headers()['content-type'] || '';
        bytes = await response.body();
      }
      const filename = `image-${String(index + 1).padStart(2, '0')}${imageExtension(image.src, contentType)}`;
      const target = path.join(directory, filename);
      await fs.writeFile(target, bytes);
      saved.push({ local_path: path.relative(files.dir, target).replaceAll('\\', '/'), source_url: image.src, alt: image.alt, content_type: contentType || null });
    } catch (error) {
      saved.push({ local_path: null, source_url: image.src, alt: image.alt, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return saved;
}

function parseDatasetRecords(source, datasetFile) {
  // Older interrupted/concurrent runs may have concatenated two JSON objects on
  // one physical line.  Parse complete top-level objects instead of trusting
  // line breaks, so every already-saved answer remains usable on resume.
  const records = [];
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (start < 0) {
      if (char === '{') { start = index; depth = 1; }
      continue;
    }
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') { inString = true; continue; }
    if (char === '{') depth += 1;
    if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        const record = JSON.parse(source.slice(start, index + 1));
        if (!record?.metadata?.id) throw new Error(`数据集记录缺少 metadata.id：${datasetFile}`);
        records.push(record);
        start = -1;
      }
    }
  }
  if (start >= 0) throw new Error(`数据集末尾存在未写完的记录：${datasetFile}。请从同目录的 .backup 文件恢复后重试。`);
  return records;
}

async function readCompletedIds(datasetFile) {
  try {
    const source = await fs.readFile(datasetFile, 'utf8');
    const records = parseDatasetRecords(source, datasetFile);
    const uniqueRecords = [];
    const completed = new Set();
    for (const record of records) {
      if (completed.has(record.metadata.id)) continue;
      completed.add(record.metadata.id);
      uniqueRecords.push(record);
    }
    const normalized = uniqueRecords.map((record) => JSON.stringify(record)).join('\n') + (uniqueRecords.length ? '\n' : '');
    if (source !== normalized) {
      const backup = `${datasetFile}.${new Date().toISOString().replaceAll(':', '-').replace(/\.\d+Z$/, 'Z')}.backup`;
      await fs.copyFile(datasetFile, backup);
      await fs.writeFile(datasetFile, normalized, 'utf8');
      console.warn(`已规范化 ${uniqueRecords.length} 条已保存记录；原文件备份为 ${backup}`);
    }
    return completed;
  } catch (error) {
    if (error?.code === 'ENOENT') return new Set();
    throw error;
  }
}

export async function runDataset(page, options = {}) {
  const files = options.files || runFileNames();
  await fs.mkdir(files.dir, { recursive: true });
  const limit = Number(process.env.QUESTION_LIMIT || 0);
  const jobs = limit > 0 ? QUESTIONS.slice(0, limit) : QUESTIONS;
  const completed = await readCompletedIds(files.dataset);
  const summary = { startedAt: new Date().toISOString(), url: page.url(), files, total: jobs.length, completedAtStart: completed.size, maxInFlight: MAX_IN_FLIGHT, betweenQuestionsMs: BETWEEN_QUESTIONS_MS, newChatPerTopic: NEW_CHAT_PER_TOPIC, succeeded: 0, failed: 0, items: [] };

  await chooseAdvancedResearch(page);
  await updateStatus(files, { state: 'running', phase: 'ready', total: jobs.length, completed: completed.size }, true);
  let nextJob = 0;
  let stopRequested = false;

  const processJob = async (workerPage, job) => {
    const started = Date.now();
    try {
      console.log(`[${job.id}] ${job.topic}（第 ${job.variant}/5 问）`);
      await updateStatus(files, { state: 'running', phase: 'starting_question', job, completed: completed.size + summary.succeeded, total: jobs.length }, true);
      if (NEW_CHAT_PER_JOB) await startNewChat(workerPage);
      await chooseAdvancedResearch(workerPage);
      let answer;
      let lastError;
      for (let attempt = 1; MAX_ATTEMPTS_PER_QUESTION === 0 || attempt <= MAX_ATTEMPTS_PER_QUESTION; attempt += 1) {
        try {
          if (attempt > 1) {
            await updateStatus(files, { state: 'running', phase: 'retrying_pending_question', job, completed: completed.size + summary.succeeded, total: jobs.length, attempt }, true);
            // Always reload before retrying.  This clears a queued/stuck request
            // and also restores controls that disappeared after a UI error.
            await workerPage.reload({ waitUntil: 'domcontentloaded', timeout: 60_000 });
            if (NEW_CHAT_PER_JOB) await startNewChat(workerPage);
            await chooseAdvancedResearch(workerPage);
          }
          const usersBefore = await sendQuestion(workerPage, job.prompt);
          const answerText = await waitForAnswer(workerPage, usersBefore, (progress) => updateStatus(files, { state: 'running', job, completed: completed.size + summary.succeeded, total: jobs.length, attempt, ...progress }));
          answer = {
            text: answerText,
            images: await saveAnswerImages(workerPage, usersBefore, files, job),
            screenshot: await saveAnswerScreenshot(workerPage, usersBefore, files, job),
          };
          break;
        } catch (error) {
          lastError = error;
          if (!isRecoverable(error) || (MAX_ATTEMPTS_PER_QUESTION > 0 && attempt >= MAX_ATTEMPTS_PER_QUESTION)) throw error;
          await workerPage.screenshot({ path: path.join(files.dir, `no-first-answer-${job.id}-attempt-${attempt}.png`), fullPage: true }).catch(() => {});
          const cooldownMs = retryDelay(attempt);
          await updateStatus(files, { state: 'running', phase: 'retry_cooldown', job, completed: completed.size + summary.succeeded, total: jobs.length, attempt, cooldownMs, error: String(error?.message || error) }, true);
          await workerPage.waitForTimeout(cooldownMs);
        }
      }
      if (!answer) throw lastError || new Error('未取得回答');
      const answerText = typeof answer === 'string' ? answer : answer.text;
      const answerImages = typeof answer === 'string' ? [] : answer.images;
      const answerScreenshot = typeof answer === 'string' ? null : answer.screenshot;
      const row = { messages: [{ role: 'user', content: job.prompt }, { role: 'assistant', content: answerText }], metadata: { ...job, source: 'science42/AdvancedResearch', collected_at: new Date().toISOString(), duration_ms: Date.now() - started, images: answerImages, screenshot: answerScreenshot } };
      await fs.appendFile(files.dataset, `${JSON.stringify(row)}\n`, 'utf8');
      summary.succeeded += 1;
      await updateStatus(files, { state: 'running', phase: 'saved_answer', job, completed: completed.size + summary.succeeded, total: jobs.length, answerChars: answer.length }, true);
      summary.items.push({ id: job.id, status: 'ok', durationMs: Date.now() - started });
      await workerPage.waitForTimeout(BETWEEN_QUESTIONS_MS);
    } catch (error) {
      const detail = { ...job, status: 'error', error: error instanceof Error ? error.message : String(error), collected_at: new Date().toISOString(), duration_ms: Date.now() - started };
      await fs.appendFile(files.errors, `${JSON.stringify(detail)}\n`, 'utf8');
      await workerPage.screenshot({ path: path.join(files.dir, `failure-${job.id}.png`), fullPage: true }).catch(() => {});
      summary.failed += 1;
      await updateStatus(files, { state: 'running', phase: 'error', job, completed: completed.size + summary.succeeded, total: jobs.length, error: detail.error }, true);
      summary.items.push({ id: job.id, status: 'error', error: detail.error, durationMs: detail.duration_ms });
      console.warn(`[${job.id}] ${detail.error}`);
      if (FAIL_FAST) {
        summary.stoppedAt = new Date().toISOString();
        summary.stopReason = `第 ${job.id} 失败后安全停止：${detail.error}`;
        stopRequested = true;
      } else {
        await updateStatus(files, { state: 'running', phase: 'cooling_down_after_failure', job, completed: completed.size + summary.succeeded, total: jobs.length, cooldownMs: FAILURE_COOLDOWN_MS, error: detail.error }, true);
        await workerPage.waitForTimeout(FAILURE_COOLDOWN_MS);
      }
    }
  };

  const workerPages = [page];
  for (let index = 1; index < MAX_IN_FLIGHT; index += 1) {
    const workerPage = await page.context().newPage();
    await workerPage.goto(page.url(), { waitUntil: 'domcontentloaded' });
    await chooseAdvancedResearch(workerPage);
    workerPages.push(workerPage);
  }

  const worker = async (workerPage) => {
    while (!stopRequested) {
      const job = jobs[nextJob++];
      if (!job) return;
      if (completed.has(job.id)) continue;
      await processJob(workerPage, job);
    }
  };
  await Promise.all(workerPages.map(worker));
  await Promise.all(workerPages.slice(1).map((workerPage) => workerPage.close().catch(() => {})));
  summary.finishedAt = new Date().toISOString();
  await fs.writeFile(files.manifest, JSON.stringify(summary, null, 2), 'utf8');
  await updateStatus(files, { state: summary.stopReason ? 'stopped' : 'completed', phase: 'finished', completed: completed.size + summary.succeeded, failed: summary.failed, total: jobs.length, stopReason: summary.stopReason || null }, true);
  return summary;
}
