import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';

const user = process.env.SCIENCE42_USER;
const password = process.env.SCIENCE42_PASSWORD;
const baseUrl = (process.env.SCIENCE42_BASE_URL || 'https://www.science42.tech').replace(/\/$/, '');
const storageState = process.env.SCIENCE42_STORAGE_STATE || 'shared/auth/.auth/science42.json';
const sessionState = process.env.SCIENCE42_SESSION_STATE || 'shared/auth/.auth/science42-session.json';
const browser = await chromium.launch({ headless: false });
const context = await browser.newContext();
const page = await context.newPage();
await page.goto(`${baseUrl}/#/chat`, { waitUntil: 'domcontentloaded' });

async function firstVisible(selector) {
  const items = page.locator(selector);
  const count = await items.count();
  for (let index = 0; index < count; index += 1) {
    if (await items.nth(index).isVisible().catch(() => false)) return items.nth(index);
  }
  return null;
}

// 有些页面先显示“登录”入口，点击后才渲染账号密码框。
let username = null;
let passwordBox = null;
for (let retry = 0; retry < 120 && !(username && passwordBox); retry += 1) {
  username = await firstVisible('#username, input[autocomplete="username"], input[type="tel"], input[placeholder*="手机"], input[placeholder*="邮箱"]');
  passwordBox = await firstVisible('#password, input[type="password"]');
  if (!(username && passwordBox)) {
    const loginButton = await firstVisible('button:has-text("登录"), [role="button"]:has-text("登录")');
    if (loginButton) await loginButton.click().catch(() => {});
    await page.waitForTimeout(500);
  }
}
if (!(username && passwordBox)) {
  await page.screenshot({ path: 'results/auth-setup-failure.png', fullPage: true }).catch(() => {});
  await browser.close();
  throw new Error('未找到可见的登录账号/密码输入框。已保存 results/auth-setup-failure.png，请检查站点是否可访问。');
}

// 仅当 .env 提供账号密码时自动填写；验证码、滑块和最终登录永远由用户完成。
if (user && password) {
  await username.fill(user);
  await passwordBox.fill(password);
  console.log('账号密码已填写。请在打开的浏览器中完成滑块/验证码并点击登录；脚本将最多等待 10 分钟。');
} else {
  console.log('未配置账号密码。请在打开的浏览器中手动填写账号、密码，完成滑块/验证码并点击登录；脚本将最多等待 10 分钟。');
}

const chatInput = page.locator('textarea[placeholder*="输入关键字"]');
async function authenticated() {
  const hasChat = await chatInput.isVisible().catch(() => false);
  const passwordVisible = Boolean(await firstVisible('input[type="password"]'));
  const apiStatus = await page.evaluate(async () => {
    const response = await fetch('/api/conversation/conversations?page=1&limit=1', { credentials: 'include' });
    return response.status;
  }).catch(() => 0);
  return hasChat && !passwordVisible && apiStatus === 200;
}

let loggedIn = false;
for (let retry = 0; retry < 600 && !loggedIn; retry += 1) {
  loggedIn = await authenticated();
  if (!loggedIn) await page.waitForTimeout(1000);
}
if (!loggedIn) {
  await page.screenshot({ path: 'results/auth-setup-failure.png', fullPage: true }).catch(() => {});
  await browser.close();
  throw new Error('未检测到有效登录态。请确认已完成滑块/验证码并成功登录。');
}
await fs.mkdir(path.dirname(storageState), { recursive: true, mode: 0o700 });
await context.storageState({ path: storageState });
await fs.writeFile(sessionState, JSON.stringify(await page.evaluate(() => Object.fromEntries(Object.entries(sessionStorage))), null, 2), 'utf8');
console.log(`登录态已保存：${storageState}`);
await browser.close();
