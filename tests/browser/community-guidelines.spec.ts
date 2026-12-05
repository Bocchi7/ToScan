import { expect, test } from '@playwright/test';
import { visiblePolicy } from '../../extension/src/browser-read.ts';

test('reads a short community charter while excluding unrelated page sections', async ({ page }) => {
  const passage = 'Our community encourages everyone to share original work.';
  await page.setContent('<title>Community Guidelines</title><main><div>Community Guidelines</div>' +
    [1, 2, 3, 4].map(i => '<div>' + i + '. ' + passage + '</div>').join('') +
    '</main><footer>Contact support</footer>');
  const doc = await page.evaluate(visiblePolicy, 'null');
  expect(doc?.text).toContain(passage);
  expect(doc?.text).not.toContain('Contact support');
  await page.evaluate(() => { document.title = 'Help center'; });
  expect(await page.evaluate(visiblePolicy, 'null')).toBeUndefined();
});

test('reads a branded block-layout privacy document but excludes form pages', async ({ page }) => {
  await page.setContent('<main><div>Example 隐私保护指引</div>' +
    ['Account identifiers', 'Contact details', 'Usage preferences'].map(subject =>
      '<div>' + subject + ' are only used with your permission to provide the requested service.</div>').join('') + '</main><footer>Support</footer>');
  const doc = await page.evaluate(visiblePolicy, 'null');
  expect(doc?.title).toBe('Example 隐私保护指引');
  expect(doc?.text).toContain('Usage preferences');
  expect(doc?.text).not.toContain('Support');
  await page.locator('main').evaluate(el => el.append(document.createElement('input')));
  expect(await page.evaluate(visiblePolicy, 'null')).toBeUndefined();
});
