import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const dir = process.env.DATASET_RESULTS_DIR || 'results/advanced-research';
const dataset = process.env.DATASET_OUTPUT_FILE || path.join(dir, 'science42-advanced-research.jsonl');
const rows = (await fs.readFile(dataset, 'utf8')).split(/\r?\n/).filter(Boolean).map(JSON.parse);
const targets = rows.filter((row) => row.metadata?.screenshot);
const screenshotDir = path.join(dir, 'screenshots');
await fs.mkdir(screenshotDir, { recursive: true });
const browser = await chromium.launch();
try {
  for (const row of targets) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const text = row.messages.find((message) => message.role === 'assistant')?.content || '';
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>body{margin:0;color:#1f2937;font:16px/1.7 "Microsoft YaHei",Arial,sans-serif}article{max-width:1180px;margin:32px auto;padding:0 36px 48px;white-space:pre-wrap;overflow-wrap:anywhere}</style><article>${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</article>`);
    await page.screenshot({ path: path.join(screenshotDir, `${row.metadata.id}.png`), fullPage: true });
    await page.close();
  }
  console.log(`已重建 ${targets.length} 张截图`);
} finally { await browser.close(); }
