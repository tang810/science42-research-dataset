import { test, expect } from '@playwright/test';
import { runDataset } from '../shared/dataset-runner.mjs';

test('AdvancedResearch：30 个关键词 × 5 个扩展问题', async ({ page }) => {
  await page.goto('/#/chat', { waitUntil: 'domcontentloaded' });
  const summary = await runDataset(page);
  await test.info().attach('dataset-manifest.json', { body: JSON.stringify(summary, null, 2), contentType: 'application/json' });
  expect(summary.failed, '有题目未成功采集；详见 results/advanced-research 的 errors JSONL 和截图').toBe(0);
});
