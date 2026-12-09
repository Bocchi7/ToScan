import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

const terms = 'https://example.org/terms?lang=zh&revision=2#/user';
const policy = 'https://another.example/content-policy';
const question = '平台可以将我的原创插画用于付费广告吗？';

function importAddress(urls: string[]) {
  const fragment = new URLSearchParams({ v: '1' });
  urls.forEach((url) => fragment.append('url', url));
  return '/#' + fragment.toString();
}

async function start(page: Page) {
  await page.goto(importAddress([terms, policy]));
  await page.getByLabel('你的问题').fill(question);
  await page.getByRole('button', { name: '同意并分析', exact: true }).click();
  await expect(page.getByRole('heading', { name: /^(简答|协议要点)$/ })).toBeVisible();
}

test('desktop imports multiple links and switches evidence across documents', async ({ page }, info) => {
  await page.goto(importAddress([terms, terms, policy]));
  await expect(page).toHaveURL('/');
  await expect(page.getByLabel('协议链接 1', { exact: true })).toHaveValue(terms);
  await expect(page.getByLabel('协议链接 2', { exact: true })).toHaveValue(policy);
  await expect(page.getByRole('heading', { name: /^(简答|协议要点)$/ })).toHaveCount(0);
  await page.getByRole('button', { name: '添加链接' }).click();
  await page.getByLabel('协议链接 3', { exact: true }).fill('bad-url');
  await page.getByLabel('你的问题').fill(question);
  await page.getByRole('button', { name: '同意并分析', exact: true }).click();
  await expect(page.getByLabel('协议链接 3', { exact: true })).toBeFocused();
  await expect(page.getByText('请输入完整的 HTTP 或 HTTPS 地址', { exact: false })).toBeVisible();
  await page.getByLabel('协议链接 3', { exact: true }).fill(terms.replace('#/user', '#/other'));
  await page.screenshot({ path: info.outputPath('desktop-form.png') });
  await page.getByRole('button', { name: '同意并分析', exact: true }).click();
  await expect(page.getByText('本轮提交的链接 · 3')).toBeVisible();
  await expect(page.locator('mark')).toHaveText('上传作品即授予平台在服务内展示作品的许可。');
  const first = page.getByRole('button', { name: '查看引文 1：服务条款' }).first();
  const second = page.getByRole('button', { name: '查看引文 2：内容授权规则' }).first();
  await second.click();
  await page.getByText('查看详细分析', { exact: true }).click();
  await first.click();
  await second.click();
  await expect(page.locator('mark')).toHaveText('平台将作品用于付费广告，须另行取得创作者授权。');
  await expect(page.getByRole('link', { name: '打开原网页' })).toHaveAttribute('href', 'https://example.org/content-policy');
  const left = await page.locator('.conversation').boundingBox();
  const right = await page.locator('.evidence').boundingBox();
  expect(right!.x).toBeGreaterThan(left!.x + left!.width);
  await page.screenshot({ path: info.outputPath('desktop-result.png') });
});

test('Enter submits questions and follow-ups while Shift+Enter and IME confirmation stay in the composer', async ({ page }) => {
  await page.goto('/');
  const composer = page.getByLabel('你的问题');
  const link = page.getByLabel('协议链接 1', { exact: true });
  await composer.fill(question);
  await composer.press('Enter');
  await expect(link).toBeFocused();
  await link.fill(terms);
  await composer.press('End');
  await composer.press('Shift+Enter');
  await page.keyboard.insertText('引用相关条款。');
  const multiline = question + '\n引用相关条款。';
  await expect(composer).toHaveValue(multiline);
  await composer.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await composer.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
  await composer.dispatchEvent('keydown', { key: 'Enter', repeat: true });
  await expect(page.getByRole('button', { name: '同意并分析', exact: true })).toBeEnabled();
  await expect(composer).toHaveValue(multiline);
  await composer.press('Enter');
  const answer = page.getByRole('heading', { name: /^(简答|协议要点)$/ });
  await expect(answer).toHaveCount(1);
  await composer.fill('还能追加哪些材料？');
  await composer.press('Enter');
  await expect(answer).toHaveCount(2);
});

test('timeout and rejected input preserve drafts, follow-up and reload restore the conversation', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('协议链接 1', { exact: true }).fill(terms);
  await page.getByLabel('你的问题').fill(question);
  const scenario = page.getByLabel('模拟场景');
  await scenario.selectOption('invalid');
  await page.getByRole('button', { name: '同意并分析', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('超出服务限制');
  await expect(page.getByLabel('协议链接 1', { exact: true })).toHaveValue(terms);
  await scenario.selectOption('timeout');
  await page.getByRole('button', { name: '同意并分析', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('分析超时');
  await expect(page.getByLabel('你的问题')).toHaveValue(question);
  await scenario.selectOption('complete');
  await page.getByRole('button', { name: '同意并分析', exact: true }).click();
  await expect(page.getByRole('heading', { name: /^(简答|协议要点)$/ })).toBeVisible();
  await page.getByRole('button', { name: '查看引文 2：内容授权规则' }).first().click();
  await expect(page.locator('mark')).toContainText('付费广告');
  await scenario.selectOption('partial');
  await page.getByLabel('协议链接 1', { exact: true }).fill(policy);
  await page.getByLabel('你的问题').fill('还能追加哪些材料？');
  await page.getByRole('button', { name: '同意并追问' }).click();
  await expect(page.getByRole('heading', { name: '待确认事项' })).toBeVisible();
  await expect(page.getByRole('link', { name: policy })).toHaveAttribute('href', policy);
  await expect(page.locator('mark')).toContainText('付费广告');
  await page.getByLabel('你的问题').fill('待提交的追问');
  await page.reload();
  await expect(page.getByRole('heading', { name: /^(简答|协议要点)$/ })).toHaveCount(2);
  await expect(page.getByLabel('你的问题')).toHaveValue('待提交的追问');
  await scenario.selectOption('clear');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '清除对话' }).click();
  await expect(page.getByRole('alert')).toContainText('请重试');
  await expect(page.getByRole('heading', { name: /^(简答|协议要点)$/ })).toHaveCount(2);
  await scenario.selectOption('complete');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '清除对话' }).click();
  await expect(page.getByRole('heading', { name: '分析用户协议' })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('你的问题')).toHaveValue('');
});

test('mobile reveals the chosen document and can recover an expired conversation', async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await start(page);
  await expect(page.getByRole('complementary')).toBeHidden();
  await page.getByRole('button', { name: '查看引文 2：内容授权规则' }).first().click();
  await expect(page.locator('mark')).toContainText('付费广告');
  await expect(page.getByRole('button', { name: '原文', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await page.screenshot({ path: info.outputPath('mobile-evidence.png') });
  await page.getByRole('button', { name: '写追问', exact: true }).click();
  await expect(page.getByLabel('你的问题')).toBeFocused();
  await expect(page.getByRole('heading', { name: '继续追问' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('mobile-chat.png') });
  await page.getByLabel('模拟场景').selectOption('expired');
  await page.getByLabel('你的问题').fill('还需要查哪些条款？');
  await page.getByRole('button', { name: '同意并追问' }).click();
  await expect(page.getByRole('alert')).toContainText('此对话已无法访问');
  await expect(page.getByLabel('协议链接 1', { exact: true })).toHaveValue(terms);
  await expect(page.getByLabel('你的问题')).toHaveValue('还需要查哪些条款？');
  await page.getByRole('button', { name: '同意并重新分析' }).click();
  await expect(page.getByRole('heading', { name: '还需要查哪些条款？' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /^(简答|协议要点)$/ })).toHaveCount(1);
});

test('an empty first result opens the first available document after a follow-up', async ({ page }) => {
  await page.goto(importAddress([terms]));
  const scenario = page.getByLabel('模拟场景');
  await scenario.selectOption('empty');
  await page.getByLabel('你的问题').fill(question);
  await page.getByRole('button', { name: '同意并分析', exact: true }).click();
  await expect(page.getByText('当前材料不足以给出结论。')).toBeVisible();
  await expect(page.getByText('本轮没有可回查的原文。')).toBeVisible();
  await scenario.selectOption('complete');
  await page.getByLabel('协议链接 1', { exact: true }).fill(policy);
  await page.getByLabel('你的问题').fill('补充协议后还能确定什么？');
  await page.getByRole('button', { name: '同意并追问' }).click();
  await expect(page.locator('mark')).toContainText('展示作品的许可');
  await scenario.selectOption('evidence');
  await page.getByRole('button', { name: '查看引文 2：内容授权规则' }).first().click();
  await expect(page.getByText('暂时无法读取原文快照。')).toBeVisible();
  await expect(page.getByRole('link', { name: '打开原网页' })).toHaveAttribute('href', 'https://example.org/content-policy');
  await scenario.selectOption('complete');
  await page.getByRole('button', { name: '重试', exact: true }).click();
  await expect(page.locator('mark')).toContainText('付费广告');
});
