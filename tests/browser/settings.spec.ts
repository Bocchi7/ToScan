import { expect, test } from '@playwright/test';

test('opens model settings and replaces an API key without displaying it', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '设置' }).click();
  const dialog = page.getByRole('dialog', { name: '设置' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('OpenAI Chat Completions', { exact: true })).toBeVisible();
  await expect(dialog.getByLabel('API 地址')).toHaveValue('https://api.deepseek.com');
  await expect(dialog.getByLabel('API 密钥')).toHaveAttribute('type', 'password');
  await dialog.getByLabel('API 地址').fill('http://localhost:3001/v1');
  await dialog.getByLabel('API 密钥').fill('replacement-secret');
  await dialog.getByLabel('模型名称').fill('custom-model');
  await dialog.getByText('高级设置', { exact: true }).click();
  await dialog.getByLabel('单次模型请求超时（秒）').fill('90');
  await dialog.getByRole('button', { name: '保存设置' }).click();
  await expect(dialog.getByRole('status')).toContainText('配置已保存');
  await expect(dialog.getByLabel('API 密钥')).toHaveValue('');
  await expect(dialog.getByText('replacement-secret', { exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel('API 地址')).toHaveValue('http://localhost:3001/v1');
  await expect(dialog.getByLabel('模型名称')).toHaveValue('custom-model');
});

test('hides DeepSeek-specific thinking controls for another model', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '设置' }).click();
  const dialog = page.getByRole('dialog', { name: '设置' });
  await dialog.getByLabel('模型名称').fill('gpt-4.1');
  await expect(dialog.getByLabel('启用思考模式')).toHaveCount(0);
});
