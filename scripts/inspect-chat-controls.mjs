import fs from 'node:fs/promises';
import { chromium } from '@playwright/test';

const storageState = 'shared/auth/.auth/science42.json';
const session = await fs.readFile('shared/auth/.auth/science42-session.json', 'utf8').then(JSON.parse).catch(() => ({}));
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ storageState });
await context.addInitScript((entries) => { for (const [key, value] of Object.entries(entries)) sessionStorage.setItem(key, value); }, session);
const page = await context.newPage();
try {
  await page.goto('https://www.science42.tech/#/chat', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(5000);
  const controls = await page.locator('button, [role="button"]').evaluateAll((nodes) => nodes.map((node, index) => ({
    index,
    text: node.innerText.trim(),
    title: node.getAttribute('title'),
    ariaLabel: node.getAttribute('aria-label'),
    className: node.getAttribute('class'),
    html: node.innerHTML.slice(0, 500),
  })));
  console.log(JSON.stringify(controls, null, 2));
} finally { await browser.close(); }
